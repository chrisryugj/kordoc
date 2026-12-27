/**
 * XLSX 관계 파트(_rels/*.rels)와 시트 <hyperlinks> 의 XML 표기: 홑따옴표 속성·이름공간 접두사·문자 참조는 같은 뜻이다(XML 1.0 §3.1·§4.1).
 * 큰따옴표와 접두사 없는 꼴만 찾던 정규식 때문에 칸 메모·칸 링크·차트·그림·도형 글이 경고 없이 빠졌다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { inlineCell, makeXlsx } from "./review46-ooxml.js"

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships"
const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
const A = "http://schemas.openxmlformats.org/drawingml/2006/main"
const URL = "https://example.com/a?x=1&amp;y=2"
const RELS = `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${REL}/hyperlink" Target="${URL}" TargetMode="External"/>`
  + `<Relationship Id="rId2" Type="${REL}/comments" Target="../comments1.xml"/><Relationship Id="rId3" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/></Relationships>`
const LINKS = `<hyperlinks><hyperlink ref="A1" r:id="rId1" location="sec"/></hyperlinks>`
const singleQuotes = (xml: string) => xml.replace(/"/g, "'")

async function read(rels: string, tail = LINKS) {
  const buf = await makeXlsx([{ name: "S", rows: `<row r="1">${inlineCell("A1", "누리집")}${inlineCell("B1", "값")}</row>`, tail }], {
    files: {
      "xl/worksheets/_rels/sheet1.xml.rels": rels,
      "xl/comments1.xml": `<comments xmlns="${MAIN}"><authors><author>김주무관</author></authors><commentList><comment ref="B1" authorId="0"><text><t>확인 바람</t></text></comment></commentList></comments>`,
      "xl/drawings/drawing1.xml": `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="${A}"><xdr:twoCellAnchor><xdr:sp><xdr:txBody><a:p><a:r><a:t>도형 글</a:t></a:r></a:p></xdr:txBody></xdr:sp></xdr:twoCellAnchor></xdr:wsDr>`,
    },
  })
  const r = await parse(Uint8Array.from(buf).buffer)
  if (!r.success) assert.fail(r.error)
  return { markdown: r.markdown, memos: (r.memos ?? []).map(m => m.text) }
}

describe("XLSX 관계·링크의 XML 표기", () => {
  it("홑따옴표 속성", async () => {
    const got = await read(singleQuotes(RELS), singleQuotes(LINKS))
    assert.deepEqual(got, await read(RELS))
    assert.ok(got.markdown.includes("[누리집](https://example.com/a?x=1&y=2#sec)"), got.markdown)
    assert.ok(got.markdown.includes("도형 글"))
    assert.deepEqual(got.memos, ["확인 바람"])
  })

  it("이름공간 접두사와 = 둘레 공백, 줄바꿈", async () => {
    const prefixed = RELS.replace(/<(\/?)Rel/g, "<$1p:Rel").replace("xmlns=", "xmlns:p=").replace(/ (Id|Type|Target)="/g, '\n $1 = "')
    assert.deepEqual(await read(prefixed), await read(RELS))
  })

  it("주소의 문자 참조는 한 번만 푼다", async () => {
    const got = await read(RELS.replace(URL, "https://example.com/&#xAC00;?q=&amp;amp;"))
    assert.ok(got.markdown.includes("(https://example.com/가?q=&amp;#sec)"), got.markdown)
  })

  it("속성 값 안의 > 와 주석 처리한 링크", async () => {
    const got = await read(RELS, `<hyperlinks><!-- <hyperlink ref="B1" r:id="rId1"/> --><hyperlink tooltip="가 > 나" ref="A1" r:id="rId1"/></hyperlinks>`)
    assert.ok(got.markdown.includes("[누리집](https://example.com/a?x=1&y=2)"), got.markdown)
    assert.equal(got.markdown.split("](").length - 1, 1)
  })

  it("닫는 태그가 없는 <hyperlinks> 의 링크도 읽고, 빈 <hyperlinks /> 뒤의 시트는 그대로다", async () => {
    const link = `<hyperlink ref="A1" r:id="rId1" location="sec"/>`
    assert.deepEqual(await read(RELS, `<hyperlinks>${link}`), await read(RELS))
    assert.ok((await read(RELS, `<hyperlinks />`)).markdown.includes("| 누리집 |"))
  })

  it("압축 해제 상한을 넘는 관계 파트는 경고로 알린다", async () => {
    const buf = Buffer.from(await makeXlsx([{ name: "S", rows: `<row r="1">${inlineCell("A1", "누리집")}</row>`, tail: LINKS }], { files: { "xl/worksheets/_rels/sheet1.xml.rels": RELS } }))
    // 중앙 디렉터리에 적힌 푼 크기를 실제보다 작게 속인다
    const name = Buffer.from("xl/worksheets/_rels/sheet1.xml.rels")
    for (let at = 0; (at = buf.indexOf("PK\x01\x02", at, "latin1")) >= 0; at += 4) if (buf.subarray(at + 46, at + 46 + name.length).equals(name)) buf.writeUInt32LE(40, at + 24)
    const r = await parse(Uint8Array.from(buf).buffer)
    assert.ok(r.success && r.warnings?.some(w => /압축 해제 크기 초과/.test(w.message)), JSON.stringify(r).slice(0, 300))
  })

  it("XML 이 아닌 관계 파트여도 시트 글은 낸다", async () => {
    for (const bad of ["", "관계 아님", RELS.slice(0, 80)]) assert.match((await read(bad)).markdown, /누리집/)
  })
})
