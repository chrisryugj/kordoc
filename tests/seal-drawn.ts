/** 도장이 기준 문구 위에 그려졌는지 완성된 쪽 SVG 에서 잰다. 도장 코드가 쓰는 조판 기록(render/page-probe)은 쓰지 않는다 */
import assert from "node:assert/strict"
import { placeSealHwpx, type SealOp, type SealPlacement } from "../src/form/seal.js"
import { renderHwpxPages } from "../src/render/svg-render.js"

export const SEAL_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")

/** 쪽(1부터)과 가운데 자리(pt) */
export interface Spot { page: number; x: number; y: number }

const num = (tag: string, name: string): number => Number(new RegExp(`\\b${name}="(-?[\\d.]+)"`).exec(tag)?.[1])
/** 전각 1em, 반각 0.5em */
const ems = (s: string): number => [...s].reduce((a, c) => a + (c <= "~" ? 0.5 : 1), 0)

/** 쪽 SVG 마다 도장 그림 가운데와, 문구로 끝나는 글 조각에서 문구 가운데(글자 상자 세로 가운데) */
export async function drawn(hwpx: ArrayBuffer, anchor: string): Promise<{ seals: Spot[]; texts: Spot[] }> {
  const seals: Spot[] = [], texts: Spot[] = [], data = SEAL_PNG.toString("base64")
  for (const [page, svg] of (await renderHwpxPages(new Uint8Array(hwpx), { reflow: true })).pageSvgs) {
    const ids = new Set([...svg.matchAll(/<symbol id="(\w+)"[^>]*><image\b[^>]*href="data:image\/png;base64,([^"]*)"/g)].filter(m => m[2] === data).map(m => m[1]))
    for (const [tag, id] of svg.matchAll(/<use href="#(\w+)"[^>]*>/g)) if (ids.has(id)) seals.push({ page, x: num(tag, "x") + num(tag, "width") / 2, y: num(tag, "y") + num(tag, "height") / 2 })
    for (const [, tag, text] of svg.matchAll(/<text\b([^>]*)>([^<]*)<\/text>/g)) {
      if (!text.endsWith(anchor)) continue
      const size = num(tag, "font-size"), width = num(tag, "textLength")
      texts.push({ page, x: num(tag, "x") + width - ems(anchor) / ems(text) * width / 2, y: num(tag, "y") - size * 0.35 })
    }
  }
  return { seals, texts }
}

/** 문서에 도장을 겹쳐 찍고, 도장마다 그 문구에서 벗어난 거리(mm)를 잰다. 도장은 ops 차례, 문구는 문서에 나오는 차례와 같아야 한다 */
export async function stamp(hwpx: ArrayBuffer, ops: Array<Partial<SealOp>> = [{}], anchor = "(인)"): Promise<{ buffer: ArrayBuffer; placed: SealPlacement[]; seals: Spot[]; off: Array<{ x: number; y: number; page: number }> }> {
  const { buffer, placed } = await placeSealHwpx(hwpx, ops.map(op => ({ anchor, image: SEAL_PNG, mode: "overlap" as const, ...op })))
  const { seals, texts } = await drawn(buffer, anchor)
  assert.equal(seals.length, ops.length, `그려진 도장 ${seals.length}개`)
  return { buffer, placed, seals, off: seals.map((s, i) => { const t = texts[ops[i].occurrence ?? 0]; return { x: (s.x - t.x) / 72 * 25.4, y: (s.y - t.y) / 72 * 25.4, page: s.page - t.page } }) }
}

/** 도장이 모두 문구 위: 같은 쪽, 가로 1mm·세로 0.5mm 안 */
export function assertOnAnchor(r: { off: Array<{ x: number; y: number; page: number }> }, name = ""): void {
  for (const o of r.off) assert.ok(o.page === 0 && Math.abs(o.x) < 1 && Math.abs(o.y) < 0.5, `${name} 문구에서 가로 ${o.x.toFixed(2)}mm 세로 ${o.y.toFixed(2)}mm, 쪽 차이 ${o.page}`)
}
