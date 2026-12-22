/**
 * 쪽을 넘는 본문 표의 행 배치 — 표 그리기(drawTable)와 쪽 프리패스가 같은 계획을 쓴다.
 * 행 바닥이 본문 바닥을 넘으면: 칸 안 나눔(pageBreak=CELL) 표는 행을 칸 줄 경계에서 갈라 남은 줄을 다음 쪽 맨 위(머리 행 아래)에,
 * 그 밖의 표는 그 행부터 다음 쪽으로 넘긴다. 쪽마다 적어도 한 행(조각)은 놓는다. 칸을 가르는 규칙은 reflow 와 같다 —
 * 칸마다 (칸 위 여백 + 줄 바닥) ≤ 남은 높이 − 칸 아래 여백 인 줄까지 이 쪽, 남은 줄에 칸 위아래 여백을 더한 높이가 다음 쪽 조각.
 */

import { elements, ln, num, findFirst, cellColumns, cellContentExtent, startsColumnZone, measureTableHeight, measureTableRowHeights, cellsByRow, rowGroupEnds, reflowedParas, collectCells, captionOf, captionExtra, type CellModel } from "./para-model.js"
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { subFloatBottoms } from "./reflow-tables.js"
import { maxOf, minOf } from "./layout.js"
import { headerRowCount } from "../hwp-table-page.js"

/**
 * 행 하나가 한 쪽에 놓인 조각 — page 는 표 시작 쪽에서 센 쪽 차이, y 는 절대 위치. range 는 칸마다 이 조각에 그릴 내용 vertpos [from, to).
 * place 는 이 조각에 옮겨 그릴 칸 안 떠 있는 개체의 위(절대 y)
 */
/** fill — 칸 줄에 앵커한 떠 있는 표가 이 조각 바닥 너머로 이어진다(칸 세로 정렬 없이 저장 자리에 그린다) */
export interface RowPiece { page: number; y: number; h: number; range?: Map<Element, [number, number]>; place?: Map<Element, number>; fill?: boolean }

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
      else if (!nestedCell && bodyH !== undefined && floatBottom > bodyH && first && !cols && v >= prevV && v < floatBottom - 1000) { shift = prevEnd - v; part++ }
      // 문단 영역 위 = 앞 줄 끝(글 있는 앵커 문단은 첫 줄이 표 아래로 밀려 저장된다)
      if (first) pTop = prevSavedEnd > 0 && prevSavedEnd <= v ? prevSavedEnd : v
      first = false
      prevV = v
      prevH = hz
      prevSavedEnd = v + num(sg, "vertsize") + num(sg, "spacing")
      const top = v + shift, bottom = top + num(sg, "vertsize")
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
/** 칸 끝 줄 하나만 캐시가 다음 쪽에 되돌려 저장했으면 그 줄 몫(앞 줄 바닥에서 끝 줄 바닥까지 + 칸 위아래 여백), 아니면 0 */
function lastLineGap(c: CellModel, bodyH?: number): number {
  const bs = cellLineBoxes(c, bodyH), n = bs.length
  return n >= 2 && bs[n - 1].part === 1 && bs[n - 2].part === 0 ? bs[n - 1].bottom - bs[n - 2].bottom + c.marginT + c.marginB : 0
}
function cellLines(c: CellModel, bodyH?: number): [number, number][] {
  return cellLineBoxes(c, bodyH).map(b => [b.top, b.bottom])
}

/** 칸 안에 띄워 놓는 그림·도형 요소 */
const FLOAT_SHAPES = new Set(["pic", "rect", "ellipse", "arc", "polygon", "curve", "container", "ole"])

/** 칸 줄로 더한 그림 상자 — 상자 위(앵커 줄 위 + 위 오프셋), 앵커 줄 위, 바깥 위 여백 */
interface FloatLine { el: Element; top: number; anchor: number; omT: number }

/**
 * 칸 줄에 문단 기준 위아래 배치 그림·도형(글자처럼 아님, 캡션 없음)이 다음 문단 줄과 칸 저장 높이 아래로 삐져나오면(캐시가 그림 높이를 담지 않음)
 * 그 상자를 한 덩어리 줄로 더한다. 그림은 쪽에서 갈리지 않는다: 칸 나눔 행은 그림 앞 줄까지 이 쪽, 그림은 다음 쪽
 * (쪽 프리패스 hwp-table-lines cellLines 와 같은 판정. rhwp issue8627 한컴 2020 PDF: 쪽 바닥 1×2 표 칸의 라벨 줄 넷은 1쪽, 칸 저장 높이 14897 을
 * 넘는 그림 11595 는 2쪽. 행째 다음 쪽으로 옮기면 라벨이 2쪽이었다)
 */
function cellLinesWithFloats(c: CellModel, bodyH: number, floats?: FloatLine[], all = false): [number, number][] {
  const boxes = cellLineBoxes(c, bodyH)
  const out = boxes.map(b => [b.top, b.bottom] as [number, number])
  if (!c.sub) return out
  const segsOf = (p: Element): Element[] => { const lsa = findChildByLocalName(p, "linesegarray"); return lsa ? elements(lsa).filter(s => ln(s) === "lineseg") : [] }
  const paras = elements(c.sub).filter(p => ln(p) === "p")
  // 줄 → 상자는 한 번만 잇는다(문단마다 boxes.find 로 찾으면 문단 수 × 줄 수였다). 같은 줄이 둘이면 앞 것(find 와 같다)
  const boxOf = new Map<Element, (typeof boxes)[number]>()
  for (const b of boxes) if (!boxOf.has(b.seg)) boxOf.set(b.seg, b)
  let rawEnd = 0, grown = false
  paras.forEach((p, i) => {
    const segs = segsOf(p)
    const raw = segs.length ? num(segs[0], "vertpos") : undefined
    const anchor = segs.length ? boxOf.get(segs[0])?.top : undefined
    const nextSeg = i + 1 < paras.length ? segsOf(paras[i + 1])[0] : undefined
    const next = nextSeg ? num(nextSeg, "vertpos") : undefined
    if (raw !== undefined && anchor !== undefined) for (const run of elements(p)) if (ln(run) === "run") for (const o of elements(run)) {
      if (!FLOAT_SHAPES.has(ln(o))) continue
      const pos = findChildByLocalName(o, "pos"), sz = findChildByLocalName(o, "sz"), om = findChildByLocalName(o, "outMargin")
      if (!pos || !sz || pos.getAttribute("treatAsChar") === "1" || (pos.getAttribute("vertRelTo") ?? "PARA") !== "PARA"
        || (o.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") !== "TOP_AND_BOTTOM" || (findChildByLocalName(o, "caption") && !(all && captionOf(o)?.side === "BOTTOM"))) continue
      const height = num(sz, "height")
      if (!(height > 0 && height < 2 ** 31)) continue
      const vo = Math.max(0, num(pos, "vertOffset") | 0)
      // all 이면 아래 캡션도 그림과 한 덩어리다(간장 기증자 보고서 한컴 2024 PDF 24쪽: 다음 조각 맨 위 그림 아래 "그림 23." 캡션 세 줄)
      const d = vo + num(om, "top") + height + num(om, "bottom") + (all ? captionExtra(o) : 0)
      // 줄이 앞 줄 끝에서 그림 높이만큼 내려가 있거나 칸 저장 높이가 그림을 품으면 캐시가 그림을 담았다
      // all 이면 칸이 품은 그림도 한 덩어리 줄로 더한다(그림을 다음 조각으로 넘길 행)
      if (!all && (raw - rawEnd >= d - 100 || (next !== undefined ? next - raw >= d - 100 : c.h + 100 >= raw + d + c.marginT + c.marginB))) continue
      out.push([anchor + vo, anchor + d])
      floats?.push({ el: o, top: anchor + vo, anchor, omT: num(om, "top") })
      grown = true
    }
    const last = segs[segs.length - 1]
    if (last) rawEnd = num(last, "vertpos") + num(last, "vertsize") + num(last, "spacing")
  })
  if (grown) out.sort((a, b) => a[0] - b[0])
  return out
}

/**
 * @param rowH 행 높이(그리기와 같은 값)
 * @param ty 표 위(절대), MT·BODY_H 본문 위·높이. BODY_H 0 이면 나누지 않는다
 * @returns 행마다 조각 목록
 */
/**
 * 갈린 칸 줄(seg, 그 줄 위 절대 y)에 앵커한 떠 있는 표가 쪽을 넘으면 그 표 마지막 조각의 쪽 차이와 바닥(절대). nested 는 그런 칸 안의 표 계획.
 * contMT 는 이어진 쪽에서 그 칸 내용이 시작하는 자리(바깥 표의 이어진 쪽 위 + 칸 위 여백) — 안쪽 표는 거기서 다시 시작한다
 */
export type CellFloatSpan = (seg: Element, top: number, contMT?: number) => { pages: number; endY: number; el?: Element } | undefined

type LineBox = ReturnType<typeof cellLineBoxes>[number]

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
export function spanPartStarts(c: CellModel, bs: ReturnType<typeof cellLineBoxes>, tops: number[], floatSpan?: CellFloatSpan): number[] {
  // 부분마다 첫 줄 자리(줄은 부분 차례대로 이어진다). 부분마다 모든 줄을 다시 훑으면 되돌아감이 많은 칸에서 줄 수의 제곱이었다
  const firsts: number[] = []
  bs.forEach((b, i) => { if (b.part === firsts.length) firsts.push(i) })
  const out = [0]
  for (let k = 1; k < firsts.length; k++) {
    const at = out[k - 1], nb = bs[firsts[k]]
    let next = at + 1
    if (floatSpan && at < tops.length) for (let i = firsts[k - 1]; i < firsts[k]; i++) {
      const b = bs[i], f = floatSpan(b.seg, tops[at] + c.marginT + b.top - b.origin, (tops[at + 1] ?? tops[at]) + c.marginT)
      if (f && f.pages > 0) next = Math.max(next, at + f.pages + ((tops[at + f.pages] ?? tops[tops.length - 1]) + c.marginT + nb.top - nb.origin < f.endY - 100 ? 1 : 0))
    }
    out.push(next)
  }
  return out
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
          if (b) e = Math.max(e, b.top + f.bottom - f.v0 - inK[0].origin)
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
 * ty = 그 값이 맞는 표 위(다른 자리로 옮겨 그리는 표에는 쓰지 않는다)
 */
export const pushedLeads = new WeakMap<Element, { ty: number; lead: number }>()

/** 쪽 바닥에서 갈린 본문 표 행의 남는 높이를 다음 쪽 조각으로 잇는 최소값 */
const ROW_CARRY_MIN = 1000

export function planTableRows(tbl: Element, cells: CellModel[], rowH: number[], ty: number, MT: number, BODY_H: number, slack = 0, floatSpan?: CellFloatSpan, nested = false, contMT = MT): RowPiece[][] {
  const at = pushedLeads.get(tbl), lead = at && Math.abs(at.ty - ty) < 1 ? at.lead : 0
  const plan = (top: number): RowPiece[][] => planRows(tbl, cells, rowH, top, MT, BODY_H, slack, floatSpan, nested, contMT)
  const rows = plan(ty - lead)
  if (lead <= 0) return rows
  // 그렇게 정한 조각이 줄 자리에서 바깥 아래 여백까지 본문에 들지 않으면 줄 자리에서 다시 정한다(rhwp issue8627 한컴 2020 PDF: 1행 표의 저장 높이가 줄
  // 자리 아래 남은 14897 에 꼭 드는 row461 은 1쪽, 본문이 1 작은 row462 는 표째 2쪽)
  const first = rows.flat().filter(q => q.page === 0)
  if (maxOf(first.map(q => q.y + q.h), 0) + lead + num(findChildByLocalName(tbl, "outMargin"), "bottom") > MT + BODY_H) return plan(ty)
  for (const q of first) { q.y += lead; if (q.place) q.place = new Map([...q.place].map(([el, y]) => [el, y + lead])) }
  return rows
}

function planRows(tbl: Element, cells: CellModel[], rowH: number[], ty: number, MT: number, BODY_H: number, slack: number, floatSpan: CellFloatSpan | undefined, nested: boolean, contMT: number): RowPiece[][] {
  // 갈린 칸 안의 표는 아래 여백으로 넘치지 않는다 — 본문 바닥에서 가른다(한컴 PDF: 칸 안 서식 표가 본문 바닥 아래 34pt 를 다음 쪽 맨 위에)
  if (nested) slack = 0
  const nRows = rowH.length
  const pageBottom = MT + BODY_H
  const byRow = cellsByRow(cells, nRows)
  // 아래 캡션 표는 캡션을 그리지 않는 쪽에서도 캡션 자리(줄 + 간격)를 비워 두고 행을 놓는다(한컴 저장본: 아래 캡션 표 첫 쪽 몫 47개 중 44개가 캡션 몫까지
  // 더해 맞고, 더하지 않으면 1개. 한컴 PDF 의 가운데 쪽도 같다: rhwp issue1921 59043 18쪽은 남은 2465 에 1757 행이 들지만 캡션 1050 을 빼면
  // 들지 않아 그 행부터 19쪽). 표 전체가 드는지도 캡션과 바깥 아래 여백까지 본문 안이어야 하고, 아래 여백으로 넘치지 않는다(hwpspec 한컴 2020 PDF
  // 34·35쪽: 본문 바닥을 3500 넘는 5행 표가 캡션째 35쪽 맨 위. 아래 여백에 두면 꼬리말 쪽 번호와 겹친다)
  const cap = captionOf(tbl), capBelow = cap?.side === "BOTTOM" && findChildByLocalName(tbl, "pos")?.getAttribute("treatAsChar") !== "1" ? cap.h + cap.gap : 0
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
  const outBF = floatOver || capBelow > 0 ? num(findChildByLocalName(tbl, "outMargin"), "bottom") + capBelow : 0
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
  // (같은 판 한컴 PDF: 칸 121618·표 sz 73897 인 별표 틀 칸 안 둘째 문단의 표가 2쪽 맨 위 — 표 높이로 재면 한 쪽에 겹쳐 그렸다)
  const savedParts = tbl.getAttribute("pageBreak") === "CELL" && cells.some(c => c.h > rowY[nRows] && cellLineBoxes(c, BODY_H).some(b => b.part > 0))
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
      && cellLineBoxes(c, BODY_H).some(b => (floatSpan(b.seg, ty + rowY[c.ra] + c.marginT + b.top, contC + c.marginT)?.pages ?? 0) > 0))
  }
  // 칸 안 표(nested)의 칸 끝 줄 하나만 캐시가 다음 쪽에 저장했고(끝 줄만 되돌림) 표가 이 쪽에 다 들어도 남는 자리가 그 줄 몫(줄 높이 + 앞 줄 간격
  // + 칸 위아래 여백)보다 작으면 그 줄만 다음 쪽으로 가른다 — 흐름(hwp-table-page)의 한 쪽에 드는 갈린 행과 같은 판정. 바깥 칸 아래 여백·표 바깥
  // 여백 몫이 한컴과 다를 수 있는 폭이다(56345: 칸 안 표 바닥 아래 남는 자리 수백에 끝 줄 몫 1952 + 칸 여백)
  const nestedEnd = ty + rowY[nRows] + num(findChildByLocalName(tbl, "outMargin"), "bottom")
  const lastLineCut = nested && tbl.getAttribute("pageBreak") === "CELL" && nestedEnd <= pageBottom && cells.some(c => c.rs === 1 && pageBottom - nestedEnd < lastLineGap(c, BODY_H))
  if (BODY_H <= 0 || (ty + rowY[nRows] + outBF <= pageBottom + slack) && !stackOver && !savedParts && !splitGrown && !nestedSplit && !lastLineCut) return plain()
  // 글자처럼 취급하는 표는 쪽에서 가르지 않는다 — 쪽 맨 위에 있으면 그 쪽에 잘리고(한컴 PDF: 용지를 6567 넘는 인라인 서식 표도 1쪽),
  // 아니면 표째 다음 쪽 맨 위로(한컴 PDF: 앞 표 아래 49105 에 저장된 인라인 표가 다음 쪽에 찍힌다)
  if (findChildByLocalName(tbl, "pos")?.getAttribute("treatAsChar") === "1") {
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
  /** 행마다 묶음 끝(rowGroupEnds)·그 행에서 끝나는 여러 행 칸. 처음 쓸 때 한 번만 만든다 */
  let groupEnds: number[] | undefined, spanEnds: CellModel[][] | undefined
  const spanEndsAt = (r: number): CellModel[] => {
    if (!spanEnds) {
      spanEnds = Array.from({ length: nRows }, () => [])
      for (const c of cells) if (c.rs > 1 && c.ra + c.rs - 1 < nRows) spanEnds[c.ra + c.rs - 1].push(c)
    }
    return spanEnds[r]
  }
  // 문단을 따라 흐르는 표가 쪽 위가 아닌 자리에서 첫 행을 못 놓으면(칸 첫 줄도 안 들거나 행이 넘치면) 다음 행처럼 표째 다음 쪽 맨 위로
  // (같은 판이 저장·인쇄한 한컴 PDF: 쪽 바닥 72749 에 앵커한 위아래 배치 10행 표가 통째 다음 쪽 — 저장본도 표 뒤 문단이 다음 쪽 vertpos 23096 = 표 sz)
  const flows = (findChildByLocalName(tbl, "pos")?.getAttribute("vertRelTo") ?? "PARA") === "PARA"
  // 위 캡션 표는 캡션이 쪽 맨 위에 있으면 쪽 맨 위 표다 — ty 는 캡션 아래 표 위(rhwp issue9833 농업 직업교육 보고서 한컴 2020 PDF 277쪽: 쪽을 넘는 표 아래
  // 쌓여 쪽 맨 위로 간 위 캡션 44행 표가 캡션 바로 아래에서 시작. 캡션만큼 내려간 표를 쪽 중간 표로 보아 다음 쪽으로 또 넘겨 캡션만 남았다)
  const capAbove = cap?.side === "TOP" ? cap.h + cap.gap : 0
  let page = 0, y = ty, first = !flows || ty - capAbove - MT < 2000
  // 나누지 않는 표(pageBreak NONE)는 쪽 위가 아닌 자리에서 넘치면 한 쪽에 드는 한 표째 다음 쪽 맨 위로 — 조판(splitTableRows)도 가르지 않는다
  // (한컴 PDF: 쪽 바닥 77049 에 앵커한 7행 방화 등급표가 첫 행만 남기지 않고 다음 쪽 맨 위에서 시작)
  // 본문보다 조금 커도 아래 여백 안에서 끝나면 가르지 않고 다음 쪽 한 쪽에 그린다. 첫 쪽 표의 넘침 여유(plain)와 같다(rhwp issue6795 1341000
  // 한컴 PDF 13쪽: 본문 53292 에 바깥 여백까지 54697 인 "B. 수익용기본재산" 표가 본문 바닥 아래로 넘쳐 한 쪽. 끝 두 행을 갈라 한 쪽 늘었다)
  if (!first && (tbl.getAttribute("pageBreak") ?? "NONE") === "NONE") {
    const outT = num(findChildByLocalName(tbl, "outMargin"), "top")
    if (outT + rowY[nRows] + outB <= BODY_H || outT + rowY[nRows] <= BODY_H + slack) return rowH.map((h, r) => [{ page: 1, y: contMT + outT + rowY[r], h }])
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
  // 행 단위 나눔 표는 되풀이 머리 행 아래 첫 몸 행이 이 쪽에 안 들면 머리 행만 남기지 않고 표째 다음 쪽 맨 위로
  // (한컴 PDF: 쪽 바닥 69120 에 앵커한 머리 행 되풀이 15행 표가 머리 행을 앞 쪽에 두지 않고 다음 쪽 맨 위부터, 뒤 문단 저장 줄 66140 = 그 쪽 표 아래)
  if (!first && hdrRows > 0 && hdrRows < nRows && tbl.getAttribute("pageBreak") === "TABLE" && ty + rowY[hdrRows + 1] + outB + (num(tbl, "cellSpacing") > 0 ? 0 : 20) > pageBottom) {
    page = 1; y = contMT + num(findChildByLocalName(tbl, "outMargin"), "top"); first = true
  }
  // 저장 자리에서 옮겨 그리는 표(movedTables)는 한컴이 저장 자리 기준으로 갈라 적은 여러 행 칸 부분을 쓰지 않는다
  const spanStarts = cellSplit && !movedTables.has(tbl) ? spanPartRows(cells, rowY, BODY_H) : new Set<number>()
  // 한컴은 행 사이에서 가른 표의 sz 에 첫 쪽 조각 높이를 적는다 — 그 높이가 첫 쪽 안쪽 행 경계와 맞으면 거기서 가른다
  // (같은 판 한컴 PDF: sz 1631 = 첫 행 1644 인 14행 서식 표가 둘째 행부터 2쪽 — 둘째 행은 1쪽에 드는데도)
  const declaredH = num(findChildByLocalName(tbl, "sz"), "height")
  const cutRow = declaredH > 0 && declaredH < rowY[nRows] - 1000 ? rowY.findIndex((v, k) => k > hdrRows && k < nRows && Math.abs(v - declaredH) <= 20 && ty + v <= pageBottom) : -1
  for (let r = 0; r < nRows; r++) {
    let h = rowH[r]
    if (r === cutRow && page === 0 && !first) { page++; y = contTop; first = true }
    const pieces: RowPiece[] = []
    // 여러 행 칸을 한컴이 쪽에서 갈라 저장했으면 다음 부분이 시작하는 행부터 다음 쪽(같은 판 PDF: 세 행 칸 "다음 상한까지 …" 의
    // 둘째 부분 50~1000 이 다음 쪽 "범주Ⅲ" 행부터, 앞 쪽은 첫 부분 높이를 채운 행까지)
    // 앞 행이 이미 다음 쪽으로 갈려 넘어가 그 병합 칸이 시작한 쪽보다 뒤에 있으면 또 넘기지 않는다(같은 판 한컴 PDF: 두 행 병합 칸의 둘째 줄을
    // 쪽 나눔으로 저장한 별표 — 넘기면 다음 쪽에 앞 행 나머지만 두고 빈 쪽이 하나 더 생겼다, 짝 8건이 쪽 수 +1)
    if (!first && r >= hdrRows && spanStarts.has(r) && !cells.some(c => c.rs > 1 && c.ra < r && c.ra + c.rs > r && (out[c.ra]?.[0]?.page ?? page) < page)) { page++; y = contTop; first = true }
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
    // 한컴이 이 행을 이미 쪽에서 갈라 저장했으면(칸 줄 vertpos 되돌아감) 그 자리 그대로 가른다
    const boxes = splittable ? new Map(rowCells.map(c => [c.el, cellLineBoxes(c, BODY_H)] as const)) : undefined
    const hParts = boxes ? maxOf([...boxes.values()].flatMap(bs => bs.map(b => b.part)), 0) : 0
    /** 칸마다 부분별 줄(아래 부분 루프가 부분마다 다시 훑지 않게). 이 행에서 끝나는 여러 행 칸은 처음 볼 때 만든다 */
    const byPart = new Map([...(boxes ?? [])].map(([el, bs]) => [el, linesByPart(bs)] as const))
    const spanParts = new Map<Element, LineBox[][]>()
    // 갈라 저장한 행이라도 행 글 전체가 이 쪽에 다 들면 저장 갈림은 다른 조판의 값이다 — 행을 가르지 않는다
    // (같은 판 한컴 PDF: 두 줄 칸을 첫 줄 뒤에서 갈라 저장했는데 쪽 바닥까지 165pt 가 남아 인쇄는 그 쪽에 두 줄과 뒤 두 행까지)
    // 글만 든 칸만 본다: 칸 안 표·그림은 줄 바닥에 높이가 잡히지 않는다(별표 틀 칸 안 13행 표가 다음 쪽으로 간 것을 "다 든다"고 봤다).
    // 표 첫 쪽은 표 sz 에 한컴 첫 쪽 몫이 적혀 저장 갈림을 믿는다 — 이어진 쪽(page > 0)에서만 다시 본다
    const staleParts = !!boxes && hParts > 0 && page > 0 && rowCells.every(c => {
      const bs = boxes.get(c.el) ?? []
      if (!bs.length) return true
      if (c.sub && ["tbl", "pic", "rect", "ellipse", "polygon", "line", "curve", "arc", "container", "equation", "ole"].some(t => findFirst(c.sub!, t))) return false
      return y + c.marginT + maxOf(bs.map(q => q.bottom)) + c.marginB + outB <= pageBottom
    })
    if (boxes && hParts > 0 && !staleParts) {
      // 첫 조각의 첫 줄도 이 쪽 남은 자리에 안 들면 행째 다음 쪽에서 가른다 — 칸 줄 나눔과 같은 판정(위 여백 + 줄 바닥 ≤ 남은 높이 − 아래 여백)
      // (같은 판이 저장·인쇄한 한컴 PDF: 쪽 바닥 858 남은 자리의 갈라 저장한 행은 다음 쪽 맨 위부터 저장 줄 0~73600)
      if (!first && rowCells.some(c => { const b = (boxes.get(c.el) ?? []).find(x => x.part === 0); return !!b && c.marginT + b.bottom - b.origin > pageBottom - y - c.marginB })) { page++; y = contTop; first = true }
      const declared = num(findChildByLocalName(tbl, "sz"), "height")
      /** 부분 첫 줄에 앵커한 표로 이미 앞 쪽을 채운 줄 — 아래 '부분 줄의 표' 넘김에서 다시 세지 않는다 */
      const led = new Set<Element>()
      /** 앞 부분 줄에 앵커한 칸 안 표가 이 부분 쪽에서 끝나는 자리(조각 위에서 잰 높이 + 칸 아래 여백). 이 부분 조각은 거기까지 선다 */
      let floatFloor = 0
      let firstPh = 0
      for (let k = 0; k <= hParts; k++) {
        // 부분 첫 줄이 그 줄에 앵커한 쪽을 넘는 표의 끝 쪽 기준으로 저장됐으면(표 아래로 밀린 줄) 표는 이 부분 시작 쪽 맨 위부터 그리고,
        // 부분 줄은 표가 끝나는 쪽에서 — 사이 쪽은 줄 없는 조각(한컴 PDF: 칸이 갈린 뒤 첫 줄 30744 = 네 쪽에 걸친 표 끝 쪽 아래의 줄, 표는 앞 쪽 맨 위)
        if (k > 0 && floatSpan) {
          let lead = 0, place: Map<Element, number> | undefined
          for (const c of rowCells) {
            const b = byPart.get(c.el)?.[k]?.[0]
            if (!b) continue
            const f = floatSpan(b.seg, y + c.marginT, contTop + c.marginT)
            if (f?.el && f.pages > 0 && f.pages > lead && Math.abs(contTop + c.marginT + b.top - b.origin - f.endY) < 3000) { lead = f.pages; place = new Map([[f.el, y + c.marginT]]); led.add(b.seg) }
          }
          if (lead > 0) {
            const none = new Map(rowCells.map(c => [c.el, [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY] as [number, number]]))
            for (let e = 0; e < lead; e++) pieces.push({ page: page + e, y: contTop, h: pageBottom - contTop, range: none, place: e === 0 ? place : undefined })
            page += lead
          }
        }
        const range = new Map<Element, [number, number]>()
        let ext = 0, toNext = 0
        for (const c of rowCells) {
          const bs = boxes.get(c.el) ?? [], parts = byPart.get(c.el) ?? []
          const inK = parts[k] ?? [], next = firstAfterPart(parts, k)
          // 조각 원점 = 이 부분의 저장 좌표 0 — 첫 줄 앞 간격(저장 vertpos)을 살린다(한컴 PDF: 갈린 칸 쪽 첫 줄이 vertpos 1000 만큼 아래)
          const from = inK[0]?.origin ?? next?.origin ?? Number.POSITIVE_INFINITY
          range.set(c.el, [from, next?.top ?? Number.POSITIVE_INFINITY])
          if (inK.length) ext = Math.max(ext, inK[inK.length - 1].bottom - from + c.marginT + c.marginB)
          // 마지막 조각은 그 조각 줄에 앵커한 위아래 배치 개체 바닥까지 — 한컴 PDF: 갈린 칸 둘째 쪽 끝 줄에 앵커한 6행 표(8556) 아래 칸 여백까지가 조각
          // 앵커 줄이 표에 밀려 표 아래에 저장됐으면(앞 줄 바닥과 앵커 줄 사이에 표 몫이 든다) 표는 줄 위다. 줄 아래로 더하지 않는다(rhwp issue6795
          // 1371000 한컴 2020 PDF 9쪽: 조직도 표 26502 에 밀린 빈 문단 줄 29784. 줄 아래로 더해 조각이 56850, 표 끝 뒤 문단이 다음 쪽으로 밀렸다)
          if (k === hParts && inK.length && c.sub) for (const f of subFloatBottoms(c.sub)) {
            const i = bs.findIndex(x => x.seg === f.seg), b = bs[i]
            if (!b || b.part !== k) continue
            const prevBottom = i > 0 && bs[i - 1].part === k ? bs[i - 1].bottom : from
            if (b.top - (f.bottom - f.v0) >= prevBottom - 100) continue
            ext = Math.max(ext, b.top + f.bottom - f.v0 - from + c.marginT + c.marginB)
          }
          if (inK.length && next) toNext = Math.max(toNext, next.top - from + c.marginT + c.marginB)
        }
        // 이 행에서 끝나는 여러 행 칸도 갈라 저장했으면 다음 쪽 조각은 그 칸 같은 부분 내용까지 선다(같은 판 한컴 PDF: 두 행 병합 칸 둘째 부분
        // 21줄이 2쪽 위 270pt 를 차지하고 다음 행은 그 아래 — 한 행 칸 줄만 세면 다음 행이 병합 칸 글 위에 겹쳤다)
        if (k > 0) for (const c of spanEndsAt(r)) {
          let parts = spanParts.get(c.el)
          if (!parts) { parts = linesByPart(cellLineBoxes(c, BODY_H)); spanParts.set(c.el, parts) }
          const inK = parts[k] ?? []
          if (inK.length) ext = Math.max(ext, inK[inK.length - 1].bottom - inK[0].origin + c.marginT + c.marginB)
        }
        const last = k === hParts
        // 한컴은 갈라 저장한 표의 sz 높이에 첫 쪽 높이를 담는다(PDF: 첫 쪽 상자 65300, sz 65362) — 가운데 쪽은 다음 쪽 첫 줄 위까지 + 칸 여백(PDF 68820, 계산 68810)
        // (sz 가 첫 부분 내용보다 작으면 저장값이 첫 쪽 높이가 아니다 — 쪽 바닥까지). 첫 쪽 조각은 그 행 칸 저장 높이와 이 쪽 내용 중 큰 것을 넘지 않는다
        // (같은 판이 저장·인쇄한 한컴 PDF: 48행 표의 갈린 행 첫 쪽 칸 틀이 칸 높이 2116 에서 끝나고 쪽 바닥까지 17pt 가 빈다 — 가운데 칸 글도 그 안에서 맞춘다)
        const cellH = maxOf(rowCells.map(c => num(findChildByLocalName(c.el, "cellSz"), "height")), 0)
        const firstH = Math.min(declared > 0 && ty + declared - y >= ext ? Math.min(pageBottom - y, ty + declared - y) : pageBottom - y, Math.max(ext, cellH))
        // 두 쪽에 갈린 행의 가운데·아래 정렬 칸(칸 높이 고정 표는 모든 칸)은 글이 덜 차도 저장 높이만큼 선다 — 다음 쪽 조각은 칸 저장 높이에서
        // 첫 쪽 조각을 뺀 만큼(조판과 같은 규칙. 같은 판 PDF: 가운데 정렬 63,539 칸의 다음 쪽 조각 305.58pt, 남은 글만 세면 304.26pt)
        // (몫이 다음 쪽에 다 들지 않으면 칸 저장 높이는 두 쪽 나눔과 맞지 않는다 — 한컴이라면 또 갈랐을 것이니 남은 글만 센다)
        const share = last && k === 1 ? maxOf(rowCells.filter(c => tbl.getAttribute("noAdjust") === "1" || /^(CENTER|BOTTOM)$/.test(c.sub?.getAttribute("vertAlign") ?? "")).map(c => c.h - firstPh).filter(v => v <= pageBottom - contTop), 0) : 0
        // 앞 부분 칸 안 표가 이 쪽에서 끝나면 그 표 바닥까지 선다(rhwp issue6776 78494 한컴 2020 PDF 37쪽: 둘째 행 오른쪽 칸 안 표가 37쪽 중간에서
        // 끝나고 셋째 행은 그 아래. 이웃 칸 둘째 부분 글 높이만 세어 셋째 행을 칸 안 표 위에 겹쳤다)
        const ph = Math.max(last ? Math.max(ext, share) : k === 0 ? firstH : toNext > 0 ? Math.min(pageBottom - contTop, toNext) : pageBottom - contTop, floatFloor)
        floatFloor = 0
        if (k === 0) firstPh = ph
        // 마지막 부분 줄이 쪽을 넘으면(저장 나눔 뒤에 캐시 없이 다시 짠 칸 문단이 이어진 칸 — 다시 짜기는 칸 줄을 쪽으로 가르지 않는다) 그 부분도
        // 줄 경계에서 다음 쪽으로 잇는다(한컴 PDF: 저장 캐시가 두 쪽 몫에서 끝나고 뒤 문단 13개가 줄 정보 없는 신구조문 칸이 두 쪽 더. 한 조각으로 두면 쪽 밖까지 그렸다)
        const chunks = last ? lastPartChunks(rowCells, byPart, k, pageBottom - y, pageBottom - contTop) : undefined
        if (chunks) {
          for (let e = 0; e < chunks.length; e++) {
            const top = e === 0 ? y : contTop, endE = e === chunks.length - 1
            pieces.push({ page: page + e, y: top, h: endE ? chunks[e].ext : pageBottom - top, range: chunks[e].range })
          }
          page += chunks.length - 1; y = contTop; h = chunks[chunks.length - 1].ext
          break
        }
        pieces.push({ page, y, h: ph, range })
        if (!last) {
          // 이 부분 줄에 앵커한 떠 있는 표가 쪽을 넘으면(칸 안 중첩 표) 다음 부분은 그 표가 끝나는 쪽 — 사이 쪽은 줄 없는 조각(칸 틀만).
          // 다음 부분 첫 줄이 표 끝보다 위에 저장돼 있으면 그다음 쪽(한컴 PDF: 쪽 셋에 걸친 칸 안 표 뒤 칸 글이 표 끝 쪽 아래)
          // 표 끝과 견주는 다음 부분 첫 줄은 그 표를 품은 칸의 것만이다. 다른 칸의 다음 부분(쪽 맨 위부터)은 표와 상관없다(rhwp issue1891
          // external_bindata_link 한컴 2020 PDF 46쪽: 오른쪽 칸 표가 46쪽에서 끝나고 왼쪽 칸 둘째 부분도 46쪽 맨 위부터. 한 쪽을 더 건너뛰었다)
          let span = 0, spanEnd = 0, owner: CellModel | undefined
          if (floatSpan) for (const c of rowCells) {
            const bs = byPart.get(c.el)?.[k] ?? [], from = bs[0]?.origin ?? 0
            for (const b of bs) { if (led.has(b.seg)) continue; const f = floatSpan(b.seg, y + c.marginT + b.top - from, contTop + c.marginT); if (f && f.pages > span) { span = f.pages; spanEnd = f.endY; owner = c } }
          }
          if (span > 0 && owner) {
            const nb = byPart.get(owner.el)?.[k + 1]?.[0]
            const nextTop = nb ? contTop + owner.marginT + nb.top - nb.origin : Number.POSITIVE_INFINITY
            const skip = nextTop < spanEnd - 100 ? span + 1 : span
            for (let e = 1; e < skip; e++) pieces.push({ page: page + e, y: contTop, h: pageBottom - contTop, range: new Map(rowCells.map(c => [c.el, [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY]])) })
            page += skip
            if (skip === span) floatFloor = spanEnd - contTop + owner.marginB
          } else page++
          y = contTop; first = true
        } else h = ph
      }
      out.push(pieces)
      y += h; first = false
      continue
    }
    // 이 행에서 끝나는 여러 행 칸을 한컴이 이 행 안에서 쪽마다 갈라 저장했으면(첫 부분이 앞 행들보다 길다) 이 행을 그 부분대로 쪽마다 가른다.
    // 칸 틀은 쪽 바닥까지, 마지막 쪽 조각은 마지막 부분 내용까지. 한 행 칸 글은 첫 조각에 다 들어야 한다
    // (한컴 PDF: 두 행 병합 법령 칸이 둘째 행 안에서 네 번 갈려 26~30쪽. 행째 한 쪽에 두면 칸 글이 쪽 밖까지 그려졌다)
    const tail = cellSplit && r >= hdrRows && y < pageBottom ? tailSplitSpan(spanEndsAt(r), r, rowY, BODY_H) : undefined
    // 갈라 저장한 병합 칸이라도 칸 글 전체(이은 줄 바닥)가 칸 첫 행 자리부터 이 쪽에 다 들면 저장 갈림은 다른 조판의 값이다(위 staleParts 와 같다.
    // rhwp task2287 교육과정 지도 한컴 2022 PDF 153쪽: 세 행 병합 칸 여덟 줄 가운데 끝 줄을 다음 쪽 0 에 저장했는데 칸 높이 11782 가 여덟 줄을 품고,
    // PDF 는 그 줄과 다음 행까지 153쪽에 찍었다. 가르면 렌더가 한 쪽 늘었다)
    const staleTail = !!tail && page > 0 && out[tail.c.ra]?.length === 1 && !(tail.c.sub && ["tbl", "pic", "rect", "ellipse", "polygon", "line", "curve", "arc", "container", "equation", "ole"].some(t => findFirst(tail.c.sub!, t)))
      && out[tail.c.ra][0].y + tail.c.marginT + maxOf(cellLineBoxes(tail.c, BODY_H).map(b => b.bottom)) + tail.c.marginB + outB <= pageBottom
    if (tail && !staleTail && out[tail.c.ra]?.length === 1 && out[tail.c.ra][0].page === page && out[tail.c.ra][0].y + tail.ext[0] <= pageBottom + 100 &&
      rowCells.every(c => cellContentExtent(c) + c.marginT + c.marginB <= pageBottom - y)) {
      const n = tail.ext.length - 1
      const all = new Map(rowCells.map(c => [c.el, [0, Number.POSITIVE_INFINITY] as [number, number]]))
      const none = new Map(rowCells.map(c => [c.el, [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY] as [number, number]]))
      pieces.push({ page, y, h: pageBottom - y, range: all })
      for (let k = 1; k <= n; k++) pieces.push({ page: page + k, y: contTop, h: k < n ? pageBottom - contTop : tail.ext[n], range: none })
      out.push(pieces)
      page += n; y = contTop + tail.ext[n]; first = false
      continue
    }
    // 갈라 저장되지 않은 칸의 줄에 앵커한 떠 있는 표가 쪽을 넘으면 칸 틀은 그 표가 끝나는 쪽까지 잇는다 — 칸 줄은 다 첫 조각,
    // 사이 쪽은 줄 없는 조각, 끝 쪽 조각은 표 바닥 + 칸 아래 여백까지(같은 판이 저장·인쇄한 한컴 PDF: 칸 하나짜리 별표 서식 안의 26행 표가 세 쪽)
    if (boxes && floatSpan) {
      let span = 0, spanEnd = 0, mB = 0
      for (const c of rowCells) for (const b of boxes.get(c.el) ?? []) {
        const f = floatSpan(b.seg, y + c.marginT + b.top, contTop + c.marginT)
        if (f && f.pages > span) { span = f.pages; spanEnd = f.endY; mB = c.marginB }
      }
      if (span > 0) {
        const none = new Map(rowCells.map(c => [c.el, [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY] as [number, number]]))
        pieces.push({ page, y, h: pageBottom - y, range: new Map(rowCells.map(c => [c.el, [0, Number.POSITIVE_INFINITY] as [number, number]])), fill: true })
        for (let e = 1; e < span; e++) pieces.push({ page: page + e, y: contTop, h: pageBottom - contTop, range: none, fill: true })
        page += span
        const endH = Math.max(0, spanEnd - contTop) + mB
        pieces.push({ page, y: contTop, h: endH, range: none })
        out.push(pieces)
        y = contTop + endH; first = false
        continue
      }
    }
    // 칸 안 나눔 표도 행 바닥 + 표 바깥 아래 여백이 본문 바닥 안이어야 그 쪽에 다 놓인다 — 조판(splitTableRows)과 같은 판정
    // (같은 판 한컴 PDF: 남은 10,527 에 행 바닥 10,389 가 들어도 바깥 아래 283 을 더하면 넘어 그 행부터 다음 쪽, 저장 sz 9,107 = 앞 쪽 몫)
    if (splittable && y + h + outB > pageBottom) {
      const from = new Map<Element, number>()
      // 칸 저장 높이로 잰 행이 이 쪽에 들거나 한컴이 이 행을 갈라 저장했을 때(표 sz 가 첫 쪽 몫이라 칸 저장 높이보다 작다)만 저장 높이 밖 그림을
      // 칸 줄로 가른다. 아니면 행째 다음 쪽이다(rhwp issue8627 한컴 2020 PDF: 같은 1×2 표(칸 14897)가 row461 은 남은 자리 14897 에 들어 라벨이
      // 1쪽, 쪽 높이만 1·2199 짧은 row462·row2660 은 라벨까지 2쪽, 표 sz 12057 로 갈라 저장한 gap-save 는 라벨이 1쪽)
      // 한 행 표의 저장 높이(sz)가 칸 저장 높이보다 크면 한컴이 행을 그만큼 키워 저장했다 — 그 높이로 잰다(rhwp issue8627 two-save: 칸 14897, 표 15488)
      const savedRowH = Math.max(maxOf(rowCells.map(c => c.h), 0), nRows === 1 && floatOver ? declaredH : 0)
      // 글 없이 떠 있는 그림만 든 행은 저장 높이째 안 들어도 그림을 칸 줄로 가른다 — 칸 틀은 이 쪽 바닥까지, 그림은 다음 조각 맨 위. 글(라벨)이 든 행은
      // 종전대로 행째 넘긴다(rhwp issue8627 row462·two-save 한컴 2020 PDF: 라벨까지 2쪽)
      // (rhwp issue10185 haccp 한컴 2020 PDF 38·39쪽: 셋째 행(저장 21671, 그림 21082)이 바깥 아래 여백까지 40 넘쳐 38쪽에 빈 칸 틀, 그림은 39쪽 맨 위.
      // 39·40쪽 둘째 행(저장 17130, 그림 9476)·41·42쪽 첫 행(그림 32421)도 쪽 바닥에 빈 칸 틀. 행째 넘기면 표 꼬리가 길어 뒤 문단이 한 쪽씩 밀렸다)
      const savedSplit = nRows === 1 && declaredH > 0 && declaredH < savedRowH - 100
      const savedFits = y + savedRowH + outB <= pageBottom || savedSplit
      // 한컴이 갈라 저장한 한 행 표(첫 쪽 몫 sz 가 이 쪽에 든다)의 글 없는 그림 행도 그림을 칸 줄로 가른다 — 칸 저장 높이가 그림을 품어도 그림은 다음 조각 맨 위
      // (rhwp 간장 기증자 중간진도보고서 한컴 2024 PDF 23·24쪽: 52230 에 앵커한 1×1 표 sz 18257·칸 36782, 세로 오프셋 −52790 그림이 24쪽 맨 위. 행째 다음 쪽으로
      // 옮겨 칸 가운데에 그리면 그림이 58pt 내려가고 뒤 문단 "○ EU에서" 가 25쪽으로 밀렸다)
      // 그림 캡션 글은 그림과 한 덩어리라 글로 세지 않는다
      const inCaption = (e: Element, sub: Element): boolean => { for (let a = e.parentNode as Element | null; a && a !== sub; a = a.parentNode as Element | null) if (ln(a) === "caption") return true; return false }
      const splitPics = (!savedFits || (savedSplit && y + declaredH <= pageBottom + 100)) && rowCells.every(c => !c.sub || !Array.from(c.sub.getElementsByTagName("*") as unknown as Element[]).some(e => ln(e) === "t" && (e.textContent ?? "").trim() !== "" && (!savedFits || !inCaption(e, c.sub!))))
      const floats = new Map(rowCells.map(c => [c.el, [] as FloatLine[]] as const))
      const lines = new Map(rowCells.map(c => [c.el, savedFits || splitPics ? cellLinesWithFloats(c, BODY_H, floats.get(c.el), splitPics) : cellLines(c, BODY_H)] as const))
      // 그림 상자 위에서 갈렸는데 앵커 줄은 그 위(앞 조각)면 그림은 다음 조각 맨 위에 옮겨 그린다 — 앵커 줄 자리에 그리면 앞 쪽 바닥 밖이다
      // (rhwp issue10185 haccp 한컴 2020 PDF 44·45쪽: vertOffset 1489 로 칸 빈 문단에 앵커한 그림, 44쪽 바닥에 빈 칸 조각, 그림은 45쪽 맨 위)
      let movedFloats: Map<Element, number> | undefined
      // 행 첫 줄은 뒤 줄이 있으면 줄 간격까지 이 쪽에 들어야 한다 — 아니면 행째 다음 쪽(같은 판 한컴 PDF: 남은 19pt 에 첫 줄 12pt + 칸 여백은 들지만
      // 간격 7.2pt 를 더하면 넘치는 과태료 표 행이 다음 쪽 맨 위. 줄 하나뿐인 칸은 간격을 안 본다 — 가운데 정렬 한 줄 칸은 그 쪽에서 갈린다)
      const sp0 = new Map(rowCells.map(c => { const b = cellLineBoxes(c, BODY_H)[0]; return [c.el, b ? num(b.seg, "spacing") : 0] as const }))
      while (y + h + outB > pageBottom && BODY_H > rowY[hdrRows]) {
        const avail = pageBottom - y - outB
        let rem = 0, placed = false, allFit = true, blocked = false
        const cuts: [Element, number, number][] = []
        for (const c of rowCells) {
          const off = from.get(c.el) ?? 0
          const ls = (lines.get(c.el) ?? []).filter(l => l[0] >= off)
          if (!ls.length) { cuts.push([c.el, off, off]); continue }
          const end = maxOf(ls.map(l => l[1]))
          const k = ls.findIndex((l, i) => c.marginT + (l[1] + (off === 0 && i === 0 && ls.length > 1 ? sp0.get(c.el) ?? 0 : 0) - off) > avail - c.marginB)
          if (k < 0) { cuts.push([c.el, off, end + 1]); continue }
          allFit = false
          // 못 드는 줄이 이 조각 첫 줄과 같은 자리면(그림 상자와 그 앵커 줄) 한 줄도 못 놓은 것이다
          if (k > 0 && ls[k][0] > off) placed = true
          // 글 없이 그림만 든 행은 앵커 줄 자리부터 그림이 안 들어도 이 쪽에 빈 칸 틀을 두고 그림은 다음 조각(rhwp issue10185 haccp 한컴 2020 PDF 41·42쪽:
          // 세로 오프셋 −7464 그림 32421 이 든 첫 행, 41쪽 바닥에 빈 칸 틀, 그림은 42쪽 맨 위)
          else if (splitPics && !first && off === 0 && !!floats.get(c.el)?.length) placed = true
          // 첫 줄부터 못 놓는 칸이 있으면(그림 줄 등) 행을 가르지 않고 행째 다음 쪽 — 한컴 PDF: 섬네일 칸이 안 드는 수상작 행이 글 칸 첫 줄까지 다음 쪽
          else if (off === 0) blocked = true
          cuts.push([c.el, off, ls[k][0]])
          rem = Math.max(rem, end - ls[k][0] + c.marginT + c.marginB)
        }
        if (allFit) {
          // 칸 글은 다 들어가고 행 높이만 쪽을 넘는다 — 다음 쪽에 통째로 들어가는 행이면 행째 다음 쪽(한컴 PDF: 저장 높이 21905 사진 행이
          // 쪽 바닥에서 잘리지 않고 다음 쪽 맨 위에서 시작), 다음 쪽에도 안 들어가면 이 쪽 바닥까지(남는 높이는 버린다)
          // 이 행에서 시작하는 여러 행 칸의 글도 이 쪽 조각에 들어야 한다(같은 판 한컴 PDF: 두 줄 병합 칸이 쪽 바닥 남은 자리에 안 드는 연락처 표가 통째 다음 쪽)
          const spanCells = byRow[r].filter(c => c.rs > 1)
          // 쪽 나눔으로 저장한 여러 행 칸은 첫 부분만 이 쪽에 들면 된다(같은 판 한컴 PDF: 첫 줄 뒤를 나눠 저장한 두 행 병합 칸 다섯이 쪽 바닥에 첫 줄만 두고 다음 행부터 다음 쪽)
          const spanExt = (c: CellModel): number => { const bs = cellLineBoxes(c, BODY_H); return bs.some(b => b.part > 0) ? maxOf(bs.filter(b => b.part === 0).map(b => b.bottom)) : cellContentExtent(c) }
          if (!first && h <= pageBottom - contTop && [...rowCells.map(c => cellContentExtent(c) + c.marginT + c.marginB), ...spanCells.map(c => spanExt(c) + c.marginT + c.marginB)].some(e => e > avail)) { page++; y = contTop; first = true; break }
          // 갈린 칸 안의 표는 남는 행 높이를 버리지 않고 다음 쪽 맨 위에 잇는다(같은 PDF: 빈 행 조각 34pt). 본문 표는 이 쪽 바닥까지 —
          // 다만 한 쪽에 드는 행이고 칸 정렬대로 놓은 글이 이 쪽에 다 들며 남는 높이가 크면(1000 넘게) 그 몫도 다음 쪽 맨 위 빈 조각으로 잇는다
          // (같은 판 한컴 PDF: 저장 높이 4954 가운데 정렬 한 줄 행이 쪽 바닥 3111 에서 갈려 다음 쪽 맨 위 20.4pt 조각. 남는 높이 281·437 은 버린다)
          const carry = !nested && h - avail > ROW_CARRY_MIN && h <= pageBottom - contTop && rowCells.every(c => {
            const e = cellContentExtent(c) + c.marginT + c.marginB, va = c.sub?.getAttribute("vertAlign") ?? "TOP"
            return (va === "CENTER" ? (h + e) / 2 : va === "BOTTOM" ? h : e) <= avail
          })
          if ((nested || carry) && avail > 0) {
            pieces.push({ page, y, h: avail, range: new Map(rowCells.map(c => [c.el, [from.get(c.el) ?? 0, Number.POSITIVE_INFINITY]])), place: movedFloats })
            movedFloats = undefined
            for (const c of rowCells) from.set(c.el, Number.POSITIVE_INFINITY)
            page++; y = contTop; first = true; h -= avail
            continue
          }
          h = avail
          break
        }
        if (blocked && !first) { page++; y = contTop; first = true; continue }
        if (!placed) {
          // 이 쪽에 한 줄도 못 놓는다 — 쪽 맨 위면 그대로 넘치게 두고, 아니면 행째 다음 쪽
          if (first) break
          page++; y = contTop; first = true
          continue
        }
        pieces.push({ page, y, h: avail, range: new Map(cuts.map(([el, a, b]) => [el, [a, b]])), place: movedFloats })
        movedFloats = undefined
        for (const [el, , b] of cuts) {
          from.set(el, b)
          const c = rowCells.find(x => x.el === el)!
          for (const f of floats.get(el) ?? []) if (f.top === b && f.anchor < b) (movedFloats ??= new Map()).set(f.el, contTop + c.marginT + f.omT)
        }
        // 그림을 다음 조각으로 넘긴 행은 칸 저장 높이에서 앞 조각을 뺀 높이까지 선다(rhwp issue10185 haccp 한컴 2020 PDF 40쪽: 저장 17130 행의 다음 조각
        // 12143, 그림 바닥까지만 세면 9758. issue5734 cell_float_stack_stored_vpos PDF 2쪽 칸 틀도 같다)
        page++; y = contTop; first = true; h = splitPics ? Math.min(Math.max(rem, savedRowH - avail), pageBottom - contTop) : rem
      }
      pieces.push({ page, y, h, range: new Map(rowCells.map(c => [c.el, [from.get(c.el) ?? 0, Number.POSITIVE_INFINITY]])), place: movedFloats })
      out.push(pieces)
      y += h; first = false
      continue
    }
    // 행 단위 표는 행 바닥 + 표 바깥 아래 여백이 본문 바닥을 넘으면 그 행부터 다음 쪽 — reflow 와 같은 판정(한컴 PDF: 바깥 아래 141 인
    // 96행 표가 바닥 70018 에 행 바닥 69901 이 드는데도 그 행을 다음 쪽 머리 행 아래로 넘긴다). 칸 안 나눔 표의 행은 위에서 칸 줄로 가른다.
    // 바닥에서 더 떨어져야 든다 — 이어진 쪽 100, 첫 쪽 20(칸 줄로 가르는 reflow 와 같은 값). 한컴 PDF: 5,277행 별표가 이어진 쪽마다
    // 행 바닥 + 바깥 아래 뒤로 84~135 가 남아야 그 행을 둔다(162쪽 모두 쪽마다 놓인 행이 같은 범위, 0 이면 40쪽부터 한 행씩 당겨 161쪽)
    // 칸 간격 표는 행 높이에 간격이 들어 있어 더 두지 않는다(같은 판 한컴 PDF: 간격 198 표의 마지막 행이 바닥 215 남기고 그 쪽 — 100 을 더 두면 넘겼다)
    // 칸 안 나눔 표라도 한 행 칸이 없어 칸 줄로 가를 수 없는 행(여러 행 칸만 걸친 행)은 행 바닥 + 바깥 아래 여백이 본문 바닥 안이어야 한다(rhwp issue10187
    // pps 한컴 2024 PDF 36·37쪽: 두 행 병합 칸 둘만 걸친 565 행이 앞 쪽 바닥 남은 610 에 바깥 아래 283 을 더하면 넘어 37쪽 맨 위)
    // 쪽 맨 위(바깥 위 여백 아래 100 안)에서 시작한 표의 첫 쪽도 이어진 쪽과 같이 100(rhwp issue10413 firstfrag_reserve_boundary 한컴 2020 PDF: 쪽 맨 위 6행 표들의 셋째 행이 바닥까지
    // 93 남으면 다음 쪽, 103 남으면 그 쪽. 20 으로 50·93 남은 표의 셋째 행을 첫 쪽에 두어 두 쪽 모자랐다)
    const topTable = page === 0 && ty - capAbove - MT - num(findChildByLocalName(tbl, "outMargin"), "top") < 100
    if (!first && y + h + (cellSplit ? (rowCells.length ? 0 : outB) : outB + (num(tbl, "cellSpacing") > 0 ? 0 : page > 0 || topTable ? 100 : 20)) > pageBottom && r >= hdrRows) { page++; y = contTop; first = true }
    // 칸을 쪼개지 않는 표(나눔 TABLE)는 여러 행 칸이 묶은 행들을 쪼갤 수 없다 — 묶음 첫 행에서 묶음 전체가 이 쪽에 안 들면 묶음째 다음 쪽
    // (한컴 PDF: 두 행 병합 칸 "3 BOM 자동 작성 정확도" 묶음의 첫 행이 앞 쪽에 들어도 두 행을 함께 다음 쪽 맨 위로)
    else if (!first && tbl.getAttribute("pageBreak") === "TABLE" && r >= hdrRows && (groupEnds ??= rowGroupEnds(cells, nRows))[r] >= 0) {
      const end = groupEnds[r]
      const groupH = rowY[Math.min(end, nRows)] - rowY[r]
      if (end > r + 1 && y + groupH + outB > pageBottom && groupH <= pageBottom - contTop) { page++; y = contTop; first = true }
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
