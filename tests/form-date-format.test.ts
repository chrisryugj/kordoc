import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { formatFillValue } from "../src/form/match.js"
import { budget } from "./time-budget.js"

describe("formatFillValue date style token boundaries (#462)", () => {
  it("leaves literal English words containing mm/dd/yy untouched", () => {
    assert.equal(formatFillValue("2026-03-15", "date:recommended yyyy-mm-dd"), "recommended 2026-03-15")
    assert.equal(formatFillValue("2026-03-15", "date:added yyyy-mm-dd"), "added 2026-03-15")
    assert.equal(formatFillValue("2026-03-15", "date:summary yyyy-mm-dd"), "summary 2026-03-15")
    assert.equal(formatFillValue("2026-03-15", "date:amended yyyy-m-d"), "amended 2026-3-15")
    assert.equal(formatFillValue("2026-03-15", "date:submitted yy/mm/dd"), "submitted 26/03/15")
  })

  it("preserves compact and Korean date format strings", () => {
    assert.equal(formatFillValue("2026-03-15", "date:yyyymmdd"), "20260315")
    assert.equal(formatFillValue("2026-03-15", "date:yymmdd"), "260315")
    assert.equal(formatFillValue("2026-03-15", "date:yyyy년 m월 d일"), "2026년 3월 15일")
    assert.equal(formatFillValue("2026-03-15", "yyyy-MM-dd"), "2026-03-15")
  })

  it("does not misclassify plain words without date tokens as free-form date formats", () => {
    assert.equal(formatFillValue("2026-03-15", "recommended"), "2026-03-15")
  })
})

describe("날짜 서식의 요일과 시각", () => {
  const same = (value: string, format: string) => assert.equal(formatFillValue(value, format), value, format)

  it("요일 토큰을 그 날짜의 요일로 바꾼다", () => {
    assert.equal(formatFillValue("2026-12-25", "date:yyyy. m. d.(ddd)"), "2026. 12. 25.(금)")
    assert.equal(formatFillValue("2026-12-25", "yyyy. m. d.(aaa)"), "2026. 12. 25.(금)")
    assert.equal(formatFillValue("2026-12-27", "yyyy년 m월 d일 dddd"), "2026년 12월 27일 일요일")
    same("2026-02-30", "yyyy.mm.dd(ddd)")
  })

  it("서식의 시각 자리에는 값의 시각을 넣고, hh 뒤의 mm 을 달로 바꾸지 않는다", () => {
    assert.equal(formatFillValue("2026-12-25 14:30", "date:yyyy. m. d. hh:mm"), "2026. 12. 25. 14:30")
    assert.equal(formatFillValue("2026-12-25 9:05", "yyyy년 m월 d일 h시 m분"), "2026년 12월 25일 9시 5분")
    assert.equal(formatFillValue("2026. 12. 25. 오후 2시", "yyyy.mm.dd HH:MM"), "2026.12.25 14:00")
    assert.equal(formatFillValue("2026. 12. 25. 오전 12:10", "yyyy.mm.dd hh:mm"), "2026.12.25 00:10")
    assert.equal(formatFillValue("20261225143005", "date:yyyymmddhhmmss"), "20261225143005")
    assert.equal(formatFillValue("2026-12-25 14:30", "date:yyyy-mm-ddThh:mm:ss"), "2026-12-25T14:30:00")
    assert.equal(formatFillValue("2026-12-25 14:30", "date:yyyy. m. d."), "2026. 12. 25.")
  })

  it("날짜와 시각 사이의 T 는 그대로 둔다", () => {
    assert.equal(formatFillValue("2026-03-15", "yyyy-mm-ddT00:00:00Z"), "2026-03-15T00:00:00Z")
  })

  it("서식을 다 채울 수 없으면 서식 글자를 적지 않고 값을 그대로 둔다", () => {
    same("2026-03-15", "date:yyyy-mm-dd hh:mm") // 값에 시각이 없다
    same("2026. 3. 15. 14:00~16:00", "date:yyyy.mm.dd hh:mm") // 시각이 둘이다
    same("2026-03-15 14:30", "date:yyyy.mm.dd hh:mm ~ hh:mm") // 시각 자리가 둘이다
    same("2026-03-15 14:30", "date:yyyy.mm.dd hh") // 분이 없는 시각
    same("2026-03-15", "date:mmm d, yyyy") // 영문 달 이름은 넣지 못한다
    same("2026-03-15", "date:recommended")
  })
})

describe("날짜 서식: 초, 오전·오후 표기, 시간대, 종류 이름", () => {
  const same = (value: string, format: string) => assert.equal(formatFillValue(value, format), value, format)

  it("초 자리와 그 뒤의 Z, 한글 서식의 초를 채운다", () => {
    assert.equal(formatFillValue("2026-12-25 14:30:05", "date:yyyy-mm-ddThh:mm:ssZ"), "2026-12-25T14:30:05Z")
    assert.equal(formatFillValue("2026-12-25 14:30:05", "yyyy년 m월 d일 h시 m분 s초"), "2026년 12월 25일 14시 30분 5초")
  })

  it("시각 자리 밖에 홀로 남은 초 토큰은 채우지 못하므로 값을 그대로 둔다", () => {
    same("2026-12-25 14:30:05", "date:yyyy-mm-dd ss")
    same("2026-12-25 14:30:05", "date:yyyy-mm-dd hh:mm ss")
  })

  it("숫자에 붙여 쓴 am·pm 과 점을 찍은 a.m.·p.m. 을 읽는다", () => {
    assert.equal(formatFillValue("2026-12-25 2:30pm", "date:yyyy-mm-dd hh:mm"), "2026-12-25 14:30")
    assert.equal(formatFillValue("2026-12-25 2:30 p.m.", "date:yyyy-mm-dd hh:mm"), "2026-12-25 14:30")
    assert.equal(formatFillValue("2026-12-25 12:05am", "date:yyyy-mm-dd hh:mm"), "2026-12-25 00:05")
    assert.equal(formatFillValue("2026-12-25 2:30 PM", "date:yyyy-mm-dd hh:mm"), "2026-12-25 14:30")
  })

  it("시간대가 붙은 값의 시각을 읽고, 줄표로 적은 시각 범위는 그대로 둔다", () => {
    assert.equal(formatFillValue("2026-12-25T14:30:00+09:00", "date:yyyy. m. d. hh:mm"), "2026. 12. 25. 14:30")
    assert.equal(formatFillValue("2026-12-25T14:30+0900", "date:yyyy. m. d. hh:mm"), "2026. 12. 25. 14:30")
    assert.equal(formatFillValue("2026-12-25T14:30:00+09:00", "date:yyyy. m. d."), "2026. 12. 25.")
    same("2026. 12. 25. 14:00-16:00", "date:yyyy.mm.dd hh:mm")
  })

  it("종류 이름은 대문자로 적어도 된다", () => {
    assert.equal(formatFillValue("2026-12-25", "DATE:YYYY-MM-DD"), "2026-12-25")
    assert.equal(formatFillValue("2026-12-25", "Date:yy.mm.dd"), "26.12.25")
    assert.equal(formatFillValue("010 1234 5678", "PHONE:hyphen"), formatFillValue("010 1234 5678", "phone:hyphen"))
  })

  it("같은 토큰 글자가 길게 이어진 서식과 빈칸이 긴 값도 바로 끝난다", () => {
    // 토큰 덩어리 판정이 m 을 mm 과 m 으로 나누는 경우를 모두 따져 44자에 12초가 걸렸다(글자마다 1.6배)
    let t = performance.now()
    same("2026-12-25", "date:" + "m".repeat(44) + "x")
    assert.ok(performance.now() - t < budget(500), `${(performance.now() - t).toFixed(0)}ms`)
    // 시각 범위 표지 뒤의 빈칸을 두 자리에서 나눠 받아 빈칸 수의 제곱만큼 걸렸다(6만 자에 2.6초)
    t = performance.now()
    assert.equal(formatFillValue("2026-12-25 14:00 ~" + " ".repeat(60000), "date:yyyy.mm.dd"), "2026.12.25")
    assert.ok(performance.now() - t < budget(500), `${(performance.now() - t).toFixed(0)}ms`)
  })
})
