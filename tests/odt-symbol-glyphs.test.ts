/** ODT 의 기호 글꼴 글자(U+F020~F0FF)와 한컴 기호(보조 사용자 영역)가 읽을 수 없는 글자 그대로 나왔다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const O = "urn:oasis:names:tc:opendocument:xmlns:"
const NS = `xmlns:o="${O}office:1.0" xmlns:t="${O}text:1.0" xmlns:s="${O}style:1.0" xmlns:fo="${O}xsl-fo-compatible:1.0"`
async function markdown(body: string, auto = "", header = ""): Promise<string> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<o:document-content ${NS}><o:automatic-styles>${auto}</o:automatic-styles><o:body><o:text>${body}</o:text></o:body></o:document-content>`)
  if (header) zip.file("styles.xml", `<o:document-styles ${NS}><o:automatic-styles>${style("T1", 'fo:font-family="Symbol"')}</o:automatic-styles><o:master-styles><s:master-page s:name="Standard"><s:header>${header}</s:header></s:master-page></o:master-styles></o:document-styles>`)
  const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
  assert.ok(r.success, r.success ? "" : r.error)
  return r.markdown.trim()
}
const style = (name: string, props: string) => `<s:style s:name="${name}" s:family="text"><s:text-properties ${props}/></s:style>`
const span = (name: string, text: string) => `<t:span t:style-name="${name}">${text}</t:span>`

describe("ODT 기호 글자", () => {
  it("기호 글꼴 글자는 글꼴의 표로, 글꼴을 모르면 다른 형식과 같이 Wingdings 로", async () => {
    const auto = style("W", 's:font-name="Wingdings"') + style("W2", `fo:font-family="'Wingdings 2'"`) + style("S", 'fo:font-family="Symbol"')
    assert.equal(await markdown(`<t:p>${span("W", "\uf0fe")} 동의 ${span("W2", "\uf052")} 참가 ${span("W2", "\uf0a3")} 불참 25${span("S", "\uf0b0")}C 가\uf09e나</t:p>`, auto), "☑ 동의 ☑ 참가 □ 불참 25°C 가·나")
  })

  it("한컴 기호는 표의 글자로, 표에 없는 것은 뺀다", async () => {
    assert.equal(await markdown("<t:p>\u{f02ec}사업 \u{f0289}\u{f0298} 항목\u{f0fff}</t:p>"), "◇사업 ⑯ 항목")
  })

  it("머리글은 styles.xml 의 같은 이름 스타일로 푼다", async () => {
    assert.equal(await markdown(`<t:p>본문 ${span("T1", "\uf0fc")}</t:p>`, style("T1", 's:font-name="Wingdings"'), `<t:p>각 ${span("T1", "\uf061")}</t:p>`), "각 α\n\n본문 ✔")
  })
})
