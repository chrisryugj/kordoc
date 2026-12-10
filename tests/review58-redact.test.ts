/**
 * 58차 리뷰 가리기(redact) 결함 재현.
 * 1) 주민등록번호를 붙여 쓰거나 빈칸으로 띄운 꼴(9001011234567·900101 1234567)은 바로 앞 라벨(주민번호·주민등록·생년월일)이
 *    있을 때만 가려서 "주민 9001011234567"·열 머리 "주민"·이름표 없는 명부 칸이 그대로 남았다.
 * 2) 폭 없는 글자(U+200B 등)가 번호·전자우편 한가운데 끼면 어느 룰에도 안 걸렸다.
 * 값은 전부 합성(주민번호는 생년월일 자리만 맞춘 가상 값, 도메인 example.*). 실문서는 쓰지 않는다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { redactText, redactMarkdown, markdownToHwpx } from "../src/index.js"
import { redactDocument } from "../src/redact-doc.js"

const masked = (s: string): string => redactText(s).text
const rulesOf = (s: string): string[] => redactText(s).hits.map((h) => h.rule)
const ZWSP = String.fromCharCode(0x200b)
const WJ = String.fromCharCode(0x2060)
const SHY = String.fromCharCode(0x00ad)
const RLM = String.fromCharCode(0x200f)
const BOM = String.fromCharCode(0xfeff)

describe("58차 주민등록번호: 붙여 쓴·빈칸 꼴", () => {
  it("이름표가 없어도 생년월일·성별 자리가 맞으면 가린다", () => {
    assert.equal(masked("신청인 홍길동 9001011234567"), "신청인 홍길동 900101●●●●●●●")
    assert.equal(masked("홍길동 900101 1234567 서울"), "홍길동 900101 ●●●●●●● 서울")
    // 2020년 10월 뒤 번호는 뒷자리 검증식이 안 맞을 수 있다: 검증 숫자로 거르지 않는다
    assert.equal(masked("0503034123450"), "050303●●●●●●●")
    const md = "| 성명 | 번호 |\n| --- | --- |\n| 홍길동 | 8503152002391 |"
    assert.ok(redactMarkdown(md).text.includes("850315●●●●●●●"))
  })
  it("같은 줄의 \"주민\"이면 온점·빗금 꼴도 가린다", () => {
    assert.equal(masked("주민 9001011234567"), "주민 900101●●●●●●●")
    assert.equal(masked("주민 900101.1234567"), "주민 900101.●●●●●●●")
    assert.equal(masked("900101/1234567 (주민)"), "900101/●●●●●●● (주민)")
  })
  it("열 머리가 \"주민\"이면 가린다", () => {
    const md = "| 성명 | 주민 |\n| --- | --- |\n| 홍길동 | 900101.1234567 |"
    assert.ok(redactMarkdown(md).text.includes("| 900101.●●●●●●● |"))
  })
  it("다른 번호 이름표가 있는 13자리는 가리지 않는다", () => {
    for (const s of [
      "법인 9001011234567", "사업자 9001011234567", "계좌 9001011234567", "카드 9001011234567", "문서 9001011234567",
      "접수번호 9001011234567", "일련 9001011234567", "등록번호 9001011234567", "관리번호: 9001011234567",
      "처리과기관코드(7) + 등록일련번호(6) (예) 1310091000023 등",
    ]) assert.ok(!rulesOf(s).includes("rrn"), s) // 계좌 라벨 13자리는 계좌번호로 가린다
    const md = "| 연번 | 접수번호 |\n| --- | --- |\n| 1 | 9001011234567 |"
    assert.deepEqual(redactMarkdown(md).hits, [])
  })
  it("ISBN·자산번호·접수번호·날짜가 아닌 13자리는 가리지 않는다", () => {
    for (const s of [
      "ISBN 9791190123455", "ISBN 9788912345678", "자산번호 8501011234567", "자산 8501011234567",
      "민원접수번호 0962026061768", "바코드 8801234567893", "9913451234567", "1111111111111",
      "주민센터 900101.1234567", "주민자치회 900101/1234567",
    ]) assert.deepEqual(rulesOf(s), [], s)
  })
  it("같은 줄에 생년월일 꼴이 아닌 긴 숫자가 또 있으면 금액·통계 표로 본다", () => {
    const stats = "<table>\n<tr><th>표</th><th></th><th></th><th></th></tr>\n<tr><td>입원</td><td>4294644</td><td>1242198424460</td><td>1207221455110</td></tr>\n</table>"
    assert.deepEqual(redactMarkdown(stats).hits, [])
    // 생년월일 꼴 13자리끼리(본인·배우자)는 그대로 가린다
    const md = "| 성명 | 본인 | 배우자 |\n| --- | --- | --- |\n| 홍길동 | 9001011234567 | 8503152002391 |"
    assert.ok(redactMarkdown(md).text.includes("| 900101●●●●●●● | 850315●●●●●●● |"))
  })
})
