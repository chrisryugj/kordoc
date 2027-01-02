/**
 * 괄호 빈칸("(전화번호 :        )"·"(전화번호        )")과, 그것이 이름표와 한 칸에 든 꼴("주소⏎(전화번호 :      )").
 * 종전엔 쌍점 앞이 띄어 있거나 쌍점이 없는 빈칸은 못 채웠고, 한 칸에 이름이 둘이면 앞 이름("주소")의 값도 넣지 못했다.
 * 두 채우기 경로(원본 보존 fillHwpx · 읽은 블록 fillFormFields)가 같은 칸에 같은 글을 쓰는지 함께 본다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { fillHwpx, fillWithUniqueGuard, extractFormSchema } from "../src/index.js"
import { blocksOf, fill, form, one, sectionOf, table, td } from "./helpers/form-fill.js"
import { assertGrowth, elapsed } from "./time-budget.js"

/** 신청서 한 벌: 행 머리 옆 넓은 칸에 이름표만 인쇄된 서식 */
const applicant = (address: string): string => table(
  td("신청인", 'rowspan="2"') + td("성명", 'colspan="3"') + td("생년월일", 'colspan="2"'),
  td(address, 'colspan="5"'),
  td("신청사유") + td("", 'colspan="5"'))

describe("괄호 빈칸", () => {
  it("이름표와 한 칸에 든 꼴: 앞 이름의 값은 이름 뒤에, 괄호 이름의 값은 괄호 안에", async () => {
    for (const [cell, want] of [
      ["주소<br>________(전화번호 :________)", "주소 을 (전화번호 : 병)"],
      ["주소<br>(전화번호:________)", "주소 을 (전화번호: 병)"],
      ["주소<br>(전화번호________)", "주소 을 (전화번호 병)"],
      ["주소________(전화번호________)", "주소 을 (전화번호 병)"],
      ["주소(전화번호：________)", "주소 을 (전화번호：병)"],
      ["주소（전화번호 : ）", "주소 을 （전화번호 : 병）"],
      ["주소(사무소 소재지)<br>(전 화 번 호 :________)", "주소(사무소 소재지) 을 (전 화 번 호 : 병)"],
    ]) {
      const r = await fill(await form(applicant(cell)), { 성명: "갑", 주소: "을", 전화번호: "병" })
      assert.deepEqual(r.at, ["0,1 성명 갑", `1,1 ${want}`], cell)
      assert.deepEqual(r.unmatched, [], cell)
    }
  })

  it("한쪽 값만 주면 그 자리만 적고 인쇄된 글은 그대로 둔다", async () => {
    const doc = await form(applicant("주소<br>________(전화번호 :________)"))
    assert.deepEqual((await fill(doc, { 주소: "을" })).at, ["1,1 주소 을 (전화번호 : )"])
    assert.deepEqual((await fill(doc, { 전화번호: "병" })).at, ["1,1 주소 (전화번호 : 병)"])
    // 칸 글 전체를 이름으로 준 입력도 앞 이름이다
    assert.deepEqual((await fill(doc, { "주소 (전화번호 : )": "을" })).at, ["1,1 주소 을 (전화번호 : )"])
  })

  it("한 줄에 든 꼴은 적은 폭만큼 빈칸을 줄여 괄호 자리를 지키고, 괄호 앞 빈칸이 모자라면 그냥 밀어 적는다", async () => {
    const doc = await form(applicant("주소________(전화번호________)"))
    const line = async (v: string): Promise<string> => /<hp:t>(주소[^<]*)</.exec(await sectionOf((await fill(doc, { 주소: v })).buffer))![1]
    assert.equal((await line("서울시")).indexOf("("), 2 + 30 - 3, "한글 석 자는 빈칸 여섯 칸 폭이다")
    assert.match(await line("서울특별시 시험구 시험대로 100길 20, 101동 202호"), /^주소 서울.*202호 +\(전화번호 +\)$/)
  })

  it("괄호 이름이 여러 낱말이거나, 한 괄호에 이름이 둘이어도 채운다", async () => {
    const doc = await form(table(td("구분") + td("내용"), td("변경 전") + td("(검진기관 기호:________)"), td("연락처 안내") + td("(전화:________, 팩스:________)"), td("보호자") + td("(전화번호:________휴대전화번호:________)")))
    assert.deepEqual((await fill(doc, { "검진기관 기호": "갑", 전화: "을", 팩스: "병", 휴대전화번호: "정" })).at,
      ["1,1 (검진기관 기호: 갑)", "2,1 (전화: 을, 팩스: 병)", "3,1 (전화번호: 휴대전화번호: 정)"])
  })

  it("값 칸이 괄호 빈칸뿐이면 옆 이름의 값은 괄호 앞에 적는다", async () => {
    const doc = await form(table(td("주소") + td("________(전화번호 :________)"), td("비고") + td("")))
    assert.deepEqual((await fill(doc, { 주소: "을", 전화번호: "병" })).at, ["0,1 을 (전화번호 : 병)"])
    assert.deepEqual((await fill(doc, { 주소: "을" })).at, ["0,1 을 (전화번호 : )"])
  })

  it("값 하나는 이름표와 한 칸에 든 첫 자리에만, 배열은 문서 차례로 적는다", async () => {
    const block = (who: string): string => td(who, 'rowspan="2"') + td("성명", 'colspan="3"') + td("생년월일", 'colspan="2"')
    const address = td("주소<br>(전화번호 :________)", 'colspan="5"')
    const doc = await form(table(block("설치자"), address, block("신고인"), address))
    assert.deepEqual((await fill(doc, { 주소: "가", 전화번호: "나" })).at, ["1,1 주소 가 (전화번호 : 나)"])
    assert.deepEqual((await fill(doc, { 주소: ["가", "나"], 전화번호: ["1", "2"] })).at, ["1,1 주소 가 (전화번호 : 1)", "3,1 주소 나 (전화번호 : 2)"])
  })

  it("제 칸이 있는 이름: 값 하나는 제 칸에만, 배열은 제 칸과 괄호 빈칸을 문서 차례로", async () => {
    const doc = await form(table(
      td("신청인", 'rowspan="2"') + td("성명", 'colspan="3"') + td("전화번호", 'colspan="2"'), td("주소", 'colspan="5"'),
      td("건축주") + td("주소<br>(전화번호 :________)", 'colspan="5"')))
    assert.deepEqual((await fill(doc, { 전화번호: "1" })).at, ["0,4 전화번호 1"])
    assert.deepEqual((await fill(doc, { 전화번호: ["1", "2"] })).at, ["0,4 전화번호 1", "2,1 주소 (전화번호 : 2)"])
  })

  it("값 하나는 그 칸 이름표의 값도 함께 준 칸을 먼저 고른다", async () => {
    const doc = await form(table(
      td("신청인", 'rowspan="2"') + td("주소<br>(전화번호 :________)", 'colspan="3"'), td("성명", 'colspan="3"'),
      td("사업장", 'rowspan="2"') + td("소재지<br>(전화번호 :________)", 'colspan="3"'), td("명칭", 'colspan="3"')))
    assert.deepEqual((await fill(doc, { 전화번호: "1" })).at, ["0,1 주소 (전화번호 : 1)"])
    assert.deepEqual((await fill(doc, { 소재지: "가", 전화번호: "1" })).at, ["2,1 소재지 가 (전화번호 : 1)"])
  })

  it("배열은 이름이 괄호 밖에 있는 빈칸(\"전화번호(    )\")과 제 칸까지 문서 차례로 적는다", async () => {
    const doc = await form(table(
      td("신청인") + td("전화번호") + td(""),
      td("문의는 담당자(전화번호 :________)에게 해 주시기 바랍니다.", 'colspan="3"'),
      td("우편번호 00000 / 전화번호(________) / 공개", 'colspan="3"')))
    assert.deepEqual((await fill(doc, { 전화번호: ["1", "2", "3"] })).at,
      ["0,2 1", "1,0 문의는 담당자(전화번호 : 2)에게 해 주시기 바랍니다.", "2,0 우편번호 00000 / 전화번호(3) / 공개"])
    assert.deepEqual((await fill(doc, { 전화번호: "1" })).at, ["0,2 1", "2,0 우편번호 00000 / 전화번호(1) / 공개"])
  })

  it("괄호 빈칸 앞에 쌍점 이름이 든 줄(상자 · 오른쪽 끝 칸): 두 자리에 한 번씩만 적는다", async () => {
    for (const doc of [
      await form(table(td("교육기관 지정서<br>대표자 성명:________(생년월일:________)<br>위와 같이 지정합니다."))),
      await form(table(td("기관명") + td("한빛원"), td("지정") + td("대표자 성명:________(생년월일:________)"))),
    ]) {
      const r = await fill(doc, { "대표자 성명": "갑", 생년월일: "을" })
      assert.deepEqual(r.unmatched, [])
      assert.equal(r.at.length, 1)
      assert.match(r.at[0], /대표자 성명: 갑 \(생년월일: 을\)/)
    }
  })

  it("옆 칸이 괄호 빈칸뿐일 때: 아래가 빈 줄이어도 옆 칸에, 이름표 칸이 훨씬 넓으면 이름표 칸 안에 적는다", async () => {
    const values = { "사무소 소재지": "을", 전화번호: "병" }
    const spacer = await form(table(td("신고인", 'rowspan="2"') + td("조합명") + td(""), td("사무소 소재지") + td("(전화번호:________)"), td() + td() + td()))
    assert.deepEqual((await fill(spacer, values)).at, ["1,2 을 (전화번호: 병)"])
    const roomy = (own: number, beside: number): string => table(td("상호", `colspan="${own}"`) + td("", `colspan="${beside}"`), td("사무소 소재지", `colspan="${own}"`) + td("(전화번호:________)", `colspan="${beside}"`))
    assert.deepEqual((await fill(await form(roomy(3, 1)), values)).at, ["1,0 사무소 소재지 을", "1,3 (전화번호: 병)"])
    assert.deepEqual((await fill(await form(roomy(3, 2)), values)).at, ["1,0 사무소 소재지 을", "1,3 (전화번호: 병)"]) // 칸이 시작하지 않는 끝 열은 세지 않는다
    assert.deepEqual((await fill(await form(roomy(2, 1)), values)).at, ["1,2 을 (전화번호: 병)"])
  })

  it("옆 칸이 괄호 빈칸까지 딸린 다른 이름이면 그 이름 앞에 값을 적지 않는다", async () => {
    const doc = await form(table(td("공사 현장", 'colspan="2"') + td("공사현장 대리인 소재지<br>(전화번호:________)", 'colspan="4"'), td("비고", 'colspan="2"') + td("", 'colspan="4"')))
    assert.deepEqual((await fill(doc, { "공사 현장": "갑", 전화번호: "병" })).at, ["0,0 공사 현장 갑", "0,2 공사현장 대리인 소재지 (전화번호: 병)"])
  })

  it("표 폭 전체를 쓰는 한 칸 행도 괄호 빈칸이 딸린 이름이면 적는 칸이고, 목록에도 낸다", async () => {
    const doc = await form(table(td("상호") + td("") + td("성명") + td(""), td("영업소 소재지<br>________(전화번호________)", 'colspan="4"'), td("첨부서류") + td("없음", 'colspan="3"')))
    assert.deepEqual((await fill(doc, { "영업소 소재지": "을", 전화번호: "병" })).at, ["1,0 영업소 소재지 을 (전화번호 병)"])
    assert.deepEqual(extractFormSchema(await blocksOf(doc)).fields.map(f => f.label), ["상호", "성명", "영업소 소재지", "전화번호", "첨부서류"])
  })

  it("이미 적힌 칸을 다시 채우면 이름표의 값만 바꾸고 괄호 빈칸은 남긴다", async () => {
    const doc = await form(table(td("성명") + td("홍길동 (한자:________)"), td("주소") + td("서울시")))
    assert.deepEqual((await fill(doc, { 성명: "김가온", 한자: "甲" })).at, ["0,1 김가온 (한자: 甲)"])
    assert.deepEqual((await fill(doc, { 성명: "김가온" })).at, ["0,1 김가온 (한자: )"])
    assert.deepEqual((await fill(doc, { 한자: "甲" })).at, ["0,1 홍길동 (한자: 甲)"])
  })

  it("날인 표시와 고르기 괄호는 빈칸이 아니다", async () => {
    const doc = await form(table(td("구분") + td("내용"), td("성명") + td("(서명 )"), td("성별") + td("( 남 ㆍ 여 )"), td("확인자 (인 )", 'colspan="2"')))
    const r = await fill(doc, { 서명: "갑", 인: "을", 남: "병", 남여: "정" })
    assert.deepEqual(r.at, [])
    assert.deepEqual(r.unmatched, ["서명", "인", "남", "남여"])
  })

  it("열 머리의 괄호 빈칸에는 적지 않는다: 값 자리는 아래 칸이다", async () => {
    const doc = await form(table(td("번호") + td("성명") + td("주소(전화번호 )"), td() + td() + td(), td() + td() + td()))
    const r = await fill(doc, { 성명: ["갑", "을"], 주소: ["가", "나"], 전화번호: "1" })
    assert.deepEqual(r.at, ["1,1 갑", "1,2 가", "2,1 을", "2,2 나"])
    assert.deepEqual(r.unmatched, ["전화번호"])
  })

  it("입력란 목록에 두 이름을 따로, 문서 차례로 낸다", async () => {
    const doc = await form(table(td("신청인", 'rowspan="2"') + td("성명", 'colspan="5"'), td("주소<br>________(전화번호 :________)", 'colspan="5"'), td("신청사유") + td("", 'colspan="5"')))
    const fields = extractFormSchema(await blocksOf(doc)).fields
    assert.deepEqual(fields.map(f => [f.label, f.value, f.empty]), [["성명", "", true], ["주소", "", true], ["전화번호", "", true], ["신청사유", "", true]])
    const beside = extractFormSchema(await blocksOf(await form(table(td("주소") + td("(전화번호:________)"), td("성명") + td("(서명 )"), td("서식 안내 (뒤쪽 )", 'colspan="2"'))))).fields
    assert.deepEqual(beside.map(f => f.label).filter(l => /전화|서명|뒤쪽/.test(l)), ["전화번호"])
  })

  it("위험물 사용 중지 신고서(실서식): 설치자 칸에 성명·주소·전화번호가 모두 들어가고 인쇄된 글은 그대로다", async () => {
    const b = readFileSync(fileURLToPath(new URL("./fixtures/forms/licbyl-18269889.hwpx", import.meta.url)))
    const src = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
    const labels = extractFormSchema(await blocksOf(src)).fields.map(f => one(f.label))
    for (const l of ["성명", "주소", "전화번호"]) assert.ok(labels.includes(l), `${l} 이 목록에 없다: ${labels.join(", ")}`)
    const values = { 성명: "홍길동", 주소: "서울시 시험구 시험로 1", 전화번호: "02-123-4567" }
    const r = await fill(src, values)
    assert.deepEqual(r.unmatched, [])
    assert.deepEqual(r.at, ["5,4 성명 홍길동", "6,4 주소 서울시 시험구 시험로 1 (전화번호 : 02-123-4567)"])
    assert.deepEqual((await fillWithUniqueGuard({ 주소: "가", 전화번호: "나" }, (v, blocked) => fillHwpx(src, v, blocked))).rejected, [])
    const both = await fill(src, { 주소: ["가", "나"], 전화번호: ["1", "2"] })
    assert.deepEqual(both.at, ["18,6 주소 나 (전화번호 2)", "6,4 주소 가 (전화번호 : 1)"])
  })

  it("괄호 빈칸이 많은 칸도 시간이 개수에 비례한다", async () => {
    const time = async (n: number) => {
      const doc = await form(table(td("주소" + "(전화번호 : )".repeat(n) + "(가 나".repeat(n)) + td(""), td("비고") + td("")))
      return elapsed(() => fillHwpx(doc, { 전화번호: "1", 주소: "2" }))
    }
    await assertGrowth(await time(2000), await time(16000), a => Math.max(a, 20) * 20)
  })
})
