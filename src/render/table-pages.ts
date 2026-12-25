/**
 * 쪽을 넘는 본문 표의 행 배치 — 표 그리기(drawTable)와 쪽 프리패스가 같은 계획을 쓴다.
 * 행 바닥이 본문 바닥을 넘으면: 칸 안 나눔(pageBreak=CELL) 표는 행을 칸 줄 경계에서 갈라 남은 줄을 다음 쪽 맨 위(머리 행 아래)에,
 * 그 밖의 표는 그 행부터 다음 쪽으로 넘긴다. 쪽마다 적어도 한 행(조각)은 놓는다. 칸을 가르는 규칙은 reflow 와 같다 —
 * 칸마다 (칸 위 여백 + 줄 바닥) ≤ 남은 높이 − 칸 아래 여백 인 줄까지 이 쪽, 남은 줄에 칸 위아래 여백을 더한 높이가 다음 쪽 조각.
 */

import { elements, ln, num, findFirst, cellColumns, cellContentExtent, cellHasText, startsColumnZone, measureTableHeight, measureTableRowHeights, cellsByRow, rowGroupEnds, reflowedParas, cutPartStarts, collectCells, captionOf, captionExtra, type CellModel } from "./para-model.js"
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { subFloatBottoms, type SubFloat } from "./reflow-tables.js"
import { maxOf, minOf } from "./layout.js"
import { headerRowCount } from "../hwp-table-page.js"
import { ROW_CARRY_MIN, cutSpare, rowShares, spanLineStarts } from "./row-shares.js"

/**
 * 행 하나가 한 쪽에 놓인 조각 — page 는 표 시작 쪽에서 센 쪽 차이, y 는 절대 위치. range 는 칸마다 이 조각에 그릴 내용 vertpos [from, to).
 * place 는 이 조각에 옮겨 그릴 칸 안 떠 있는 개체의 위(절대 y). 세로 가운데·아래 칸이면 그리기가 조각 안에서 맞춘 만큼 내린다
 */
/** cross: 이 조각에서 쪽을 넘는 칸 안 표의 앵커 줄과, 그 표가 이 쪽에서 끝나는 자리(조각 바닥 + 바깥 아래 여백, 절대 y). 칸 세로 정렬이 그 자리까지를 내용으로 본다 */
export interface RowPiece { page: number; y: number; h: number; range?: Map<Element, [number, number]>; place?: Map<Element, number>; cross?: Map<Element, number> }

/**
 * 칸 문단의 겹치지 않는(allowOverlap=0) 떠 있는 문단 기준 개체 — 위 오프셋(음수는 0)과 바깥 여백 포함 높이.
 * 본문(squareStackTops)과 같이 가로로 겹치는 앞 개체 아래로만 쌓인다: 앞 개체와 가로로 겹치지 않는 개체가 있으면 쌓기가 아니다(빈 목록) —
 * 한컴 PDF: 칸 하나에 가로로 나란한 사진 세 장(가로 254·12436·25113)이 한 줄 띠로 2쪽, 아래로 쌓아 3쪽이던 것
 */
function stackedFloats(c: CellModel): Array<{ el: Element; vo: number; h: number; omT: number }> {
  const out: Array<{ el: Element; vo: number; h: number; omT: number }> = []
  const xs: Array<[number, number]> = []
  for (const p of c.sub ? elements(c.sub) : []) if (ln(p) === "p") for (const run of elements(p)) if (ln(run) === "run") for (const o of elements(run)) {
    if (ln(o) !== "pic") continue
    const pos = findChildByLocalName(o, "pos")
    if (!pos || pos.getAttribute("treatAsChar") === "1" || (pos.getAttribute("vertRelTo") ?? "PARA") !== "PARA" || pos.getAttribute("allowOverlap") !== "0") continue
    const wrap = o.getAttribute("textWrap") ?? "TOP_AND_BOTTOM"
    if (wrap !== "SQUARE" && wrap !== "TOP_AND_BOTTOM") continue
    const om = findChildByLocalName(o, "outMargin"), raw = num(pos, "vertOffset")
    out.push({ el: o, vo: Math.max(0, raw >= 2 ** 31 ? raw - 2 ** 32 : raw), h: num(findChildByLocalName(o, "sz"), "height") + num(om, "top") + num(om, "bottom"), omT: num(om, "top") })
    const ho = num(pos, "horzOffset"), x0 = ho >= 2 ** 31 ? ho - 2 ** 32 : ho
    xs.push([x0, x0 + num(om, "left") + num(findChildByLocalName(o, "sz"), "width") + num(om, "right")])
  }
  if (xs.some(([a, b], k) => k > 0 && !xs.slice(0, k).some(([p, q]) => p < b && a < q))) return []
  return out
}

/** 쪽을 넘는 칸 안 표 바로 뒤, 그 표가 끝나는 쪽의 좌표로 저장된 줄. vertpos 가 되돌아가지 않아도 다음 부분의 첫 줄이다(planRows 가 표 자리를 보고 정한다) */
const afterCross = new WeakSet<Element>()

/**
 * 칸 subList 최상위 문단 줄 — 연속 좌표 [위, 아래]와 그 줄. 한컴이 이미 칸을 쪽에서 갈라 저장한 칸은 줄 vertpos 가 다음 쪽 기준 0 으로
 * 되돌아간다(한컴 저장본: 20020 → 0) — 되돌아가는 곳마다 앞 줄 끝(+간격)에 잇는다. 첫 줄(vertpos 0)만 앞 쪽에 남기고 가른 칸은
 * 다음 줄도 0 이라 되돌아가지 않는다 — 같은 vertpos 가 같거나 왼쪽 가로 위치에서 다시 오면 그것도 쪽 나눔이다(본문 쪽 판정과 같다)
 */
export function cellLineBoxes(c: CellModel, bodyH?: number): Array<{ seg: Element; top: number; bottom: number; part: number; origin: number }> {
  const out: Array<{ seg: Element; top: number; bottom: number; part: number; origin: number }> = []
  let shift = 0, prevV = Number.NEGATIVE_INFINITY, prevH = 0, prevSavedEnd = 0, prevEnd = 0, part = 0
  // 칸 안 다단은 되돌아감이 다음 단이다 — 쪽 나눔으로 잇지 않는다
  const cols = cellColumns(c.sub)
  /** 앞 문단에 앵커한 위아래 배치 표의 저장 바닥(문단 첫 줄 + 오프셋 + 높이) — 다음 문단 첫 줄이 그보다 위면 표가 쪽을 넘어 그 끝 쪽에 저장된 줄이다 */
  let floatBottom = Number.NEGATIVE_INFINITY
  // 본문 표 칸만 — 칸 안 표의 칸은 바깥 칸 조판에 따른다
  let nestedCell = false
  for (let a = c.el.parentNode as Element | null; a; a = a.parentNode as Element | null) if (a !== c.el && a.nodeType === 1 && ln(a) === "tc") { nestedCell = true; break }
  for (const p of c.sub ? elements(c.sub) : []) if (ln(p) === "p") {
    const lsa = findChildByLocalName(p, "linesegarray")
    let first = true, pTop = 0
    // 칸 첫 문단이 아닌 단 정의 문단은 줄을 0 부터 다시 센다 — 되돌아가도 같은 쪽 앞 줄 아래(para-model startsColumnZone)
    const zone = out.length > 0 && startsColumnZone(p)
    for (const sg of lsa ? elements(lsa) : []) if (ln(sg) === "lineseg") {
      const v = num(sg, "vertpos"), hz = num(sg, "horzpos")
      // 앞 줄이 그 자리에서 끝났으면(간격 음수로 겹친 빈 문단) 같은 vertpos 라도 쪽 나눔이 아니다
      if ((v < prevV || (v === prevV && hz <= prevH && prevSavedEnd > v)) && !cols) { shift = prevEnd - v; if (!(zone && first)) part++ }
      // 앞 문단의 쪽을 넘는 떠 있는 표 바닥보다 위에 저장된 다음 문단 첫 줄은 그 표가 끝나는 쪽의 줄이다 — 되돌아가지 않아도 쪽 나눔
      // (같은 판 한컴 PDF: 별표 틀 칸 안 75·67·40행 표 뒤 문단 32865·63726·72077 이 각 표가 끝나는 쪽 — 같은 쪽으로 보면 6쪽이 겹쳤다)
      else if ((!nestedCell && bodyH !== undefined && floatBottom > bodyH && first && !cols && v >= prevV && v < floatBottom - 1000) || afterCross.has(sg) || cutPartStarts.has(sg)) { shift = prevEnd - v; part++ }
      // 문단 영역 위 = 앞 줄 끝(글 있는 앵커 문단은 첫 줄이 표 아래로 밀려 저장된다)
      if (first) pTop = prevSavedEnd > 0 && prevSavedEnd <= v ? prevSavedEnd : v
      first = false
      prevV = v
      prevH = hz
      // 줄 높이는 textheight 다. 글자처럼 취급하는 개체가 다음 줄로 간 줄은 vertsize 에 개체 높이가 남아 있다(reflow 의 줄 높이와 같은 규칙)
      const lineH = num(sg, "textheight", num(sg, "vertsize"))
      prevSavedEnd = v + lineH + num(sg, "spacing")
      const top = v + shift, bottom = top + lineH
      prevEnd = bottom + num(sg, "spacing")
      // origin = 이 부분(쪽)의 저장 좌표 0 의 연속 좌표 — 쪽 안 줄 위치는 저장 vertpos 그대로(앞 간격 포함)
      out.push({ seg: sg, top, bottom, part, origin: shift })
    }
    floatBottom = Number.NEGATIVE_INFINITY
    for (const run of elements(p)) if (ln(run) === "run") for (const o of elements(run)) {
      if (ln(o) !== "tbl" || (o.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") !== "TOP_AND_BOTTOM") continue
      const pos = findChildByLocalName(o, "pos")
      if (!pos || pos.getAttribute("treatAsChar") === "1" || (pos.getAttribute("vertRelTo") ?? "PARA") !== "PARA") continue
      // 한컴이 쪽에서 가른 표는 sz 에 첫 쪽 조각만 적는다 — 잰 높이가 sz 보다 크게 자란 표만 쪽을 넘는 표로 본다
      const om = findChildByLocalName(o, "outMargin"), vo = num(pos, "vertOffset"), sz = num(findChildByLocalName(o, "sz"), "height"), full = measureTableHeight(o)
      const top = pTop + (vo < 2 ** 31 ? vo : 0) + num(om, "top")
      // 첫 행이 이 쪽에 안 들면 표째 다음 쪽으로 가고 뒤 글은 이 쪽에 남는다 — 그때는 쪽 나눔이 아니다. 칸 안 나눔 표는 첫 행도 칸 줄에서 갈려 표째 옮기지 않는다
      // (한컴 저장본: 칸 하나짜리 1행 부속서 표가 다섯 쪽에 걸친 뒤 다음 문단이 표 끝 쪽 다음 쪽 — 다시 짠 줄 43882 가 앞 줄 500 보다 아래라도 쪽 나눔)
      if (full > sz + 1000 && (bodyH === undefined || o.getAttribute("pageBreak") === "CELL" || top + (measureTableRowHeights(o)[0] ?? 0) <= bodyH)) floatBottom = Math.max(floatBottom, top + full + num(om, "bottom"))
    }
  }
  return out
}
/**
 * 칸 줄에 앵커한 표가 쪽을 넘으면 뒤 문단 첫 줄은 그 표가 끝나는 쪽의 좌표로 저장된다. 표가 끝나는 자리(바깥 아래 여백까지)와 같은 자리에 저장된 줄과,
 * 표를 가르지 않은 바닥보다 위인데 앵커 쪽에 두면 쪽 바닥을 넘는 줄을 afterCross 에 적는다(칸 나눔 표가 쪽을 넘는 633개 문서에서 그런 표 뒤 줄 45곳 중 27곳이
 * 표가 끝나는 자리와 2 안. rhwp issue1921 86712 한컴 2024 PDF 26·27쪽: 26쪽에서 시작한 칸 안 표 42882 뒤 줄 3482 는 27쪽 표 나머지 아래. 앞 쪽 줄로 읽어
 * 표 위에 겹쳐 그리고 27쪽 칸 틀이 1300 짧았다). top 은 첫 부분 칸 내용 위, contTop 은 이어진 쪽 칸 내용 위, bottom 은 칸 내용의 맨 아래
 */
function markAfterCross(c: CellModel, top: number, contTop: number, bottom: number, bodyH: number, floatSpan: CellFloatSpan): void {
  /** 표를 품은 문단(줄 배열로 찾는다)과 그 가장 높은 표 */
  const high = new Map<Node | null, number>()
  for (const p of c.sub ? elements(c.sub) : []) if (ln(p) === "p") {
    const h = elements(p).flatMap(r => ln(r) === "run" ? elements(r).filter(o => ln(o) === "tbl") : []).map(t => measureTableHeight(t))
    if (h.length) high.set(findChildByLocalName(p, "linesegarray"), maxOf(h))
  }
  if (!high.size) return
  for (const b of cellLineBoxes(c, bodyH)) afterCross.delete(b.seg)
  const bs = cellLineBoxes(c, bodyH)
  let found = false
  for (let j = 0; j + 1 < bs.length; j++) {
    const b = bs[j], next = bs[j + 1], h = high.get(b.seg.parentNode)
    if (h === undefined || next.part !== b.part || next.seg.parentNode === b.seg.parentNode || next.top >= b.top + h - 1000) continue
    // 쪽 안 자리는 저장 vertpos 그대로다. 찾은 줄부터는 다음 부분이라 이어진 쪽 기준
    const from = b.part || found ? contTop : top, v = num(next.seg, "vertpos")
    const f = floatSpan(b.seg, from + num(b.seg, "vertpos"), contTop, bottom)
    if (!f?.pages || (Math.abs(contTop + v - f.ends[f.pages]) > 100 && from + v + num(next.seg, "vertsize") <= bottom)) continue
    afterCross.add(next.seg); found = true
  }
}

/** 칸 끝 줄 하나만 캐시가 다음 쪽에 되돌려 저장했으면 그 줄 몫(앞 줄 바닥에서 끝 줄 바닥까지 + 칸 위아래 여백), 아니면 0 */
function lastLineGap(c: CellModel, bodyH?: number): number {
  const bs = cellLineBoxes(c, bodyH), n = bs.length
  return n >= 2 && bs[n - 1].part === 1 && bs[n - 2].part === 0 ? bs[n - 1].bottom - bs[n - 2].bottom + c.marginT + c.marginB : 0
}
function cellLines(c: CellModel, bodyH?: number): [number, number][] {
  return cellLineBoxes(c, bodyH).map(b => [b.top, b.bottom])
}

/** 칸 안에 띄워 놓는 그림·도형 요소 */
const FLOAT_SHAPES = new Set(["pic", "rect", "ellipse", "arc", "polygon", "curve", "container", "ole", "chart"])

/** 개체 상자(바깥 여백과 캡션까지) 위에서 개체 위까지 */
const leadOf = (el: Element): number => { const cap = captionOf(el); return num(findChildByLocalName(el, "outMargin"), "top") + (cap?.side === "TOP" ? cap.h + cap.gap : 0) }

/** 칸 줄에 앵커해 쪽에서 갈리지 않는 그림·도형. 상자 위(위 오프셋 뒤)·바닥은 바깥 여백과 캡션까지, 앵커 줄 위, 줄을 아래로 밀었나 */
interface CellPic { el: Element; top: number; bottom: number; anchor: number; pushed: boolean }

/**
 * 칸 문단에 앵커한 문단 기준 위아래 배치·어울림 그림과 도형(글자처럼 아님)의 상자. 한컴은 그림을 쪽에서 가르지 않고, 앵커 줄이 드는 쪽에 그림이 안 들면
 * 그림만 다음 쪽 조각 맨 위로 옮긴다(planRows). all 이 아니면 저장 줄이나 칸 저장 높이가 품은 그림은 뺀다
 * (쪽 프리패스 hwp-table-lines cellLines 와 같은 판정. rhwp issue8627 한컴 2020 PDF: 쪽 바닥 1×2 표 칸의 라벨 줄 넷은 1쪽, 칸 저장 높이 14897 을
 * 넘는 그림 11595 는 2쪽. 행째 다음 쪽으로 옮기면 라벨이 2쪽이었다)
 */
function cellPics(c: CellModel, boxes: LineBox[], all: boolean): CellPic[] {
  const out: CellPic[] = [], at = new Map(boxes.map((b, i) => [b.seg, i] as const))
  for (const f of c.sub ? subFloatBottoms(c.sub, true) : []) {
    const i = at.get(f.seg!)
    if (i === undefined || !FLOAT_SHAPES.has(ln(f.obj))) continue
    const b = boxes[i], raw = num(b.seg, "vertpos"), pushed = f.v0 < raw, base = b.top - raw + f.v0, bottom = base + f.bottom - f.v0
    if (!all) {
      let j = i + 1
      while (j < boxes.length && boxes[j].seg.parentNode === b.seg.parentNode) j++
      const next = boxes[j]
      if (pushed || (next && f.obj.getAttribute("textWrap") !== "SQUARE" ? num(next.seg, "vertpos") - raw >= bottom - base - 100 : c.h + 100 >= f.bottom + c.marginT + c.marginB)) continue
    }
    out.push({ el: f.obj, top: bottom - f.carry, bottom, anchor: b.top, pushed })
  }
  return out
}

/**
 * @param rowH 행 높이(그리기와 같은 값)
 * @param ty 표 위(절대), MT·BODY_H 본문 위·높이. BODY_H 0 이면 나누지 않는다
 * @returns 행마다 조각 목록
 */
/**
 * 갈린 칸 줄(seg, 그 줄 위 절대 y)에 앵커한 떠 있는 표가 쪽을 넘으면 그 표 마지막 조각의 쪽 차이와 바닥(절대), 쪽마다 조각 바닥 + 바깥 아래 여백(ends).
 * contMT 는 이어진 쪽에서 그 칸 내용이 시작하는 자리(바깥 표의 이어진 쪽 위 + 칸 위 여백). 안쪽 표는 거기서 다시 시작한다.
 * bottom 은 쪽마다 칸 내용이 내려갈 수 있는 맨 아래(바깥 표 조각의 맨 아래 − 칸 아래 여백)
 */
export type CellFloatSpan = (seg: Element, top: number, contMT: number, bottom: number) => { pages: number; endY: number; ends: number[]; el?: Element } | undefined

/** 아래 캡션 표가 캡션을 그리지 않는 쪽에서도 비워 두는 캡션 자리(줄 + 간격). 글자처럼 취급하는 표는 0 */
function captionBelow(tbl: Element): number {
  const cap = captionOf(tbl)
  return cap?.side === "BOTTOM" && findChildByLocalName(tbl, "pos")?.getAttribute("treatAsChar") !== "1" ? cap.h + cap.gap : 0
}

/**
 * 내용이 bottom 까지 내려갈 수 있는 자리(본문 바닥, 갈린 칸 안이면 칸 내용 맨 아래)에서 표 조각이 끝날 수 있는 맨 아래. 한컴은 표 바깥 아래 여백과
 * 아래 캡션 자리를 빼고 101(칸 높이 고정 표는 2)을 더 비운다(칸 나눔 표가 쪽을 넘는 633개 문서의 한컴 PDF: 그 자리에서 끝난 쪽이 고정 아닌 표 1,463·
 * 고정 표 461, 바깥 아래 여백 바로 위에서 끝난 쪽은 1. 갈린 칸 안의 표가 쪽을 넘으면 안쪽 표가 한 번 더 비워 바깥 틀도 그만큼 위에서 끝난다)
 */
export function tableCutBottom(tbl: Element, bottom: number): number {
  return bottom - num(findChildByLocalName(tbl, "outMargin"), "bottom") - captionBelow(tbl) - cutSpare(tbl)
}

type LineBox = ReturnType<typeof cellLineBoxes>[number]
/** 칸 줄 b 에 앵커한 개체 f 의 바닥(연속 좌표). 개체에 밀린 줄이면 개체는 줄 위에서 끝나고, 그 줄이 개체가 끝나는 쪽의 좌표면 개체는 부분 맨 위부터다 */
export function floatEnd(f: SubFloat, b: LineBox): number {
  return Math.max(b.top + f.bottom - num(b.seg, "vertpos"), b.origin + f.bottom - f.v0)
}
/** 칸 저장 부분의 줄에 앵커한 위아래 배치 개체: 앵커 줄과 그 위·바닥, 개체 바닥(연속 좌표), 다음 쪽으로 옮겨 갈 때 차지하는 높이, 행이 갈리는 표인가 */
interface PartFloat { el: Element; seg: Element; top: number; end: number; bottom: number; carry: number; tbl: boolean }

/**
 * 칸 줄을 저장 부분마다 모은다. cellLineBoxes 줄은 부분 차례대로(부분 번호가 줄지 않는다)라 한 번 훑으면 된다. 부분마다 filter 하면
 * 줄 수 × 부분 수였다(되돌아가는 줄 3만 2천 개 칸 6초). 빈 부분은 빈 목록
 */
function linesByPart(bs: LineBox[]): LineBox[][] {
  const out: LineBox[][] = []
  for (const b of bs) (out[b.part] ??= []).push(b)
  for (let k = 0; k < out.length; k++) out[k] ??= []
  return out
}

/** 부분 k 뒤 첫 줄: bs.find(b => b.part > k) 와 같다 */
function firstAfterPart(parts: LineBox[][], k: number): LineBox | undefined {
  for (let j = k + 1; j < parts.length; j++) if (parts[j].length) return parts[j][0]
  return undefined
}

/**
 * 여러 행 칸의 저장 부분(칸 줄 vertpos 되돌아감) 경계 행 — 부분마다 그 높이(+칸 여백)를 채운 다음 행에서 다음 부분이 시작한다.
 * 부분 높이를 채우는 행 경계가 칸 안에 없으면 버린다
 */
export function spanPartRows(cells: CellModel[], rowY: number[], bodyH?: number): Set<number> {
  const out = new Set<number>()
  for (const c of cells) {
    if (c.rs < 2) continue
    const bs = cellLineBoxes(c, bodyH)
    const parts = bs.length ? bs[bs.length - 1].part : 0
    const byPart = linesByPart(bs)
    let s = c.ra
    for (let k = 0; k < parts; k++) {
      const inK = byPart[k] ?? []
      if (!inK.length) break
      const ext = maxOf(inK.map(b => b.bottom)) - inK[0].origin + c.marginT + c.marginB
      let r = s + 1
      while (r < c.ra + c.rs && rowY[r] - rowY[s] < ext - 100) r++
      if (r >= c.ra + c.rs) break
      out.add(r); s = r
    }
  }
  return out
}

/**
 * 쪽을 넘는 여러 행 칸의 저장 부분(칸 줄 vertpos 되돌아감)마다 시작하는 칸 틀 차례(0 부터) — tops 는 칸 틀마다 위(절대). 부분 줄에 앵커한 떠 있는 표가
 * 쪽을 넘으면 다음 부분은 그 표가 끝나는 틀부터, 표 끝보다 위에 저장된 다음 부분이면 그다음 틀(한 행 칸 나눔과 같은 판정. rhwp issue10187 pps
 * 한컴 2024 PDF 18~22쪽: 12행 병합 칸의 39행 표가 18~21쪽, 다음 부분 "【별표 2】" 는 22쪽. 부분 k 를 k 번째 틀에 두면 19쪽에 표와 겹쳤다)
 */
export function spanPartStarts(c: CellModel, bs: ReturnType<typeof cellLineBoxes>, tops: number[], floatSpan: CellFloatSpan | undefined, cutBottom: number): number[] {
  // 부분마다 첫 줄 자리(줄은 부분 차례대로 이어진다). 부분마다 모든 줄을 다시 훑으면 되돌아감이 많은 칸에서 줄 수의 제곱이었다
  const firsts: number[] = []
  bs.forEach((b, i) => { if (b.part === firsts.length) firsts.push(i) })
  const out = [0]
  for (let k = 1; k < firsts.length; k++) {
    const at = out[k - 1], nb = bs[firsts[k]]
    let next = at + 1
    if (floatSpan && at < tops.length) for (let i = firsts[k - 1]; i < firsts[k]; i++) {
      const b = bs[i], f = floatSpan(b.seg, tops[at] + c.marginT + b.top - b.origin, (tops[at + 1] ?? tops[at]) + c.marginT, cutBottom - c.marginB)
      if (f && f.pages > 0) next = Math.max(next, at + f.pages + ((tops[at + f.pages] ?? tops[tops.length - 1]) + c.marginT + nb.top - nb.origin < f.endY - 100 ? 1 : 0))
    }
    out.push(next)
  }
  return out
}

/**
 * 쪽을 넘는 여러 행 칸이 쪽마다 그리는 글의 범위(연속 좌표 [부터, 까지)). tops 는 쪽마다 칸 틀 위. 갈라 저장한 칸은 저장 부분대로, 아니면 줄 바닥이
 * cutBottom 안에 드는 줄까지 그 쪽이다(rhwp rowspan-band-fit 한컴 2020 PDF 6·7쪽: 네 행 병합 칸 "라벨1~5" 가운데 셋이 6쪽, 둘이 7쪽. 다섯을 모두 6쪽에 두어
 * 쪽 밖까지 그렸다). 글이 첫 쪽에 다 들면 다음 쪽은 빈 틀이다(같은 판 PDF: 네 행 칸 "2.4 광커플러" 가 앞 쪽 몫 가운데)
 */
export function spanTextRanges(c: CellModel, bs: LineBox[], tops: number[], floatSpan: CellFloatSpan | undefined, cutBottom: number): Array<[number, number]> {
  const end = Number.POSITIVE_INFINITY, last = tops.length - 1
  if (!bs.length || bs[bs.length - 1].part === 0) {
    const at = spanLineStarts(c, bs, tops.map(t => cutBottom - t))
    return tops.map((_, i) => [i > 0 ? bs[at[i]]?.top ?? end : 0, i < last ? bs[at[i + 1]]?.top ?? end : end])
  }
  const partTop = (k: number): LineBox | undefined => bs.find(b => b.part === k)
  const start = spanPartStarts(c, bs, tops, floatSpan, cutBottom)
  return tops.map((_, i) => {
    // 이 쪽에서 시작하는 부분. 마지막 쪽 틀은 거기서나 그 뒤에서 시작하는 부분을 다 품는다(부분이 쪽보다 많을 때)
    const k = i === last ? start.findIndex(s => s >= i) : start.indexOf(i)
    return [k < 0 ? end : k === 0 ? 0 : partTop(k)?.origin ?? end, i === last || k < 0 ? end : partTop(k + 1)?.top ?? end]
  })
}

/**
 * 마지막 행 안에서 저장 부분이 갈리는 여러 행 칸: 칸 위에서 마지막 행 위까지가 첫 부분 내용보다 낮아 spanPartRows 가 부분 경계 행을 못 찾는 칸.
 * 부분마다 내용 높이(저장 줄 바닥 − 부분 원점 + 칸 위아래 여백, 마지막 부분은 그 부분 줄에 앵커한 위아래 배치 개체 바닥까지). 부분이 가장 많은 칸 하나
 */
function tailSplitSpan(cells: CellModel[], r: number, rowY: number[], bodyH: number): { c: CellModel; ext: number[] } | undefined {
  let best: { c: CellModel; ext: number[] } | undefined
  for (const c of cells) {
    if (c.rs < 2 || c.ra + c.rs - 1 !== r) continue
    const bs = cellLineBoxes(c, bodyH)
    const parts = bs.length ? bs[bs.length - 1].part : 0
    if (parts === 0) continue
    const ext: number[] = []
    const byPart = linesByPart(bs)
    for (let k = 0; k <= parts; k++) {
      const inK = byPart[k] ?? []
      if (!inK.length) break
      let e = maxOf(inK.map(b => b.bottom)) - inK[0].origin
      if (k === parts && c.sub) {
        const at = new Map(inK.map(x => [x.seg, x] as const))
        for (const f of subFloatBottoms(c.sub)) {
          const b = f.seg ? at.get(f.seg) : undefined
          if (b) e = Math.max(e, floatEnd(f, b) - inK[0].origin)
        }
      }
      ext.push(e + c.marginT + c.marginB)
    }
    if (ext.length !== parts + 1 || rowY[r] - rowY[c.ra] >= ext[0] - 100) continue
    if (!best || ext.length > best.ext.length) best = { c, ext }
  }
  return best
}

/**
 * 갈라 저장한 행의 마지막 부분(k) 줄을 쪽마다 나눈 조각 — 칸마다 줄 바닥 − 조각 시작 + 칸 위아래 여백이 그 쪽 높이(첫 조각 firstAvail, 뒤 조각 contAvail)를
 * 넘는 다시 짠 문단(reflowedParas) 줄에서 다음 조각. 저장 줄은 한컴이 그 쪽에 둔 자리라 가르지 않는다(쪽을 넘는 칸 안 표 아래 저장 줄). 조각마다 칸 범위 [시작, 다음 시작)와 내용 높이(칸 여백 포함). 어느 칸도 한 쪽을 넘지 않으면 undefined
 */
function lastPartChunks(rowCells: CellModel[], byPart: Map<Element, LineBox[][]>, k: number, firstAvail: number, contAvail: number): Array<{ range: Map<Element, [number, number]>; ext: number }> | undefined {
  const per = new Map<Element, Array<{ from: number; bottom: number }>>()
  let n = 1
  for (const c of rowCells) {
    const inK = byPart.get(c.el)?.[k] ?? []
    if (!inK.length) continue
    const cs = [{ from: inK[0].origin, bottom: inK[0].bottom }]
    let avail = firstAvail - c.marginT - c.marginB
    for (const b of inK) {
      const cur = cs[cs.length - 1]
      if (reflowedParas.has(b.seg.parentNode?.parentNode as Element) && b.bottom - cur.from > avail && b.top > cur.from) { cs.push({ from: b.top, bottom: b.bottom }); avail = contAvail - c.marginT - c.marginB }
      else cur.bottom = Math.max(cur.bottom, b.bottom)
    }
    per.set(c.el, cs)
    n = Math.max(n, cs.length)
  }
  if (n === 1) return undefined
  const out: Array<{ range: Map<Element, [number, number]>; ext: number }> = []
  for (let e = 0; e < n; e++) {
    const range = new Map<Element, [number, number]>()
    let ext = 0
    for (const c of rowCells) {
      const cs = per.get(c.el), ch = cs?.[e]
      if (!ch) { range.set(c.el, [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY]); continue }
      range.set(c.el, [ch.from, cs![e + 1]?.from ?? Number.POSITIVE_INFINITY])
      ext = Math.max(ext, ch.bottom - ch.from + c.marginT + c.marginB)
    }
    out.push({ range, ext })
  }
  return out
}

/** 같은 문단에서 앞 위아래 배치 개체 뒤에 앵커한 문단 기준 위아래 배치 표인가 */
export function coAnchoredFollower(tbl: Element): boolean {
  const isTb = (o: Element): boolean => {
    const pos = findChildByLocalName(o, "pos")
    return !!pos && pos.getAttribute("treatAsChar") !== "1" && (pos.getAttribute("vertRelTo") ?? "PARA") === "PARA" && (o.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") === "TOP_AND_BOTTOM"
  }
  const p = tbl.parentNode?.parentNode as Element | null
  if (!p || ln(p) !== "p" || !isTb(tbl)) return false
  let seen = false
  for (const run of elements(p)) if (ln(run) === "run") for (const o of elements(run)) {
    if (o === tbl) return seen
    if ((ln(o) === "tbl" || ln(o) === "pic") && isTb(o)) seen = true
  }
  return false
}

/**
 * 머리 행 반복 표가 이어진 쪽마다 다시 그리는 머리 행 수. parse 쪽 계산(headerRowCount)과 같은 규칙: 맨 위부터 머리 칸이 하나라도 걸친 행
 * (한컴 PDF: 첫 칸만 머리 칸인 244행 맵핑 표도 첫 행째 쪽마다 되풀이. 칸이 다 머리 칸인 행만 세면 되풀이하지 않아 쪽마다 한 행씩 당겨졌다)
 */
export function repeatHeaderRows(tbl: Element, cells: CellModel[], nRows: number): number {
  if (tbl.getAttribute("repeatHeader") !== "1") return 0
  return headerRowCount(nRows, cells.map(c => ({ row: c.ra, rowSpan: Math.min(c.rs, nRows - c.ra), header: c.el.getAttribute("header") === "1" })))
}

/**
 * 쪽 계산이 저장 자리와 다른 쪽·자리로 옮겨 그리는 표. 여러 행 칸을 한컴이 쪽에서 갈라 저장한 부분(저장 자리 기준 쪽 나눔)은 옮긴 자리에서는 맞지 않는다
 * (rhwp issue8480 prism 한컴 2024 PDF 82·83쪽: 앞 표 꼬리 아래로 옮긴 표를 저장 부분대로 갈라 83쪽 아래를 비우고 84쪽으로 넘겨 한 쪽 늘었다)
 */
export const movedTables = new WeakSet<Element>()

/**
 * 앞 표의 바닥에 밀려 저장된 줄에 앵커해 줄 자리까지 내려간 표의 내려간 몫(spaceAboveLine). 한컴은 첫 쪽에 남길 행을 내려가기 전 자리(문단 영역 위 +
 * 세로 오프셋)에서 정한다(hwpspec 한컴 2020 PDF: 줄 자리에서 재면 383 까지 넘치는 행이 첫 쪽에 남았고 483 넘치는 행은 넘어갔다, 위 간격 500).
 * ty = 그 값이 맞는 표 위(다른 자리로 옮겨 그리는 표에는 쓰지 않는다). 세로 가운데·아래로 맞춘 칸에서 쪽을 넘는 칸 안 표도 맞추기 전 자리에서 가르고, 이어진 쪽
 * 조각도 그 쪽 칸 조각이 내려간 만큼(later) 함께 내려간다(18332401 한컴 PDF 4쪽: 가운데 정렬 칸의 안쪽 표 끝 조각과 그 뒤 글이 같이 7.4pt 아래).
 * notes 는 첫 쪽 바닥에서 각주 영역이 차지하는 높이다(noteAreas). 첫 쪽 조각은 그 위에서 끝난다
 */
export const pushedLeads = new WeakMap<Element, { ty: number; lead: number; notes?: number; later?: (page: number) => number }>()

/** 표 위가 ty 일 때 맞는 pushedLeads 값 */
export function pushedLead(tbl: Element, ty: number): { lead: number; notes?: number; later?: (page: number) => number } | undefined {
  const at = pushedLeads.get(tbl)
  return at && Math.abs(at.ty - ty) < 1 ? at : undefined
}

export function planTableRows(tbl: Element, cells: CellModel[], rowH: number[], ty: number, MT: number, BODY_H: number, slack = 0, floatSpan?: CellFloatSpan, nested = false, contMT = MT, bottom = MT + BODY_H): RowPiece[][] {
  const hit = pushedLead(tbl, ty)
  // 첫 쪽에 각주가 있으면 표를 각주 영역만큼 아래에 놓고 정한 뒤 되올린다. 첫 쪽 바닥만 올린 것과 같다. 각주 위로 넘칠 자리는 없다(slack 0)
  const notes = hit?.notes ?? 0
  const plan = (top: number): RowPiece[][] => planRows(tbl, cells, rowH, top + notes, MT, BODY_H, notes ? 0 : slack, floatSpan, nested, contMT, bottom)
  let lead = hit?.lead ?? 0, rows = plan(ty - lead)
  // 그렇게 정한 조각이 줄 자리에서 바깥 아래 여백까지 본문에 들지 않으면 줄 자리에서 다시 정한다(rhwp issue8627 한컴 2020 PDF: 1행 표의 저장 높이가 줄
  // 자리 아래 남은 14897 에 꼭 드는 row461 은 1쪽, 본문이 1 작은 row462 는 표째 2쪽)
  if (lead > 0 && maxOf(rows.flat().filter(q => q.page === 0).map(q => q.y + q.h), 0) + lead + num(findChildByLocalName(tbl, "outMargin"), "bottom") > bottom + (nested ? 1 : 0)) { lead = 0; rows = plan(ty) }
  if (hit) for (const q of rows.flat()) {
    const d = q.page ? hit.later?.(q.page) ?? 0 : lead - notes
    if (!d) continue
    const down = (m: Map<Element, number> | undefined): Map<Element, number> | undefined => m && new Map([...m].map(([el, y]) => [el, y + d]))
    q.y += d; q.place = down(q.place); q.cross = down(q.cross)
  }
  return rows
}

function planRows(tbl: Element, cells: CellModel[], rowH: number[], ty: number, MT: number, BODY_H: number, slack: number, floatSpan: CellFloatSpan | undefined, nested: boolean, contMT: number, pageBottom: number): RowPiece[][] {
  // 갈린 칸 안의 표는 아래 여백으로 넘치지 않는다. 칸 내용 맨 아래(pageBottom)에서 가른다(한컴 PDF: 칸 안 서식 표가 본문 바닥 아래 34pt 를 다음 쪽 맨 위에).
  // 앵커 문단을 다시 짠 표도 조판(splitTableRows)이 본문 바닥에서 갈랐다(rhwp issue8573 picture-cell-page-boundary-empty 한컴 2024 PDF: 저장 줄 없는 20행 표의 끝
  // 행과 뒤 문단이 2쪽. 아래 여백에 두면 뒤 문단이 1쪽 표 위에 겹친다)
  const inline = findChildByLocalName(tbl, "pos")?.getAttribute("treatAsChar") === "1"
  const replaced = !inline && reflowedParas.has(tbl.parentNode?.parentNode as Element) && /^(CELL|TABLE)$/.test(tbl.getAttribute("pageBreak") ?? "")
  if (nested || replaced) slack = 0
  const nRows = rowH.length
  const byRow = cellsByRow(cells, nRows)
  // 아래 캡션 표는 캡션을 그리지 않는 쪽에서도 캡션 자리(줄 + 간격)를 비워 두고 행을 놓는다(한컴 저장본: 아래 캡션 표 첫 쪽 몫 47개 중 44개가 캡션 몫까지
  // 더해 맞고, 더하지 않으면 1개. 한컴 PDF 의 가운데 쪽도 같다: rhwp issue1921 59043 18쪽은 남은 2465 에 1757 행이 들지만 캡션 1050 을 빼면
  // 들지 않아 그 행부터 19쪽). 표 전체가 드는지도 캡션과 바깥 아래 여백까지 본문 안이어야 하고, 아래 여백으로 넘치지 않는다(hwpspec 한컴 2020 PDF
  // 34·35쪽: 본문 바닥을 3500 넘는 5행 표가 캡션째 35쪽 맨 위. 아래 여백에 두면 꼬리말 쪽 번호와 겹친다)
  const cap = captionOf(tbl), capBelow = captionBelow(tbl), cutBottom = tableCutBottom(tbl, pageBottom)
  // 1행 표의 행을 저장 표 높이(sz)로 줄였어도(measureTableRowHeights 의 마지막 행 줄임) 표 위에서 sz 만큼 내려간 자리가 본문 바닥 근처(1000 안)이고
  // 칸 저장 높이가 sz 보다 1000 넘게 크면 sz 는 한컴이 그 행 안을 가른 첫 쪽 몫이다: 줄이지 않은 칸 저장 높이로 잰다(아래 첫 행 몫 판정이 가른다)
  const szH = num(findChildByLocalName(tbl, "sz"), "height"), saved0 = nRows === 1 && !nested ? maxOf(byRow[0].filter(c => c.rs === 1).map(c => c.h), 0) : 0
  if (saved0 > rowH[0] + 1000 && Math.abs(rowH[0] - szH) <= 2 && ty - MT >= 2000 && ty + szH + num(findChildByLocalName(tbl, "outMargin"), "bottom") >= pageBottom - 1000 && ty + szH <= pageBottom + 100) rowH = [saved0]
  const rowY = [0]
  for (const h of rowH) rowY.push(rowY[rowY.length - 1] + h)
  const plain = (): RowPiece[][] => rowH.map((h, r) => [{ page: 0, y: ty + rowY[r], h }])
  // 첫 쪽에서 표 전체가 아래 여백 안에서 끝나면 가르지 않는다(한컴 PDF: 쪽보다 조금 큰 서식 표 하나짜리 문서가 1쪽)
  // 겹치지 않게 쌓이는 칸 안 개체가 행보다 높으면 쌓은 높이로 판정한다(아래 쌓기 조각)
  const stackOver = tbl.getAttribute("pageBreak") === "CELL" && rowH.some((h, r) => {
    const rc = byRow[r].filter(c => c.rs === 1)
    if (rc.length !== 1) return false
    const st = stackedFloats(rc[0])
    return st.length >= 2 && st.reduce((a, f) => a + f.h, 0) > h
  })
  // 칸 안 위아래 배치 그림이 칸 저장 높이 아래로 삐져나온 칸 나눔 표(캐시가 그림 높이를 담지 않음)도 아래 여백으로 넘치지 않는다: 그림은 다음 쪽
  // (parse cellLines 의 그림 줄과 같다. rhwp issue8627 한컴 2020 PDF: 쪽 바닥 1×2 표 칸의 그림 11595 는 2쪽)
  const floatOver = slack > 0 && tbl.getAttribute("pageBreak") === "CELL" && cells.some(c => !!c.sub && subFloatBottoms(c.sub).some(f => !f.rows && f.bottom + c.marginT + c.marginB > c.h + 100))
  if (floatOver || capBelow > 0) slack = 0
  // 그런 표는 행 바닥 + 표 바깥 아래 여백이 본문 바닥 안이어야 이 쪽에 다 놓인다 — 칸 줄 나눔(아래)과 같은 판정
  // (rhwp issue8627 two-save·issue10185 haccp 한컴 2020 PDF: 행 바닥은 본문에 들고 바깥 아래 여백을 더하면 넘친 표가 그 쪽에 다 놓이지 않았다)
  const outBF = nested || replaced || floatOver || capBelow > 0 ? num(findChildByLocalName(tbl, "outMargin"), "bottom") + capBelow : 0
  // 한컴이 칸 줄을 쪽에서 갈라 저장한 표(칸 안 줄 vertpos 가 되돌아감)는 아래 여백으로 넘치지 않는다 — 저장본이 이미 다음 쪽 조각을 적었다
  // (한컴 PDF: 아래 여백 안에서 끝날 서식 표가 칸 줄 되돌아간 자리부터 2쪽)
  if (slack > 0 && ty + rowY[nRows] > pageBottom && ty + rowY[nRows] <= pageBottom + slack && cells.some(c => cellLineBoxes(c, BODY_H).some(b => b.part > 0))) slack = 0
  // 저장 표 높이(sz)가 안쪽 행 경계와 같아도 — 한컴이 첫 쪽 조각만 sz 에 적었다(행 사이에서 가른 표) — 넘침 여유를 주지 않는다
  // (같은 판이 저장·인쇄한 한컴 PDF: sz 71,649 = 26행 경계인 27행 표의 마지막 행이 다음 쪽)
  if (slack > 0 && ty + rowY[nRows] > pageBottom && ty + rowY[nRows] <= pageBottom + slack) {
    const declared = num(findChildByLocalName(tbl, "sz"), "height")
    if (rowY.some((v, k) => k > 0 && k < nRows && Math.abs(v - declared) <= 2)) slack = 0
    // 저장 표 높이가 본문 바닥 근처(1000 안)에서 끝나는 첫 쪽 몫이고 바닥에 걸린 행부터 칸 저장 높이를 넘어 자란 행이 있어도 넘침 여유를 주지 않는다
    // (parse flowTableRows 의 shareCut·splitGrown 과 같은 근거. rhwp issue8480 prism 한컴 2024 PDF 93·94쪽: 2956 에 앵커한 25행 표 저장 54771 =
    // 본문 57828 − 2956 − 101, 끝 행 저장 1366 이 1866 으로 자랐다. 아래 여백까지 그리면 끝 두 행이 꼬리말에 겹치고 쪽이 하나 모자랐다).
    // 자란 행이 없어도 몫 뒤에서 시작하는 행이 둘 이상이면 가른다(rhwp issue9833 농업 직업교육 보고서 한컴 2020 PDF 425·426쪽: 3123 의 42행 표 저장
    // 52578 = 본문 55844 − 3123 − 143, 잰 높이 65543. 아래 여백 14172 까지 그려 끝 여덟 행이 뒤 문단에 겹쳤다). 자란 행 없이 몫 뒤 행이 하나뿐이면
    // 아래 여백 안에 둔다(rhwp issue5941 native-neartop-reset 한컴 2020 PDF 46쪽: 둘째 행 안에서 끝나는 몫, 셋째 행까지 그 쪽)
    const outBS = num(findChildByLocalName(tbl, "outMargin"), "bottom")
    // 저장 행 높이 합보다 작아야 첫 쪽 몫이다 — 크면 한컴이 키운 행으로 잰 표 전체 높이(rhwp issue6854 70833 HWP 한컴 PDF 18쪽: 저장 합 44087 < sz 57631,
    // 아래 여백 안에 한 쪽)
    const savedSum = byRow.reduce((t, rc, r) => t + (rc.some(c => c.rs === 1) ? maxOf(rc.filter(c => c.rs === 1).map(c => c.h), 0) : rowH[r]), 0)
    if (slack > 0 && ty - MT >= 2000 && declared > 0 && declared < rowY[nRows] - 1000 && declared < savedSum - 1000 && ty + declared + outBS >= pageBottom - 1000 && ty + declared <= pageBottom + 100) {
      const crossRow = Math.max(0, rowY.findIndex(v => ty + v > pageBottom) - 1)
      const grown = byRow.some((rc, r) => r >= crossRow && rc.some(c => c.rs === 1) && rowH[r] > maxOf(rc.filter(c => c.rs === 1).map(c => c.h), 0) + 100)
      // 몫이 끝나는 행의 칸이 몫 안에 첫 줄 하나도 못 넣으면(칸 위아래 여백 + 첫 줄 > 몫 끝 − 행 위) 그 행 위에서 갈렸다 — 몫 끝은 앞 행을 쪽 바닥 쪽으로
      // 늘인 자리다(rhwp issue8842 hpv 한컴 2020 PDF 61·62쪽: 16행 표 저장 52211 = 14행까지 51718 + 493, 15·16행은 62쪽 머리 행 아래. issue5941 은
      // 몫이 둘째 행 칸 줄을 품는다(2200))
      let cut = declared
      const inRow = rowY.findIndex((v, k) => k > 0 && v > declared - 2) - 1
      if (inRow > 0 && rowY[inRow] < declared - 2) {
        const one = byRow[inRow].filter(c => c.rs === 1)
        if (one.length && one.every(c => { const b = cellLineBoxes(c, BODY_H)[0]; return !b || c.marginT + b.bottom + c.marginB > declared - rowY[inRow] })) cut = rowY[inRow]
      }
      // 몫이 첫 행 안에서 끝나면 한컴이 그 행 안을 가른 것이다: 남은 행 조각이 다음 쪽(parse shareCut 과 같다. rhwp issue5699 37787 한컴 2020 PDF
      // 13·14쪽: 53851 의 1행 표 저장 18755, 칸 높이 20219. 남은 조각이 14쪽 맨 위라 14쪽이 빈 쪽, 문단 앞 쪽 나눔 제목은 15쪽)
      if (grown || rowY.filter((v, k) => k < nRows && v >= cut - 2).length >= 2 || declared < rowY[1] - 1000) slack = 0
    }
  }
  // 칸이 모두 다시 짠(저장 줄 없는) 문단뿐이고 행이 칸 저장 높이대로(자라지 않음), 표 높이가 저장 높이(sz)와 같은데 본문 바닥을 넘으면 아래 여백에
  // 두지 않는다: 한컴도 그 높이로 새로 짜서 가른다. 아래 여백에 두는 근거(법령 서식)는 한컴이 저장한 표다
  // (rhwp issue8690 float_line_rowspan_infront 한컴 2020 PDF: 쪽 맨 위 14행 표 70000(행 5000)이 본문 65762 를 넘자 끝 행이 2쪽).
  // 나누지 않는 표(NONE)는 한컴도 가르지 않는다(rhwp issue8471 pushed_none 한컴 2020 PDF 3쪽: 본문을 넘는 40행 NONE 표 73960 이 아래 여백까지 한 쪽)
  if (slack > 0 && (tbl.getAttribute("pageBreak") ?? "NONE") !== "NONE" && ty + rowY[nRows] > pageBottom && Math.abs(szH - rowY[nRows]) <= 2
    && cells.every(c => !c.sub || elements(c.sub).filter(e => ln(e) === "p").every(p => reflowedParas.has(p)))
    && byRow.every((rc, r) => { const one = rc.filter(c => c.rs === 1); return !one.length || rowH[r] <= maxOf(one.map(c => c.h), 0) + 2 })) slack = 0
  // 칸을 쪽 나눔으로 저장했고 칸 저장 높이가 표 높이(첫 쪽 조각)보다 크면 표가 이 쪽에 드는 것처럼 보여도 저장 자리에서 가른다
  // (같은 판 한컴 PDF: 칸 121618·표 sz 73897 인 별표 틀 칸 안 둘째 문단의 표가 2쪽 맨 위. 표 높이로 재면 한 쪽에 겹쳐 그렸다).
  // 다시 짜기가 가른 줄은 칸 높이와 상관없이 그 자리다(뒤 쪽 줄이 0 부터라 잰 높이는 한 쪽에 드는 것처럼 보인다). 다시 짠 문단 사이에 남은 저장 줄이
  // 0 으로 되돌아간 것은 쪽 나눔이 아니다(rhwp issue9983 deleted-row 한컴 2024 PDF 17쪽: 7행 표의 저장 줄 하나를 쪽 나눔으로 읽어 빈 조각이 생겼다)
  // 표 바닥이 가른 조각의 바닥(tableCutBottom)과 꼭 같고 끝 행 칸 줄이 되돌아갔으면 저장 높이가 첫 쪽 몫이다(rhwp issue8485 police_university_plan 한컴 2020
  // PDF 71·72쪽: 앞 문단 끝 22600 의 9행 표 29739 가 53006 − 283 − 101 에서 끝나고 끝 행 "<교 통>" 줄은 72쪽. 한 쪽에 드는 표로 보아 72쪽 글 위에 겹쳤다)
  const atCut = Math.abs(ty + rowY[nRows] - cutBottom) <= 2
  const savedParts = tbl.getAttribute("pageBreak") === "CELL" && cells.some(c => c.h > rowY[nRows] || (atCut && c.ra + c.rs === nRows) ? cellLineBoxes(c, BODY_H).some(b => b.part > 0)
    : replaced && cellLineBoxes(c, BODY_H).some(b => cutPartStarts.has(b.seg)))
  // 칸 저장 높이의 두 배 넘게 키운 행이 본문 바닥에 걸리면 아래 여백 안에서 끝나도 가른다(쪽 프리패스 flowTableRows splitGrown 과 같은 판정.
  // rhwp issue1891 86712 HWPX 한컴 PDF 26쪽: 저장 446 인 마지막 행이 칸 안 표로 42428 이 되어 표 아래선이 본문 바닥 밑 17.7pt 에 그려졌다.
  // issue6111 56345 HWP PDF 21쪽도 같다. 1.11배 자란 행은 한컴도 아래 여백에 둔다: issue6854 70833 HWP PDF 18쪽)
  let splitGrown = false
  if (slack > 0 && ty + rowY[nRows] > pageBottom && ty + rowY[nRows] <= pageBottom + slack) {
    const crossRow = Math.max(0, rowY.findIndex(v => ty + v > pageBottom) - 1)
    const rowGrew = (r: number): boolean => {
      const one = byRow[r]?.filter(c => c.rs === 1) ?? []
      if (r < crossRow || r >= nRows || !one.length) return false
      const sv = Math.max(0, ...one.map(c => c.h))
      // 다시 짠(저장 줄 없는) 칸 글로 자란 행만: 캐시가 칸 안을 갈라 저장한 행은 저장 갈림대로 둔다(rhwp issue6111 56345 HWP 한컴 2020 PDF 20·21쪽:
      // 칸 안 표 칸 글 끝 줄을 캐시가 다음 쪽 0 에 저장했다. 행째 가르면 그 칸 글 네 줄이 다 21쪽으로 갔다)
      const reflowed = one.some(c => !!c.sub && Array.from(c.sub.getElementsByTagName("*") as unknown as Element[]).some(e => ln(e) === "p" && reflowedParas.has(e)))
      return rowH[r] > sv + 100 && rowH[r] > 2 * sv && reflowed
    }
    splitGrown = ty + num(findChildByLocalName(tbl, "sz"), "height") <= pageBottom
      ? rowH.some((_, r) => rowGrew(r))
      : rowGrew(crossRow) && byRow[crossRow].some(c => c.rs === 1 && cellLineBoxes(c, BODY_H).length > 1)
  }
  // 본문 바닥에 걸린 행의 칸 안 떠 있는 표가 끝 줄만 되돌려 저장한 칸을 품고 그 표가 쪽을 넘으면(아래 lastLineCut) 아래 여백 안에서 끝나도 가른다 —
  // 칸 틀이 그 표 끝 쪽까지 이어진다(rhwp issue6111 56345 HWP 한컴 2020 PDF 21쪽: 칸 안 1행 표 칸 글 끝 줄 "수는 없음" 만 21쪽. 가르지 않으면 20쪽
  // 바닥 밖까지 그렸다). 칸 안 표가 그냥 쪽을 넘는 것만으로는 가르지 않는다(rhwp 76076 HWP 한컴 2020 PDF 82쪽: 3행 비교 표를 품은 칸 표를 가르면 83쪽)
  let nestedSplit = false
  if (!splitGrown && slack > 0 && floatSpan && ty + rowY[nRows] > pageBottom && ty + rowY[nRows] <= pageBottom + slack && tbl.getAttribute("pageBreak") === "CELL") {
    const contC = contMT + num(findChildByLocalName(tbl, "outMargin"), "top") + rowY[repeatHeaderRows(tbl, cells, nRows)]
    nestedSplit = cells.some(c => c.rs === 1 && ty + rowY[c.ra + 1] > pageBottom && !!c.sub
      && Array.from(c.sub.getElementsByTagName("*") as unknown as Element[]).some(e => ln(e) === "tbl" && collectCells(e).some(nc => lastLineGap(nc, BODY_H) > 0))
      && cellLineBoxes(c, BODY_H).some(b => (floatSpan(b.seg, ty + rowY[c.ra] + c.marginT + b.top, contC + c.marginT, cutBottom - c.marginB)?.pages ?? 0) > 0))
  }
  // 칸 안 표(nested)의 칸 끝 줄 하나만 캐시가 다음 쪽에 저장했고(끝 줄만 되돌림) 표가 이 쪽에 다 들어도 남는 자리가 그 줄 몫(줄 높이 + 앞 줄 간격
  // + 칸 위아래 여백)보다 작으면 그 줄만 다음 쪽으로 가른다 — 흐름(hwp-table-page)의 한 쪽에 드는 갈린 행과 같은 판정. 바깥 칸 아래 여백·표 바깥
  // 여백 몫이 한컴과 다를 수 있는 폭이다(56345: 칸 안 표 바닥 아래 남는 자리 수백에 끝 줄 몫 1952 + 칸 여백)
  const nestedEnd = ty + rowY[nRows] + num(findChildByLocalName(tbl, "outMargin"), "bottom")
  const lastLineCut = nested && tbl.getAttribute("pageBreak") === "CELL" && nestedEnd <= pageBottom && cells.some(c => c.rs === 1 && pageBottom - nestedEnd < lastLineGap(c, BODY_H))
  if (BODY_H <= 0 || (ty + rowY[nRows] + outBF <= pageBottom + slack) && !stackOver && !savedParts && !splitGrown && !nestedSplit && !lastLineCut) return plain()
  // 글자처럼 취급하는 표는 쪽에서 가르지 않는다 — 쪽 맨 위에 있으면 그 쪽에 잘리고(한컴 PDF: 용지를 6567 넘는 인라인 서식 표도 1쪽),
  // 아니면 표째 다음 쪽 맨 위로(한컴 PDF: 앞 표 아래 49105 에 저장된 인라인 표가 다음 쪽에 찍힌다)
  if (inline) {
    // 넘침은 저장된 표 높이(sz)로 판정 — 칸 안 떠 있는 개체까지 잰 높이는 한컴 줄 높이보다 클 수 있다(쪽 영역 밖 그림)
    const declared = num(findChildByLocalName(tbl, "sz"), "height") || rowY[nRows]
    if (ty - MT < 2000 || ty + declared <= pageBottom + slack) return plain()
    return rowH.map((h, r) => [{ page: 1, y: MT + rowY[r], h }])
  }
  const hdrRows = repeatHeaderRows(tbl, cells, nRows)
  // 이어진 쪽의 표는 본문 위 + 표 바깥 위 여백에서 다시 시작한다(한컴 PDF: 바깥 위 여백 283 인 표의 이어진 쪽 칸 틀이 본문 위 아래 2.8pt)
  // 갈린 칸 안의 표는 이어진 쪽에서 그 칸 내용 위(contMT)부터 — 한컴 PDF: 바깥 표 여백 141·칸 위 여백 283 아래 안쪽 표 여백 141 에서 다시 시작
  const contTop = contMT + num(findChildByLocalName(tbl, "outMargin"), "top") + rowY[hdrRows]
  const outB = num(findChildByLocalName(tbl, "outMargin"), "bottom") + capBelow
  const cellSplit = tbl.getAttribute("pageBreak") === "CELL"
  const out: RowPiece[][] = []
  const shares = rowShares(cells, byRow, rowH)
  const drawn = (pieces: RowPiece[]): number => pieces.reduce((t, q) => t + q.h, 0)
  /** 행마다 묶음 끝(rowGroupEnds). 처음 쓸 때 한 번만 만든다 */
  let groupEnds: number[] | undefined
  // 문단을 따라 흐르는 표가 쪽 위가 아닌 자리에서 첫 행을 못 놓으면(칸 첫 줄도 안 들거나 행이 넘치면) 다음 행처럼 표째 다음 쪽 맨 위로
  // (같은 판이 저장·인쇄한 한컴 PDF: 쪽 바닥 72749 에 앵커한 위아래 배치 10행 표가 통째 다음 쪽 — 저장본도 표 뒤 문단이 다음 쪽 vertpos 23096 = 표 sz)
  const flows = (findChildByLocalName(tbl, "pos")?.getAttribute("vertRelTo") ?? "PARA") === "PARA"
  // 위 캡션 표는 캡션이 쪽 맨 위에 있으면 쪽 맨 위 표다 — ty 는 캡션 아래 표 위(rhwp issue9833 농업 직업교육 보고서 한컴 2020 PDF 277쪽: 쪽을 넘는 표 아래
  // 쌓여 쪽 맨 위로 간 위 캡션 44행 표가 캡션 바로 아래에서 시작. 캡션만큼 내려간 표를 쪽 중간 표로 보아 다음 쪽으로 또 넘겨 캡션만 남았다)
  const capAbove = cap?.side === "TOP" ? cap.h + cap.gap : 0
  let page = 0, y = ty, first = !flows || ty - capAbove - MT < 2000
  // 나누지 않는 표(pageBreak NONE)는 쪽 위가 아닌 자리에서 넘치면 한 쪽에 드는 한 표째 다음 쪽 맨 위로 — 조판(splitTableRows)도 가르지 않는다
  // (한컴 PDF: 쪽 바닥 77049 에 앵커한 7행 방화 등급표가 첫 행만 남기지 않고 다음 쪽 맨 위에서 시작)
  // 본문보다 커도 가르지 않고 다음 쪽에서 넘친다(rhwp issue6795 1341000 한컴 PDF 13쪽: 본문 53292 에 바깥 여백까지 54697 인 "B. 수익용기본재산" 표가
  // 본문 바닥 아래로 넘쳐 한 쪽. issue8471 pushed_none 한컴 2020 PDF 3쪽: 본문 65762 를 넘는 73960 표). 쪽 영역 제한을 끈 표는 넘기지도 않는다
  // (issue7216 tall_table_before 한컴 2020 PDF: 60행 78202 표가 1쪽 제자리에서 용지 끝 53행까지, 뒤 문단은 2쪽 맨 위. 2쪽에 나머지 행을 그렸다)
  if ((tbl.getAttribute("pageBreak") ?? "NONE") === "NONE") {
    if (first || findChildByLocalName(tbl, "pos")?.getAttribute("flowWithText") === "0") return plain()
    const outT = num(findChildByLocalName(tbl, "outMargin"), "top")
    return rowH.map((h, r) => [{ page: 1, y: contMT + outT + rowY[r], h }])
  }
  // 같은 문단에 앞 위아래 배치 개체와 함께 앵커해 그 아래 쌓인 표는 한 쪽에 다 들면 가르지 않고 표째 다음 쪽 맨 위로
  // (한컴 PDF: 쪽 높이 표 아래 쌓인 21행 표가 1쪽에 머리 행만 남기지 않고 2쪽 본문 위 + 바깥 위 여백에서 시작,
  // 별표 머리 글 문단에 앵커한 둘째 별표 표도 1쪽 아래에서 가르지 않고 2쪽 맨 위)
  if (!first && coAnchoredFollower(tbl)) {
    const outT = num(findChildByLocalName(tbl, "outMargin"), "top")
    if (outT + rowY[nRows] + outB <= BODY_H) return rowH.map((h, r) => [{ page: 1, y: contMT + outT + rowY[r], h }])
    // 쪽보다 큰 쌓인 표도 다음 쪽 맨 위에서 시작해 거기서 가른다(한컴 PDF: 칸 나눔 7행 표 아래 쌓인 3행 표 92545 가 앞 쪽 남은 4만여 자리를 두고
    // 다음 쪽 맨 위부터 두 쪽, 첫 쪽 몫 69630 = sz)
    page = 1; y = contMT + outT; first = true
  }
  // 되풀이 머리 행이 이 쪽에 안 들면 표째 다음 쪽 맨 위로(한컴 PDF: 쪽 바닥 69120 에 앵커한 위 캡션 1950·머리 행 2231 표가 다음 쪽 맨 위부터, 뒤 문단 저장 줄
  // 66140 = 그 쪽 표 아래). 머리 행만 들고 첫 몸 행이 안 들면 머리 행은 이 쪽에 남고 몸 행부터 다음 쪽이다(rhwp hwpctl_API_v2.4 한컴 PDF 16·17쪽: 행 단위 나눔
  // 11행 표. issue1880_takeplace_host_before 한컴 2024 PDF 2쪽: 칸 나눔 3행 표의 머리 행이 바깥 아래 여백 위로 93 남기고 이 쪽. 머리 행은 칸 줄로 가르지 않아
  // 조각에 비우는 높이를 두지 않는다). 조판 splitTableRows 와 같다
  if (!first && hdrRows > 0 && hdrRows < nRows && (cellSplit || tbl.getAttribute("pageBreak") === "TABLE")
    && ty + rowY[hdrRows] + outB + (cellSplit || num(tbl, "cellSpacing") > 0 ? 0 : 20) > pageBottom) {
    page = 1; y = contMT + num(findChildByLocalName(tbl, "outMargin"), "top"); first = true
  }
  // 저장 자리에서 옮겨 그리는 표(movedTables)는 한컴이 저장 자리 기준으로 갈라 적은 여러 행 칸 부분을 쓰지 않는다
  const spanStarts = cellSplit && !movedTables.has(tbl) ? spanPartRows(cells, rowY, BODY_H) : new Set<number>()
  // 한컴은 행 사이에서 가른 표의 sz 에 첫 쪽 조각 높이를 적는다 — 그 높이가 첫 쪽 안쪽 행 경계와 맞으면 거기서 가른다
  // (같은 판 한컴 PDF: sz 1631 = 첫 행 1644 인 14행 서식 표가 둘째 행부터 2쪽 — 둘째 행은 1쪽에 드는데도)
  const declaredH = num(findChildByLocalName(tbl, "sz"), "height")
  // 앵커 문단을 다시 짠 표는 표 자리가 저장 때와 달라 그 높이를 첫 쪽 몫으로 읽지 않는다(rhwp 73498 한컴 2020 PDF 22쪽: 저장 줄 없는 칸 안 14행 표의
  // sz 는 12행 몫인데 13행까지 22쪽)
  const cutRow = declaredH > 0 && declaredH < rowY[nRows] - 1000 && !replaced ? rowY.findIndex((v, k) => k > hdrRows && k < nRows && Math.abs(v - declaredH) <= 20 && ty + v <= pageBottom) : -1
  /** 행 r 을 다음 쪽 맨 위로 넘긴다. 병합 칸이 걸쳐 있으면 앞 쪽 마지막 행이 cutBottom 까지 늘어난다 */
  const turnPage = (r: number): void => {
    const end = cellSplit ? out[r - 1]?.at(-1) : undefined
    if (end?.page === page) end.h += shares.stretch(cutBottom - end.y - end.h)
    page++; y = contTop; first = true
    h = heightOf(r)
  }
  /** 병합 칸 글이 이 행부터 더 차지할 높이(칸 위아래 여백까지). 앞 쪽에서 시작한 칸은 이 쪽에 그리는 글만이다 */
  const spanTextLeft = (c: CellModel): number => {
    const bs = cellLineBoxes(c, BODY_H), from = out[c.ra][0], n = page - from.page
    if (n === 0 || !bs.length) return cellContentExtent(c) + c.marginT + c.marginB - shares.used(c)
    const [a, b] = spanTextRanges(c, bs, Array.from({ length: n + 1 }, (_, i) => i ? contTop : from.y), floatSpan, cutBottom)[n]
    const mine = bs.filter(l => l.top >= a && l.top < b)
    return mine.length ? maxOf(mine.map(l => l.bottom)) - a + c.marginT + c.marginB - (y - contTop) : 0
  }
  /** 이 행에서 시작하는 칸(여러 행 칸도) 가운데 첫 줄이 이 쪽에 안 드는 칸이 있다. 그러면 행째 다음 쪽이다(rhwp issue7182 rowbreak_cell_picture_only_paragraph
   *  한컴 2020 PDF 3·4쪽: 그림 행과 함께 시작하는 두 행 병합 칸의 한 줄이 남은 713 에 안 들어 4쪽 맨 위) */
  const startsOver = (r: number): boolean => byRow[r].some(c => { const b = cellLineBoxes(c, BODY_H)[0]; return !!b && c.marginT + b.bottom + c.marginB > cutBottom - y })
  const heightOf = (r: number): number => cellSplit ? shares.height(spanTextLeft, c => out[c.ra][0].page < page) : rowH[r]
  let h = 0
  for (let r = 0; r < nRows; r++) {
    shares.enter(r, r > 0 ? drawn(out[r - 1]) : 0)
    h = heightOf(r)
    if (r === cutRow && page === 0 && !first) turnPage(r)
    const pieces: RowPiece[] = []
    // 여러 행 칸을 한컴이 쪽에서 갈라 저장했으면 다음 부분이 시작하는 행부터 다음 쪽(같은 판 PDF: 세 행 칸 "다음 상한까지 …" 의
    // 둘째 부분 50~1000 이 다음 쪽 "범주Ⅲ" 행부터, 앞 쪽은 첫 부분 높이를 채운 행까지)
    // 앞 행이 이미 다음 쪽으로 갈려 넘어가 그 병합 칸이 시작한 쪽보다 뒤에 있으면 또 넘기지 않는다(같은 판 한컴 PDF: 두 행 병합 칸의 둘째 줄을
    // 쪽 나눔으로 저장한 별표 — 넘기면 다음 쪽에 앞 행 나머지만 두고 빈 쪽이 하나 더 생겼다, 짝 8건이 쪽 수 +1)
    if (!first && r >= hdrRows && spanStarts.has(r) && !cells.some(c => c.rs > 1 && c.ra < r && c.ra + c.rs > r && (out[c.ra]?.[0]?.page ?? page) < page)) turnPage(r)
    // 칸 안 나눔은 이 행의 한 행짜리 칸 줄로 가른다(reflow 와 같다) — 여러 행에 걸친 칸은 가르지 않고 그 행 위치에 그린다
    const rowCells = byRow[r].filter(c => c.rs === 1)
    const splittable = cellSplit && r >= hdrRows && rowCells.length > 0
    // 한 칸 행의 겹치지 않는 떠 있는 개체가 쪽을 넘게 쌓이면 개체째 다음 쪽 맨 위로 — 조각은 그 쪽 개체 바닥 + 칸 아래 여백까지
    // (한컴 PDF: 칸 하나의 쪽 높이 사진 다섯 장이 쪽마다 한 장, 둘째 쪽부터는 위 오프셋 −3360 을 버리고 칸 위 여백 아래)
    const stack = splittable && rowCells.length === 1 ? stackedFloats(rowCells[0]) : []
    if (stack.length >= 2) {
      const c = rowCells[0]
      let top = y, bottom = y + c.marginT, k = 0
      const pcs: RowPiece[] = []
      let place = new Map<Element, number>()
      for (const f of stack) {
        let at = k === 0 ? top + c.marginT + f.vo : bottom
        if (k > 0 && at + f.h > pageBottom - c.marginB) {
          pcs.push({ page, y: top, h: bottom - top + c.marginB, range: new Map([[c.el, pcs.length ? [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY] : [0, Number.POSITIVE_INFINITY]]]), place })
          page++; top = contTop; place = new Map(); at = top + c.marginT; bottom = at
        }
        place.set(f.el, at + f.omT)
        bottom = Math.max(bottom, at + f.h); k++
      }
      if (pcs.length) {
        pcs.push({ page, y: top, h: bottom - top + c.marginB, range: new Map([[c.el, [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY]]]), place })
        out.push(pcs)
        y = bottom + c.marginB; first = false
        continue
      }
    }
    // 첫 줄도 이 쪽에 안 드는 칸이 있으면 행째 다음 쪽이다. 쪽을 넘는 안쪽 표가 든 행도 같다(rhwp 80168 한컴 PDF 137·138쪽: 남은 자리 117 에 빈 칸 틀을 두지 않고
    // 안쪽 표가 든 행이 통째 138쪽)
    if (splittable && floatSpan && !first && y + h > cutBottom && startsOver(r)
      && rowCells.some(c => cellLineBoxes(c, BODY_H).some(b => (floatSpan(b.seg, y + c.marginT + b.top, contTop + c.marginT, cutBottom - c.marginB)?.pages ?? 0) > 0))) turnPage(r)
    if (splittable && floatSpan) for (const c of rowCells) markAfterCross(c, y + c.marginT, contTop + c.marginT, cutBottom - c.marginB, BODY_H, floatSpan)
    // 한컴이 이 행을 이미 쪽에서 갈라 저장했으면(칸 줄 vertpos 되돌아감) 그 자리 그대로 가른다
    const boxes = splittable ? new Map(rowCells.map(c => [c.el, cellLineBoxes(c, BODY_H)] as const)) : undefined
    const hParts = boxes ? maxOf([...boxes.values()].flatMap(bs => bs.map(b => b.part)), 0) : 0
    /** 칸마다 부분별 줄(아래 부분 루프가 부분마다 다시 훑지 않게). 이 행에서 끝나는 여러 행 칸은 처음 볼 때 만든다 */
    const byPart = new Map([...(boxes ?? [])].map(([el, bs]) => [el, linesByPart(bs)] as const))
    const spanParts = new Map<Element, LineBox[][]>()
    /** 칸마다 부분별 위아래 배치 개체(앵커 줄, 연속 좌표 바닥). 앵커 줄이 표에 밀려 표 아래에 저장됐으면(앞 줄 바닥과 앵커 줄 사이에 표 몫이 든다) 표는 줄 위라 뺀다(rhwp
     *  issue6795 1371000 한컴 2020 PDF 9쪽: 조직도 표 26502 에 밀린 빈 문단 줄 29784. 줄 아래로 더해 조각이 56850, 표 끝 뒤 문단이 다음 쪽으로 밀렸다) */
    const objParts = new Map<Element, PartFloat[][]>()
    const floatParts = (c: CellModel): PartFloat[][] => {
      let hit = objParts.get(c.el)
      if (hit) return hit
      objParts.set(c.el, hit = [])
      const bs = boxes?.get(c.el) ?? [], at = new Map(bs.map((b, i) => [b.seg, i] as const))
      for (const f of c.sub ? subFloatBottoms(c.sub, true) : []) {
        const i = f.seg ? at.get(f.seg) : undefined
        if (i === undefined) continue
        const b = bs[i], prevBottom = i > 0 && bs[i - 1].part === b.part ? bs[i - 1].bottom : b.origin
        if (b.top - (f.bottom - f.v0) < prevBottom - 100) (hit[b.part] ??= []).push({ el: f.obj, seg: b.seg, top: b.top, end: b.bottom, bottom: floatEnd(f, b), carry: f.carry, tbl: !!f.el })
      }
      return hit
    }
    // 갈라 저장한 행이라도 행 글 전체가 이 쪽에 다 들면 저장 갈림은 다른 조판의 값이다 — 행을 가르지 않는다
    // (같은 판 한컴 PDF: 두 줄 칸을 첫 줄 뒤에서 갈라 저장했는데 쪽 바닥까지 165pt 가 남아 인쇄는 그 쪽에 두 줄과 뒤 두 행까지)
    // 글만 든 칸만 본다: 칸 안 표·그림은 줄 바닥에 높이가 잡히지 않는다(별표 틀 칸 안 13행 표가 다음 쪽으로 간 것을 "다 든다"고 봤다).
    // 표 첫 쪽은 표 sz 에 한컴 첫 쪽 몫이 적혀 저장 갈림을 믿는다 — 이어진 쪽(page > 0)에서만 다시 본다
    const staleParts = !!boxes && hParts > 0 && page > 0 && rowCells.every(c => {
      const bs = boxes.get(c.el) ?? []
      if (!bs.length) return true
      if (c.sub && ["tbl", "pic", "rect", "ellipse", "polygon", "line", "curve", "arc", "container", "equation", "ole", "chart"].some(t => findFirst(c.sub!, t))) return false
      return y + c.marginT + maxOf(bs.map(q => q.bottom)) + c.marginB + outB <= pageBottom
    })
    /** 줄 없는 조각의 칸 범위 */
    const none = (): Map<Element, [number, number]> => new Map(rowCells.map(c => [c.el, [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY]]))
    /**
     * 칸 줄(칸, 줄, 줄 위)에 앵커해 쪽 바닥에서 갈리는 안쪽 표: 가장 여러 쪽에 걸친 표의 쪽 수·끝 바닥·그 칸, 쪽마다 칸 내용이 끝나는 자리(안쪽 조각 바닥 +
     * 바깥 아래 여백 + 칸 아래 여백), 그런 표의 앵커 줄과 첫 쪽에서 끝나는 자리(at). 남은 높이를 버리고 이 쪽에서 끝나는 표만 있으면 span 은 0 이다
     */
    const crossing = (lines: Array<[CellModel, LineBox, number]>): { span: number; endY: number; ends: number[]; owner?: CellModel; at: Map<Element, number> } => {
      const x = { span: 0, endY: 0, ends: [] as number[], owner: undefined as CellModel | undefined, at: new Map<Element, number>() }
      if (floatSpan) for (const [c, b, top] of lines) {
        const f = floatSpan(b.seg, top, contTop + c.marginT, cutBottom - c.marginB)
        if (!f) continue
        x.at.set(b.seg, f.ends[0] ?? top)
        f.ends.forEach((v, e) => { x.ends[e] = Math.max(x.ends[e] ?? 0, v + c.marginB) })
        if (f.pages > x.span) { x.span = f.pages; x.endY = f.endY; x.owner = c }
      }
      return x
    }
    /** 갈린 조각의 높이: 내용(content)과 남은 저장 높이 가운데 큰 것, 맨 아래는 cutBottom */
    const cutHeight = (top: number, content: number): number => Math.min(cutBottom - top, Math.max(content, shares.left(drawn(pieces))))
    if (boxes && hParts > 0 && !staleParts) {
      // 첫 줄도 이 쪽 남은 자리에 안 들면 행째 다음 쪽에서 가른다. 아래 칸 줄 나눔과 같은 판정: 위 여백 + 첫 줄 + 아래 여백
      // (같은 판이 저장·인쇄한 한컴 PDF: 쪽 바닥 858 남은 자리의 갈라 저장한 행은 다음 쪽 맨 위부터 저장 줄 0~73600)
      // 다시 짠 줄은 첫 부분의 그림까지 드는 쪽에서 갈렸다(다시 짜기 picOver)
      if (!first && (startsOver(r) || (replaced && h <= pageBottom - contTop && y + maxOf(rowCells.map(c => c.h), 0) + outB > pageBottom && rowCells.some(c => cellHasText(c)
        && (floatParts(c)[0] ?? []).some(f => !f.tbl && y + c.marginT + f.end + c.marginB <= cutBottom && y + c.marginT + f.bottom + c.marginB > cutBottom))))) turnPage(r)
      const declared = num(findChildByLocalName(tbl, "sz"), "height")
      /** 부분 첫 줄에 앵커한 표로 이미 앞 쪽을 채운 줄 — 아래 '부분 줄의 표' 넘김에서 다시 세지 않는다 */
      const led = new Set<Element>()
      /** 앞 부분 줄에 앵커한 칸 안 표가 이 부분 쪽에서 끝나는 자리(조각 위에서 잰 높이 + 칸 아래 여백). 이 부분 조각은 거기까지 선다 */
      let floatFloor = 0
      /** 앞 조각의 줄에 앵커했지만 거기 안 들어 이 조각 맨 위에 그릴 그림 */
      let place: Map<Element, number> | undefined, goneH = 0
      for (let k = 0; k <= hParts; k++) {
        // 부분 첫 줄이 그 줄에 앵커한 쪽을 넘는 표의 끝 쪽 기준으로 저장됐으면(표 아래로 밀린 줄) 표는 이 부분 시작 쪽 맨 위부터 그리고,
        // 부분 줄은 표가 끝나는 쪽에서 — 사이 쪽은 줄 없는 조각(한컴 PDF: 칸이 갈린 뒤 첫 줄 30744 = 네 쪽에 걸친 표 끝 쪽 아래의 줄, 표는 앞 쪽 맨 위)
        if (k > 0 && floatSpan) {
          let lead = 0, ends: number[] = [], led1: Map<Element, number> | undefined
          for (const c of rowCells) {
            const b = byPart.get(c.el)?.[k]?.[0]
            if (!b) continue
            const f = floatSpan(b.seg, y + c.marginT, contTop + c.marginT, cutBottom - c.marginB)
            // 줄이 부분 맨 위에 더 가까우면 표에 밀린 줄이 아니라 표 위 자리의 앵커 줄이다(표가 끝 쪽 위에서 짧게 끝나도 자리가 비슷해진다)
            if (f?.el && f.pages > 0 && f.pages > lead && Math.abs(contTop + c.marginT + b.top - b.origin - f.endY) < Math.min(3000, b.top - b.origin)) { lead = f.pages; ends = f.ends.map(v => v + c.marginB); led1 = new Map([[f.el, y + c.marginT]]); led.add(b.seg) }
          }
          if (lead > 0) {
            for (let e = 0; e < lead; e++) pieces.push({ page: page + e, y: contTop, h: cutHeight(contTop, (ends[e] ?? 0) - contTop), range: none(), place: e === 0 ? led1 : undefined })
            page += lead
          }
        }
        const range = new Map<Element, [number, number]>()
        const cross = crossing(rowCells.flatMap(c => { const inK = byPart.get(c.el)?.[k] ?? []; return inK.filter(b => !led.has(b.seg)).map(b => [c, b, y + c.marginT + b.top - inK[0].origin] as [CellModel, LineBox, number]) }))
        let ext = goneH
        goneH = 0
        const gone = new Map<Element, number>()
        for (const c of rowCells) {
          const parts = byPart.get(c.el) ?? []
          const inK = parts[k] ?? [], next = firstAfterPart(parts, k)
          // 조각 원점 = 이 부분의 저장 좌표 0 — 첫 줄 앞 간격(저장 vertpos)을 살린다(한컴 PDF: 갈린 칸 쪽 첫 줄이 vertpos 1000 만큼 아래)
          const from = inK[0]?.origin ?? next?.origin ?? Number.POSITIVE_INFINITY
          range.set(c.el, [from, next?.top ?? Number.POSITIVE_INFINITY])
          if (inK.length) ext = Math.max(ext, inK[inK.length - 1].bottom - from + c.marginT + c.marginB)
          // 조각은 그 조각 줄에 앵커한 위아래 배치 개체 바닥까지다(한컴 PDF: 갈린 칸 둘째 쪽 끝 줄에 앵커한 6행 표(8556) 아래 칸 여백까지가 조각).
          // 쪽을 넘는 안쪽 표는 이 쪽 조각까지만(cross)
          // 앵커 줄은 들고 저는 안 드는 그림은 다음 조각 맨 위로 간다(아래 칸 줄 나눔과 같다)
          const fits = (v: number): boolean => y + c.marginT + v - from + c.marginB <= cutBottom
          for (const f of floatParts(c)[k] ?? []) if (!cross.at.has(f.seg)) {
            if (f.tbl || !fits(f.end) || fits(f.bottom) || (first && f.top <= inK[0].top)) { ext = Math.max(ext, f.bottom - from + c.marginT + c.marginB); continue }
            gone.set(f.el, contTop + c.marginT + leadOf(f.el)); goneH = Math.max(goneH, f.carry + c.marginT + c.marginB)
          }
        }
        ext = Math.max(ext, (cross.ends[0] ?? 0) - y)
        // 이 행에서 끝나는 여러 행 칸도 갈라 저장했으면 다음 쪽 조각은 그 칸 같은 부분 내용까지 선다(같은 판 한컴 PDF: 두 행 병합 칸 둘째 부분
        // 21줄이 2쪽 위 270pt 를 차지하고 다음 행은 그 아래 — 한 행 칸 줄만 세면 다음 행이 병합 칸 글 위에 겹쳤다)
        if (k > 0) for (const c of shares.ending()) {
          let parts = spanParts.get(c.el)
          if (!parts) { parts = linesByPart(cellLineBoxes(c, BODY_H)); spanParts.set(c.el, parts) }
          const inK = parts[k] ?? []
          if (inK.length) ext = Math.max(ext, inK[inK.length - 1].bottom - inK[0].origin + c.marginT + c.marginB)
        }
        const last = k === hParts
        // 조각은 그 쪽 글 바닥(+ 칸 아래 여백)과 남은 저장 높이(칸 저장 높이 − 앞 조각들) 가운데 큰 것까지, 맨 아래는 cutBottom(칸 나눔 표 633개 문서의 한컴 PDF:
        // 첫 조각 1,320개 중 1,107개, 가운데 조각 930개 중 713개가 이 자리. 저장 높이가 글보다 큰 첫 조각 499개는 모두 맨 아래까지)
        // 한컴은 갈라 저장한 표의 sz 높이에 첫 쪽 높이를 담는다(PDF: 첫 쪽 상자 65300, sz 65362). 글 바닥보다 작거나 앵커 문단을 다시 짠 표면 첫 쪽 높이가 아니다
        const room = cutBottom - y
        // 마지막 부분 줄이 쪽을 넘으면(저장 나눔 뒤에 캐시 없이 다시 짠 칸 문단이 이어진 칸. 다시 짜기는 칸 줄을 쪽으로 가르지 않는다) 그 부분도
        // 줄 경계에서 다음 쪽으로 잇는다(한컴 PDF: 저장 캐시가 두 쪽 몫에서 끝나고 뒤 문단 13개가 줄 정보 없는 신구조문 칸이 두 쪽 더. 한 조각으로 두면 쪽 밖까지 그렸다)
        const chunks = last && !cross.span ? lastPartChunks(rowCells, byPart, k, room, cutBottom - contTop) : undefined
        /** 마지막 부분의 그림이 다음 쪽으로 가면 조각이 하나 더 있다 */
        const more = last && !cross.span && !chunks && gone.size > 0, ends = last && !cross.span && !more
        const left = shares.left(drawn(pieces), last && !more)
        const firstH = Math.min(page === 0 && !replaced && declared > 0 && ty + declared - y >= ext ? Math.min(room, ty + declared - y) : room, Math.max(ext, left))
        // 두 쪽에 갈린 행의 끝 조각도 남은 저장 높이만큼 선다(같은 판 PDF: 가운데 정렬 63,539 칸의 다음 쪽 조각 305.58pt, 남은 글만 세면 304.26pt).
        // 몫이 다음 쪽에 다 들지 않으면 칸 저장 높이는 두 쪽 나눔과 맞지 않는다. 한컴이라면 또 갈랐을 것이니 남은 글만 본다. 우리가 다시 짜서 가른 줄은
        // 저장 높이와 맞으므로 갈리지 않은 행처럼 쪽에 드는 만큼 선다
        const share = ends && (replaced || (k === 1 && left <= room)) ? Math.min(left, room) : 0
        // 앞 부분 칸 안 표가 이 쪽에서 끝나면 그 표 바닥까지 선다(rhwp issue6776 78494 한컴 2020 PDF 37쪽: 둘째 행 오른쪽 칸 안 표가 37쪽 중간에서
        // 끝나고 셋째 행은 그 아래. 이웃 칸 둘째 부분 글 높이만 세어 셋째 행을 칸 안 표 위에 겹쳤다)
        const ph = Math.max(ends ? Math.max(ext, share) : k === 0 ? firstH : Math.min(room, Math.max(ext, left)), floatFloor)
        floatFloor = 0
        if (chunks) {
          for (let e = 0; e < chunks.length; e++) {
            const top = e === 0 ? y : contTop, endE = e === chunks.length - 1
            pieces.push({ page: page + e, y: top, h: endE ? chunks[e].ext : cutBottom - top, range: chunks[e].range, place: e === 0 ? place : undefined })
          }
          page += chunks.length - 1; y = contTop; h = chunks[chunks.length - 1].ext
          break
        }
        pieces.push({ page, y, h: ph, range, cross: cross.at, place })
        place = gone.size ? gone : undefined
        if (more) {
          page++; y = contTop; first = true
          h = Math.max(goneH, Math.min(shares.left(drawn(pieces), true), cutBottom - contTop))
          pieces.push({ page, y, h, range: none(), place })
        } else if (!last || cross.span) {
          // 이 부분 줄에 앵커한 떠 있는 표가 쪽을 넘으면(칸 안 중첩 표) 다음 부분은 그 표가 끝나는 쪽 — 사이 쪽은 줄 없는 조각(칸 틀만).
          // 다음 부분 첫 줄이 표 끝보다 위에 저장돼 있으면 그다음 쪽(한컴 PDF: 쪽 셋에 걸친 칸 안 표 뒤 칸 글이 표 끝 쪽 아래)
          // 표 끝과 견주는 다음 부분 첫 줄은 그 표를 품은 칸의 것만이다. 다른 칸의 다음 부분(쪽 맨 위부터)은 표와 상관없다(rhwp issue1891
          // external_bindata_link 한컴 2020 PDF 46쪽: 오른쪽 칸 표가 46쪽에서 끝나고 왼쪽 칸 둘째 부분도 46쪽 맨 위부터. 한 쪽을 더 건너뛰었다)
          const { span, endY, owner, ends } = cross
          if (owner) {
            const nb = byPart.get(owner.el)?.[k + 1]?.[0]
            const nextTop = nb ? contTop + owner.marginT + nb.top - nb.origin : Number.POSITIVE_INFINITY
            const skip = nextTop < endY - 100 ? span + 1 : span
            for (let e = 1; e < skip; e++) pieces.push({ page: page + e, y: contTop, h: cutHeight(contTop, (ends[e] ?? 0) - contTop), range: none() })
            page += skip
            if (skip === span) floatFloor = ends[span] - contTop
          } else page++
          y = contTop; first = true
          // 마지막 부분의 안쪽 표가 쪽을 넘으면 그 표가 끝나는 쪽까지
          if (last) { h = floatFloor; pieces.push({ page, y, h, range: none() }) }
        } else h = ph
      }
      out.push(pieces)
      y += h; first = false
      continue
    }
    // 이 행에서 끝나는 여러 행 칸을 한컴이 이 행 안에서 쪽마다 갈라 저장했으면(첫 부분이 앞 행들보다 길다) 이 행을 그 부분대로 쪽마다 가른다.
    // 칸 틀은 쪽 바닥까지, 마지막 쪽 조각은 마지막 부분 내용까지. 한 행 칸 글은 첫 조각에 다 들어야 한다
    // (한컴 PDF: 두 행 병합 법령 칸이 둘째 행 안에서 네 번 갈려 26~30쪽. 행째 한 쪽에 두면 칸 글이 쪽 밖까지 그려졌다)
    const tail = cellSplit && r >= hdrRows && y < pageBottom ? tailSplitSpan(shares.ending(), r, rowY, BODY_H) : undefined
    // 갈라 저장한 병합 칸이라도 칸 글 전체(이은 줄 바닥)가 칸 첫 행 자리부터 이 쪽에 다 들면 저장 갈림은 다른 조판의 값이다(위 staleParts 와 같다.
    // rhwp task2287 교육과정 지도 한컴 2022 PDF 153쪽: 세 행 병합 칸 여덟 줄 가운데 끝 줄을 다음 쪽 0 에 저장했는데 칸 높이 11782 가 여덟 줄을 품고,
    // PDF 는 그 줄과 다음 행까지 153쪽에 찍었다. 가르면 렌더가 한 쪽 늘었다)
    const staleTail = !!tail && page > 0 && out[tail.c.ra]?.length === 1 && !(tail.c.sub && ["tbl", "pic", "rect", "ellipse", "polygon", "line", "curve", "arc", "container", "equation", "ole", "chart"].some(t => findFirst(tail.c.sub!, t)))
      && out[tail.c.ra][0].y + tail.c.marginT + maxOf(cellLineBoxes(tail.c, BODY_H).map(b => b.bottom)) + tail.c.marginB + outB <= pageBottom
    if (tail && !staleTail && out[tail.c.ra]?.length === 1 && out[tail.c.ra][0].page === page && out[tail.c.ra][0].y + tail.ext[0] <= pageBottom + 100 &&
      rowCells.every(c => cellContentExtent(c) + c.marginT + c.marginB <= pageBottom - y)) {
      const n = tail.ext.length - 1
      const all = new Map(rowCells.map(c => [c.el, [0, Number.POSITIVE_INFINITY] as [number, number]]))
      pieces.push({ page, y, h: cutBottom - y, range: all })
      for (let k = 1; k <= n; k++) pieces.push({ page: page + k, y: contTop, h: k < n ? cutBottom - contTop : tail.ext[n], range: none() })
      out.push(pieces)
      page += n; y = contTop + tail.ext[n]; first = false
      continue
    }
    // 갈라 저장되지 않은 칸의 줄에 앵커한 떠 있는 표가 쪽을 넘으면 칸 틀은 그 표가 끝나는 쪽까지 잇는다 — 칸 줄은 다 첫 조각,
    // 사이 쪽은 줄 없는 조각, 끝 쪽 조각은 표 바닥 + 칸 아래 여백까지(같은 판이 저장·인쇄한 한컴 PDF: 칸 하나짜리 별표 서식 안의 26행 표가 세 쪽).
    // 앵커 줄부터 이 쪽에 안 드는 표는 그 줄과 함께 다음 쪽이라 아래 칸 줄 나눔이 가른다(rhwp issue7500 picture_band_cell_spaces 한컴 2020 PDF 1·2쪽: 칸 열한째
    // 줄 "27:11~20:41" 과 거기 앵커한 표가 2쪽 맨 위. 줄을 모두 앞 쪽에 두어 칸 틀 밖에 그렸다)
    if (boxes && floatSpan) {
      const { span, ends, at } = crossing(rowCells.flatMap(c => (boxes.get(c.el) ?? []).map(b => [c, b, y + c.marginT + b.top] as [CellModel, LineBox, number])))
      const below = (c: CellModel, b: LineBox): boolean => y + c.marginT + b.bottom > cutBottom - c.marginB
      const all = (): Map<Element, [number, number]> => new Map(rowCells.map(c => [c.el, [0, Number.POSITIVE_INFINITY] as [number, number]]))
      if (span > 0 && !rowCells.some(c => (boxes.get(c.el) ?? []).some(b => at.has(b.seg) && below(c, b)))) {
        pieces.push({ page, y, h: cutHeight(y, (ends[0] ?? 0) - y), range: all(), cross: at })
        for (let e = 1; e < span; e++) pieces.push({ page: page + e, y: contTop, h: cutHeight(contTop, (ends[e] ?? 0) - contTop), range: none() })
        page += span
        const endH = Math.max(0, ends[span] - contTop)
        pieces.push({ page, y: contTop, h: endH, range: none() })
        out.push(pieces)
        y = contTop + endH; first = false
        continue
      }
      // 안쪽 표의 끝 행이 쪽 바닥에서 잘려 끝나면(남은 높이가 ROW_CARRY_MIN 보다 작아 버린다) 칸 틀도 그 표 아래까지다(rhwp pr9349 paper-104800 한컴 2020 PDF 1쪽:
      // 안쪽 표 968.1pt, 바깥 칸 972.3pt. 다음 행은 2쪽 맨 위)
      if (at.size && !span && !rowCells.some(c => (boxes.get(c.el) ?? []).some(b => below(c, b)))) {
        const text = maxOf(rowCells.flatMap(c => (boxes.get(c.el) ?? []).map(b => c.marginT + b.bottom + c.marginB)), 0)
        h = cutHeight(y, Math.max(text, ends[0] - y))
        out.push([{ page, y, h, range: all(), cross: at }])
        y += h; first = false
        continue
      }
    }
    // 칸 안 나눔 표도 행 바닥 + 표 바깥 아래 여백이 본문 바닥 안이어야 그 쪽에 다 놓인다 — 조판(splitTableRows)과 같은 판정
    // (같은 판 한컴 PDF: 남은 10,527 에 행 바닥 10,389 가 들어도 바깥 아래 283 을 더하면 넘어 그 행부터 다음 쪽, 저장 sz 9,107 = 앞 쪽 몫)
    if (splittable && y + h > cutBottom) {
      const from = new Map<Element, number>()
      // 칸 저장 높이로 잰 행이 이 쪽에 들거나 한컴이 이 행을 갈라 저장했을 때(표 sz 가 첫 쪽 몫이라 칸 저장 높이보다 작다)만 저장 높이 밖 그림을
      // 칸 줄로 가른다. 아니면 행째 다음 쪽이다(rhwp issue8627 한컴 2020 PDF: 같은 1×2 표(칸 14897)가 row461 은 남은 자리 14897 에 들어 라벨이
      // 1쪽, 쪽 높이만 1·2199 짧은 row462·row2660 은 라벨까지 2쪽, 표 sz 12057 로 갈라 저장한 gap-save 는 라벨이 1쪽)
      // 한 행 표의 저장 높이(sz)가 칸 저장 높이보다 크면 한컴이 행을 그만큼 키워 저장했다 — 그 높이로 잰다(rhwp issue8627 two-save: 칸 14897, 표 15488)
      const savedRowH = Math.max(maxOf(rowCells.map(c => c.h), 0), nRows === 1 && floatOver ? declaredH : 0)
      const savedSplit = !replaced && nRows === 1 && declaredH > 0 && declaredH < savedRowH - 100
      const savedFits = y + savedRowH + outB <= pageBottom || savedSplit
      // 제 글 없이 떠 있는 그림만 든 칸(picCells)은 그림이 안 들어도 앵커 줄이 들면 이 쪽에 빈 칸 틀을 두고 그림은 다음 조각 맨 위다. 어울림 그림도 같다
      // (rhwp issue10185 haccp 한컴 2020 PDF 38~45쪽: 그림 21082·9476·32421 행마다 앞 쪽 바닥에 빈 칸 틀. 59043 한컴 PDF 10·11쪽: 어울림 그림 둘. topbottom-photo-rows
      // 1쪽: 옆 칸 라벨 "R9" 는 1쪽 칸 틀 가운데, 사진은 2쪽. 간장 기증자 중간진도보고서 한컴 2024 PDF 23·24쪽: 캡션 달린 그림)
      const picCells = new Set(rowCells.filter(c => !cellHasText(c)))
      const long = h > pageBottom - contTop
      const lines = new Map(rowCells.map(c => [c.el, cellLines(c, BODY_H)] as const))
      const pics = new Map(rowCells.map(c => [c.el, cellPics(c, boxes!.get(c.el)!, replaced || picCells.has(c) || !savedFits)] as const))
      // 앵커 줄은 이 조각에 남고 그림만 넘어가면 다음 조각 맨 위에 옮겨 그린다. 앵커 줄 자리에 그리면 앞 쪽 바닥 밖이다
      // (rhwp issue10185 haccp 한컴 2020 PDF 44·45쪽: vertOffset 1489 로 칸 빈 문단에 앵커한 그림, 44쪽 바닥에 빈 칸 조각, 그림은 45쪽 맨 위)
      let movedPics: Map<Element, number> | undefined
      /** 옮겨 온 그림이 이 조각 맨 위에서 차지하는 높이. 넘어온 줄은 그 아래에서 시작한다 */
      let lead = new Map<Element, number>()
      while (y + h > cutBottom && BODY_H > rowY[hdrRows]) {
        if (!first && !pieces.length && byRow[r].length > rowCells.length && startsOver(r)) { turnPage(r); continue }
        const avail = cutBottom - y
        let rem = 0, text = 0, placed = false, allFit = true, blocked = false, over = false
        const cuts: [Element, number, number][] = [], place = new Map<Element, number>(), nextLead = new Map<Element, number>()
        for (const c of rowCells) {
          // off 는 이 조각에 놓을 첫 줄, at 은 조각 맨 위의 연속 좌표
          const off = from.get(c.el) ?? 0, at = off - (lead.get(c.el) ?? 0), room = avail - c.marginT - c.marginB
          const ls = lines.get(c.el)!.filter(l => l[0] >= off)
          if (!ls.length) { cuts.push([c.el, at, off]); continue }
          const end = maxOf(ls.map(l => l[1]))
          // 줄은 줄 간격 없이 제 바닥 + 칸 아래 여백까지만 들면 이 쪽이다. 첫 줄도 같다(칸 나눔 표가 쪽을 넘는 633개 문서: 첫 줄은 들고 줄 간격까지는 안 드는 저장
          // 갈림 163곳이 모두 첫 줄만 앞 쪽에 두었다)
          const k = ls.findIndex(l => l[1] - at > room)
          const own = pics.get(c.el)!.filter(f => f.anchor >= off), kept = k < 0 ? own : own.filter(f => f.anchor < ls[k][0])
          // 앵커 줄은 들고 안 드는 그림. 쪽 맨 위 줄의 그림은 더 옮길 데가 없다
          const gone = kept.filter(f => f.bottom - at > room && !(first && f.anchor <= ls[0][0]))
          const next = k < 0 ? end + 1 : minOf([ls[k][0], ...own.filter(f => f.pushed && f.anchor === ls[k][0]).map(f => f.top)])
          cuts.push([c.el, at, next])
          if (!picCells.has(c) && !savedFits && (gone.length || (k < 0 && cellContentExtent(c, undefined, true) > room))) over = true
          if (k === 0) { if (off === 0) blocked = true }
          else {
            // 이 조각에 남는 줄에 앵커한 안쪽 표가 이 쪽에 다 들면 칸 틀은 그 바닥까지다
            const tbls = k < 0 ? [] : (floatParts(c)[0] ?? []).filter(f => f.tbl && f.top >= off && f.top < next).map(f => f.bottom)
            text = Math.max(text, c.marginT + maxOf([...(k < 0 ? ls : ls.slice(0, k)).map(l => l[1]), ...tbls, ...kept.filter(f => !gone.includes(f)).map(f => f.bottom)]) - at + c.marginB)
            if (k > 0 || gone.length) placed = true
          }
          if (k < 0 && !gone.length) continue
          allFit = false
          // 넘어간 그림은 세로 오프셋을 버리고 다음 조각 맨 위에 선다. 같은 줄에 앵커한 그림은 나란히, 다른 줄이면 그 아래로 쌓는다
          let top = 0, bottom = 0, line = gone[0]?.anchor
          for (const f of gone) {
            if (f.anchor !== line) { top = bottom; line = f.anchor }
            place.set(f.el, contTop + c.marginT + top + leadOf(f.el))
            bottom = Math.max(bottom, top + f.bottom - f.top)
          }
          rem = Math.max(rem, bottom + c.marginT + c.marginB)
          if (k < 0) continue
          nextLead.set(c.el, bottom)
          // 넘어간 줄에 앵커한 그림과 안쪽 표는 다음 조각이 그 바닥까지 품는다
          const tbls = (floatParts(c)[0] ?? []).filter(f => f.tbl && f.top >= next).map(f => f.bottom)
          rem = Math.max(rem, maxOf([end, ...own.filter(f => !kept.includes(f)).map(f => f.bottom), ...tbls]) - next + bottom + c.marginT + c.marginB)
        }
        if (allFit) {
          // 칸 글은 다 들어가고 행 높이만 쪽을 넘는다 — 다음 쪽에 통째로 들어가는 행이면 행째 다음 쪽(한컴 PDF: 저장 높이 21905 사진 행이
          // 쪽 바닥에서 잘리지 않고 다음 쪽 맨 위에서 시작), 다음 쪽에도 안 들어가면 이 쪽 바닥까지(남는 높이는 버린다)
          if (!first && h <= pageBottom - contTop && rowCells.some(c => cellContentExtent(c, undefined, true) + c.marginT + c.marginB > avail)) { turnPage(r); break }
          // 남은 높이가 1282 이상이면 다음 쪽 맨 위 빈 조각으로 넘기고, 작으면 버린다(칸 나눔 표 633개 문서의 한컴 PDF: 1273 이하는 모두 버리고 1303 이상은
          // 모두 넘겼다. 칸 세로 정렬, 갈린 칸 안의 표인지는 상관없다)
          if (h - avail >= ROW_CARRY_MIN && avail > 0) {
            pieces.push({ page, y, h: avail, range: new Map(rowCells.map(c => [c.el, [from.get(c.el) ?? 0, Number.POSITIVE_INFINITY]])), place: movedPics })
            movedPics = undefined
            for (const c of rowCells) from.set(c.el, Number.POSITIVE_INFINITY)
            page++; y = contTop; first = true; h -= avail
            continue
          }
          h = avail
          break
        }
        // 글과 그림이 함께 든 칸의 그림이 안 들면 한 쪽에 드는 행은 행째 다음 쪽이다
        if ((blocked || (over && !pieces.length && !long)) && !first) { turnPage(r); continue }
        if (!placed) {
          // 이 쪽에 한 줄도 못 놓는다 — 쪽 맨 위면 그대로 넘치게 두고, 아니면 행째 다음 쪽
          if (first) break
          turnPage(r)
          continue
        }
        pieces.push({ page, y, h: Math.min(avail, Math.max(text, shares.left(drawn(pieces)))), range: new Map(cuts.map(([el, a, b]) => [el, [a, b]])), place: movedPics })
        movedPics = place.size ? place : undefined; lead = nextLead
        for (const [el, , b] of cuts) from.set(el, b)
        // 다음 조각은 칸 저장 높이에서 앞 조각을 뺀 높이까지 선다(rhwp issue10185 haccp 한컴 2020 PDF 40쪽: 저장 17130 행의 다음 조각 12143, 그림 바닥까지만 세면
        // 9758. issue5734 cell_float_stack_stored_vpos PDF 2쪽 칸 틀도 같다)
        page++; y = contTop; first = true; h = Math.max(rem, Math.min(shares.left(drawn(pieces), true), cutBottom - contTop))
      }
      pieces.push({ page, y, h, range: new Map(rowCells.map(c => [c.el, [(from.get(c.el) ?? 0) - (lead.get(c.el) ?? 0), Number.POSITIVE_INFINITY]])), place: movedPics })
      out.push(pieces)
      y += h; first = false
      continue
    }
    // 여러 행 칸만 걸친 행도 이 행에서 시작하는 칸의 첫 줄이 모두 들면 쪽 바닥에서 갈린다(rhwp task2287 교육과정 지도 한컴 2022 PDF 49·50쪽: 두 행 병합 칸 셋이
    // 시작하는 행이 49쪽에 한 줄, 50쪽에 두 줄). 첫 줄이 안 들면 행째 다음 쪽이다(rhwp issue10187 pps 한컴 2024 PDF 36·37쪽: 남은 226 에 안 드는 행이 37쪽 맨 위)
    if (cellSplit && !rowCells.length && r >= hdrRows && y + h > cutBottom) {
      if (!first && startsOver(r)) turnPage(r)
      while (y + h > cutBottom && y < cutBottom) {
        pieces.push({ page, y, h: cutBottom - y })
        page++; y = contTop; first = true
        h = Math.max(shares.left(drawn(pieces), true), maxOf(shares.ending().map(spanTextLeft), 0))
      }
      if (pieces.length) {
        pieces.push({ page, y, h })
        out.push(pieces)
        y += h; first = false
        continue
      }
    }
    // 행 단위 표는 행 바닥 + 표 바깥 아래 여백이 본문 바닥을 넘으면 그 행부터 다음 쪽 — reflow 와 같은 판정(한컴 PDF: 바깥 아래 141 인
    // 96행 표가 바닥 70018 에 행 바닥 69901 이 드는데도 그 행을 다음 쪽 머리 행 아래로 넘긴다). 칸 안 나눔 표의 행은 위에서 칸 줄로 가른다.
    // 바닥에서 더 떨어져야 든다 — 이어진 쪽 100, 첫 쪽 20(칸 줄로 가르는 reflow 와 같은 값). 한컴 PDF: 5,277행 별표가 이어진 쪽마다
    // 행 바닥 + 바깥 아래 뒤로 84~135 가 남아야 그 행을 둔다(162쪽 모두 쪽마다 놓인 행이 같은 범위, 0 이면 40쪽부터 한 행씩 당겨 161쪽)
    // 칸 간격 표는 행 높이에 간격이 들어 있어 더 두지 않는다(같은 판 한컴 PDF: 간격 198 표의 마지막 행이 바닥 215 남기고 그 쪽 — 100 을 더 두면 넘겼다)
    // 쪽 맨 위(바깥 위 여백 아래 100 안)에서 시작한 표의 첫 쪽도 이어진 쪽과 같이 100(rhwp issue10413 firstfrag_reserve_boundary 한컴 2020 PDF: 쪽 맨 위 6행 표들의 셋째 행이 바닥까지
    // 93 남으면 다음 쪽, 103 남으면 그 쪽. 20 으로 50·93 남은 표의 셋째 행을 첫 쪽에 두어 두 쪽 모자랐다)
    const topTable = page === 0 && ty - capAbove - MT - num(findChildByLocalName(tbl, "outMargin"), "top") < 100
    if (!first && y + h > (cellSplit ? pageBottom : pageBottom - outB - (num(tbl, "cellSpacing") > 0 ? 0 : page > 0 || topTable ? 100 : 20)) && r >= hdrRows) turnPage(r)
    // 칸을 쪼개지 않는 표(나눔 TABLE)는 여러 행 칸이 묶은 행들을 쪼갤 수 없다 — 묶음 첫 행에서 묶음 전체가 이 쪽에 안 들면 묶음째 다음 쪽
    // (한컴 PDF: 두 행 병합 칸 "3 BOM 자동 작성 정확도" 묶음의 첫 행이 앞 쪽에 들어도 두 행을 함께 다음 쪽 맨 위로)
    else if (!first && tbl.getAttribute("pageBreak") === "TABLE" && r >= hdrRows && (groupEnds ??= rowGroupEnds(cells, nRows))[r] >= 0) {
      const end = groupEnds[r]
      const groupH = rowY[Math.min(end, nRows)] - rowY[r]
      if (end > r + 1 && y + groupH + outB > pageBottom && groupH + outB <= pageBottom - contTop) turnPage(r)
    }
    out.push([{ page, y, h }])
    y += h; first = false
  }
  return out
}

/** 칸 최상위 문단 줄 vertpos 가 앞 줄보다 작거나 같은 곳이 있나 (같은 vertpos 도 — cellLineBoxes 의 쪽 나눔 판정 앞 거르기) */
export function vertposResets(sub: Element): boolean {
  let prev = Number.NEGATIVE_INFINITY
  for (const p of elements(sub)) if (ln(p) === "p") {
    const lsa = findChildByLocalName(p, "linesegarray")
    for (const sg of lsa ? elements(lsa) : []) if (ln(sg) === "lineseg") { const v = num(sg, "vertpos"); if (v <= prev) return true; prev = v }
  }
  return false
}
