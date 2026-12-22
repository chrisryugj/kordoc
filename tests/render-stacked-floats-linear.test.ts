/**
 * 렌더: 한 문단에 쌓이는 떠 있는 개체 자리(stackedFloatTops·squareStackTops·flowSquareStack)는 가로로 겹치는 앞 개체 바닥의 최댓값만 쓴다.
 * 가로 범위가 같은 앞 개체를 한 칸으로 모아 개체 수의 제곱으로 늘지 않게 했다(한 문단 떠 있는 표 1만6천 개 다시 짜기 15초).
 * 자리는 종전 셈(앞 개체를 모두 훑어 겹치는 것의 바닥 최댓값)과 같아야 한다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { buildPara } from "../src/render/para-model.js"
import { flowSquareStack, squareStackTops, stackedFloatTops } from "../src/render/object-anchor.js"

const ns = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section"'
type Spec = { wrap: string; ho: number; vo: number; w: number; h: number; om: number; free?: boolean }

/** 개체들을 한 문단에 앵커한 문단 */
function para(specs: Spec[]): Element {
  const objs = specs.map((s, k) => `<hp:pic id="${k}" textWrap="${s.wrap}"><hp:sz width="${s.w}" height="${s.h}"/>` +
    `<hp:pos treatAsChar="0" flowWithText="${s.free ? 0 : 1}" allowOverlap="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="${s.vo}" horzOffset="${s.ho}"/>` +
    `<hp:outMargin left="${s.om}" right="${s.om}" top="${s.om}" bottom="${s.om}"/></hp:pic>`).join("")
  const root = createXmlParser().parseFromString(`<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${objs}<hp:t>A</hp:t></hp:run></hp:p></hs:sec>`, "text/xml").documentElement
  return root.getElementsByTagName("hp:p")[0]
}

/** 종전 셈: 앞 개체를 모두 훑어 가로로 겹치는 것의 바닥 최댓값(init) */
function oldStack(specs: Spec[], init: number, cell = false): number[] {
  const placed: { x0: number; x1: number; bottom: number }[] = [], tops: number[] = []
  for (const s of specs) {
    const x0 = s.ho, x1 = x0 + s.om + s.w + s.om
    let below = init
    for (const r of placed) if (r.x0 < x1 && x0 < r.x1) below = Math.max(below, r.bottom)
    if (s.free) below = Number.NEGATIVE_INFINITY
    const top = Math.max(below, cell ? Math.max(0, s.vo) : s.vo)
    tops.push(top + s.om)
    placed.push({ x0, x1, bottom: top + s.om + s.h + s.om })
  }
  return tops
}

/** 가로 범위·오프셋·크기가 섞인 개체 n 개(같은 범위가 되풀이되는 것 포함) */
function mix(wrap: string, n: number): Spec[] {
  return Array.from({ length: n }, (_, k) => ({ wrap, ho: [0, 0, 5000, 12000, 5000, 0, 30000][k % 7], vo: [0, 300, 0, 2000, 0, 0, 100][k % 5], w: [8000, 8000, 3000, 20000, 3000, 8000, 6000][k % 7], h: 1000 + (k % 4) * 700, om: k % 3 === 0 ? 283 : 0, free: k % 11 === 10 }))
}

describe("render: 한 문단 쌓인 떠 있는 개체 자리는 종전 셈과 같다", () => {
  const memo = { cell: new WeakMap(), table: new WeakMap(), paraGeom: new Map() } as never

  it("위아래 배치(stackedFloatTops), 본문·칸", () => {
    const specs = mix("TOP_AND_BOTTOM", 60)
    const m = buildPara(para(specs))
    for (const cell of [false, true]) {
      const { tops } = stackedFloatTops(m, memo, cell)
      assert.deepEqual(m.objs.map(o => tops.get(o.el)), oldStack(specs, 0, cell))
    }
  })

  it("어울림 겹침 금지(squareStackTops 의 밀린 개체·flowSquareStack 의 앵커 쪽 자리)", () => {
    const specs = mix("SQUARE", 40).map(s => ({ ...s, free: false }))
    const m = buildPara(para(specs))
    const want = oldStack(specs, Number.NEGATIVE_INFINITY)
    const pushed = squareStackTops(m, memo)
    m.objs.forEach((o, k) => { if (pushed.has(o.el)) assert.equal(pushed.get(o.el)! + specs[k].om, want[k]) })
    // 쪽이 아주 높으면 흘려도 모두 앵커 쪽이고 자리는 쌓은 자리와 같다(밀린 개체만 담는다)
    const flow = flowSquareStack(m, memo, 0, 1e12)
    m.objs.forEach((o, k) => { const f = flow.get(o.el); if (f) assert.deepEqual(f, { page: 0, y: want[k] }) })
  })
})
