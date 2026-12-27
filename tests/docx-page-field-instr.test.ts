/**
 * DOCX 머리글·바닥글: 쪽 번호 필드를 빼고 나면 줄표만 남는 판("- 3 -")은 통째로 뺀다. 필드 지시부가 실행 여럿으로 나뉘었거나("PA" + "GE")
 * 이름공간 접두사가 w 가 아니면 쪽 번호 필드를 알아보지 못해 "- -" 가 문서 끝에 남았다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { makeDocx, p } from "./review46-ooxml.js"

const REL = `<Relationship Id="rF" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>`
const text = (t: string) => `<w:r><w:t xml:space="preserve">${t}</w:t></w:r>`
const mark = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`
const field = (...instr: string[]) => mark("begin") + instr.map(i => `<w:r><w:instrText xml:space="preserve">${i}</w:instrText></w:r>`).join("") + mark("separate") + text("3") + mark("end")

async function footer(inner: string, prefix = "w"): Promise<string> {
  const xml = `<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p>${inner}</w:p></w:ftr>`
  const doc = await makeDocx(`${p("본문")}<w:sectPr><w:footerReference w:type="default" r:id="rF"/></w:sectPr>`, {
    relationships: REL,
    files: { "word/footer1.xml": prefix === "w" ? xml : xml.replace(/\bw:/g, `${prefix}:`).replace("xmlns:w=", `xmlns:${prefix}=`) },
  })
  const r = await parse(Uint8Array.from(doc).buffer)
  if (!r.success) assert.fail(r.error)
  return r.markdown.trim()
}

test("나뉜 지시부의 쪽 번호만 든 바닥글은 뺀다", async () => {
  assert.equal(await footer(text("- ") + field(" PA", "GE ", " \\* MERGEFORMAT ") + text(" -")), "본문")
  assert.equal(await footer(text("- ") + field(" ", "PAGE") + text(" / ") + field(" NUM", "PAGES ") + text(" -")), "본문")
})

test("이름공간 접두사가 달라도 뺀다", async () => {
  const inner = text("- ") + field(" PAGE ") + text(" -")
  assert.equal(await footer(inner), "본문")
  assert.equal(await footer(inner, "ns0"), "본문")
  assert.equal(await footer(text("- ") + `<w:fldSimple w:instr=" PAGE ">${text("3")}</w:fldSimple>` + text(" -"), "ns0"), "본문")
})

test("글이 있는 바닥글과 쪽 번호 필드가 아닌 필드는 남긴다", async () => {
  assert.equal(await footer(text("기획예산과 ") + field(" PA", "GE ")), "본문\n\n기획예산과")
  assert.equal(await footer(text("- ") + field(" PAGE", "REF 절 ") + text(" -")), "본문\n\n- 3 -")
  // 서로 다른 필드의 지시부는 잇지 않는다
  assert.equal(await footer(field(" DATE PA") + text("·") + field("GE ")), "본문\n\n3·3")
})
