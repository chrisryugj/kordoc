/** Word 2016 부터 이모지는 mc:Choice(w16se:symEx)와 mc:Fallback(w:t)으로 적힌다([MS-DOCX] 2.6.4.1). 실행 안 mc:AlternateContent 를 읽지 않아 글자가 빠졌다 */
import { it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { docx, P, R, REL, WPART } from "./review63k-ooxml-fixtures.js"

const MC = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w16se="http://schemas.microsoft.com/office/word/2015/wordml/symex"'
const emoji = (hex: string) => `<w:r><w:rPr><mc:AlternateContent ${MC}><mc:Choice Requires="w16se"/><mc:Fallback><w:rFonts w:ascii="Segoe UI Emoji"/></mc:Fallback></mc:AlternateContent></w:rPr>`
  + `<mc:AlternateContent ${MC}><mc:Choice Requires="w16se"><w16se:symEx w16se:font="Segoe UI Emoji" w16se:char="${hex}"/></mc:Choice><mc:Fallback><w:t>${String.fromCodePoint(parseInt(hex, 16))}</w:t></mc:Fallback></mc:AlternateContent></w:r>`

it("DOCX 이모지는 제자리에 한 번 나온다", async () => {
  const r = await parse(await docx(P(R("회의 ") + emoji("1F60A") + R(" 끝")) + P(emoji("2705") + R("완료"))))
  assert.equal(r.success && r.markdown.trim(), "회의 😊 끝\n\n✅완료")
})

it("이모지가 든 문단에 단 메모는 그 문단을 가리키고 이모지까지 세어 자리를 적는다", async () => {
  const parts = { "word/comments.xml": WPART("comments", `<w:comment w:id="0">${P(R("확인"))}</w:comment>`) }
  const body = P(R("앞 문단")) + P(R("회의 ") + emoji("1F60A") + `<w:commentRangeStart w:id="0"/>` + R("끝 ") + emoji("2705") + `<w:commentRangeEnd w:id="0"/>`)
  const r = await parse(await docx(body, `<Relationship Id="c" Type="${REL}/comments" Target="comments.xml"/>`, parts))
  assert.ok(r.success)
  assert.deepEqual(r.memos, [{ text: "확인", anchor: "끝 ✅", paragraph: "회의 😊끝 ✅", offset: 5, blockIndex: 1 }])
})
