/** DOCX 옛 워드아트(VML v:textpath, ECMA-376 4부 §19.1.2.23): 글이 string 속성에만 있다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { P, R, REL, WPART, docx } from "./review63k-ooxml-fixtures.js"

const V = `xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"`
const TYPE = `<v:shapetype id="_x0000_t136" coordsize="21600,21600"><v:path textpathok="t"/><v:textpath on="t" fitshape="t"/></v:shapetype>`
const art = (text: string, { id = "_x0000_i1025", attrs = `on="t"` } = {}) =>
  `<w:r><w:pict ${V}>${TYPE}<v:shape id="${id}" type="#_x0000_t136"><v:fill/><v:textpath style="font-family:&quot;맑은 고딕&quot;" trim="t" fitpath="t" ${attrs} string="${text}"/></v:shape></w:pict></w:r>`

async function read(body: string, rels = "", extra: Record<string, string> = {}) {
  const r = await parse(await docx(body, rels, extra))
  assert.ok(r.success)
  return r
}

describe("DOCX 옛 워드아트의 글", () => {
  it("본문 워드아트 제목을 글상자처럼 앵커 문단 뒤 문단으로 낸다", async () => {
    assert.equal((await read(P(art("2027년 사업 계획")) + P(R("본문")))).markdown.trim(), "2027년 사업 계획\n\n본문")
    assert.equal((await read(P(R("앞 글") + art("표어")) + P(R("본문")))).markdown.trim(), "앞 글\n\n표어\n\n본문")
  })

  it("여러 줄(&#xA;)은 줄마다 문단, 특수 글자는 본문 글처럼 이스케이프한다", async () => {
    assert.equal((await read(P(art("첫 줄&#xA;둘째 줄")))).markdown.trim(), "첫 줄\n\n둘째 줄")
    assert.equal((await read(P(art("$10 &lt;sub&gt;")))).markdown, (await read(P(R("$10 &lt;sub&gt;")))).markdown)
  })

  it("표 칸 안 워드아트는 그 칸 글이 된다", async () => {
    const cell = (inner: string) => `<w:tc>${P(inner)}</w:tc>`
    const body = `<w:tbl><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid><w:tr>${cell(art("로고 글"))}${cell(R("나"))}</w:tr><w:tr>${cell(R("다"))}${cell(R("라"))}</w:tr></w:tbl>`
    assert.equal((await read(body)).blocks[0].table!.cells[0][0].text, "로고 글")
  })

  it("머리글의 워드아트는 내고 워터마크는 내지 않는다", async () => {
    const header = (inner: string) => read(
      P(R("본문")) + `<w:sectPr><w:headerReference w:type="default" r:id="rId9"/></w:sectPr>`,
      `<Relationship Id="rId9" Type="${REL}/header" Target="header1.xml"/>`, { "word/header1.xml": WPART("hdr", P(inner)) })
    assert.equal((await header(art("회사 이름"))).markdown.trim(), "회사 이름\n\n본문")
    assert.equal((await header(art("대외비", { id: "PowerPlusWaterMarkObject357476642" }))).markdown.trim(), "본문")
  })

  it("꺼진 것·빈 글·mc:Choice 가 있는 사본은 내지 않는다", async () => {
    assert.equal((await read(P(art("꺼짐", { attrs: `on="f"` }) + art(" ") + R("본문")))).markdown.trim(), "본문")
    const both = `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wps:txbx><w:txbxContent>${P(R("새 글"))}</w:txbxContent></wps:txbx></w:drawing></mc:Choice><mc:Fallback>${art("새 글").replace(/^<w:r>|<\/w:r>$/g, "")}</mc:Fallback></mc:AlternateContent></w:r>`
    assert.equal((await read(P(both))).markdown.trim(), "새 글")
  })
})
