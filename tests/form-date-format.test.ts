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
