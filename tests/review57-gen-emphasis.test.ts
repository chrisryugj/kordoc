/**
 * 57차 리뷰 M1: 인라인 강조 정규식이 짝 없는 별에서 제곱 시간이었다("**가 " 4만 번 11.7초).
 * 한 번 훑는 짝 찾기(md-emphasis.ts)가 종전 정규식과 같은 짝을 내는지 무작위 글로 대조하고, 생성 시간을 본다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx } from "../src/index.js"
import { inlineMatches, stripInline } from "../src/hwpx/md-emphasis.js"
import { budget } from "./time-budget.js"

// 종전 md-runs.ts INLINE_REGEX 그대로(대조 기준)
const OLD = /(`[^`]+`|\*{3}(?=\S)(?:[^*]|\*(?!\*\*))+(?<=\S)\*{3}|\*{2}(?=\S)(?:[^*]|\*(?!\*))+(?<=\S)\*{2}|\*(?=\S)(?:[^*]|\*{2}(?:[^*]|\*(?!\*))+\*{2})+(?<=\S)\*|(?<![^\s\p{P}\p{S}\x00])(?<!_)_{2}(?=\S)[^_]+(?<=\S)_{2}(?!_)(?![^\s\p{P}\p{S}\x00])|(?<![^\s\p{P}\p{S}\x00])(?<!_)_(?=\S)[^_]+(?<=\S)_(?!_)(?![^\s\p{P}\p{S}\x00]))/gu
const oldMatches = (s: string) => [...s.matchAll(OLD)].map((m) => [m.index!, m.index! + m[0].length])

const same = (s: string) => {
  assert.deepEqual(inlineMatches(s), oldMatches(s), JSON.stringify(s))
  assert.equal(stripInline(s), s.replace(OLD, ""), JSON.stringify(s))
}

test("짝 찾기: 손으로 고른 꼴이 종전 정규식과 같다", () => {
  for (const s of [
    "**굵게 *기울임***", "*기울임 **굵게***", "***둘 다***", "4대* 도입, 단가** 적용", "전담기관**(비영리법인) **지정 등",
    "post_id·__init__", "_a_b_", "(_가_)", "가_나_", "`코드 *별*` 뒤 *기*", "``", "` `", "*a**b**c*", "*a **b** *", "**a*b**",
    "****", "*****a*****", "***a**b*", "*😀*", "_😀_", "😀_가_😀", "\x00_가_\x00", "* 가*", "** 가**", "**가 **", "*가 **나** 다*",
    "**가 ".repeat(50), "*" + "**가**".repeat(20) + "*", "_" + "가_ ".repeat(10), "가\uD800*나*", "*\uDC00*",
  ]) same(s)
})

test("짝 찾기: 무작위 글 20만 개가 종전 정규식과 같다", () => {
  const alphabet = ["*", "*", "*", "*", "_", "_", "`", "가", "a", " ", " ", ".", "\x00", "😀", "\uD800", "\uDC00", "-", "\t", "(", "1"]
  let seed = 57
  const rnd = (k: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % k }
  for (let t = 0; t < 200_000; t++) {
    let s = ""
    const len = rnd(24)
    for (let k = 0; k < len; k++) s += alphabet[rnd(alphabet.length)]
    same(s)
  }
})

test("생성: 짝 없는 굵게 표지 '**가 ' 2만 번(8만 자) 문단이 제곱 시간이 아니다", async () => {
  const t0 = performance.now()
  await markdownToHwpx("**가 ".repeat(20_000))
  // 고치기 전: 1만 번 0.64초, 2만 번 2.45초, 4만 번 11.7초
  assert.ok(performance.now() - t0 < budget(500), `${Math.round(performance.now() - t0)}ms`)
})

test("생성: 홑별·밑줄·역따옴표 여는 표지 4만 개도 선형이다", async () => {
  const t0 = performance.now()
  await markdownToHwpx("*가 **나** ".repeat(20_000) + "\n\n" + "_가 ".repeat(40_000) + "\n\n" + "`가 ".repeat(40_000))
  assert.ok(performance.now() - t0 < budget(1500), `${Math.round(performance.now() - t0)}ms`)
})
