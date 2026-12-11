/**
 * HTML 표 칸의 밑줄·첨자 표지: 파서가 칸 글에 넣은 <u>·<sup>·<sub> 가 생성 HWPX 칸에 "&lt;u&gt;" 글자로 찍혔다
 * (PDF·DOCX 를 한글로 바꾼 문서). 숫자 첨자는 ^·_ 로 구분하고 원문 글자 "<sub>"(&lt;sub&gt;)는 그대로 둔다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"

const sectionOf = async (md: string) => (await JSZip.loadAsync(await markdownToHwpx(md))).file("Contents/section0.xml")!.async("string")

describe("HTML 표 칸의 밑줄·첨자 표지", () => {
  it("첨자 숫자는 일반 숫자와 구분하고 원문 꺾쇠 글자는 그대로", async () => {
    const md = '<table><tr><td colspan="2">기획<br><u>조정실</u></td></tr><tr><td>Adobe<sup>®</sup> HNO<sub>3</sub></td><td>&lt;sub&gt; 원문</td></tr></table>'
    const xml = await sectionOf(md)
    assert.ok(!/&lt;\/?(u|sup|sub)&gt;[^ ]/.test(xml.replace("&lt;sub&gt; 원문", "")), xml.match(/&lt;[^&]*&gt;/g)?.join(" "))
    assert.ok(xml.includes(">조정실<"), "밑줄 글")
    assert.ok(xml.includes("Adobe® HNO_3"), "첨자 글")
    assert.ok(xml.includes("&lt;sub&gt; 원문"), "원문 꺾쇠 글자")
  })
})
