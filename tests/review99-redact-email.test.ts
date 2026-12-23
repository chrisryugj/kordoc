/**
 * 99차: 한글 도메인 전자우편을 받으면서(97차) 도메인 마디에 영문과 한글을 섞어 받아, 조사가 붙은 주소 뒤에 마침표 + 확장자 꼴이 오면
 * 걸림이 통째로 빠지던 자리. 값은 전부 합성이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { redactText } from "../src/index.js"

const mail = (s: string) => redactText(s, { rules: ["email"] })

describe("조사가 붙은 전자우편 뒤의 마침표", () => {
  for (const [from, to] of [
    ["hong@korea.kr입니다.pdf 파일은 따로 보냅니다", "h●●●@korea.kr입니다.pdf 파일은 따로 보냅니다"],
    ["제출처는 hong@korea.kr이며.hwp 서식을 씁니다", "제출처는 h●●●@korea.kr이며.hwp 서식을 씁니다"],
    ["메일은 hong@korea.kr입니다.감사합니다", "메일은 h●●●@korea.kr입니다.감사합니다"],
    ["hong@korea.go.kr로 보내고 사본은 kim@korea.kr.", "h●●●@korea.go.kr로 보내고 사본은 k●●@korea.kr."],
  ]) it(from, () => assert.equal(mail(from).text, to))

  it("걸림은 주소까지만 (뒤 조사·낱말을 도메인에 넣지 않는다)", () => {
    const h = mail("hong@korea.kr입니다.Kim 과장").hits
    assert.deepEqual(h.map((x) => [x.index, x.length]), [[0, 13]])
  })

  it("한글 도메인은 그대로 걸린다", () => {
    assert.equal(mail("hong@가온시.kr").text, "h●●●@가온시.kr")
    assert.equal(mail("hong@가온.한국에 보냄").text, "h●●●@가온.한국에 보냄")
    assert.equal(mail("hong@서울24.kr").text, "h●●●@서울24.kr")
  })

  it("파일 이름은 종전대로 전자우편이 아니다", () => assert.deepEqual(mail("logo@2x.png").hits, []))
})
