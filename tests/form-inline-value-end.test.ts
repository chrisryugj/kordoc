import { test } from "node:test"
import assert from "node:assert/strict"
import { fillFormFields } from "../src/form/filler.js"
import { keepReason } from "../src/form/keep.js"
import { extractFormSchema } from "../src/form/recognize.js"
import { fillForm, markdownToHwpx, parse } from "../src/index.js"
import type { IRBlock } from "../src/types.js"

const line = (text: string): IRBlock[] => [{ type: "paragraph", text }]
const fill = (text: string, values: Record<string, string | string[]>) => fillFormFields(line(text), values).blocks[0].text

test("한 줄에 서명란이 둘이면 앞 값을 적어도 앞사람의 날인 표시와 뒤 이름표 앞 글이 남는다", () => {
  assert.equal(fill("위 원  성명 :      (서명)     위 원  성명 :      (서명)", { 성명: ["홍길동", "김민수"] }),
    "위 원  성명 :      홍길동 (서명)     위 원  성명 :      김민수 (서명)")
  assert.equal(fill("작성자 :    (인)  위 원 확인자 :    (인)", { 작성자: "홍길동" }), "작성자 :    홍길동 (인)  위 원 확인자 :    (인)")
})

test("이미 적힌 이름을 바꿔도 가운데 날인 표시가 남는다", () => {
  assert.equal(fill("성명 : 홍길동 (서명)     위 원  성명 : 김민수 (서명)", { 성명: ["이영희", "박철수"] }), "성명 : 이영희 (서명)     위 원  성명 : 박철수 (서명)")
})

test("글에 바로 이어진 (인)은 날인 표시가 아니라 값이다", () => {
  assert.equal(fill("대상: 보호자(인) 외 1명 비고: 없음", { 대상: "본인" }), "대상: 본인 비고: 없음")
})

test("앞 이름표보다 먼저 열린 괄호의 닫는 짝은 값이 아니다", () => {
  assert.equal(fill("(단위 : 개, 기준 : 2015. 3. 31.)", { 기준: "2026. 1. 1." }), "(단위 : 개, 기준 : 2026. 1. 1.)")
  assert.equal(fill("(   년  월  일 취득, 발급기관: )", { 발급기관: "나래시" }), "(   년  월  일 취득, 발급기관: 나래시)")
  assert.equal(fill("(접수번호: 1234, 신고번호: 5678)에 대한 결과", { 신고번호: "9999" }), "(접수번호: 1234, 신고번호: 9999)에 대한 결과")
})

test("값 안에서 열고 닫은 괄호와 여는 짝이 없는 번호 괄호는 값의 끝이 아니다", () => {
  assert.equal(fill("(출처: 나래연구원 (2016) 보고서)", { 출처: "새 자료" }), "(출처: 새 자료)")
  assert.equal(fill("1) 구분: 가) 신규 나) 변경", { 구분: "신규" }), "1) 구분: 신규")
})

test("서명란이 둘인 줄의 빈 값은 비어 있다고 읽는다", () => {
  const f = extractFormSchema(line("작성자 :      (서명)     확인자 :      (서명)")).fields
  assert.deepEqual(f.map(x => [x.label, x.value, x.empty]), [["작성자", "", true], ["확인자", "", true]])
})

const CELLS = "| 구분 | 내용 |\n| --- | --- |\n| 위임인 | 성 명 : (인)<br>주 소 :<br>주민등록번호 : |\n| 보관처 | 보관책임자<br>(서명 또는 인) |"
/** 두 채우기 경로의 결과 글 */
async function both(values: Record<string, string>, md = CELLS) {
  const buf = Buffer.from(await markdownToHwpx(md))
  return Promise.all((["hwpx-preserve", "markdown"] as const).map(async k => {
    const r = await fillForm(buf, values, k)
    const parsed = k === "markdown" ? undefined : await parse(Buffer.from(r.output as ArrayBuffer))
    return { text: parsed?.success ? parsed.markdown : r.output as string, unmatched: r.fill.unmatched, warnings: r.fill.warnings ?? [] }
  }))
}

test("빈 이름표와 서명란이 든 여러 줄 칸은 옆 이름표의 값으로 덮지 않고 알린다", async () => {
  for (const r of await both({ 위임인: "홍길동", 보관처: "창고" })) {
    assert.match(r.text, /성 명 : \(인\)<br>주 소 :<br>주민등록번호 :/)
    assert.match(r.text, /보관책임자<br>\(서명 또는 인\)/)
    assert.deepEqual(r.unmatched, ["위임인", "보관처"])
    assert.equal(r.warnings.filter(w => /이름표나 서명란이 따로 있는 칸/.test(w)).length, 2)
  }
})

test("칸 안 이름표 줄은 날인 표시가 뒤에 있어도 제 이름으로 채운다", async () => {
  for (const r of await both({ 성명: "홍길동", 주소: "나래시" })) {
    assert.match(r.text, /성 명 : 홍길동 \(인\)<br>주 소 : 나래시<br>주민등록번호 :/)
    assert.deepEqual(r.unmatched, [])
  }
})

test("쌍점으로 끝나는 소제목 아래 글이 적힌 칸은 종전대로 값으로 바꾼다", async () => {
  for (const r of await both({ 담당자: "새 안내" }, "| 성명 | 홍길동 |\n| --- | --- |\n| 담당자 | 주의 :<br>설명이 적힌 칸입니다 |")) assert.match(r.text, /\| 담당자 \| 새 안내 \|/)
})

test("날인 표시가 뒤에 있는 칸 안 이름표도 빈 항목으로 알린다", async () => {
  const p = await parse(Buffer.from(await markdownToHwpx(CELLS)))
  assert.ok(p.success)
  assert.deepEqual(extractFormSchema(p.blocks).fields.filter(f => f.empty).map(f => f.label).slice(0, 3), ["성 명", "주 소", "주민등록번호"])
})

test("고르기 표지·밑줄 빈칸·단위 머리가 든 칸은 앞뒤에 글이 있어도 덮지 않는다", () => {
  for (const t of ["성별\n[ ] 남 [ ] 여", "([ ]해당함, [ ]해당 없음)", "□ 공개 ☑ 부분공개\n(근거:   )", "남[ ] 여 [ ]"]) assert.equal(keepReason(t.split("\n"), false), "choice", t)
  assert.equal(keepReason(["총 _____ 천원", "◦ 폐지:   개소 소요예산    천원"], false), "form")
  assert.equal(keepReason(["교육시간", "(단위: 시간)"], false), "head")
})

test("글머리 네모·숫자 네모칸·가린 이름이 든 칸은 종전대로 값으로 바꾼다", () => {
  for (const t of ["□ 접수기간 : 1월\n(평일만 받음)\n□ 제출방법 : 온라인", "□□□□□-□□□□□", "국무위원 ○○○", "3,000 (단위 변경 전)"]) assert.equal(keepReason(t.split("\n"), false), undefined, t)
})
