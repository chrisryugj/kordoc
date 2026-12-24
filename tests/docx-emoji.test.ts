/** Word 2016 부터 이모지는 mc:Choice(w16se:symEx)와 mc:Fallback(w:t)으로 적힌다([MS-DOCX] 2.6.4.1). 실행 안 mc:AlternateContent 를 읽지 않아 글자가 빠졌다 */
import { it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { docx, P, R } from "./review63k-ooxml-fixtures.js"

const MC = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w16se="http://schemas.microsoft.com/office/word/2015/wordml/symex"'
const emoji = (hex: string) => `<w:r><w:rPr><mc:AlternateContent ${MC}><mc:Choice Requires="w16se"/><mc:Fallback><w:rFonts w:ascii="Segoe UI Emoji"/></mc:Fallback></mc:AlternateContent></w:rPr>`
  + `<mc:AlternateContent ${MC}><mc:Choice Requires="w16se"><w16se:symEx w16se:font="Segoe UI Emoji" w16se:char="${hex}"/></mc:Choice><mc:Fallback><w:t>${String.fromCodePoint(parseInt(hex, 16))}</w:t></mc:Fallback></mc:AlternateContent></w:r>`

it("DOCX 이모지는 제자리에 한 번 나온다", async () => {
  const r = await parse(await docx(P(R("회의 ") + emoji("1F60A") + R(" 끝")) + P(emoji("2705") + R("완료"))))
  assert.equal(r.success && r.markdown.trim(), "회의 😊 끝\n\n✅완료")
})
