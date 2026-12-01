/**
 * 민원서식 필드 인식 (#263) — 원문자 번호 붙은 항목명, 행 머리 옆 하위 라벨, 인쇄된 "[ ]" 선택지와 "(남ㆍ여)" 표지.
 * 서식 모양을 합성 IR 로 고정한다 (실제 원본 격자는 아님).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { extractFormSchema, inferFieldType, isLabelCell } from "../src/form/recognize.js"
import type { IRBlock, IRCell } from "../src/types.js"

const cell = (text: string, rowSpan = 1, colSpan = 1): IRCell => ({ text, rowSpan, colSpan })
const table = (cells: IRCell[][]): IRBlock[] => [{ type: "table", table: { rows: cells.length, cols: cells[0].length, hasHeader: false, cells } }]

test("원문자 번호와 자간 공백이 든 항목명도 라벨", () => {
  for (const t of ["③ 국 적", "① 성 명", "①성명", "㉠ 주소"]) assert.ok(isLabelCell(t), t)
  assert.ok(!isLabelCell("① 아래와 같이 처리합니다"))
})

test("행 머리 옆 번호 붙은 항목명은 값이 아니고, 인쇄된 (남ㆍ여) 는 빈 값", () => {
  const { fields } = extractFormSchema(table([
    [cell("신청인", 2), cell("① 성 명"), cell("(남ㆍ여)")],
    [cell(""), cell("③ 국 적"), cell("")],
  ]))
  assert.deepEqual(fields.map(f => [f.label, f.value, f.empty]), [["① 성 명", "(남ㆍ여)", true], ["③ 국 적", "", true]])
})

test("행 머리 옆 키워드 라벨 다음에 또 라벨이 오면 하위 라벨. 다시 채운 이름은 값", () => {
  const head = extractFormSchema(table([
    [cell("신청인 (개인)", 2), cell("성명 (서명 또는 인)"), cell("주민등록번호")],
    [cell(""), cell(""), cell("")],
  ])).fields
  assert.ok(!head.some(f => f.label.startsWith("신청인")), JSON.stringify(head))
  const filled = extractFormSchema(table([
    [cell("성명", 2), cell("김철수"), cell("연락처")],
    [cell(""), cell("주소"), cell("서울")],
  ])).fields
  assert.equal(filled.find(f => f.label === "성명")?.value, "김철수")
})

test("인쇄된 [ ] 선택지도 네모 칸처럼 선택형", () => {
  assert.equal(inferFieldType("열람", "[ ]등본 사항 [ ]초본 사항"), "checkbox")
  assert.equal(inferFieldType("열람", "[V]등본 사항 [ ]초본 사항"), "checkbox")
  assert.equal(inferFieldType("[ ] 3. 가족관계증명서", ""), "checkbox")
  assert.equal(inferFieldType("근거", "제3조[1]"), "text")
})
