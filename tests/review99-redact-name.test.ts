/**
 * 99차 앱 리뷰: 이름 규칙이 놓치던 외자 이름·띄어 쓴 복성·「담당」 열·받는 사람("귀하")·대문자 영문 이름. 값은 전부 합성이다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { redactMarkdown, redactText } from "../src/index.js"

const name = (s: string): string => redactText(s, { rules: ["name"] }).text
const md = (s: string): string => redactMarkdown(s, { rules: ["name"] }).text

describe("외자 이름", () => {
  for (const [from, to] of [
    ["신청인 허준", "신청인 허●"], ["성명: 허 준", "성명: 허 ●"], ["성명: 이 산", "성명: 이 ●"], ["대표자 김 구", "대표자 김 ●"], ["성명: 김철", "성명: 김●"],
    ["성명 허준", "성명 허●"], ["신청인 허준 (인)", "신청인 허● (인)"], ["성 명 : 허 준", "성 명 : 허 ●"], ["신청인 김 구 귀하", "신청인 김 ● 귀하"],
    ["신청인 허준\n주소 생략", "신청인 허●\n주소 생략"], ["대표자: 김 구", "대표자: 김 ●"],
  ]) it(from, () => assert.equal(name(from), to))

  it("이름 열의 칸", () => {
    const out = md("| 성명 | 비고 |\n| --- | --- |\n| 허준 | 가 |\n| 이 산 | 나 |\n| 홍길동 | 다 |\n| 불상 | 라 |\n| 일동 | 마 |\n| 주 소 | 바 |")
    assert.deepEqual(out.split("\n").slice(2), ["| 허● | 가 |", "| 이 ● | 나 |", "| 홍●● | 다 |", "| 불상 | 라 |", "| 일동 | 마 |", "| 주 소 | 바 |"])
    // 이름 열 아래로 보이는 서식 이름표
    assert.equal(md("| 성명 | 비고 |\n| --- | --- |\n| 차명 | 가 |").split("\n")[2], "| 차명 | 가 |")
    assert.equal(md("| 성명 | 허준 |"), "| 성명 | 허● |")
    assert.equal(md("| 성명 | 이 산 |"), "| 성명 | 이 ● |")
  })

  // 이름이 아닌 것: 역할어·라벨 뒤 명사, 균등배분 라벨, 뒤에 글이 이어지는 두 글자
  for (const s of [
    "신청인 일동", "성명 불상", "성명 미상", "과장 전결 사항", "담당자 지정 요청", "대표자 회의", "성명: 이 하 생략", "신청인 주 소", "성명 기 재",
    "대표자 변 경", "성명: 한 글", "대표자 성 명", "성명 주 소 연락처", "신청인 주소", "신청인 정보 확인", "피해자 구제 조치", "피고인 구속을", "대표자 선임",
    "성명: 정 자로 기재", "신청인 서 명", "신청인 허준이 낸 서류의 허가 여부",
  ]) it(`그대로: ${s}`, () => assert.equal(name(s), s.replace("허준이", "허●이")))
})

describe("띄어 쓴 복성", () => {
  for (const [from, to] of [
    ["성명 선우 진", "성명 선우 ●"], ["성명: 황보 석", "성명: 황보 ●"], ["성명: 선우 진", "성명: 선우 ●"], ["신청인 남궁 민수", "신청인 남궁 ●●"],
    ["성명 선우진", "성명 선우●"], ["성명: 남궁민", "성명: 남궁●"],
  ]) it(from, () => assert.equal(name(from), to))
  it("복성 뒤가 서식 낱말이면 이름 글자가 아니다", () => {
    assert.equal(name("성명: 선우 주소: 생략"), "성명: 선● 주소: 생략")
  })
})

describe("「담당」 열", () => {
  it("담당 열의 이름을 가리고 부서·서식 낱말은 둔다", () => {
    const out = md("| 담당 | 연락처 |\n| --- | --- |\n| 홍길동 | 가 |\n| 허준 | 나 |\n| 총무과 | 다 |\n| 전결 | 라 |\n| 공석 | 마 |\n| 기획국 | 바 |\n| 정책국 | 사 |")
    assert.deepEqual(out.split("\n").slice(2), ["| 홍●● | 가 |", "| 허● | 나 |", "| 총무과 | 다 |", "| 전결 | 라 |", "| 공석 | 마 |", "| 기획국 | 바 |", "| 정책국 | 사 |"])
  })
  it("「담당자」 열은 그대로 가린다", () => {
    assert.equal(md("| 담당자 | 연락처 |\n| --- | --- |\n| 홍길동 | 가 |").split("\n")[2], "| 홍●● | 가 |")
  })
})

describe("받는 사람", () => {
  for (const [from, to] of [["홍길동 귀하", "홍●● 귀하"], ["김구 귀하", "김● 귀하"], ["수신: 홍길동 귀하", "수신: 홍●● 귀하"], ["남궁민수 귀하", "남궁●● 귀하"]]) {
    it(from, () => assert.equal(name(from), to))
  }
  for (const s of ["위원장 귀하", "광진구청장 귀하", "수신자 귀하", "임직원 귀하", "신청인 귀하", "학부모 귀하", "고객님 귀하", "구청장 귀하", "조합원 귀하", "원장님 귀하", "관계 기관장 귀하"]) {
    it(`그대로: ${s}`, () => assert.equal(name(s), s))
  }
})

describe("대문자 영문 이름", () => {
  for (const [from, to] of [
    ["성명 HONG GILDONG", "성명 H●●● ●●●●●●●"], ["성명: HONG GILDONG", "성명: H●●● ●●●●●●●"], ["성명 HONG, GILDONG", "성명 H●●●, ●●●●●●●"],
    ["| 성명 | HONG GIL DONG |", "| 성명 | H●●● ●●● ●●●● |"], ["성명 Hong Gildong", "성명 H●●● ●●●●●●●"], ["성명: Hong Gildong", "성명: H●●● ●●●●●●●"],
  ]) it(from, () => assert.equal(md(from), to))
  for (const s of ["성명 PASSPORT NO", "성명 KOREA", "성명 NAME IN FULL", "성명 FAMILY NAME", "성명: Full Name", "신청인 KB BANK", "성명 Times New Roman 진하게", "성명 ABC"]) {
    it(`그대로: ${s}`, () => assert.equal(md(s), s))
  }
})
