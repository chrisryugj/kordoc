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

describe("58차 폭 없는 글자가 낀 번호·전자우편", () => {
  it("전화번호", () => {
    const src = "연락처 010-1234-" + ZWSP + "5678"
    const r = redactText(src)
    assert.equal(r.text, "연락처 010-●●●●-" + ZWSP + "5678")
    assert.deepEqual(r.hits.map((h) => [h.rule, h.index, h.length]), [["phone", 4, 14]])
    assert.equal(r.hits[0].masked, r.text.slice(4, 18))
    assert.equal(masked("010" + WJ + "-98" + SHY + "76-5432"), "010" + WJ + "-●●" + SHY + "●●-5432")
  })
  it("주민등록번호", () => {
    const src = "주민등록번호 900101-" + RLM + "1234567 끝"
    const r = redactText(src)
    assert.equal(r.text, "주민등록번호 900101-" + RLM + "●●●●●●● 끝")
    assert.deepEqual(r.hits.map((h) => [h.rule, h.index, h.length]), [["rrn", 7, 15]])
    assert.equal(masked("9001" + ZWSP + "011234567"), "9001" + ZWSP + "01●●●●●●●")
  })
  it("전자우편", () => {
    const src = "메일 ho" + ZWSP + "ng@exam" + BOM + "ple.com 으로"
    const r = redactText(src)
    assert.equal(r.text, "메일 h●" + ZWSP + "●●@exam" + BOM + "ple.com 으로")
    assert.deepEqual(r.hits.map((h) => [h.rule, h.index, h.length]), [["email", 3, 18]])
  })
  it("마크다운 표·인라인 표지와 함께", () => {
    const md = "| 성명 | 연락처 |\n| --- | --- |\n| 홍길동 | **010**-2345-" + ZWSP + "6789 |"
    const r = redactMarkdown(md)
    assert.ok(r.text.includes("**010**-●●●●-" + ZWSP + "6789"), r.text)
    const h = r.hits[0]
    assert.equal(r.text.slice(h.index, h.index + h.length), h.masked)
    assert.equal(r.text.length, md.length)
  })
  it("문서 파일(HWPX) 본문에서도 가린다", async () => {
    const hwpx = await markdownToHwpx("연락처 010-2345-" + ZWSP + "6789\n\n메일 gaon" + ZWSP + ".kim@example.go.kr")
    const r = await redactDocument(hwpx)
    assert.deepEqual(r.residual, [])
    const zip = await JSZip.loadAsync(r.data!)
    const xml = await zip.file("Contents/section0.xml")!.async("string")
    assert.ok(!xml.includes("2345") && !xml.includes("kim@"), "본문에 원래 값이 남음")
  })
})
