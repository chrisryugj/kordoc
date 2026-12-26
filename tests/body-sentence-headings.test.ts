/** 굵거나 조금 큰 글자로 쓴 본문 문장이 제목으로 나오던 것 (PDF·HWP·HWPX). 번호로 시작한 절 제목, 훨씬 큰 표어, 안내를 단 제목은 남긴다 */
import { it } from "node:test"
import assert from "node:assert/strict"
import { demoteNonHeadingRoles } from "../src/pdf/heading-demote.js"
import { detectHwpxHeadings } from "../src/hwpx/styles.js"
import { detectHwp5Headings } from "../src/hwp5/headings.js"
import type { IRBlock } from "../src/types.js"

const BODY = "본문은 열 포인트로 길게 이어서 쓴다 ".repeat(20)
/** [글, 크기, 제목으로 남나] */
const LINES: Array<[string, number, boolean]> = [
  ["본인은 원서를 제출하며 다음 사항을 서약합니다.", 13, false],
  ["□ 회원 모집을 안내하는 현수막을 걸 수 있음.", 12, false],
  ["<u>위와 같이 차량의 배차를 요청합니다.</u>", 12, false],
  ["글은 누적되고 연결된다.", 15, true],
  ["3.4.1 컴파일은 다음과 같이 한다.", 12, true],
  ["1. 문장은 짧게 끊어서 쓴다.", 12, true],
  ["제3조 (하도급) 구성원은 분담 부분을 하도급할 수 없다.", 12, true],
  ["성과목표 Ⅰ-2 스마트농업을 확산한다.", 12, true],
  ["■ 학력사항 ※ 최종학력까지 적어 주시기 바랍니다.", 12, true],
  ["2026년 사업 개요", 12, true],
  ["신청 방법은 무엇인가요?", 12, true],
]
const expected = LINES.filter(l => l[2]).map(l => l[0])
const headings = (blocks: IRBlock[]): string[] => blocks.filter(b => b.type === "heading").map(b => b.text!)
const paragraph = (text: string, fontSize: number): IRBlock => ({ type: "paragraph", text, pageNumber: 1, style: { fontSize } })

it("HWP·HWPX: 글자 크기만 보고 문장을 제목으로 올리지 않는다", () => {
  const make = () => [paragraph(BODY, 10), ...LINES.map(([text, size]) => paragraph(text, size))]
  const hwpx = make(), hwp = make()
  detectHwpxHeadings(hwpx, {} as never)
  detectHwp5Headings(hwp, { styles: [], charShapes: [] } as never)
  assert.deepEqual(headings(hwpx), expected)
  assert.deepEqual(headings(hwp), expected)
})

it("PDF: 다른 서체로 쓴 짧은 문장도 본문으로 되돌린다", () => {
  const at = (text: string, fontSize: number, y: number, type: IRBlock["type"], fontName: string): IRBlock =>
    ({ type, text, pageNumber: 1, bbox: { page: 1, x: 60, y, width: 400, height: fontSize }, style: { fontSize, fontName }, ...(type === "heading" ? { level: 3 } : {}) })
  const blocks = [at(BODY, 10, 740, "paragraph", "Body"), ...LINES.flatMap(([text, size], i) => [at(text, size, 700 - i * 50, "heading", "Bold"), at(BODY, 10, 675 - i * 50, "paragraph", "Body")])]
  demoteNonHeadingRoles(blocks, new Map([[1, 842]]))
  assert.deepEqual(headings(blocks), expected)
})
