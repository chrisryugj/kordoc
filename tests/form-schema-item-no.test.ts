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

test("원문자 번호 머리 칸만 나란한 행은 열 머리: 옆 머리 칸을 값으로 짝짓지 않는다", () => {
  const { fields } = extractFormSchema(table([
    [cell("① 업무명"), cell("② 성과목표"), cell("③ 추진일정"), cell("④ 업무비중(%)")],
    [cell("소식지 발행"), cell("연 12회"), cell("매월"), cell("40")],
  ]))
  const pairs = fields.map(f => `${f.label}=${f.value}`)
  for (const p of ["① 업무명=소식지 발행", "② 성과목표=연 12회", "③ 추진일정=매월", "④ 업무비중(%)=40"]) assert.ok(pairs.includes(p), pairs.join(","))
  assert.ok(!pairs.some(p => /^[①-④].*=[②-④]/.test(p)), pairs.join(","))
  // 칸 안에 적는 번호 항목명을 위아래로 쌓은 서식은 머리 행이 아니다
  const stacked = extractFormSchema(table([
    [cell("③ 사업자등록번호"), cell("④ 사업장 소재지")],
    [cell("⑤ 전화번호"), cell("⑥ 가맹점번호")],
  ])).fields.map(f => `${f.label}=${f.value}`)
  assert.ok(!stacked.includes("③ 사업자등록번호=⑤ 전화번호"), stacked.join(","))
})

test("제목으로 나온 입력란 줄(문단 스타일 제목)도 필드. 번호 붙은 제목은 아님", () => {
  const h = (text: string): IRBlock => ({ type: "heading", level: 3, text })
  const { fields } = extractFormSchema([
    h(" 발주기관: 서울특별시 광진구청"), h(" 사 업 명: 2026년 광진구 소식지 발행"), h(" 일 시: 2025. 12. 19.(금) 14:00"),
    h("□ 게재목록 : 10건"), h("작성일자:"), h("1. 목적: 사업 추진"), h("Ⅲ. 정책 현황:"),
  ])
  assert.deepEqual(fields.map(f => `${f.label.trim()}=${f.value}`),
    ["발주기관=서울특별시 광진구청", "사 업 명=2026년 광진구 소식지 발행", "일 시=2025. 12. 19.(금) 14:00", "게재목록=10건", "작성일자="])
})

test("번호 머리가 과반이고 묶음 머리가 섞인 행·두 줄 머리도 열 머리", () => {
  const one = extractFormSchema(table([
    [cell("① 단위목표"), cell("② 성과측정 기준"), cell("③ 추진일정"), cell("④ 업무비중(%)"), cell("목표 달성도 평가")],
    [cell("소식지 발행"), cell("연 12회"), cell("매월"), cell("40"), cell("")],
  ])).fields.map(f => `${f.label}=${f.value}`)
  for (const p of ["① 단위목표=소식지 발행", "③ 추진일정=매월", "④ 업무비중(%)=40"]) assert.ok(one.includes(p), one.join(","))
  const E = () => cell("")
  const two = extractFormSchema(table([
    [cell("①단위목표", 2), cell("②성과측정\n기 준", 2), cell("③\n추진일정", 2), cell("④\n업무비중\n(%)", 2), cell("목 표 달 성 도 평 가", 1, 4), E(), E(), E()],
    [E(), E(), E(), E(), cell("⑤본인평가(%)"), cell("⑥ 직근 업무감독자 평가(%)"), cell("⑦ 차상위 평가(%)"), cell("⑧ 최종 평가(%)")],
    [cell("소식지 발행"), cell("연 12회"), cell("매월"), cell("40"), cell("90"), cell("85"), E(), E()],
  ])).fields.map(f => `${f.label}=${f.value}`)
  for (const p of ["③\n추진일정=매월", "④\n업무비중\n(%)=40", "⑤본인평가(%)=90"]) assert.ok(two.includes(p), two.join(","))
  assert.ok(!two.some(p => /^[①-⑧][^=]*=[①-⑧]/.test(p)), two.join(","))
})

test("기호 글꼴 글머리(사용자 정의 영역 글자)로 시작하는 제목 입력란 줄", () => {
  const { fields } = extractFormSchema([{ type: "heading", level: 3, text: " 사 업 명: 2026년 광진구 소식지 발행" }])
  assert.deepEqual(fields.map(f => `${f.label}=${f.value}`), ["사 업 명=2026년 광진구 소식지 발행"])
})

test("대괄호로 싼 제목 입력란 줄도 필드, 닫는 괄호는 값에서 뺀다", () => {
  const h = (text: string): IRBlock => ({ type: "heading", level: 3, text })
  const { fields } = extractFormSchema([h("[부서명: 스마트정보과]"), { type: "paragraph", text: "[담당 부서: 정보과] 붙임 참조" }, h("□ 담당자: 홍길동"), h("[별표 1]")])
  assert.deepEqual(fields.map(f => `${f.label}=${f.value}`), ["부서명=스마트정보과", "부서=정보과", "담당자=홍길동"])
})

test("번호 항목명 옆 칸이 또 번호 항목명(그림 설명 줄)이거나 그림만 든 칸이면 값이 아니다", () => {
  const caps = extractFormSchema(table([
    [cell("지도 화면"), cell("결론 카드")],
    [cell("① 다발 구역 지도"), cell("② 결론 카드")],
    [cell("질의 화면"), cell("그래프 화면")],
    [cell("③ AI 질의응답(근거 수치·한계 병기)"), cell("④ 근거 그래프(134개 항목·259개 연결)")],
  ])).fields.map(f => `${f.label}=${f.value}`)
  assert.ok(!caps.some(p => /^[①-④][^=]*=[①-④]/.test(p)), caps.join(","))
  const pics = extractFormSchema(table([
    [cell("① 순찰 기록 혼입"), cell("② 처리 결과"), cell("③ 비고")],
    [cell("![image](image_006.jpg)"), cell("완료"), cell("")],
    [cell("광 진 구"), cell("![image](logo.png)"), cell("")],
  ])).fields.map(f => `${f.label}=${f.value}`)
  assert.ok(!pics.some(p => p.includes("![image]")), pics.join(","))
  assert.ok(pics.includes("② 처리 결과=완료"), pics.join(","))
  // 번호가 여럿인 칸은 고르는 선택지라 값이다
  const opts = extractFormSchema(table([[cell("병역"), cell("①필 ②미필 ③면제"), cell("혼인"), cell("①기혼 ②미혼 ③기타")]])).fields.map(f => `${f.label}=${f.value}`)
  assert.ok(opts.includes("병역=①필 ②미필 ③면제") && opts.includes("혼인=①기혼 ②미혼 ③기타"), opts.join(","))
  // 괄호 안 번호(계산식)는 선택지가 아니다
  const sums = extractFormSchema(table([[cell("⑥ 진료비 총액 (①+②)"), cell("⑦ 공단부담 총액 (②+⑤)")], [cell("10,000"), cell("7,000")]])).fields.map(f => `${f.label}=${f.value}`)
  assert.ok(!sums.some(p => p.startsWith("⑥") && p.includes("=⑦")), sums.join(","))
})
