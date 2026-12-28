/** 인식 모델이 빠뜨린 띄어쓰기를 글자 사이 빈 폭으로 넣기 (src/ocr/text-gaps.ts) */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { type LetterGaps, ocrTextGaps, rememberOcrTextGaps, spaceItem, wordSpaces } from "../src/ocr/text-gaps.js"

/** "이협약은|충남대" 처럼 | 자리만 wide 만큼 벌어진 줄 */
const line = (marked: string, { own = 0.05, wide = 0.45 }: { own?: number; wide?: number } = {}): LetterGaps & { text: string } => {
  const chars: string[] = [], blank: number[] = []
  let gap = 0
  for (const c of marked) if (c === "|") gap = wide; else { chars.push(c); blank.push(gap || own); gap = 0 }
  return { chars, blank, own, text: chars.join("") }
}
const spaced = (marked: string, opts?: Parameters<typeof line>[1]) => {
  const l = line(marked, opts), item = { text: l.text }
  spaceItem(item, wordSpaces(l, l.text))
  return item.text
}

describe("wordSpaces", () => {
  it("자간보다 뚜렷이 벌어진 자리에 빈칸을 넣는다", () => {
    assert.equal(spaced("이|협약은|충남대학교병원과|노동조합"), "이 협약은 충남대학교병원과 노동조합")
    assert.equal(spaced("이|협약은|충남대학교병원", { own: 0.2, wide: 0.4 }), "이협약은충남대학교병원", "자간이 넓은 줄에서 0.2 더 벌어진 것은 낱말 사이가 아니다")
  })
  it("숫자 사이, 쉼표·닫는 괄호 앞, 여는 괄호 뒤, 가운뎃점 옆에는 넣지 않는다", () => {
    assert.equal(spaced("예산은|1|2|3원|,|임금(|기본급|)과|수당|·|상여금"), "예산은 123원, 임금(기본급)과 수당·상여금")
  })
  it("전각 괄호 바깥은 반 칸보다 더 벌어져야 넣는다", () => {
    assert.equal(spaced("근거|「근로기준법」|제이십조", { wide: 0.5 }), "근거「근로기준법」제이십조")
    assert.equal(spaced("근거|「근로기준법」|제이십조", { wide: 0.8 }), "근거 「근로기준법」 제이십조")
  })
  it("짧은 줄은 쪽 자간으로 재고, 글자마다 벌어진 제목은 그대로 둔다", () => {
    assert.deepEqual(wordSpaces({ chars: [..."전문개정"], blank: [0, 0.05, 0.5, 0.05] }, "전문개정", 0.05), [2])
    assert.deepEqual(wordSpaces({ chars: [..."목차"], blank: [0, 1.2] }, "목차", 0.05), [])
    assert.deepEqual(wordSpaces({ chars: [..."전문개정"], blank: [0, 0.05, 0.5, 0.05] }, "전문개정"), [], "쪽 자간도 모르면 넣지 않는다")
  })
  it("기호를 되살려 글자 수가 달라진 글도 앞뒤 같은 글자로 자리를 맞춘다", () => {
    const l = line("가나다라마바|사아자차")
    assert.deepEqual([wordSpaces(l, "○" + l.text), wordSpaces(l, "가나ㆍ다라마바사아자차")], [[7], [7]])
    assert.deepEqual(wordSpaces(l, "가나다라□□□자차"), [], "그 자리 글자가 바뀌었으면 넣지 않는다")
  })
})

describe("spaceItem", () => {
  it("글자별 상자·신뢰도와 빈 구간 자리도 함께 옮긴다", () => {
    const box = (x: number) => ({ x, y: 0, w: 10, h: 20 })
    const item = { text: "가나다", chars: [{ text: "가", box: box(0), confidence: 0.9 }, { text: "나", box: box(20), confidence: 0.7 }, { text: "다", box: box(30), confidence: 0.8 }] }
    rememberOcrTextGaps(item, [{ at: 2, left: 28, right: 32 }])
    spaceItem(item, [1])
    assert.equal(item.text, "가 나다")
    assert.deepEqual(item.chars[1], { text: " ", box: { x: 10, y: 0, w: 10, h: 20 }, confidence: 0.7 })
    assert.deepEqual(ocrTextGaps(item), [{ at: 3, left: 28, right: 32 }])
  })
})
