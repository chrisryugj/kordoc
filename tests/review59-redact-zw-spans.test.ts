/**
 * 59차 리뷰: redactText 가 폭 없는 글자를 뺀 사본에서 찾게 되면서(4.25.76 detectWithout) 모델 스팬을 사본 좌표로 옮길 때
 * 스팬마다 map 을 0 부터 훑었다(스팬 수 × 글 길이). 글 첫머리에 U+200B 하나만 있어도 160만 자·스팬 1만 6천 개가 0.5초 → 7.2초.
 * redactMarkdown 은 줄마다 스팬 전체를 걸러 줄 수 × 스팬 수였다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { redactMarkdown, redactText } from "../src/index.js"

const UNIT = "가나다 홍길동 라마바 "

function assertMedianRatio(measure: () => [number, number], limit: number) {
  measure() // 데우기
  const ratios = Array.from({ length: 3 }, () => {
    const [base, target] = measure()
    return target / base
  }).sort((a, b) => a - b)
  assert.ok(ratios[1] < limit, `실행 시간 배율: ${ratios.map(r => r.toFixed(2)).join(", ")} (중앙값 ${limit} 미만)`)
}

function input(n: number, s: number, zw: boolean) {
  let text = UNIT.repeat(Math.ceil(n / UNIT.length)).slice(0, n)
  if (zw) text = "​" + text
  const step = Math.floor(n / s), spans = []
  for (let k = 0; k < s; k++) spans.push({ rule: "name" as const, index: k * step - (k * step) % UNIT.length + 4 + (zw ? 1 : 0), length: 3, score: 0.99 })
  return { text, spans }
}

test("redactText: 폭 없는 글자가 있어도 모델 스팬 옮기기가 스팬 수 × 글 길이가 아니다 (없을 때의 3배 미만)", () => {
  const run = (zw: boolean) => {
    const { text, spans } = input(800_000, 8_000, zw)
    const t = performance.now()
    const r = redactText(text, { rules: ["name"], modelSpans: spans })
    assert.equal(r.hits.length, 8_000)
    return performance.now() - t
  }
  // 고치기 전: 80만 자·스팬 8천 개에서 약 7배
  assertMedianRatio(() => [run(false), run(true)], 3)
})

test("redactText: 폭 없는 글자 사이 스팬도 같은 자리를 가린다", () => {
  const text = "담당 홍​길동 주무관"
  const r = redactText(text, { rules: ["name"], modelSpans: [{ rule: "name", index: 3, length: 4, score: 0.99 }] })
  assert.equal(r.hits.length, 1)
  assert.equal(r.hits[0].index, 3)
  assert.equal(r.hits[0].length, 4)
  assert.equal(r.text.length, text.length)
  assert.doesNotMatch(r.text, /길동/)
})

test("redactMarkdown: 줄마다 스팬 전체를 거르지 않는다 (줄·스팬 4배에 시간 6배 미만)", () => {
  const doc = (lines: number) => {
    const md = Array.from({ length: lines }, () => "담당 홍길동 주무관").join("\n")
    // 줄마다 이름 스팬 하나 (문서 오프셋)
    const spans = Array.from({ length: lines }, (_, k) => ({ rule: "name" as const, index: k * 11 + 3, length: 3, score: 0.99 }))
    return { md, spans }
  }
  const run = (lines: number) => {
    const { md, spans } = doc(lines)
    const t = performance.now()
    const r = redactMarkdown(md, { rules: ["name"], modelSpans: spans })
    assert.equal(r.hits.length, lines)
    return performance.now() - t
  }
  // 고치기 전: 줄 × 스팬이라 4배에 16배 남짓
  assertMedianRatio(() => [run(5_000), run(20_000)], 6)
})

test("redactMarkdown: 여러 줄에 걸친 스팬은 줄마다 잘린 조각으로, 스팬 차례가 뒤섞여도 같은 결과", () => {
  const md = "담당 홍길동\n홍길동 주무관\n\n끝 김철수"
  const spans = [
    { rule: "name" as const, index: 18, length: 3, score: 0.99 },
    { rule: "name" as const, index: 3, length: 7, score: 0.99 },
  ]
  const r = redactMarkdown(md, { rules: ["name"], modelSpans: spans })
  assert.deepEqual(r.hits.map(h => [h.index, h.length]).sort((a, b) => a[0] - b[0]), [[3, 3], [7, 3], [18, 3]])
  assert.doesNotMatch(r.text, /홍길동|김철수/)
})
