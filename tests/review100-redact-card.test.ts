/**
 * 100차: 이름표 없이 붙여 쓴 16자리 카드번호. 아무 16자리나 열에 하나는 룬 검사에 맞으므로 다른 번호의 이름표·표의 칸·가까운 긴 숫자가 없을 때만 가린다.
 * 값은 전부 합성(시험용 카드번호)이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { redactMarkdown, redactText } from "../src/index.js"

const text = (s: string): string => redactText(s).text
const CARD = "4518683527057046"
const CARD_MASKED = "4518●●●●●●●●7046"

describe("이름표 없는 붙여 쓴 16자리 카드번호", () => {
  it("룬 검사에 맞고 발급 머리 자리(3·4·5·6·9)면 가린다", () => {
    assert.equal(text(CARD), CARD_MASKED)
    assert.equal(text(`WHERE CARD_NO = '${CARD}'`), `WHERE CARD_NO = '${CARD_MASKED}'`)
    assert.equal(text(`결제 내역 ${CARD}, 4111111111111111`), `결제 내역 ${CARD_MASKED}, 4111●●●●●●●●1111`)
    assert.equal(text(`900101-1234567 / ${CARD}`), `900101-●●●●●●● / ${CARD_MASKED}`) // 앞 값이 주민번호였다는 것은 이름표가 아니다
    assert.deepEqual(redactText(CARD).hits.map((h) => h.rule), ["card"])
    assert.equal(redactMarkdown(`| 카드번호 |\n| --- |\n| ${CARD} |`).text, `| 카드번호 |\n| --- |\n| ${CARD_MASKED} |`)
  })
  for (const keep of [
    "4518683527057047", // 룬 검사 안 맞음
    "1234567812345670", // 발급 머리 자리가 아님
    "4444444444444444",
    // 다른 번호의 이름표·단위
    ...["일련번호", "관리번호:", "송장번호", "승인번호", "문서확인번호", "회원 ID", "거래 ID:", "바코드", "측정값", "해시", "주문", "등기", "접수증"].map((l) => `${l} ${CARD}`),
    `${CARD} (접수)`, `${CARD} Hz`, `${CARD}원`, `${CARD} 건`,
    `https://example.com/photo/?fbid=${CARD}`, `https://example.com/posts/${CARD}`, `www.example.com/${CARD}`,
    // 칸 하나를 다 차지한 값, 가까이에 카드 꼴이 아닌 긴 숫자
    `| ${CARD} |`, `<table><tr><td>${CARD}</td></tr></table>`, `| 번호 |\n| --- |\n| ${CARD} |`, `${CARD} 1207221455110`, `3562104857301846\n${CARD}\n5599243141847232`,
    `3.${CARD}`, `${CARD}0`,
  ]) it(`그대로: ${JSON.stringify(keep)}`, () => assert.equal(text(keep), keep))
  it("계좌 이름표 뒤는 종전대로 (16자리 무구분은 계좌 규칙 밖)", () => assert.equal(text(`계좌 ${CARD}`), `계좌 ${CARD}`))
})
