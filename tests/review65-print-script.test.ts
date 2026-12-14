/**
 * 65차 리뷰 print-script-1: 인쇄 HTML·PDF 에 위·아래첨자가 "m<sup>2</sup>" 글자로 찍혔다. 파서가 내는 태그(scriptTags 기본 켬) 가운데
 * 밑줄 <u> 만 통과 목록에 있었다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { blocksToMarkdown } from "../src/index.js"
import { renderHtml } from "../src/print/renderer.js"

const bodyOf = (html: string) => html.slice(html.indexOf("<body>"), html.indexOf("</body>"))

test("글·GFM 표·HTML 표의 첨자 태그가 태그로 나간다", () => {
  const b = bodyOf(renderHtml("면적 1,000 m<sup>2</sup> 이상, CO<sub>2</sub>\n\n| 구분 | 값 |\n|---|---|\n| 농도 | 500m<sup>2</sup> |\n\n<table><tr><td colspan=\"2\">10<sup>4</sup> P<sub>2</sub>O<sub>5</sub></td></tr></table>\n"))
  for (const t of ["1,000 m<sup>2</sup> 이상", "CO<sub>2</sub>", "500m<sup>2</sup>", "10<sup>4</sup> P<sub>2</sub>O<sub>5</sub>"]) assert.ok(b.includes(t), `${t}: ${b}`)
  assert.ok(!/&lt;su[bp]/.test(b), b)
})

test("원문 글자 <sub> 와 속성 붙은 태그는 글자로", () => {
  const md = blocksToMarkdown([{ type: "paragraph", text: "태그 이름은 \\<sub> 이다" }])
  assert.ok(bodyOf(renderHtml(md)).includes("태그 이름은 &lt;sub&gt; 이다"))
  assert.ok(bodyOf(renderHtml('a<sup onclick="x()">2</sup>')).includes("&lt;sup onclick"))
})
