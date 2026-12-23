/**
 * 97차 앱 리뷰: 한글 도메인 전자우편("hong@가온시.kr")이 걸리지 않던 자리. 값은 전부 합성이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { redactText } from "../src/index.js"

describe("한글 도메인 전자우편", () => {
  const mail = (s: string): string => redactText(s).text
  for (const [from, to] of [
    ["hong@가온시.kr", "h●●●@가온시.kr"],
    ["문의: hong.gd@가온시청.go.kr 로", "문의: h●●●●●●@가온시청.go.kr 로"],
    ["hong@mail.가온시.kr입니다", "h●●●@mail.가온시.kr입니다"],
    ["hong@가온.한국", "h●●●@가온.한국"],
    ["hong@korea.kr로 보내 주세요", "h●●●@korea.kr로 보내 주세요"],
  ]) it(from, () => assert.equal(mail(from), to))

  for (const keep of ["그림@2배.png", "담당@부서", "hong@가온시", "a@가.나다"]) it(`그대로: ${keep}`, () => assert.equal(mail(keep), keep))
})
