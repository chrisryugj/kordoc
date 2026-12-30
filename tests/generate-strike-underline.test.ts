/** 마크다운 → HWPX: 취소선(~~)과 밑줄(<u>)을 글자 모양으로 넣는다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { inlinePlain, parseInlineMarkdown } from "../src/hwpx/md-runs.js"
import { budget } from "./time-budget.js"

type Options = Parameters<typeof markdownToHwpx>[1]
async function back(md: string, options?: Options): Promise<string> {
  const r = await parse(await markdownToHwpx(md, options))
  assert.ok(r.success)
  return r.markdown.trim()
}
/** 글 있는 run 마다 [글, 취소선, 밑줄] */
async function runs(md: string, options?: Options): Promise<Array<[string, boolean, boolean]>> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, options))
  const header = await zip.file("Contents/header.xml")!.async("string"), section = await zip.file("Contents/section0.xml")!.async("string")
  assert.ok(!/kordocMarks|[\uFDD0-\uFDD9]/.test(section), "임시 표시가 남지 않는다")
  const count = Number(/<hh:charProperties itemCnt="(\d+)"/.exec(header)![1])
  assert.equal(count, (header.match(/<hh:charPr /g) ?? []).length)
  const shape = new Map([...header.matchAll(/<hh:charPr id="(\d+)"[\s\S]*?<\/hh:charPr>/g)].map(m => [m[1], m[0]]))
  return [...section.matchAll(/<hp:run charPrIDRef="(\d+)">(?:(?!<\/hp:run>)[\s\S])*?<hp:t>([^<]+)<\/hp:t>/g)]
    .map(m => [m[2], /<hh:strikeout shape="SOLID"/.test(shape.get(m[1])!), /<hh:underline type="BOTTOM"/.test(shape.get(m[1])!)])
}

describe("생성 HWPX 의 취소선·밑줄", () => {
  it("표시한 글만 그 글자 모양이 된다", async () => {
    assert.deepEqual(await runs("제3조 ~~10일~~ <u>15일</u> 이내"), [["제3조 ", false, false], ["10일", true, false], [" ", false, false], ["15일", false, true], [" 이내", false, false]])
    assert.deepEqual(await runs("<u>~~둘 다~~</u>"), [["둘 다", true, true]])
    assert.deepEqual(await runs("성명 <u>        </u>"), [["성명 ", false, false], ["        ", false, true]])
  })

  it("만든 문서를 다시 읽으면 표지가 그대로다", async () => {
    for (const md of ["~~취소~~ 남음 <u>밑줄</u> 끝", "<u>~~**셋**~~</u>", "가~~나~~**다**", "<u>m<sup>2</sup></u> 당", "- ~~항목~~", "> <u>인용</u>",
      "| 현행 | 개정안 |\n| --- | --- |\n| ~~10일~~ | <u>15일</u> |"]) assert.equal(await back(md), md)
    assert.equal(await back("~~_가_~~ __나__"), "~~*가*~~ **나**")
  })

  it("공문서 모드도 같다", async () => {
    for (const preset of ["보고서", "기안문"] as const) assert.match(await back("본문 ~~10일~~ <u>15일</u>", { gongmun: { preset } }), /~~10일~~ <u>15일<\/u>/, preset)
  })

  it("<br> 을 넘는 표시는 줄마다 닫고 다시 연다", async () => {
    assert.match(await back("| 가 | 나 |\n|---|---|\n| ~~가<br>나~~ | 다 |"), /\| ~~가~~<br>~~나~~ \| 다 \|/)
  })

  it("링크 글에도 붙고, 주소와 코드 안의 물결은 글자다", async () => {
    assert.deepEqual((await runs("~~[글](https://a.kr/~~x~~)~~")).map(r => r.slice(0, 2)), [["글", true]])
    assert.equal(await back("[글](https://a.kr/~~x~~)"), "[글](https://a.kr/~~x~~)")
    assert.deepEqual((await runs("`~~a~~` <u>가</u> `<u>b</u>`")).filter(r => r[0] !== " "), [["~~a~~", false, false], ["가", false, true], ["&lt;u&gt;b&lt;/u&gt;", false, false]])
  })

  it("HTML 표 칸의 밑줄도 글자 모양이고, 칸을 넘은 짝은 표지만 걷는다", async () => {
    const table = (cell: string): string => `<table>\n<tr><th colspan="2">구분</th></tr>\n<tr>${cell}</tr>\n</table>`
    assert.deepEqual((await runs(table("<td><u>가<br>나</u> 다</td><td>라</td>"))).slice(1).map(r => [r[0], r[2]]), [["가", true], ["나", true], [" 다", false], ["라", false]])
    assert.deepEqual((await runs(table("<td><u>가</td><td>나</u></td>"))).slice(1).map(r => [r[0], r[2]]), [["가", false], ["나", false]])
  })

  it("표시가 없는 글자 모양은 더하지 않는다", async () => {
    const shapes = async (md: string): Promise<number> => ((await (await JSZip.loadAsync(await markdownToHwpx(md))).file("Contents/header.xml")!.async("string")).match(/<hh:charPr /g) ?? []).length
    assert.equal(await shapes("가 ~~ 나 ~~ 다 ~~~"), await shapes("가"))
    assert.equal(await shapes("~~가~~ ~~나~~ ~~다~~"), await shapes("가") + 1)
  })

  it("글자만 쓰는 자리는 종전처럼 표지를 걷는다", () => {
    assert.equal(inlinePlain("~~가~~ <u>나</u>"), "가 나")
    assert.deepEqual(parseInlineMarkdown("~~가~~ 나").map(s => s.text), ["가 나"])
  })

  it("표시가 많아도 글 길이에 비례한다", async () => {
    const t = performance.now()
    await markdownToHwpx("~~가~~<u>나</u> ".repeat(20_000))
    await markdownToHwpx("~~가 <u>나 ".repeat(20_000))
    assert.ok(performance.now() - t < budget(6000))
  })
})
