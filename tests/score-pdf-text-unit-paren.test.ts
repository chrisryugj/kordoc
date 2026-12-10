import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { startsNewItem, bodyLineJoins, type WrapLine } from "../src/pdf/line-wrap.js"

const line = (text: string, left: number, right: number, y: number, fontSize = 10): WrapLine => ({ text, left, right, y, fontSize })

describe("startsNewItem: 한 음절 단위 괄호", () => {
  it("가나다 차례 글자가 아닌 한 음절 괄호는 새 항목 머리가 아니다 (분석대상기간⏎(년), 담당부서⏎(과))", () => {
    assert.equal(startsNewItem("분석대상기간", "(년)"), false)
    assert.equal(startsNewItem("담당부서", "(과)"), false)
    assert.equal(startsNewItem("인원", "명) 이상"), false)
  })

  it("가나다 번호·숫자 번호·두 음절 이름표 괄호는 그대로 새 항목이다", () => {
    assert.equal(startsNewItem("앞 항목 끝", "(가) 다음 항목"), true)
    assert.equal(startsNewItem("앞 항목 끝", "나) 다음 항목"), true)
    assert.equal(startsNewItem("앞 항목 끝", "(3) 다음 항목"), true)
    assert.equal(startsNewItem("…로 분리", "(개선) 통합사업으로 운영"), true)
    // 법령 별표는 하 다음을 거·너·더 … 로 잇는다 (총포법 시행규칙 행정처분기준 "커."·"터.")
    assert.equal(startsNewItem("2) 2회 이상 위반", "터. 수출하기 위한 목적으로"), true)
  })

  it("본문 찬 줄 뒤 단위 괄호 줄은 꺾임으로 잇는다", () => {
    const joins = bodyLineJoins([
      line("올해 신청한 사업장의 평균 지원 인원은 약 3", 72, 530, 700),
      line("(명) 수준이었다.", 72, 200, 684),
    ])
    assert.notEqual(joins[0], "\n")
  })
})
