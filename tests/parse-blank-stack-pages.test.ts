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

/** 빈 문단 n 개를 pitch 씩 쌓아 저장한(쪽마다 0 으로 되돌아가지 않는) 구역의 [parse 쪽 수, 렌더 쪽 수]. 본문 65762 */
async function blankStack(n: number, pitch: number, hide: boolean): Promise<[number | undefined, number]> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(Array.from({ length: n }, (_, k) => `문단 ${k + 1}`).join("\n\n")))
  const name = Object.keys(zip.files).find(f => /section0\.xml$/.test(f))!
  let sec = await zip.file(name)!.async("string")
  let i = 0
  sec = sec.replace('hideFirstEmptyLine="0"', `hideFirstEmptyLine="${hide ? 1 : 0}"`).replace(/<hp:t>[^<]*<\/hp:t>/g, "<hp:t></hp:t>")
    .replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "").replace(/<\/hp:run><\/hp:p>/g, () =>
      `</hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${pitch * i++}" vertsize="1000" textheight="1000" baseline="850" spacing="${pitch - 1000}" horzpos="0" horzsize="49604" flags="393216"/></hp:linesegarray></hp:p>`)
  zip.file(name, sec)
  const buf = new Uint8Array(await zip.generateAsync({ type: "nodebuffer" }))
  const r = await parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer)
  assert.ok(r.success)
  return [r.pageCount, (await renderHwpxPages(buf)).pageSvgs.size]
}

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
})
