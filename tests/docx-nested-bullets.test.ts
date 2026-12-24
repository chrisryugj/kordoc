/**
 * DOCX 글머리표 하위 수준(w:ilvl): 1수준 이하는 앞 낮은 수준 항목의 자식이라 마크다운에서 들여 쓴다.
 * 종전엔 ilvl 이 라벨 계산에만 쓰이고 버려져 모든 항목이 0칸이었다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { blocksToMarkdown, parse, type IRBlock } from "../src/index.js"
import { P as DP, R, REL, WPART, docx } from "./review63k-ooxml-fixtures.js"

const lvl = (i: number) => `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl>`
const numbering = WPART("numbering", `<w:abstractNum w:abstractNumId="1">${lvl(0)}${lvl(1)}${lvl(2)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>`)
const item = (text: string, level: number) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr></w:pPr>${R(text)}</w:p>`
const convert = async (body: string) => {
  const res = await parse(await docx(body, `<Relationship Id="rId1" Type="${REL}/numbering" Target="numbering.xml"/>`, { "word/numbering.xml": numbering }))
  assert.ok(res.success)
  return res
}
const lines = (markdown: string) => markdown.split("\n").filter(Boolean)

test("글머리표 0·1수준: 1수준은 앞 0수준 항목의 자식이라 두 칸 들여 쓴다", async () => {
  const res = await convert(item("과일", 0) + item("사과", 1) + item("배", 1) + item("채소", 0))
  assert.deepEqual(lines(res.markdown), ["- 과일", "  - 사과", "  - 배", "- 채소"])
  assert.deepEqual(res.blocks.map(b => b.text), ["과일", "채소"])
  assert.deepEqual(res.blocks[0].children?.map(c => c.text), ["사과", "배"])
})

test("세 수준·위로 돌아옴·수준 건너뜀·문단 뒤 재시작: 항목이 빠지거나 순서가 바뀌지 않는다", async () => {
  const res = await convert(
    item("A", 0) + item("B", 1) + item("C", 2) + item("D", 1) + item("E", 0) + DP(R("문단")) + item("F", 1) + item("G", 0) + item("I", 2),
  )
  assert.deepEqual(lines(res.markdown), ["- A", "  - B", "    - C", "  - D", "- E", "문단", "- F", "- G", "  - I"])
})

test("번호 항목 아래: 하위 항목은 번호 표지의 너비만큼 들여 쓴다", () => {
  // CommonMark 는 "1. " 아래 두 칸을 하위 항목이 아니라 새 목록으로 읽는다
  const list = (text: string, listType: "ordered" | "unordered", children?: IRBlock[]): IRBlock => ({ type: "list", text, listType, children })
  const bullet = (text: string): IRBlock => ({ ...list(text, "unordered"), listMarker: "-" })
  const md = blocksToMarkdown([
    list("1. 신청", "ordered", [bullet("서류"), { ...bullet("기한"), children: [bullet("연장")] }]),
    list("10. 접수", "ordered", [list("방문", "unordered"), list("1. 우편", "ordered")]),
    list("심사", "ordered", [list("서면", "unordered")]),
    list("결과", "unordered", [list("통지", "unordered")]),
  ])
  assert.deepEqual(lines(md), [
    "1. 신청", "   - 서류", "   - 기한", "     - 연장", "10. 접수", "    - 방문", "    1. 우편", "1. 심사", "   - 서면", "- 결과", "  - 통지",
  ])
})
