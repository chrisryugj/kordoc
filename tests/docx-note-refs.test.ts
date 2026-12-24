/** 각주·미주 참조가 링크·단순 필드 안에 있거나 한 실행에 여럿이면 뒤 참조의 글이 경고 없이 빠졌다 */
import { it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { docx, P, R, REL, WPART } from "./review63k-ooxml-fixtures.js"

const rel = (type: string) => `<Relationship Id="${type}" Type="${REL}/${type}" Target="${type}.xml"/>`
const FN = (id: number) => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`
const notes = {
  "word/footnotes.xml": WPART("footnotes", [1, 2, 3].map(n => `<w:footnote w:id="${n}">${P(R(`각주${n}`))}</w:footnote>`).join("")),
  "word/endnotes.xml": WPART("endnotes", `<w:endnote w:id="1">${P(R("미주1"))}</w:endnote>`),
}
async function footnotes(body: string): Promise<(string | undefined)[]> {
  const r = await parse(await docx(body, rel("footnotes") + rel("endnotes"), notes))
  assert.equal(r.success, true)
  return r.success ? r.blocks.map(b => b.footnoteText) : []
}

it("DOCX 링크·단순 필드 안 각주 참조", async () => {
  assert.deepEqual(await footnotes(P(`<w:hyperlink w:anchor="x">${R("링크")}${FN(1)}</w:hyperlink>${R(" 뒤")}`)
    + P(`<w:fldSimple w:instr=" REF b ">${R("참조")}${FN(2)}</w:fldSimple>`)), ["각주1", "각주2"])
})

it("DOCX 한 실행에 든 여러 참조는 차례대로 모두 낸다", async () => {
  assert.deepEqual(await footnotes(P(`<w:r><w:t>본문</w:t><w:footnoteReference w:id="1"/><w:endnoteReference w:id="1"/><w:footnoteReference w:id="3"/></w:r>`)), ["각주1 미주1 각주3"])
})
