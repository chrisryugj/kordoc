/** ODT 체크 상자 글머리표(할 일 목록): 상자는 항목의 상태라 "- " 뒤에 남긴다 (DOCX·PPTX·PPT 와 같은 판정) */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const NS = [
  `xmlns:o="urn:oasis:names:tc:opendocument:xmlns:office:1.0"`,
  `xmlns:t="urn:oasis:names:tc:opendocument:xmlns:text:1.0"`,
  `xmlns:s="urn:oasis:names:tc:opendocument:xmlns:style:1.0"`,
  `xmlns:g="urn:oasis:names:tc:opendocument:xmlns:table:1.0"`,
  `xmlns:f="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"`,
].join(" ")
const bullet = (level: number, char: string, font = "") => `<t:list-level-style-bullet t:level="${level}" t:bullet-char="${char}">${font && `<s:text-properties ${font}/>`}</t:list-level-style-bullet>`
const style = (name: string, levels: string) => `<t:list-style s:name="${name}">${levels}</t:list-style>`
const list = (name: string, ...items: string[]) => `<t:list t:style-name="${name}">${items.map(i => `<t:list-item>${i}</t:list-item>`).join("")}</t:list>`
const p = (text: string) => `<t:p>${text}</t:p>`

async function markdown(body: string, styles: string): Promise<string> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<o:document-content ${NS} o:version="1.3"><o:automatic-styles>${styles}</o:automatic-styles><o:body><o:text>${body}</o:text></o:body></o:document-content>`)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  if (!r.success) assert.fail(r.error)
  return r.markdown.trim()
}

describe("ODT 체크 상자 글머리표", () => {
  it("유니코드 상자 ☐·☑·☒ 를 항목 글 앞에 남긴다", async () => {
    const styles = style("A", bullet(1, "☐")) + style("B", bullet(1, "☑")) + style("C", bullet(1, "☒"))
    assert.equal(await markdown(list("A", p("할 일")) + list("B", p("한 일")) + list("C", p("안 함")), styles), "- ☐ 할 일\n- ☑ 한 일\n- ☒ 안 함")
  })

  it("Wingdings 글꼴(style:font-name·fo:font-family)의 글자도 읽고, 다른 글꼴의 같은 글자는 보통 글머리표다", async () => {
    const styles = style("A", bullet(1, "\uF0FE", `s:font-name="Wingdings"`)) + style("B", bullet(1, "\uF0FD", `f:font-family="'Wingdings'"`))
      + style("C", bullet(1, "\uF0FE", `s:font-name="Symbol"`)) + style("D", bullet(1, "\uF0A7", `s:font-name="Wingdings"`)) + style("E", bullet(1, "•"))
    const out = await markdown(["A", "B", "C", "D", "E"].map(n => list(n, p(n))).join(""), styles)
    assert.equal(out, "- ☑ A\n- ☒ B\n- C\n- D\n- E")
  })

  it("하위 수준은 그 수준의 글머리표를 따르고, 껍데기 항목에는 붙지 않는다", async () => {
    const styles = style("A", bullet(1, "•") + bullet(2, "☑"))
    assert.equal(await markdown(list("A", p("가") + list("A", p("나"))), styles), "- 가\n  - ☑ 나")
    const shell = await markdown(list("B", list("B", p("다"))), style("B", bullet(1, "☐") + bullet(2, "•")))
    assert.ok(!shell.includes("☐") && shell.includes("다"), shell)
  })

  it("표 칸 안 목록도 같다", async () => {
    const cell = (xml: string) => `<g:table-cell>${xml}</g:table-cell>`
    const row = (...cells: string[]) => `<g:table-row>${cells.map(cell).join("")}</g:table-row>`
    const out = await markdown(`<g:table g:name="T">${row(p("항목"), p("상태"))}${row(p("서류"), list("A", p("제출")))}</g:table>`, style("A", bullet(1, "☑")))
    assert.match(out, /\| 서류 \| - ☑ 제출 \|/)
  })
})
