/**
 * 표의 배경과 선: 표 면 → 표 영역(hp:cellzone) 면 → 칸 면, 그리고 내용 뒤에 칸 대각선 → 칸 테두리 → 표 영역 테두리·대각선.
 *
 * 표 영역은 파서(table/cell-zones.ts)와 같은 뜻이다: 끝 주소는 칸 주소라 끝 칸이 병합이면 그 병합 끝까지, 테두리는 영역 둘레에만.
 * 한컴 PDF 에서 영역 배경은 칸 배경 아래에(통계청 보도자료 156782522 11쪽), 영역 선은 칸 선을 지우지 않고 맨 나중에 겹쳐 그려진다
 * (1351000-201800239 자궁경부암 보고서 65·66쪽). 표 자체 서식은 면만 표 틀에 칠하고 선은 긋지 않는다(licbyl 18194893 8·9쪽)
 */

import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { boxFillSvg, type PaintBox } from "./fill-paint.js"
import type { RenderBorderFill } from "./head-styles.js"
import { EdgeLines, lineSvg } from "./line-style.js"
import { elements, ln, num } from "./para-model.js"
import { emit, type Ctx } from "./svg-content.js"

/** 쪽에 놓인 칸 틀 하나. part 는 표가 이어지는 차례(쪽, 다단이면 단), head 는 이어진 쪽에 되풀이한 머리 행 */
export interface CellFrame extends PaintBox { c: { ca: number; ra: number; cs: number; rs: number; bfId: string | null }; page: number; part: number; head?: boolean }

interface ZoneFrame extends PaintBox { page: number; bf: RenderBorderFill; top: boolean; bottom: boolean }

/** 영역 × 칸 틀 수 상한(영역마다 칸을 훑는다). 코퍼스에서 영역이 가장 많은 표가 17개다 */
const MAX_ZONE_STEPS = 5_000_000

/** 틀들을 이어진 차례(part)마다 합친 상자 */
function unionByPart(frames: Iterable<CellFrame>): Map<number, PaintBox & { page: number; from: number; to: number; head: boolean }> {
  const out = new Map<number, PaintBox & { page: number; from: number; to: number; head: boolean }>()
  for (const f of frames) {
    const b = out.get(f.part), to = f.c.ra + f.c.rs
    if (!b) { out.set(f.part, { x: f.x, y: f.y, w: f.w, h: f.h, page: f.page, from: f.c.ra, to, head: !!f.head }); continue }
    const x1 = Math.max(b.x + b.w, f.x + f.w), y1 = Math.max(b.y + b.h, f.y + f.h)
    b.x = Math.min(b.x, f.x); b.y = Math.min(b.y, f.y); b.w = x1 - b.x; b.h = y1 - b.y
    b.from = Math.min(b.from, f.c.ra); b.to = Math.max(b.to, to); b.head ||= !!f.head
  }
  return out
}

/** 표 영역을 쪽마다의 상자로. 위 변은 영역이 시작하는 쪽(과 되풀이한 머리 행)에만, 아래 변은 끝나는 쪽에만 있다 */
function zoneFrames(tbl: Element, frames: CellFrame[], ctx: Ctx): ZoneFrame[] {
  const list = findChildByLocalName(tbl, "cellzoneList"), out: ZoneFrame[] = []
  if (!list || !frames.length) return out
  for (const z of elements(list).filter(e => ln(e) === "cellzone").slice(0, Math.max(1, Math.floor(MAX_ZONE_STEPS / frames.length)))) {
    const bf = ctx.styles.borderFill.get(z.getAttribute("borderFillIDRef") ?? "")
    if (!bf) continue
    const r0 = num(z, "startRowAddr"), c0 = num(z, "startColAddr"), er = num(z, "endRowAddr"), ec = num(z, "endColAddr")
    const last = frames.find(f => f.c.ra === er && f.c.ca === ec), r1 = er + (last?.c.rs ?? 1), c1 = ec + (last?.c.cs ?? 1)
    const parts = [...unionByPart(frames.filter(({ c }) => c.ra >= r0 && c.ca >= c0 && c.ra + c.rs <= r1 && c.ca + c.cs <= c1)).entries()].sort((a, b) => a[0] - b[0])
    parts.forEach(([, b], k) => out.push({ x: b.x, y: b.y, w: b.w, h: b.h, page: b.page, bf, top: k === 0 || (b.head && b.from === r0), bottom: k === parts.length - 1 || (b.head && b.to === r1) }))
  }
  return out
}

/** 내용보다 먼저: 표 면 → 표 영역 면 → 칸 면 */
export function drawTableFills(tbl: Element, frames: CellFrame[], ctx: Ctx): void {
  const put = (bf: RenderBorderFill | undefined, page: number, b: PaintBox): void => {
    const s = boxFillSvg(bf, b, ctx.paint)
    if (s) { ctx.page = page; emit(ctx, s) }
  }
  const own = ctx.styles.borderFill.get(tbl.getAttribute("borderFillIDRef") ?? "")
  if (own?.fill || own?.brush) for (const b of unionByPart(frames).values()) put(own, b.page, b)
  for (const z of zoneFrames(tbl, frames, ctx)) put(z.bf, z.page, z)
  for (const f of frames) if (f.c.bfId != null) put(ctx.styles.borderFill.get(f.c.bfId), f.page, f)
}

/** 상자의 대각선·가운데선. 꺾은선은 가로 40%·60% 자리에서 가운데 높이로 꺾인다(rhwp 대각선샘플 1행 2열) */
function diagonalSvg(bf: RenderBorderFill | undefined, { x, y, w, h }: PaintBox): string {
  const d = bf?.diag
  if (!d) return ""
  const poly = (...p: Array<[number, number]>): string => p.slice(1).map(([px, py], k) => lineSvg(x + w * p[k][0], y + h * p[k][1], x + w * px, y + h * py, d.e)).join("")
  let s = ""
  if (d.back) s += d.crooked ? poly([0, 0], [0.4, 0.5], [0.6, 0.5], [1, 1]) : poly([0, 0], [1, 1])
  if (d.slash) s += d.crooked ? poly([1, 0], [0.6, 0.5], [0.4, 0.5], [0, 1]) : poly([1, 0], [0, 1])
  if (d.midH) s += poly([0, 0.5], [1, 0.5])
  if (d.midV) s += poly([0.5, 0], [0.5, 1])
  return s
}

/** 상자의 네 변. 위·왼 변은 이웃한 앞 칸의 아래·오른 변보다 나중에(위에) 긋는다 */
export function addBoxEdges(lines: EdgeLines, bf: RenderBorderFill, { x, y, w, h }: PaintBox, top = true, bottom = true): void {
  const reach: [number, number] = [(bf.left?.widthPt ?? bf.hidden?.left ?? 0) / 2, (bf.right?.widthPt ?? bf.hidden?.right ?? 0) / 2]
  if (bf.bottom && bottom) lines.add(x, y + h, x + w, y + h, bf.bottom, false, reach)
  if (bf.right) lines.add(x + w, y, x + w, y + h, bf.right)
  if (bf.top && top) lines.add(x, y, x + w, y, bf.top, true, reach)
  if (bf.left) lines.add(x, y, x, y + h, bf.left, true)
}

/**
 * 내용 뒤에: 칸 대각선 → 칸 테두리 → 표 영역 테두리·대각선. 표 서식이 셀 나눔선을 쓰면(cut) 쪽에서 잘려 이어지는 칸의 자른 자리(앞 쪽 아래 변, 다음 쪽 위 변)는
 * 칸 테두리가 아니라 그 선이다(한컴 PDF 101짝: 나눔선에 선 모양이 없는 표의 자른 자리 1,369곳 모두 선 없음, rhwp 16418295_square_rowbreak_table 1·2쪽)
 */
export function drawTableLines(tbl: Element, frames: CellFrame[], ctx: Ctx): void {
  const pages = new Map<number, EdgeLines>(), cut = ctx.styles.borderFill.get(tbl.getAttribute("borderFillIDRef") ?? "")?.cut
  /** 칸마다 처음 놓인 차례와 끝난 차례. 되풀이한 머리 행은 잘린 것이 아니다 */
  const span = new Map<CellFrame["c"], [number, number]>()
  if (cut !== undefined) for (const { c, part, head } of frames) if (!head) {
    const [from, to] = span.get(c) ?? [part, part]
    span.set(c, [Math.min(from, part), Math.max(to, part)])
  }
  /** 되풀이한 머리 행이 끝나는 자리. 그 바로 아래 칸은 위 변도 나눔선도 긋지 않는다
   *  (한컴 PDF: 머리 행의 아래 변과 선이 다른 2,428칸 가운데 2,406칸이 머리 행의 선만, 나머지는 다른 선과 겹쳐 가리지 못했다) */
  const headEnd = new Map<number, number>()
  for (const { part, head, y, h } of frames) if (head) headEnd.set(part, Math.max(headEnd.get(part) ?? 0, y + h))
  for (const f of frames) {
    const bf = f.c.bfId != null ? ctx.styles.borderFill.get(f.c.bfId) : undefined
    if (!bf) continue
    const diag = diagonalSvg(bf, f)
    if (diag) { ctx.page = f.page; emit(ctx, diag) }
    let lines = pages.get(f.page)
    if (!lines) pages.set(f.page, lines = new EdgeLines())
    const [from, to] = span.get(f.c) ?? [f.part, f.part]
    addBoxEdges(lines, from === to ? bf : { ...bf, top: f.part > from ? cut ?? undefined : bf.top, bottom: f.part < to ? cut ?? undefined : bf.bottom }, f, Math.abs(f.y - (headEnd.get(f.part) ?? Infinity)) > 1)
  }
  for (const [page, lines] of pages) { ctx.page = page; for (const s of lines.lines()) emit(ctx, s) }
  for (const z of zoneFrames(tbl, frames, ctx)) {
    const lines = new EdgeLines()
    addBoxEdges(lines, z.bf, z, z.top, z.bottom)
    ctx.page = z.page
    for (const s of lines.lines()) emit(ctx, s)
    const diag = diagonalSvg(z.bf, z)
    if (diag) emit(ctx, diag)
  }
}
