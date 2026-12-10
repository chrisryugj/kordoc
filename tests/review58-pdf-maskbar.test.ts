/**
 * 58차 리뷰: ODL 마스크 막대 분수(src/pdf/fraction-bars.ts)를 제자리에 넣는 비용.
 * 분수마다 out.findIndex + out.splice 로 넣어 분수 수 × 조각 수였다(한 쪽 작은 분수 3만 2천 개 58.6초)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { foldFractionBars } from "../src/pdf/fraction-bars.js"
import type { NormItem } from "../src/pdf/text-line.js"
import type { LineSegment } from "../src/pdf/line-types.js"

const item = (text: string, x: number, y: number, w: number): NormItem =>
  ({ text, x, y, w, h: 10, fontSize: 10, fontName: "F", isHidden: false }) as NormItem
const mask = (x1: number, x2: number, y: number): LineSegment => ({ x1, x2, y1: y, y2: y, lineWidth: 0.5, fromFill: true })

/** 줄마다 "Q =" ⟨분자 xy / 분모 zw, 마스크 막대⟩ ", h" */
function page(n: number) {
  const items: NormItem[] = [], masks: LineSegment[] = []
  for (let k = 0; k < n; k++) {
    const y = 20 * n + 50 - k * 20
    items.push(item("xy", 100, y + 2, 11), item("Q =", 50, y - 3, 20), item(", h", 130, y - 3, 15), item("zw", 100, y - 8, 11))
    masks.push(mask(100, 111, y))
  }
  return { items, masks }
}

test("마스크 막대 분수 제자리 넣기가 분수 수에 선형이다 (8배 크기에 시간 16배 미만)", () => {
  const time = (n: number) => {
    const { items, masks } = page(n)
    const t = performance.now()
    const r = foldFractionBars(items, [], [], masks)
    assert.equal(r.bars.size, n)
    return performance.now() - t
  }
  time(500) // 데우기
  const small = time(4000), large = time(32000)
  // 고치기 전: 4천 개 약 0.4초 → 3만 2천 개 58초(100배 넘게)
  assert.ok(large < small * 16, `분수 4천 개 ${small.toFixed(0)}ms → 3만 2천 개 ${large.toFixed(0)}ms (${(large / small).toFixed(1)}배, 선형이면 8배)`)
})

test("한 번 병합한 차례가 분수마다 찾아 끼우던 차례와 같다(조각 차례가 섞이고 같은 높이 분수가 겹쳐도)", () => {
  // 옛 방식: 분수를 찾은 차례대로, 자기보다 뒤(아래, 같은 높이면 오른쪽)인 첫 조각 앞에 끼운다
  const old = (items: NormItem[], placed: NormItem[]) => {
    const out = [...items]
    for (const f of placed) {
      const k = out.findIndex(it => it.y < f.y || (it.y === f.y && it.x > f.x))
      out.splice(k < 0 ? out.length : k, 0, f)
    }
    return out
  }
  // 같은 줄(높이 500)에 분수 셋: 막대 찾는 차례(가운데·왼쪽·오른쪽)와 x 차례가 다르고, 조각 차례도 위아래가 섞였다
  const nums = [item("b", 200, 502, 5), item("a", 100, 502, 5), item("c", 300, 502, 5)]
  const dens = [item("e", 200, 492, 5), item("d", 100, 492, 5), item("f", 300, 492, 5)]
  const rest = [item("끝", 50, 300, 10), item("앞", 50, 497, 10), item("위", 50, 700, 10), item("뒤", 400, 497, 10), item("중간", 250, 497, 10)]
  const items = [rest[0], nums[0], rest[1], dens[0], rest[2], nums[1], dens[1], rest[3], nums[2], dens[2], rest[4]]
  const masks = [mask(199, 206, 500), mask(99, 106, 500), mask(299, 306, 500)]
  const r = foldFractionBars(items, [], [], masks)
  assert.equal(r.bars.size, 3)
  const placed = r.items.filter(it => it.text.includes("\\frac"))
  // 막대를 찾은 차례로 다시 세워 옛 방식에 넣는다
  const byBar = masks.map(m => placed.find(p => p.x <= m.x1 && p.x + p.w >= m.x2)!)
  const kept = items.filter(it => !"abcdef".includes(it.text))
  assert.deepEqual(r.items.map(i => i.text), old(kept, byBar).map(i => i.text))
})
