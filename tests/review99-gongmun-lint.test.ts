/**
 * 99차 앱 리뷰: 덧말이 낀 금액 병기의 대조(MONEY_HANGUL_MISMATCH)와, 같은 하이픈 날짜가 마침표 있는 자리·없는 자리에 함께 있을 때
 * 자리마다의 고칠 값(DATE_HYPHEN).
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { lintGongmunText } from "../src/index.js"
import { budget } from "./time-budget.js"

const of = (text: string, rule: string) => lintGongmunText(text).filter((f) => f.rule === rule)
const money = (text: string) => lintGongmunText(text).filter((f) => f.rule.startsWith("MONEY_")).map((f) => [f.rule, f.match, f.suggest])

describe("덧말이 낀 병기의 한글 금액 대조", () => {
  for (const [text, fixed] of [
    ["금300,000원정도(금오십만원정도)", "금300,000원정도(금삼십만원정도)"],
    ["금300,000원 이내(금오십만원 이내)", "금300,000원 이내(금삼십만원 이내)"],
    ["금300,000원으로 (일금 오십만원)", "금300,000원으로 (일금 삼십만원)"],
    ["금300,000원(일금오십만원정)", "금300,000원(일금삼십만원정)"],
    ["금300,000원 정도 (금 오십만 원 정도)", "금300,000원 정도 (금 삼십만원 정도)"],
  ]) it(`다름: ${text}`, () => assert.deepEqual(money(text), [["MONEY_HANGUL_MISMATCH", text, fixed]]))

  for (const ok of [
    "금300,000원정도(금삼십만원정도)", "금300,000원 이내(금삼십만원 이내)", "금300,000원으로 (일금 삼십만원)", "금300,000원(일금 삼십만원정)",
    "금300,000원정(금삼십만원정)", "금300,000원 정도 (금삼십만원 정도)", "금113,560원(금일십일만삼천오백육십원)",
  ]) it(`지적 없음: ${ok}`, () => assert.deepEqual(money(ok), []))

  it("덧말 없는 병기의 고칠 값은 종전 꼴 그대로", () => {
    assert.deepEqual(money("금300,000원(금 오십만 원)"), [["MONEY_HANGUL_MISMATCH", "금300,000원(금 오십만 원)", "금300,000원(금삼십만원)"]])
  })

  it("두 금액 가운데 다른 쪽만 그 자리에", () => {
    const f = of("금300,000원 이내(금삼십만원 이내), 금500,000원 이내(금삼십만원 이내)", "MONEY_HANGUL_MISMATCH")
    assert.deepEqual(f.map((x) => [x.column, x.suggest]), [[25, "금500,000원 이내(금오십만원 이내)"]])
  })

  // 괄호가 한글 수로 시작해도 병기 꼴이 아니면 대조하지 않고, 병기 없음으로 본다
  for (const text of ["금300,000원정도(이백만원 상당 물품 제외)", "금300,000원정도(부가세 포함)", "금300,000원을 지급(계좌 이체)"]) {
    it(`병기 아님: ${text}`, () => assert.deepEqual(money(text).map((x) => x[0]), ["MONEY_NO_HANGUL"]))
  }

  it("닫는 괄호 없는 긴 공백 줄에서 느려지지 않는다", () => {
    const t0 = performance.now()
    lintGongmunText(`금300,000원 이내(금삼십만${" ".repeat(60000)}`)
    lintGongmunText(`금300,000원${" ".repeat(60000)}가`)
    lintGongmunText(`금300,000원 이내(금${"삼십만 ".repeat(5000)}`)
    assert.ok(performance.now() - t0 < budget(1500), `${performance.now() - t0}ms`)
  })
})

describe("같은 하이픈 날짜가 마침표 있는 자리·없는 자리에 함께 있을 때", () => {
  /** 제안("A → B")을 걸린 자리(줄·칸)에 넣은 글 */
  const applied = (text: string): string => {
    const lines = text.split("\n")
    for (const f of of(text, "DATE_HYPHEN").reverse()) {
      const [from, to] = f.suggest!.split(" → ")
      const line = lines[f.line - 1]
      assert.equal(line.slice(f.column! - 1, f.column! - 1 + from.length), from)
      lines[f.line - 1] = line.slice(0, f.column! - 1) + to + line.slice(f.column! - 1 + from.length)
    }
    return lines.join("\n")
  }
  for (const [from, to] of [
    ["시행일은 2029-08-15. 이고 마감도 2029-08-15 이다", "시행일은 2029. 8. 15. 이고 마감도 2029. 8. 15. 이다"],
    ["2029-08-15 접수, 2029-08-15. 마감, 2029-08-15", "2029. 8. 15. 접수, 2029. 8. 15. 마감, 2029. 8. 15."],
    ["기간 2029-08-15~2029-08-15.", "기간 2029. 8. 15.~2029. 8. 15."],
    ["2029-08-15.\n2029-08-15", "2029. 8. 15.\n2029. 8. 15."],
    ["2029-08-15.까지 2029-08-15까지", "2029. 8. 15.까지 2029. 8. 15.까지"],
    ["(2029-08-15.) (2029-08-15)", "(2029. 8. 15.) (2029. 8. 15.)"],
  ]) it(JSON.stringify(from), () => assert.equal(applied(from), to))

  it("지적은 자리마다 한 건, 고칠 값은 뒤 마침표에 따라 다르다", () => {
    const f = of("시행일은 2029-08-15. 이고 마감도 2029-08-15 이다", "DATE_HYPHEN")
    assert.deepEqual(f.map((x) => [x.column, x.match, x.suggest]), [
      [6, "2029-08-15", "2029-08-15 → 2029. 8. 15"],
      [25, "2029-08-15", "2029-08-15 → 2029. 8. 15."],
    ])
  })
})
