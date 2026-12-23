/**
 * 97차 앱 리뷰: 병합 칸이 있어 HTML <table> 로 나가는 표를 plain 으로 읽으면 칸 글의 원문 별표가 굵게 표지로 읽혀 지워지던 자리.
 * HTML 표의 칸 글은 굵게 표지 없이 나가므로 그 안의 ** 는 모두 원문 글자다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { toPlainMarkdown } from "../src/plain-markdown.js"
import { makeDocx } from "./review46-ooxml.js"

const tc = (inner: string, span = 1): string => `<w:tc><w:tcPr>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ""}</w:tcPr><w:p>${inner}</w:p></w:tc>`
const r = (t: string): string => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`

describe("plain: HTML 표 칸의 원문 별표", () => {
  it("병합 표의 ** 는 그대로", async () => {
    const body = `<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>
<w:tr>${tc(r("머리"), 2)}</w:tr>
<w:tr>${tc(r("**굵게 아님**"))}${tc(r("a"))}</w:tr>
<w:tr>${tc(r("이름**"))}${tc(r("# 홍길동**"))}</w:tr></w:tbl>`
    const buf = await makeDocx(body)
    const full = await parse(buf)
    const plain = await parse(buf, { plain: true })
    assert.ok(full.success && plain.success)
    assert.match(full.markdown, /<td>\*\*굵게 아님\*\*<\/td>/)
    assert.match(plain.markdown, /<td>\*\*굵게 아님\*\*<\/td>/)
    assert.match(plain.markdown, /<tr><td>이름\*\*<\/td><td># 홍길동\*\*<\/td><\/tr>/)
  })

  it("칸 안 표가 끝난 뒤의 문단은 다시 걷는다", () => {
    const md = "**앞**\n\n<table>\n<tr><th>a**</th><th>b**</th></tr>\n<tr><td><table>\n<tr><th>c**</th><th>d**</th></tr>\n</table></td><td>e</td></tr>\n</table>\n\n**뒤** 글"
    assert.equal(toPlainMarkdown(md), "앞\n\n<table>\n<tr><th>a**</th><th>b**</th></tr>\n<tr><td><table>\n<tr><th>c**</th><th>d**</th></tr>\n</table></td><td>e</td></tr>\n</table>\n\n뒤 글")
  })

  it("GFM 표 칸의 굵게 표지는 종전대로 걷는다", () => {
    assert.equal(toPlainMarkdown("| **굵게** | \\*\\*아님\\*\\* |\n| --- | --- |"), "| 굵게 | \\*\\*아님\\*\\* |\n| --- | --- |")
  })
})
