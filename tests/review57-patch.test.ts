/**
 * 57차 리뷰: patch 갭 짝짓기가 갭 제곱 × 편집 거리였다(비슷한 문단 2,000개를 1,000개로 모두 고친 편집 63초)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, patchHwpx, parse } from "../src/index.js"
import { alignUnitsEx } from "../src/roundtrip/markdown-units.js"

let seed = 57
const rnd = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x7fffffff
const L = 500
const base = Array.from({ length: L }, () => String.fromCharCode(0xac00 + Math.floor(rnd() * 40))).join("")
const variant = (k: number, salt: number) => {
  const a = base.split("")
  for (let t = 0; t < 10; t++) a[Math.floor(rnd() * L)] = String.fromCharCode(0xac00 + ((k * 7 + t + salt) % 400))
  return a.join("") + ` ${salt}-${k}`
}

test("patchHwpx: 비슷한 문단 1,000개를 500개로 모두 고친 편집의 갭 짝짓기가 제곱 × 글 길이가 아니다", async () => {
  const hwpx = await markdownToHwpx(Array.from({ length: 1000 }, (_, k) => variant(k, 1)).join("\n\n"))
  const edited = Array.from({ length: 500 }, (_, k) => variant(k, 2)).join("\n\n")
  const t0 = performance.now()
  const r = await patchHwpx(hwpx, edited)
  assert.ok(r.success)
  // 고치기 전: 2.8초(문단 2,000→1,000·1,000자면 63초). 갭이 긴 쪽 후보를 갭 길이 차만큼 매번 편집 거리로 견줬다
  // CI 러너는 이 기계보다 느려(1.56초) 상한을 넓힌다. 로컬 상한 1.5초는 고치기 전 코드를 그대로 잡는다
  const slack = process.env.CI ? 3 : 1
  assert.ok(performance.now() - t0 < 1500 * slack, `${Math.round(performance.now() - t0)}ms`)
})

test("alignUnitsEx: 작은 갭은 종전처럼 비슷한 짝을 찾고(지운 문단은 삭제) 거친 정렬이 아니다", () => {
  const a = ["제목", "가나다라마바사 첫 문단", "가나다라마바사 둘째 문단", "아자차카타파하 셋째", "끝"]
  const b = ["제목", "가나다라마바사 둘째 문단 고침", "아자차카타파하 셋째!", "끝"]
  const { pairs, coarse } = alignUnitsEx(a, b)
  assert.equal(coarse, false)
  assert.deepEqual(pairs, [[0, 0], [1, null], [2, 1], [3, 2], [4, 3]])
})

test("patchHwpx: 문단 하나를 지우고 이웃을 고친 편집은 그대로 적용한다", async () => {
  const md = ["# 제목", "첫째 문단입니다 가나다", "둘째 문단입니다 가나다", "셋째 문단"].join("\n\n")
  const hwpx = await markdownToHwpx(md)
  const r = await patchHwpx(hwpx, ["# 제목", "둘째 문단입니다 가나다라", "셋째 문단"].join("\n\n"))
  assert.ok(r.success)
  if (!r.success) return
  const out = await parse(r.data!)
  assert.ok(out.success)
  if (!out.success) return
  assert.ok(!out.markdown.includes("첫째"), out.markdown)
  assert.ok(out.markdown.includes("둘째 문단입니다 가나다라"), out.markdown)
})
