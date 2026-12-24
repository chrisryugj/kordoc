/**
 * 97차 앱 리뷰: 공문 표기 검사의 헛지적과 고칠 값. 금액 뒤 덧말 다음 괄호의 한글 금액(MONEY_NO_HANGUL), 하이픈 날짜 뒤에 이미 있는
 * 마침표와 연도를 줄인 범위 끝(DATE_HYPHEN 의 고칠 값).
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { lintGongmunText } from "../src/index.js"

const of = (text: string, rule: string) => lintGongmunText(text).filter((f) => f.rule === rule)
/** 제안("A → B")을 걸린 자리에 넣은 글 */
const applied = (text: string, rule: string): string => {
  let out = text
  for (const f of of(text, rule).reverse()) {
    const [from, to] = f.suggest!.split(" → ")
    assert.equal(from, f.match)
    assert.equal(out.slice(f.column! - 1, f.column! - 1 + from.length), from)
    out = out.slice(0, f.column! - 1) + to + out.slice(f.column! - 1 + from.length)
  }
  return out
}

describe("MONEY_NO_HANGUL", () => {
  for (const ok of [
    "다. 소요예산: 금300,000원정도(금삼십만원정도)",
    "소요예산: 금300,000원 정도(금삼십만원 정도)",
    "금1,000,000원 이내(금일백만원 이내)에서 지급",
    "금113,560원(금일십일만삼천오백육십원)",
  ]) it(`지적 없음: ${ok}`, () => assert.deepEqual(of(ok, "MONEY_NO_HANGUL"), []))

  for (const bad of ["금300,000원정도", "금300,000원정도(부가세 포함)", "금300,000원을 지급(계좌 이체)", "금300,000원"]) {
    it(`지적: ${bad}`, () => assert.equal(of(bad, "MONEY_NO_HANGUL").length, 1))
  }
})

describe("DATE_HYPHEN 의 고칠 값", () => {
  for (const [from, to] of [
    ["2029-08-15. 끝.", "2029. 8. 15. 끝."],
    ["기한은 2029-08-15 입니다", "기한은 2029. 8. 15. 입니다"],
    ["기간: 2026-06-11~06-15", "기간: 2026. 6. 11.~6. 15."],
    ["기간: 2026-06-11∼15. 끝.", "기간: 2026. 6. 11.∼15. 끝."],
    ["기간: 2026-06-11~2026-06-15", "기간: 2026. 6. 11.~2026. 6. 15."],
    ["기간: 2026-12-29~2027-01-02.", "기간: 2026. 12. 29.~2027. 1. 2."],
  ]) it(from, () => assert.equal(applied(from, "DATE_HYPHEN"), to))

  it("연도를 줄인 범위 끝은 한 건", () => {
    const f = of("기간: 2026-06-11~06-15", "DATE_HYPHEN")
    assert.deepEqual(f.map((x) => [x.match, x.suggest]), [["2026-06-11~06-15", "2026-06-11~06-15 → 2026. 6. 11.~6. 15."]])
  })

  it("범위가 아닌 물결표 뒤 글은 종전대로 앞 날짜만", () => {
    assert.deepEqual(of("2026-06-11~ 별도 통보", "DATE_HYPHEN").map((x) => x.match), ["2026-06-11"])
    assert.deepEqual(of("2026-06-11~06-15-A", "DATE_HYPHEN").map((x) => x.match), ["2026-06-11"])
    // 월·일이 될 수 없는 수는 문서 번호나 코드의 뒷자리다
    for (const t of ["2026-06-11~13-45 참조", "2026-06-11~45", "2026-06-11~0-3"]) assert.deepEqual(of(t, "DATE_HYPHEN").map((x) => x.suggest), ["2026-06-11 → 2026. 6. 11."], t)
  })
})
