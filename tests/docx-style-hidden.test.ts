/** 스타일에 건 숨김(w:vanish)을 보지 않아, 웹 쪽을 붙여 넣은 문서의 "양식의 맨 위"(z-Top of Form)처럼 화면에 없는 글이 본문에 나왔다 */
import { it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { docx, P, R, REL, WPART } from "./review63k-ooxml-fixtures.js"

const style = (type: string, id: string, inner: string) => `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${id}"/>${inner}</w:style>`
const VANISH = `<w:rPr><w:vanish/></w:rPr>`
const styles = WPART("styles", style("paragraph", "z", VANISH) + style("paragraph", "zChild", `<w:basedOn w:val="z"/>`) + style("paragraph", "zShown", `<w:basedOn w:val="z"/><w:rPr><w:vanish w:val="0"/></w:rPr>`)
  + style("character", "H", VANISH) + style("character", "Shown", `<w:rPr><w:vanish w:val="false"/></w:rPr>`))
const run = (t: string, rpr: string) => `<w:r><w:rPr>${rpr}</w:rPr><w:t xml:space="preserve">${t}</w:t></w:r>`
const para = (id: string, inner: string) => P(`<w:pPr><w:pStyle w:val="${id}"/></w:pPr>${inner}`)
const read = (body: string) => docx(body, `<Relationship Id="s" Type="${REL}/styles" Target="styles.xml"/>`, { "word/styles.xml": styles }).then(b => parse(b))

it("문단·글자 스타일로 숨긴 글은 내지 않고 경고한다", async () => {
  const r = await read(para("z", R("양식의 맨 위")) + para("zChild", R("물려받은 숨김")) + P(R("본문 ") + run("숨긴 말", `<w:rStyle w:val="H"/>`) + R("끝")) + para("zShown", R("보이는 문단")))
  assert.equal(r.success && r.markdown.trim(), "본문 끝\n\n보이는 문단")
  assert.deepEqual(r.warnings?.map(w => w.code), ["HIDDEN_TEXT_FILTERED"])
})

it("실행에 직접 건 값과 글자 스타일이 문단 스타일보다 앞선다", async () => {
  const r = await read(para("z", R("숨김") + run("직접 켬 ", `<w:vanish w:val="0"/>`) + run("글자 스타일로 켬", `<w:rStyle w:val="Shown"/>`)))
  assert.equal(r.success && r.markdown.trim(), "직접 켬 글자 스타일로 켬")
})

it("숨긴 스타일을 쓰지 않는 문서는 그대로고 경고도 없다", async () => {
  const r = await read(P(R("본문")))
  assert.equal(r.success && r.markdown.trim(), "본문")
  assert.equal(r.warnings, undefined)
})
