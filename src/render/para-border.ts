/**
 * 문단 테두리·배경(hh:border). 글보다 먼저 그려 글 아래에 놓인다.
 *
 * 상자는 문단이 놓인 쪽·단마다 하나다. 같은 판 한컴 PDF 에서 잰 자리:
 *  - 좌우: ignoreMargin 0 이면 단 폭 ± 간격이고 문단 여백은 보지 않는다(exam_kor: 여백 8.5pt 문단의 상자가 단 왼쪽 87.9~오른쪽 405.3).
 *    1 이면 문단 글 영역 ± 간격(hwpspec 15쪽: 여백 35·20pt 문단이 101.3~508.3)
 *  - 위: 첫 줄 위 − 간격. 0 은 문단 위 간격도 상자 안이고(온새미로 4쪽: 120.8 = 128.8 − 8.0) 1 은 아니다(온새미로 11쪽: 533.0 = 541.5 − 8.5)
 *  - 아래: 0 은 마지막 줄의 줄 간격·문단 아래 간격까지(exam_eng 8쪽: 630.1 = 622.8 + 5.2 + 2.0), 1 은 마지막 줄 아래까지(hwpspec 15쪽: 418.4 = 412.8 + 5.7)
 *  - 쪽·단에서 갈린 자리에는 선이 없고(exam_kor 2·6쪽), 개체 옆으로 좁아진 줄에서도 상자는 단 폭 그대로다(21_언어 14쪽)
 *  - 테두리 연결(connect)인 이웃 문단은 모양이 같으면 상자 하나다. 서식 번호는 달라도 된다(exam_kor 8쪽: 7·8번)
 * 간격은 줄 자리를 옮기지 않는다(저장된 이웃 문단 2,847쌍 가운데 2,827쌍이 간격 없이 맞물리고, 나머지 20쌍은 사이에 표·개체가 있다).
 */

import { boxFillSvg } from "./fill-paint.js"
import type { ParaBorder, RenderBorderFill, RenderParaGeom } from "./head-styles.js"
import { EdgeLines } from "./line-style.js"
import { ln, columnAt, columnLeft, columnWidth, type Seg } from "./para-model.js"
import { emit, type Ctx } from "./svg-content.js"
import { addBoxEdges } from "./table-borders.js"

interface ParaFrame { g: RenderParaGeom; border: ParaBorder; bf: RenderBorderFill }

/** 문단의 테두리·배경. 그릴 선도 면도 없으면 undefined */
function frameOf(p: Element | null, ctx: Ctx): ParaFrame | undefined {
  const g = p ? ctx.styles.paraGeom.get(p.getAttribute("paraPrIDRef") ?? "") : undefined, border = g?.border
  const bf = border && ctx.styles.borderFill.get(border.fillId)
  return g && border && bf && (bf.fill || bf.brush || bf.left || bf.right || bf.top || bf.bottom) ? { g, border, bf } : undefined
}

/** 바로 앞·뒤 문단. 사이에 다른 요소가 있으면 null */
function beside(p: Element, dir: "previousSibling" | "nextSibling"): Element | null {
  let e = p[dir]
  while (e && e.nodeType !== 1) e = e[dir]
  return e && ln(e as Element) === "p" ? e as Element : null
}

const look = (b: RenderBorderFill): string => JSON.stringify([b.left, b.right, b.top, b.bottom, b.fill, b.brush])

/** 두 문단이 상자 하나를 함께 쓰는가 */
function shares(a: ParaFrame, b: ParaFrame | undefined): boolean {
  return !!b && a.border.connect && b.border.connect && a.border.ignoreMargin === b.border.ignoreMargin && (a.bf === b.bf || look(a.bf) === look(b.bf))
}

/** @param segPages 줄마다의 쪽(최상위 문단). 없으면 모두 ctx.page */
export function drawParaBorder(p: Element, segs: Seg[], ox: number, oy: number, areaW: number, ctx: Ctx, depth: number, segPages?: number[]): void {
  const own = frameOf(p, ctx)
  if (!own) return
  const { g, border: b, bf } = own, page0 = ctx.page
  const next = frameOf(beside(p, "nextSibling"), ctx), joinsPrev = shares(own, frameOf(beside(p, "previousSibling"), ctx)), joinsNext = shares(own, next)
  const cols = depth === 0 ? ctx.cols : undefined
  const colOf = (s: Seg): number => cols ? columnAt(cols, s.horzpos) : 0
  const pageOf = (i: number): number => segPages?.[i] ?? page0
  for (let i = 0, k = 0; i < segs.length; i = k + 1) {
    const s = segs[i], first = i === 0
    for (k = i; k + 1 < segs.length && pageOf(k + 1) === pageOf(i) && colOf(segs[k + 1]) === colOf(s) && segs[k + 1].vertpos >= segs[k].vertpos;) k++
    const e = segs[k], last = k === segs.length - 1, gap = e.spacing ?? 0
    // 칸·글상자 문단은 저장된 줄 폭에서 구한다(칸 안 다단·다음 단으로 옮긴 칸도 제자리)
    const [x, w] = cols ? [ox + columnLeft(cols, colOf(s)), columnWidth(cols, colOf(s))] : depth === 0 ? [ox, areaW] : [ox + s.horzpos - g.marginLeft, s.horzsize + g.marginLeft + g.marginRight]
    const x0 = x - b.left + (b.ignoreMargin ? g.marginLeft : 0), x1 = x + w + b.right - (b.ignoreMargin ? g.marginRight : 0)
    if (x1 <= x0) continue
    // 쪽·단 맨 위로 온 문단은 위 간격이 줄 자리에 없다
    const before = first && (joinsPrev || !b.ignoreMargin) ? Math.min(g.spaceBefore, Math.max(0, s.vertpos)) : 0
    const y0 = s.vertpos - before - (first && !joinsPrev ? b.top : 0)
    const y1 = e.vertpos + e.textheight + (!last ? gap : joinsNext ? gap + g.spaceAfter : b.bottom + (b.ignoreMargin ? 0 : gap + g.spaceAfter))
    const box = { x: x0, y: oy + y0, w: x1 - x0, h: y1 - y0 }
    ctx.page = pageOf(i)
    // 상자를 함께 쓰는 문단도 배경은 제 간격까지 칠해 이웃과 겹친다(hwpctl 14쪽). 간격이 0 이면 맞닿은 자리가 가는 줄로 보이지 않게 뒤 문단 배경 아래로 0.3pt 더 칠한다
    const up = first && joinsPrev ? b.top : 0, down = last && next ? Math.max(joinsNext ? b.bottom : 0, next.bf.fill ? 30 : 0) : 0
    const fill = boxFillSvg(bf, { ...box, y: box.y - up, h: box.h + up + down }, ctx.paint)
    if (fill) emit(ctx, fill)
    const lines = new EdgeLines()
    addBoxEdges(lines, bf, box, first && !joinsPrev, last && !joinsNext)
    for (const l of lines.lines()) emit(ctx, l)
  }
  ctx.page = page0
}
