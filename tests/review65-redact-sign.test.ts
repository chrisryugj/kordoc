/**
 * 65차 리뷰: 서명란의 이름(역할어가 사전에 없거나, 이름이 서명 표지 앞에 있거나, 한 글자씩 띄운 것)과 "주소" 열에 시·군·구 없이 적은
 * 주소가 이름·주소 규칙을 켜도 남고 잔존 0 이던 자리. 값은 전부 합성이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { redactMarkdown, redactText } from "../src/index.js"

const text = (s: string): string => redactText(s, { rules: ["name", "address"] }).text
const md = (s: string): string => redactMarkdown(s, { rules: ["name", "address"] }).text

describe("서명란 이름", () => {
  for (const [from, to] of [
    ["홍가상 (인)", "홍●● (인)"],
    ["홍가상 (서명)", "홍●● (서명)"],
    ["홍가상(서명 또는 인)", "홍●●(서명 또는 인)"],
    ["홍가상 ㊞", "홍●● ㊞"],
    ["위임인 홍가상", "위임인 홍●●"],
    ["수임인: 홍가상", "수임인: 홍●●"],
    ["동의자 홍가상 (서명)", "동의자 홍●● (서명)"],
    ["서약자 홍가상", "서약자 홍●●"],
    ["서명: 홍가상", "서명: 홍●●"],
    ["신청인 홍 가 상 (서명 또는 인)", "신청인 홍 ● ● (서명 또는 인)"],
    ["홍 가 상 (인)", "홍 ● ● (인)"],
    ["성명: 홍  가  상", "성명: 홍  ●  ●"],
  ]) it(from, () => assert.equal(text(from), to))

  for (const keep of [
    "신청인 (서명 또는 인)", "본인 (서명)", "대표자 (인)", "광진구청장 (인)", "위와 같이 동의함 (서명)", "성 명 (인)", "신 청 인 (서명)",
    "보호자 성명 (서명)", "위임인 성명", "동의자 서명", "확인자 직급", "주식회사 한빛물산 (인)", "서명: 본인이 직접", "서명: 전자서명 가능",
    "법 정 대 리 인 (서명)", "작 성 자 (인)", "성명: 한 글 자 씩", "주 소 지 (인)", "인계자 (서명)", "심판관 (인)", "성명 오른쪽 (인)",
  ]) it(`그대로: ${keep}`, () => assert.equal(text(keep), keep))
})

describe("주소 열", () => {
  const table = (head: string, cell: string): string => `| 성명 | ${head} |\n| --- | --- |\n| 가나다 | ${cell} |`
  for (const head of ["주소", "주 소", "거주지", "소재지", "주소(도로명)", "현주소"]) it(head, () => {
    const out = md(table(head, "아차산로 400, 101동 202호"))
    assert.ok(!/아차산로|400|202호/.test(out), out)
  })
  it("동·번지", () => assert.ok(!/구월동|1138/.test(md(table("주소", "구월동 1138-5")))))
  it("주소 열이 아니면 그대로", () => {
    const t = table("비고", "별표 1로 12")
    assert.equal(md(t), t)
    const u = table("사업 내용", "아차산로 400")
    assert.equal(md(u), u)
  })
  it("주소 열이어도 번지가 없으면 그대로", () => {
    const t = table("주소", "서울 광진구 일대")
    assert.equal(md(t), t)
  })
})
