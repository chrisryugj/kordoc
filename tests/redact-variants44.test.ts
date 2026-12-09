/**
 * 가리기 표기 변형: 가운뎃점·빗금·물결·빈칸 셋으로 나눈 전화, 전화 라벨 뒤 82 로 시작하는 붙인 번호, 줄표 앞뒤 빈칸 셋인 주민번호,
 * 주민번호 라벨 뒤 "뒷자리" 일곱 자리, (at)·[at]·골뱅이 전자우편. 혼합 구분자·날짜·숫자 목록은 그대로
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { redactText } from "../src/index.js"

const r = (s: string) => redactText(s).text

describe("가리기 표기 변형", () => {
  it("가린다", () => {
    for (const [src, want] of [
      ["담당자 010·2345·6789", "담당자 010·●●●●·6789"],
      ["담당자 010/2345/6789", "담당자 010/●●●●/6789"],
      ["연락처: 010~2345~6789", "연락처: 010~●●●●~6789"],
      ["010   2345   6789", "010   ●●●●   6789"],
      ["연락처 821023456789", "연락처 8210●●●●6789"],
      ["900101   -   1234568", "900101   -   ●●●●●●●"],
      ["주민번호 뒷자리 1234568", "주민번호 뒷자리 ●●●●●●●"],
      ["gaon.kim(at)example.go.kr", "g●●●●●●●(at)example.go.kr"],
      ["gaon.kim [at] example.go.kr", "g●●●●●●● [at] example.go.kr"],
      ["gaon.kim 골뱅이 example.go.kr", "g●●●●●●● 골뱅이 example.go.kr"],
    ]) assert.equal(r(src), want, src)
  })
  it("가리지 않는다", () => {
    for (const s of ["010.1234-5678", "010/2345-6789", "2026/12/09", "사업 기간 2025~2026~2027", "821023456789", "문서번호 1234567890123"]) assert.equal(r(s), s, s)
  })
})
