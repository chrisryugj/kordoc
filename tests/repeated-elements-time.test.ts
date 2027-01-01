/**
 * 같은 요소가 수만 번 나오거나 닫는 태그가 빠져 서로를 품은 작은 HWPX(압축하면 수십 KB)도 길이에 비례하는 시간에 읽고 쓴다.
 * 요소마다 앞에서부터 다시 훑거나 제 안쪽을 끝까지 훑던 곳의 회귀 시험
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { scanClickHereRegions } from "../src/form/click-here.js"
import { fillHwpx } from "../src/form/filler-hwpx.js"
import { extractLevelStyles } from "../src/hwpx/level-styles.js"
import { paraAligns } from "../src/hwpx/template-scan.js"
import { flowTableRows } from "../src/hwp-table-page.js"
import { markdownToHwpx, parse } from "../src/index.js"
import { footNoteStories } from "../src/render/page-stories.js"
import { charStyles } from "../src/roundtrip/structure-edit.js"
import { MAX_XML_DEPTH, pruneDeepElements } from "../src/shared/xml.js"
import type { ParseSuccess } from "../src/types.js"
import { DOMParser } from "../src/xml/dom.js"
import { assertGrowth, budget, cpuMs } from "./time-budget.js"

const SECTION = "Contents/section0.xml", HEADER = "Contents/header.xml"
const run = (inner: string, charPr = 0) => `<hp:run charPrIDRef="${charPr}">${inner}</hp:run>`
const text = (s: string) => `<hp:t>${s}</hp:t>`
const seg = (at: number, y: number) => `<hp:lineseg textpos="${at}" vertpos="${y}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/>`

/** md 로 만든 문서에서 mark 가 든 문단의 내용을 바꾼다 */
async function withParagraph(md: string, mark: string, inner: (paragraph: string) => string): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md))
  const xml = await zip.file(SECTION)!.async("text")
  const a = xml.lastIndexOf("<hp:p ", xml.indexOf(mark)), b = xml.indexOf("</hp:p>", a), from = xml.indexOf(">", a) + 1
  zip.file(SECTION, xml.slice(0, from) + inner(xml.slice(a, b)) + xml.slice(b))
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}

/** f 를 실행하고 쓴 CPU 시간이 상한 아래인지 본다 */
async function within<T>(limit: number, f: () => T | Promise<T>): Promise<T> {
  const started = cpuMs(), result = await f(), ms = cpuMs() - started
  assert.ok(ms < budget(limit), `${Math.round(ms)}ms`)
  return result
}

async function read(buffer: ArrayBuffer, limit: number): Promise<ParseSuccess> {
  const result = await within(limit, () => parse(buffer))
  assert.ok(result.success, JSON.stringify(result))
  return result
}

/**
 * 요소 n 개를 읽는 시간이 n/8 개의 14배 아래인지 본다. 큰 문서라 절대 상한으로는 느린 CI 러너(이 시험을 쓴 맥의 4~5배)와 제곱으로 느는 코드를 가르지 못했다.
 * 고친 코드는 8~11배, 고치기 전은 첨자 28배·링크 29배
 */
async function readGrowth(n: number, make: (n: number) => Promise<ArrayBuffer>): Promise<ParseSuccess> {
  const small = await make(n / 8), big = await make(n)
  let result: ParseSuccess | undefined
  const time = (buffer: ArrayBuffer) => async () => {
    const started = cpuMs(), parsed = await parse(buffer), ms = cpuMs() - started
    assert.ok(parsed.success, JSON.stringify(parsed))
    result = parsed
    return ms
  }
  await assertGrowth(time(small), time(big), a => a * 14)
  return result!
}

describe("되풀이가 많은 HWPX 읽기 시간", () => {
  it("한 문단의 첨자 32,000개", async () => {
    const { markdown } = await readGrowth(32_000, n => withParagraph("제목\n\n본문<sup>1)</sup>", "1)", p => {
      const sup = Number(/charPrIDRef="(\d+)"[^>]*><hp:t>1\)/.exec(p)![1])
      return (run(text("주 ")) + run(text("1)"), sup)).repeat(n)
    }))
    assert.equal(markdown.split("주 <sup>1)</sup>").length - 1, 32_000)
  })

  it("한 문단의 링크 32,000개", async () => {
    const link = (i: number) => run(`<hp:ctrl><hp:fieldBegin id="${i}" type="HYPERLINK" name="" editable="1" dirty="0" zorder="-1" fieldid="${i}"><hp:parameters cnt="1" name=""><hp:stringParam name="Path">https://a.b/${i}</hp:stringParam></hp:parameters></hp:fieldBegin></hp:ctrl>`) +
      run(text("링크 ")) + run(`<hp:ctrl><hp:fieldEnd beginIDRef="${i}" fieldid="${i}"/></hp:ctrl>`)
    const { markdown } = await readGrowth(32_000, n => withParagraph("제목\n\n본문", "본문", () => Array.from({ length: n }, (_, i) => link(i + 1)).join("")))
    assert.equal(markdown.split("](https://a.b/").length - 1, 32_000)
    assert.ok(markdown.includes("](https://a.b/1)") && markdown.includes("](https://a.b/32000)"))
  })

  it("두 쪽에 걸친 문단의 각주 32,000개", async () => {
    // 각주마다 참조 글자를 문단 앞에서부터 찾았다. 문서 읽기 전체로 비교하면 다른 일에 묻혀 고치기 전에도 통과해, 각주를 쪽에 놓는 함수만 본다
    const note = (i: number) => run(`<hp:ctrl><hp:footNote number="${i}" instId="${i}"><hp:subList id=""><hp:p id="0" paraPrIDRef="0" styleIDRef="0">${run(text("각주"))}</hp:p></hp:subList></hp:footNote></hp:ctrl>`) + run(text("글 "))
    const notes = Array.from({ length: 32_000 }, (_, i) => note(i + 1)).join("")
    const root = new DOMParser().parseFromString(`<hs:sec xmlns:hs="s" xmlns:hp="p"><hp:p id="0" paraPrIDRef="0" styleIDRef="0">${notes}<hp:linesegarray>${seg(0, 1600)}${seg(160_000, 0)}</hp:linesegarray></hp:p></hs:sec>`, "text/xml").documentElement as unknown as Element
    const p = root.getElementsByTagName("hp:p")[0]
    const { stories } = await within(1000, () => footNoteStories(root, new Map([[p, [0, 1]]]), { ML: 0, MT: 0, BODY_W: 42_520, BODY_H: 1e9 }))
    assert.deepEqual([...new Set(stories.map(s => s.page))], [0, 1])
  })

  it("저장 높이보다 길게 자란 표 16,000행", async () => {
    // 행마다 한 행 칸의 저장 높이를 표 전체에서 찾았다. 저장 높이 그대로인 칸만 있어야 끝까지 찾는다
    const cells = Array.from({ length: 32_000 }, (_, i) => ({ row: i >> 1, rowSpan: 1, height: 1000, textWidth: 20_000, marginT: 0, marginB: 0, header: false, paras: [] }))
    const flow = await within(700, () => flowTableRows({ rows: 16_000, cells, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 3000 }, 0, 70_000, 0))
    assert.equal(flow?.rowPage.length, 16_000)
  })

  it("닫는 태그가 빠져 서로를 품은 글자 모양 정의 16,000개", async () => {
    const zip = await JSZip.loadAsync(await markdownToHwpx("제목\n\n본문"))
    const xml = await zip.file(HEADER)!.async("text")
    const at = xml.indexOf("</hh:charProperties>")
    zip.file(HEADER, xml.slice(0, at) + Array.from({ length: 16_000 }, (_, i) => `<hh:charPr id="${1000 + i}" height="1000"><hh:fontRef hangul="0"/>`).join("") + xml.slice(at))
    const { markdown } = await read(await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" }), 2500)
    assert.match(markdown, /본문/)
  })
})

describe("서로를 품은 요소가 많은 HWPX 쓰기 시간", () => {
  const nested = () => withParagraph("성명:\n\n1. 본문", "본문", p => p.slice(p.indexOf(">") + 1) + "</hp:p>" + `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>가`.repeat(16_000))

  it("닫는 태그가 빠진 문단 16,000겹에서 칸 채우기", async () => {
    const result = await within(1500, async () => fillHwpx(await nested(), { 성명: "홍길동" }))
    assert.deepEqual(result.filled.map(f => f.value), ["홍길동"])
  })

  it("닫는 태그가 빠진 문단 16,000겹에서 단계별 서식", async () => {
    await within(1500, async () => extractLevelStyles(await nested()))
  })

  it("서로를 품은 누름틀 16,000개", async () => {
    const at = (i: number) => `<hp:ctrl><hp:fieldBegin id="${i}" type="CLICK_HERE" name="n${i}"/></hp:ctrl>`, ids = Array.from({ length: 16_000 }, (_, i) => i)
    const regions = await within(500, () => scanClickHereRegions(ids.map(at).join("") + "<hp:t>글</hp:t>" + ids.reverse().map(i => `<hp:ctrl><hp:fieldEnd beginIDRef="${i}"/></hp:ctrl>`).join("")))
    assert.deepEqual(regions.map(r => r.name), ["n0"])
  })

  it("닫는 태그가 빠진 글자 모양 정의 2,000개와 문단 모양 정의 8,000개", async () => {
    const header = (tag: string, n: number, inner: (i: number) => string) => Array.from({ length: n }, (_, i) => `<hh:${tag} id="${i}">${inner(i)}`).join("") + `</hh:${tag}>`.repeat(n)
    const chars = await within(500, () => charStyles(header("charPr", 2000, i => `<hh:fontRef hangul="0" latin="0" hanja="0"/>${i === 7 ? "<hh:bold/>" : ""}`), []))
    assert.deepEqual([...chars.emphasis], ["7"])
    const aligns = await within(500, () => paraAligns(header("paraPr", 8000, i => i % 2 ? `<hh:align horizontal="CENTER"/>` : "")))
    assert.deepEqual([aligns.size, aligns.get("7"), aligns.get("8")], [8000, "CENTER", "JUSTIFY"])
  })

  it("깊이 상한에서 잘리는 요소 200,000개", async () => {
    const depth = MAX_XML_DEPTH + 1, doc = new DOMParser().parseFromString("<a>".repeat(depth) + "<b/>글".repeat(200_000) + "</a>".repeat(depth), "text/xml")
    assert.equal(await within(500, () => pruneDeepElements(doc.documentElement as unknown as Element, MAX_XML_DEPTH)), true)
    assert.equal(doc.getElementsByTagName("b").length, 0)
    assert.equal(doc.documentElement!.textContent!.length, 200_000)
  })
})
