/**
 * 고르기 표지(□·[ ])에 표시하기. 종전엔 표지 뒤 낱말만 보아 "동의함 □ 동의하지 않음 □" 에서 "동의하지 않음" 을 고르면 "동의함" 네모에 표시했고,
 * 표 밖 줄과 전각 대괄호는 고르지 못했다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { fillFormFields, fillHwpx } from "../src/index.js"
import { fillInCellPatterns } from "../src/form/cell-patterns.js"
import { ValueCursor, normalizeLabel, type FillInput, type FillValue } from "../src/form/match.js"
import { blocksOf, fill, form, one, sectionOf, table, td } from "./helpers/form-fill.js"
import { assertGrowth, elapsed } from "./time-budget.js"

/** 한 줄에 값 하나를 주고 채운 글 */
const mark = (line: string, values: Record<string, FillValue>): string =>
  fillInCellPatterns(line, new ValueCursor(new Map(Object.entries(values).map(([k, v]) => [normalizeLabel(k), v]))), new Set())?.text ?? line

/** 표 밖 줄: 두 경로로 채운 글이 같은지 보고 그 글을 준다 */
async function body(md: string, values: Record<string, FillInput>): Promise<{ text: string; unmatched: string[] }> {
  const doc = await form(md), ir = fillFormFields(await blocksOf(doc), values), hx = await fillHwpx(doc, values)
  const [a, b] = [ir.blocks, await blocksOf(hx.buffer)].map(blocks => blocks.map(x => one(x.text ?? "")).filter(Boolean).join(" / "))
  assert.equal(a, b, "두 경로의 글이 다르다")
  assert.deepEqual(ir.unmatched, hx.unmatched)
  return { text: b, unmatched: hx.unmatched }
}

describe("고르기 표지에 표시하기", () => {
  it("표지가 이름 뒤에 있으면 그 이름의 표지에 표시한다", () => {
    for (const [line, key, want] of [
      ["동의함 □ 동의하지 않음 □", "동의하지 않음", "동의함 □ 동의하지 않음 ☑"],
      ["동의함 □ 동의하지 않음 □", "동의함", "동의함 ☑ 동의하지 않음 □"],
      ["【 동의함 □   동의하지 않음 □ 】", "동의하지 않음", "【 동의함 □   동의하지 않음 ☑ 】"],
      ["개인정보 수집에 동의하십니까? 동의함 [ ] 동의하지 않음 [ ]", "동의함", "개인정보 수집에 동의하십니까? 동의함 [√] 동의하지 않음 [ ]"],
      ["공개청원의 (공개[ ] 비공개[ ]) 결정 통지서", "비공개", "공개청원의 (공개[ ] 비공개[√]) 결정 통지서"],
      ["재검사[ ] 재검정[ ] 재확인[ ] 신청서", "재검정", "재검사[ ] 재검정[√] 재확인[ ] 신청서"],
      ["특별취급 요청: 예□ 아니오□", "예", "특별취급 요청: 예☑ 아니오□"],
      ["개인□, 법인□", "법인", "개인□, 법인☑"],
      ["① 문자 메시지 ［ ］ ② 전자우편 ［ ］", "전자우편", "① 문자 메시지 ［ ］ ② 전자우편 ［√］"],
      ["징수[ ] 비징수[√]", "징수", "징수[√] 비징수[√]"],
      ["자택[ ]", "자택", "자택[√]"],
    ]) assert.equal(mark(line, { [key]: "☑" }), want)
  })

  it("뒤 표지 줄에 서명란이나 안내 글이 이어져도 같다", () => {
    for (const [line, key, want] of [
      ["동의함 □ 동의하지 않음 □      성명 :          (서명 또는 인)", "동의하지 않음", "동의함 □ 동의하지 않음 ☑      성명 :          (서명 또는 인)"],
      ["위 내용에 동의합니다. 예 □  아니오 □  (서명)", "아니오", "위 내용에 동의합니다. 예 □  아니오 ☑  (서명)"],
      ["예: □ 아니오: □ 중 하나에 표시합니다.", "아니오", "예: □ 아니오: ☑ 중 하나에 표시합니다."],
      ["동의 □ 미동의 □      년    월    일", "미동의", "동의 □ 미동의 ☑      년    월    일"],
      ["신규 □ 변경 □ 폐업 □   신고인 :        (인)", "변경", "신규 □ 변경 ☑ 폐업 □   신고인 :        (인)"],
      ["신규 □, 변경 □ 중 해당란에 표시", "변경", "신규 □, 변경 ☑ 중 해당란에 표시"],
    ]) assert.equal(mark(line, { [key]: "☑" }), want)
  })

  it("표지가 이름 앞에 있는 줄은 종전과 같다", () => {
    for (const [line, key, want] of [
      ["□ 남 □ 여", "여", "□ 남 ☑ 여"],
      ["성별 [ ] 남 [ ] 여", "남", "성별 [√] 남 [ ] 여"],
      ["사회적 지지체계([ ] 있음 [ ] 없음)", "없음", "사회적 지지체계([ ] 있음 [√] 없음)"],
      ["\uF0FE예 □아니요□해당없음", "해당없음", "\uF0FE예 □아니요☑해당없음"],
      ["성별 □ 남 □ 여      생년월일 :", "남", "성별 ☑ 남 □ 여      생년월일 :"],
      ["동의 여부 □ 동의 □ 미동의   성명 :    (인)", "동의", "동의 여부 ☑ 동의 □ 미동의   성명 :    (인)"],
      ["구분 □ 신규 □ 기타 :", "신규", "구분 ☑ 신규 □ 기타 :"],
      ["우편번호 □□□-□□□", "우편번호", "우편번호 □□□-□□□"],
    ]) assert.equal(mark(line, { [key]: "☑" }), want)
  })

  it("항목 이름은 뒤에 딸린 글을 빼고 맞춘다. 첫 낱말만 같은 [ ] 항목은 고르지 않는다", () => {
    for (const [line, key, want] of [
      ["이의신청 ([ ]인용 [ ]기각 [ ]각하) 결정 통지서", "각하", "이의신청 ([ ]인용 [ ]기각 [√]각하) 결정 통지서"],
      ["야생동물의 [ ]양도, [ ]양수, [ ]보관을 신고합니다.", "보관", "야생동물의 [ ]양도, [ ]양수, [√]보관을 신고합니다."],
      ["[ ] 등록증 [ ] 변경등록증을 [ ] 교부 [ ] 재교부합니다.", "재교부", "[ ] 등록증 [ ] 변경등록증을 [ ] 교부 [√] 재교부합니다."],
      ["1. [ ]위탁형 2. [ ]공동연구형 3. [ ]자문형", "위탁형", "1. [√]위탁형 2. [ ]공동연구형 3. [ ]자문형"],
      ["□ 근무경력 □ 관련 학술활동 * 해당 여부 √표시", "관련 학술활동", "□ 근무경력 ☑ 관련 학술활동 * 해당 여부 √표시"],
      ["[ ] 동의합니다. [ ] 동의하지 않습니다.", "동의하지 않습니다.", "[ ] 동의합니다. [√] 동의하지 않습니다."],
      ["[ ] 1급 [ ] 2급 [ ] 3급", "2급", "[ ] 1급 [√] 2급 [ ] 3급"],
      ["[ ]10억원 [ ]10,000㎏", "10,000㎏", "[ ]10억원 [√]10,000㎏"],
      ["∘도주 □<sup>예</sup> □<sup>아니오</sup> ∘기타", "아니오", "∘도주 □<sup>예</sup> ☑<sup>아니오</sup> ∘기타"],
      ["▲흔들림 □없음 □3회 이상 ▲넘어짐 □없음", "3회 이상", "▲흔들림 □없음 ☑3회 이상 ▲넘어짐 □없음"],
      ["[ ] 변경 신고 [ ] 변경 허가", "변경", "[ ] 변경 신고 [ ] 변경 허가"],
      ["[ ] 종자를 생산하여 판매 [ ] 종자를 가공하여 판매", "종자", "[ ] 종자를 생산하여 판매 [ ] 종자를 가공하여 판매"],
    ]) assert.equal(mark(line, { [key]: "☑" }), want)
  })

  it("표 칸: 두 경로가 같은 표지에 표시하고, 표시가 아닌 값은 넣지 않는다", async () => {
    const doc = await form(table(td("건강진단") + td("해당 □ 비해당 □"), td("업등록 구분") + td("［ ］전문 ［ ］일반")))
    assert.deepEqual((await fill(doc, { 비해당: "☑", 일반: "V" })).at, ["0,1 해당 □ 비해당 ☑", "1,1 ［ ］전문 ［√］일반"])
    const r = await fillHwpx(doc, { 건강진단: "비해당", "업등록 구분": "일반" })
    assert.deepEqual(r.filled, [])
    assert.ok(r.warnings!.every(w => w.endsWith(`고를 항목 이름을 키로 "☑" 를 주세요`)), r.warnings!.join("\n"))
  })

  it("표 밖 고르기 줄도 고른다. 글머리 네모 줄은 건드리지 않는다", async () => {
    const r = await body("성별: □ 남 □ 여\n\n개인정보를 제3자에게 제공하는 데 동의하십니까? 동의함 [ ] 동의하지 않음 [ ]\n\n□ 사업 개요\n\n[ ] 위 내용을 확인했습니다.", {
      여: "☑", "동의하지 않음": "☑", "사업 개요": "1", "위 내용을 확인했습니다": "V",
    })
    assert.equal(r.text, "성별: □ 남 ☑ 여 / 개인정보를 제3자에게 제공하는 데 동의하십니까? 동의함 [ ] 동의하지 않음 [√] / □ 사업 개요 / [√] 위 내용을 확인했습니다.")
    assert.deepEqual(r.unmatched, ["사업 개요"])
  })

  it("표 밖 줄은 표지 글자만 바뀐다", async () => {
    const doc = await form("개인정보 수집 **동의** 여부 □ 동의함 □ 동의하지 않음"), before = await sectionOf(doc)
    assert.equal(await sectionOf((await fillHwpx(doc, { 동의함: "☑" })).buffer), before.replace("□ 동의함", "☑ 동의함"))
  })

  it("배열 값은 줄마다 하나씩이고, 빈 글은 그 줄을 고르지 않고 넘긴다", async () => {
    const doc = await form(table(td("수집 이용") + td("□ 동의함 □ 동의하지 않음"), td("제3자 제공") + td("□ 동의함 □ 동의하지 않음")))
    const r = await fill(doc, { 동의함: ["☑", ""], "동의하지 않음": ["", "☑"] })
    assert.deepEqual([r.at, r.unmatched], [["0,1 ☑ 동의함 □ 동의하지 않음", "1,1 □ 동의함 ☑ 동의하지 않음"], []])
  })

  it("[ ]기타(   ) 의 ☑ 는 네모에만 표시하고, 글은 괄호 안에 적는다", () => {
    const line = "[ ]이관 [ ]기타(   )", two = (value: FillValue): string[] => {
      const values = new ValueCursor(new Map([["기타", value]]))
      return [line, line].map(l => fillInCellPatterns(l, values, new Set())?.text ?? l)
    }
    assert.deepEqual(two("☑"), ["[ ]이관 [√]기타(   )", "[ ]이관 [√]기타(   )"])
    assert.deepEqual(two(["실직", "☑"]), ["[ ]이관 [ ]기타(실직)", "[ ]이관 [√]기타(   )"])
    assert.deepEqual(two(["", "☑"]), [line, "[ ]이관 [√]기타(   )"])
    assert.equal(mark("예(  ) 아니오(  )", { 예: "☑" }), "예(☑) 아니오(  )", "네모가 없으면 괄호가 표시 자리다")
  })

  it("표지가 아주 많은 글도 시간이 글 길이에 비례한다", async () => {
    const shapes = ["□가", "가□ ", "[ ", "(", "(□", "가[", "□ ", ": ", "□ 가 1. ", "□<sup>가</sup>", "1,", ". "].map(unit => ["", unit, "□ 나"])
    for (const [before, unit, after] of [...shapes, ["[ ] 가", "\u3000", "2 [ ] 나 [ ] 다"], ["가 □ 미가 □ (", "\u3000", "끝"]]) {
      const time = (n: number) => elapsed(() => mark(before + unit.repeat(n / unit.length) + after, { 가: "☑", 나: "☑" }))
      await assertGrowth(time(6_000), time(48_000), a => a * 20 + 50)
    }
  })
})
