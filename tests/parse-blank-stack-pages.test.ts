/**
 * parse 쪽 수: 첫 빈 줄 감추기를 끈 구역에서 본문 아래로 쌓여 저장된 빈 문단은 다음 쪽이다(렌더 svg-section 의 누적 저장 줄 쪽 나눔과 같은 판정).
 * rhwp issue7486 pr7487 한컴 2020 PDF: 빈 문단만 쌓아 저장한 구역 아홉이 2 ~ 5쪽. 렌더는 PDF 와 같고 parse 쪽 수만 1 이었다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { renderHwpxPages } from "../src/render/index.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"

interface Line { v: number; h?: number; text?: string; sp?: number; turn?: boolean }

/** 문단마다 저장 줄 하나(세로 v, 가로 h, 높이 1000)를 적은 구역의 [parse 쪽 수, 렌더 쪽 수]. turn: 쪽 나누기 문단. 본문 65762 */
async function counts(lines: Line[], { hide = false, cols = 1 } = {}): Promise<[number | undefined, number]> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(lines.map((_, k) => `문단 ${k + 1}`).join("\n\n")))
  const name = Object.keys(zip.files).find(f => /section0\.xml$/.test(f))!
  let sec = await zip.file(name)!.async("string")
  let i = 0, t = 0, b = 0
  sec = sec.replace('hideFirstEmptyLine="0"', `hideFirstEmptyLine="${hide ? 1 : 0}"`).replace('colCount="1"', `colCount="${cols}"`).replace(/<hp:t>[^<]*<\/hp:t>/g, () => `<hp:t>${lines[t++].text ?? ""}</hp:t>`)
    .replace(/<hp:p /g, m => lines[b++].turn ? `${m}pageBreak="1" ` : m)
    .replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "").replace(/<\/hp:run><\/hp:p>/g, () => {
      const l = lines[i++]
      return `</hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${l.v}" vertsize="1000" textheight="1000" baseline="850" spacing="${l.sp ?? 600}" horzpos="${l.h ?? 0}" horzsize="${cols > 1 ? 20000 : 49604}" flags="393216"/></hp:linesegarray></hp:p>`
    })
  zip.file(name, sec)
  const buf = new Uint8Array(await zip.generateAsync({ type: "nodebuffer" }))
  const r = await parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
  assert.ok(r.success)
  return [r.pageCount, (await renderHwpxPages(buf)).pageSvgs.size]
}
/** 빈 문단 n 개를 pitch 씩 쌓아 저장한(쪽마다 0 으로 되돌아가지 않는) 구역 */
const blankStack = (n: number, pitch: number, hide: boolean) => counts(Array.from({ length: n }, (_, k) => ({ v: pitch * k, sp: pitch - 1000 })), { hide })
/** 1600 씩 이어 저장한 글 문단 n 개 */
const texts = (n: number, from = 0): Line[] => Array.from({ length: n }, (_, k) => ({ v: from + 1600 * k, text: `글 ${k}` }))

describe("parse 쪽 수: 본문 아래로 쌓여 저장된 빈 문단", () => {
  it("첫 빈 줄 감추기를 끈 구역은 넘친 빈 문단부터 다음 쪽으로 세고 렌더 쪽 수와 같다", async () => {
    // 2000 씩 40개: 34번째(66000)부터 2쪽
    assert.deepEqual(await blankStack(40, 2000, false), [2, 2])
    // 본문 두 배를 넘겨 쌓인 줄은 렌더가 다시 짠다. 바탕글 줄 걸음 1600 그대로 90개(끝 줄 142400)면 다시 짠 쪽 수와 저장 줄로 센 쪽 수가 같은 3쪽
    assert.deepEqual(await blankStack(90, 1600, false), [3, 3])
  })
  it("본문 안에 다 드는 빈 문단과 감추기를 켠 구역은 한 쪽이다", async () => {
    assert.deepEqual(await blankStack(30, 2000, false), [1, 1])
    assert.deepEqual(await blankStack(40, 2000, true), [1, 1])
  })
  it("앞 줄과 떨어져 본문 밖에 저장된 끝 빈 문단은 앞 줄에 이어 본문 안에 들면 세지 않는다", async () => {
    assert.deepEqual(await counts([...texts(10), { v: 66000 }]), [1, 1])
    assert.deepEqual(await counts([...texts(10), { v: 66000 }, { v: 67600 }, { v: 69200 }]), [1, 1])
    // 글 끝 65600 뒤 빈 줄 1000 은 본문 65762 를 넘는다
    assert.deepEqual(await counts([...texts(41), { v: 67000 }]), [2, 2])
    // 글 줄(65600 ~ 66600)이 이미 바닥을 넘친 쪽 뒤의 빈 문단도 새 쪽이 아니다
    assert.deepEqual(await counts([...texts(42), { v: 67200 }]), [1, 1])
  })
  it("뒤에 글이 있으면 떨어진 빈 문단부터 다음 쪽이다", async () => {
    assert.deepEqual(await counts([...texts(10), { v: 66000 }, { v: 67600, text: "뒤" }]), [2, 2])
  })
  it("다단 구역의 빈 문단은 넘기지 않는다", async () => {
    // 첫 단 20줄, 둘째 단 41줄 뒤 빈 문단
    assert.deepEqual(await counts([...texts(20), ...texts(41).map(l => ({ ...l, h: 26000 })), { v: 67000, h: 26000 }], { cols: 2 }), [1, 1])
  })
  it("앞 쪽에 이어 저장된 쪽 나누기 문단은 그 첫 줄이 새 쪽 맨 위다", async () => {
    // 넘친 자리에 저장됐어도 한 쪽만 넘긴다
    assert.deepEqual(await counts([...texts(10), { v: 66000, turn: true }, { v: 67600, text: "뒤" }]), [2, 2])
    // 새 쪽은 32000 부터라 68800 도 본문 안이다
    assert.deepEqual(await counts([...texts(20), { v: 32000, text: "새 쪽", turn: true }, ...texts(23, 33600)]), [2, 2])
  })
})
