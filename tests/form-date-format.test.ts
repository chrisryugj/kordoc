import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { formatFillValue } from "../src/form/match.js"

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
