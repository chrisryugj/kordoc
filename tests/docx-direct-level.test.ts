/** 문단 numPr 에 수준(w:ilvl)만 적고 목록(w:numId)은 스타일에 있는 문단은 스타일 목록의 그 수준이다. 스타일 수준으로 세어 "가." 가 "2." 로 나왔다 */
import { it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { docx, P, R, REL, WPART } from "./review63k-ooxml-fixtures.js"

const lvl = (i: number, fmt: string, text: string) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/></w:lvl>`
const parts = {
  "word/numbering.xml": WPART("numbering", `<w:abstractNum w:abstractNumId="0">${lvl(0, "decimal", "%1.")}${lvl(1, "ganada", "%2.")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>`),
  "word/styles.xml": WPART("styles", `<w:style w:type="paragraph" w:styleId="L"><w:name w:val="L"/><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr></w:style>`),
}
const rels = ["numbering", "styles"].map(t => `<Relationship Id="${t}" Type="${REL}/${t}" Target="${t}.xml"/>`).join("")
const para = (t: string, level?: number) => P(`<w:pPr><w:pStyle w:val="L"/>${level === undefined ? "" : `<w:numPr><w:ilvl w:val="${level}"/></w:numPr>`}</w:pPr>${R(t)}`)

it("DOCX 문단에 직접 적은 수준이 스타일 수준보다 앞선다", async () => {
  const r = await parse(await docx(para("하나") + para("아래", 1) + para("아래 둘", 1) + para("둘", 0) + para("셋"), rels, parts))
  assert.deepEqual(r.success && r.blocks.map(b => b.text), ["1. 하나", "가. 아래", "나. 아래 둘", "2. 둘", "3. 셋"])
})
