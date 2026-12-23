/**
 * 97차 앱 리뷰: 줄 끝 하이픈·@ 에서 줄이 바뀐 번호·전자우편을 redactText 가 0곳으로 보던 자리. 값은 전부 합성이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { redactText } from "../src/index.js"

describe("줄 끝 하이픈에서 줄이 바뀐 번호 (redactText)", () => {
  const num = (s: string): string => redactText(s).text
  for (const [from, to] of [
    ["０１０-１２３４-\n５６７８", "０１０-●●●●-\n５６７８"],
    ["010-1234-\n5678", "010-●●●●-\n5678"],
    ["010-\r\n1234-5678", "010-\r\n●●●●-5678"],
    ["연락처 010\n-1234-5678 입니다", "연락처 010\n-●●●●-5678 입니다"],
    ["900101-\n1234568", "900101-\n●●●●●●●"],
    ["gildong@\nkorea.kr", "g●●●●●●@\nkorea.kr"],
  ]) it(JSON.stringify(from), () => assert.equal(num(from), to))

  it("걸린 곳의 자리와 길이는 원문 기준이고 줄바꿈은 그대로", () => {
    const r = redactText("전화 010-1234-\n5678 끝")
    assert.deepEqual(r.hits.map((h) => [h.rule, h.index, h.length, h.masked]), [["phone", 3, 14, "010-●●●●-\n5678"]])
  })

  // 하이픈·@ 없이 줄만 바뀐 숫자는 줄마다 따로 적은 값이다
  for (const keep of ["010\n1234\n5678", "02\n1234 5678", "2024-\n05-12", "1588\n1234", "합계 900101\n1234568"]) {
    it(`그대로: ${JSON.stringify(keep)}`, () => assert.equal(num(keep), keep))
  }

  it("한 줄 안에서 이미 걸린 번호는 한 번만", () => {
    const r = redactText("a@b.kr 010-1234-\n5678 010-2345-6789")
    assert.deepEqual(r.hits.map((h) => h.rule), ["email", "phone", "phone"])
  })

  it("남길 글(keep)은 줄이 바뀐 번호에도 같이 적용", () => {
    const r = redactText("대표 02-450-\n1234", { keep: ["02-450-1234"] })
    assert.equal(r.text, "대표 02-450-\n1234")
    assert.equal(r.kept, 1)
  })
})
