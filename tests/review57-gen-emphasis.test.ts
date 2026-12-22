/**
 * 57차 리뷰 M1: 인라인 강조 정규식이 짝 없는 별에서 제곱 시간이었다("**가 " 4만 번 11.7초).
 * 한 번 훑는 짝 찾기(md-emphasis.ts)가 종전 정규식과 같은 짝을 내는지 무작위 글로 대조하고, 생성 시간을 본다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx } from "../src/index.js"
import { inlineMatches, opensEmphasis, stripInline } from "../src/hwpx/md-emphasis.js"
import { budget } from "./time-budget.js"

// 종전 md-runs.ts INLINE_REGEX 그대로(대조 기준)
const OLD = /(`[^`]+`|\*{3}(?=\S)(?:[^*]|\*(?!\*\*))+(?<=\S)\*{3}|\*{2}(?=\S)(?:[^*]|\*(?!\*))+(?<=\S)\*{2}|\*(?=\S)(?:[^*]|\*{2}(?:[^*]|\*(?!\*))+\*{2})+(?<=\S)\*|(?<![^\s\p{P}\p{S}\x00])(?<!_)_{2}(?=\S)[^_]+(?<=\S)_{2}(?!_)(?![^\s\p{P}\p{S}\x00])|(?<![^\s\p{P}\p{S}\x00])(?<!_)_(?=\S)[^_]+(?<=\S)_(?!_)(?![^\s\p{P}\p{S}\x00]))/gu
const OLD_AT = new RegExp(OLD.source, "uy")
/** 자리마다 그 정규식을 대 본다. 여는 자리가 아닌 별 묶음(opensEmphasis, 낱말 뒤의 별)은 통째로 건너뛴다 */
const oldMatches = (s: string) => {
  const out: Array<[number, number]> = []
  for (let i = 0; i < s.length;) {
    if (s[i] === "*" && s[i - 1] !== "*") {
      let j = i
      while (s[j] === "*") j++
      if (!opensEmphasis(s, i, j)) { i = j; continue }
    }
    OLD_AT.lastIndex = i
    const m = OLD_AT.exec(s)
    if (m?.index === i) { out.push([i, i + m[0].length]); i += m[0].length } else i += s.codePointAt(i)! > 0xffff ? 2 : 1
  }
  return out
}

const same = (s: string) => {
  const pairs = oldMatches(s)
  assert.deepEqual(inlineMatches(s), pairs, JSON.stringify(s))
  let bare = "", at = 0
  for (const [a, b] of pairs) { bare += s.slice(at, a); at = b }
  assert.equal(stripInline(s), bare + s.slice(at), JSON.stringify(s))
}

test("짝 찾기: 손으로 고른 꼴이 종전 정규식과 같다", () => {
  for (const s of [
    "*기울임 **굵게***", "***둘 다***", "4대* 도입, 단가** 적용", "전담기관**(비영리법인) **지정 등",
    "post_id·__init__", "_a_b_", "(_가_)", "가_나_", "`코드 *별*` 뒤 *기*", "``", "` `", "*a**b**c*", "*a **b** *", "**a*b**",
    "****", "*****a*****", "*😀*", "_😀_", "😀_가_😀", "\x00_가_\x00", "* 가*", "** 가**", "**가 **", "*가 **나** 다*",
    "홍*동, 김*수", "홍**, 김**", "단가*, 수량*", "CR*k*가 θ*z*의", "가**나**다", "가***나***다", "123*** / 456***", "9001**-1 9002**-2",
    "**가 ".repeat(50), "*" + "**가**".repeat(20) + "*", "_" + "가_ ".repeat(10), "가\uD800*나*", "*\uDC00*",
  ]) same(s)
})

test("짝 찾기: 별 셋이 안팎 표지 둘로 갈리는 꼴은 바깥 짝까지다 (정규식은 별 하나를 글자로 남겼다)", () => {
  for (const s of ["**굵게 *기울임***", "***a**b*", "***굵게** 기울임*", "***기울임* 굵게**", "**가 *나 다***"]) assert.deepEqual(inlineMatches(s), [[0, s.length]], s)
  assert.deepEqual(inlineMatches("***가:** 나*, ***다***"), [[0, 10], [12, 19]])
  assert.deepEqual(inlineMatches("***중요*한** 내용*"), [[0, 9]], "안쪽 기울임이 먼저 닫히면 굵게까지다")
  assert.deepEqual(inlineMatches("**가 *나****다"), [[0, 8]], "별 넷에서는 굵게만 닫는다")
  for (const s of ["**가 5*3 나***", "**가 *나* 다***", "**가 *나.*다***", "**가 * 나***"]) assert.deepEqual(inlineMatches(s), [[0, s.length - 1]], `${s}: 남는 별은 글자`)
})

test("짝 찾기: 무작위 글 20만 개가 종전 정규식과 같다 (별 셋 꼴은 위 시험)", () => {
  const alphabet = ["*", "*", "*", "*", "_", "_", "`", "가", "a", " ", " ", ".", "\x00", "😀", "\uD800", "\uDC00", "-", "\t", "(", "1"]
  const compared = new Set<string>()
  let seed = 57
  const rnd = (k: number) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >>> 16) % k }
  for (let t = 0; t < 200_000; t++) {
    let s = ""
    const len = rnd(24)
    for (let k = 0; k < len; k++) s += alphabet[rnd(alphabet.length)]
    if (!s.includes("***")) { same(s); compared.add(s) }
  }
  assert.ok(compared.size > 120_000, `서로 다른 글 ${compared.size}`)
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
