/** 65차 리뷰: DOCX 번호 정의 세 가지(목록 스타일·법률식 번호·목록 하나의 모양 바꾸기)를 읽지 않아 번호가 빠지거나 달랐다. 기대값은 같은 문서의 LibreOffice 텍스트 변환 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { P, R, REL, WPART, docx } from "./review63k-ooxml-fixtures.js"

const lvl = (i: number, fmt: string, text: string, extra = "") => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/>${extra}<w:lvlText w:val="${text}"/></w:lvl>`
const abs = (id: number, inner: string) => `<w:abstractNum w:abstractNumId="${id}">${inner}</w:abstractNum>`
const num = (id: number, ref: number, over = "") => `<w:num w:numId="${id}"><w:abstractNumId w:val="${ref}"/>${over}</w:num>`
const over = (inner: string) => `<w:lvlOverride w:ilvl="0">${inner}</w:lvlOverride>`
const item = (t: string, id: number, l: number) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${l}"/><w:numId w:val="${id}"/></w:numPr></w:pPr>${R(t)}</w:p>`
async function lines(body: string, numbering = ""): Promise<string[]> {
  const r = await parse(await docx(body, `<Relationship Id="rId1" Type="${REL}/numbering" Target="numbering.xml"/>`, { "word/numbering.xml": WPART("numbering", numbering) }))
  assert.ok(r.success)
  return r.markdown.split("\n").filter(Boolean)
}
const GONGMUN = lvl(0, "decimal", "%1.") + lvl(1, "ganada", "%2.")

test("목록 스타일(w:numStyleLink)로 만든 번호: 스타일 정의의 수준을 쓰고 같은 스타일끼리 번호를 잇는다", async () => {
  const numbering = abs(4, `<w:styleLink w:val="공문번호"/>${GONGMUN}`) + abs(5, `<w:numStyleLink w:val="공문번호"/>`) + abs(6, `<w:numStyleLink w:val="없는 스타일"/>`)
    + num(4, 4) + num(5, 5) + num(6, 6)
  assert.deepEqual(await lines(item("추진 배경", 5, 0) + item("법적 근거", 5, 1) + item("추진 계획", 5, 0) + item("예산", 4, 0) + item("정의 없음", 6, 0), numbering),
    ["1. 추진 배경", "- 가. 법적 근거", "2. 추진 계획", "3. 예산", "정의 없음"])
})

test("법률식 번호(w:isLgl)를 켠 수준은 상위 번호까지 아라비아 숫자", async () => {
  const numbering = abs(1, lvl(0, "upperRoman", "%1.") + lvl(1, "lowerLetter", "%1.%2", "<w:isLgl/>") + lvl(2, "decimal", "%1.%3", `<w:isLgl w:val="0"/>`)) + num(1, 1)
  assert.deepEqual(await lines(item("총칙", 1, 0) + item("목적", 1, 1) + item("정의", 1, 1) + item("끈 수준", 1, 2), numbering),
    ["- I. 총칙", "- 1.1 목적", "- 1.2 정의", "- I.1 끈 수준"])
})

test("목록 하나만 모양을 바꾼 번호(w:lvlOverride 안 w:lvl), 시작 번호가 같이 있으면 그 번호부터", async () => {
  const numbering = abs(1, GONGMUN) + num(1, 1) + num(2, 1, over(lvl(0, "ganada", "(%1)"))) + num(3, 1, over(`<w:startOverride w:val="3"/>${lvl(0, "ganada", "(%1)")}`))
  assert.deepEqual(await lines(item("첫째", 1, 0) + item("둘째", 2, 0) + item("안", 2, 1) + item("셋째", 3, 0), numbering),
    ["1. 첫째", "- (나) 둘째", "- 가. 안", "- (다) 셋째"])
})
