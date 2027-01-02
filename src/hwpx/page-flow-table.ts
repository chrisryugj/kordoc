/**
 * HWPX 쪽 경계 프리패스(page-boundary.ts)가 쓰는 본문 표 읽기: 쪽 흐름에 넣을 표(hwpxFlowTable), 표가 뒤 글을 미는지, 빈 앵커 줄 넘김(#381).
 */

import { anchorLineSpills, sideGap, SIDE_GAP_MIN, type FlowTable, type FlowCellInput } from "../hwp-table-page.js"
import { tooManyRows } from "../hwp-table-lines.js"
import { childElements, linesegsOf, localName, numAttr, OBJECT_TAGS, paraText, tableRows } from "./page-dom.js"

/** 글자 모양 id(charPrIDRef) → 글자 크기(HWPUNIT). 칸 줄 정보 없는 글 칸의 높이 근거를 따질 때 쓴다(#380) */
export type CharSize = (id: string) => number | undefined

/** 개체 없는 글 문단인가 (앞 앵커 문단의 줄 자리, hwp-page-reflow.ts) */
export function plainPara(p: Element): boolean {
  for (const r of childElements(p)) if (localName(r) === "run") for (const o of childElements(r)) if (OBJECT_TAGS.has(localName(o))) return false
  return paraText(p).trim() !== ""
}


/** int32 로 저장된 음수(uint32 표기) */
export const int32 = (v: number): number => v >= 2 ** 31 ? v - 2 ** 32 : v

/** 문단에 앵커한, 쪽 아래에 붙인 위아래 배치 개체가 본문 바닥에서 차지하는 높이. 없으면 0 (render/reflow-tables.ts pageBottomReserve 와 같은 조건, 표는 저장 높이) */
export function pageBottomReserve(p: Element): number {
  let r = 0
  for (const run of childElements(p)) if (localName(run) === "run") for (const o of childElements(run)) {
    if (!OBJECT_TAGS.has(localName(o)) || o.getAttribute("textWrap") !== "TOP_AND_BOTTOM") continue
    const k = childElements(o), pos = k.find(e => localName(e) === "pos"), sz = k.find(e => localName(e) === "sz"), om = k.find(e => localName(e) === "outMargin")
    if (!pos || !sz || pos.getAttribute("treatAsChar") === "1" || pos.getAttribute("vertRelTo") !== "PAGE" || pos.getAttribute("vertAlign") !== "BOTTOM") continue
    r = Math.max(r, int32(numAttr(pos, "vertOffset")) + numAttr(sz, "height") + (om ? numAttr(om, "top") + numAttr(om, "bottom") : 0))
  }
  return r
}

/**
 * 표가 뒤 글을 표 아래로 미는지: 글자처럼 취급(줄이 표를 품는다), 문단 기준 위아래 배치, 옆에 글 들 자리가 없는 문단 기준 어울림.
 * 글 앞·뒤 배치와 쪽·종이 기준 표는 글을 밀지 않는다(렌더러 쪽 프리패스와 같은 구분). 그런 표가 쪽을 넘어도 뒤 글의 쪽은 그대로다
 */
export function tablePushesText(tbl: Element, bodyW: number): boolean {
  const kids = childElements(tbl)
  const pos = kids.find(e => localName(e) === "pos")
  if (pos?.getAttribute("treatAsChar") === "1") return true
  if ((pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA") return false
  const wrap = tbl.getAttribute("textWrap") ?? "TOP_AND_BOTTOM"
  if (wrap === "TOP_AND_BOTTOM") return true
  if (wrap !== "SQUARE") return false
  const om = kids.find(e => localName(e) === "outMargin")
  const w = numAttr(kids.find(e => localName(e) === "sz") ?? tbl, "width"), ho = int32(pos ? numAttr(pos, "horzOffset") : 0)
  const align = pos?.getAttribute("horzAlign") ?? "LEFT"
  const x0 = align === "RIGHT" ? bodyW - ho - w : align === "CENTER" ? (bodyW - w) / 2 + ho : ho
  const omL = om ? numAttr(om, "left") : 0, omR = om ? numAttr(om, "right") : 0
  return sideGap(x0 - omL, x0 + w + omR, bodyW) < SIDE_GAP_MIN
}

/**
 * #381: 표만 담은 빈 앵커 문단의 줄만 다음 쪽 맨 위로 넘어갔나(anchorLineSpills). 위아래 배치·절대 높이·칸 간격 0·본문 안·위 정렬·오프셋 0 인
 * 표가 문단의 유일한 내용일 때만 본다(HWP 는 hwp5/page-boundary.ts 의 같은 판정)
 */
export function anchorAloneOnNextPage(p: Element, tbl: Element, ft: FlowTable, space: number, lineHeight: number): boolean {
  if (p.getAttribute("columnBreak") === "1") return false
  const kids = childElements(tbl)
  const pos = kids.find(e => localName(e) === "pos")
  if (kids.find(e => localName(e) === "sz")?.getAttribute("heightRelTo") !== "ABSOLUTE" || (pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA") return false
  if (tbl.getAttribute("textWrap") !== "TOP_AND_BOTTOM" || numAttr(tbl, "cellSpacing") !== 0
    || pos?.getAttribute("flowWithText") !== "1" || pos.getAttribute("holdAnchorAndSO") === "1"
    || pos.getAttribute("vertAlign") !== "TOP" || numAttr(pos, "vertOffset") !== 0) return false
  for (const run of childElements(p)) {
    if (localName(run) === "linesegarray") continue
    if (localName(run) !== "run" || childElements(run).some(e => e !== tbl && (localName(e) !== "t" || e.textContent))) return false
  }
  return anchorLineSpills(ft, space, lineHeight)
}

/** 칸 안에 띄워 놓는 그림·도형 요소 */
const FLOAT_SHAPES = new Set(["pic", "rect", "ellipse", "arc", "polygon", "curve", "container", "ole"])

/**
 * 쪽 흐름에 넣을 본문 표: 글자처럼 취급하지 않고 문단에 붙어 흐르는(vertRelTo PARA) 나눔 표. 글자처럼 취급하는 표는 쪽에서 가르지 않는다.
 * 쪽 기준(vertRelTo PAGE) 위 정렬 위아래 배치 나눔 표도 흘린다(pageRel: 본문 위에서 세로 오프셋만큼 아래, placeTable)
 */
export function hwpxFlowTable(tbl: Element, depth = 0, charSize?: CharSize, cellW?: number): (FlowTable & { vertOffset: number; pageRel?: boolean }) | null {
  const kids = childElements(tbl)
  const pos = kids.find(e => localName(e) === "pos")
  const pageRel = depth === 0 && pos?.getAttribute("vertRelTo") === "PAGE" && pos.getAttribute("vertAlign") === "TOP"
    && (tbl.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") === "TOP_AND_BOTTOM"
  if (pos?.getAttribute("treatAsChar") === "1" || ((pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA" && !pageRel)) return null
  const split = tbl.getAttribute("pageBreak")
  // 칸 안 중첩 표(depth > 0)는 높이만 잰다: 위아래 배치와 옆에 글 들 자리가 없는 어울림(cellW = 칸 글 폭, hwp5/page-flow-table.ts 와 같다)만,
  // 나눔 설정은 보지 않는다
  const nestWrap = tbl.getAttribute("textWrap") ?? "TOP_AND_BOTTOM"
  if (depth > 0 ? nestWrap !== "TOP_AND_BOTTOM" && !(nestWrap === "SQUARE" && cellW !== undefined && tablePushesText(tbl, cellW)) : split !== "TABLE" && split !== "CELL") return null
  const inM = kids.find(e => localName(e) === "inMargin")
  const om = kids.find(e => localName(e) === "outMargin")
  const cells: FlowCellInput[] = []
  let rows = numAttr(tbl, "rowCnt")
  for (const tr of kids) {
    if (localName(tr) !== "tr") continue
    for (const tc of childElements(tr)) {
      if (localName(tc) !== "tc") continue
      const ck = childElements(tc)
      const addr = ck.find(e => localName(e) === "cellAddr"), sz = ck.find(e => localName(e) === "cellSz")
      if (!addr || !sz) continue
      const span = ck.find(e => localName(e) === "cellSpan")
      // hasMargin="0" 이면 칸 여백 대신 표 안 여백(렌더러 collectCells 와 같다)
      const m = tc.getAttribute("hasMargin") === "0" ? inM : ck.find(e => localName(e) === "cellMargin") ?? inM
      const mv = (side: string): number => {
        const v = m ? numAttr(m, side) : 141
        if (v < 0x8000) return v
        const d = inM ? numAttr(inM, side) : 141
        return d < 0x8000 ? d : 141
      }
      const sub = ck.find(e => localName(e) === "subList")
      const row = numAttr(addr, "rowAddr"), rowSpan = Math.max(1, span ? numAttr(span, "rowSpan") : 1)
      rows = Math.max(rows, row + rowSpan)
      cells.push({
        row, rowSpan, height: numAttr(sz, "height"), textWidth: numAttr(sz, "width") - mv("left") - mv("right"),
        marginT: mv("top"), marginB: mv("bottom"), header: tc.getAttribute("header") === "1",
        paras: sub ? childElements(sub).filter(q => localName(q) === "p").map(q => {
          const inner = depth < 3 ? childElements(q).filter(r => localName(r) === "run").flatMap(r => childElements(r).filter(o => localName(o) === "tbl")) : []
          const nest = inner.map(o => hwpxFlowTable(o, depth + 1, undefined, numAttr(sz, "width") - mv("left") - mv("right"))).filter(o => o !== null)
          const inline = inner.filter(o => childElements(o).find(e => localName(e) === "pos")?.getAttribute("treatAsChar") === "1")
            .map(o => ({ key: o, rows: tableRows(o) }))
          // 문단 기준 글자처럼 아닌 어울림·위아래 배치 표의 저장 아래 끝(FlowPara.ext, hwp5/page-flow-table.ts 와 같다)
          const ext = inner.reduce((m, o) => {
            const ok = childElements(o), op = ok.find(e => localName(e) === "pos"), oz = ok.find(e => localName(e) === "sz"), om2 = ok.find(e => localName(e) === "outMargin")
            const wrap = o.getAttribute("textWrap") ?? "TOP_AND_BOTTOM"
            if (!op || !oz || op.getAttribute("treatAsChar") === "1" || (op.getAttribute("vertRelTo") ?? "PARA") !== "PARA" || (wrap !== "TOP_AND_BOTTOM" && wrap !== "SQUARE")) return m
            const h = numAttr(oz, "height")
            return h < 2 ** 31 ? Math.max(m, Math.max(0, int32(numAttr(op, "vertOffset"))) + (om2 ? numAttr(om2, "top") + numAttr(om2, "bottom") : 0) + h) : m
          }, -1)
          // 문단 기준 위아래 배치 그림·도형(글자처럼 아님, hwp5/page-flow-table.ts 와 같다)
          const objs = childElements(q).filter(r => localName(r) === "run").flatMap(r => childElements(r).filter(o => FLOAT_SHAPES.has(localName(o))))
            .flatMap(o => {
              const ok = childElements(o), op = ok.find(e => localName(e) === "pos"), oz = ok.find(e => localName(e) === "sz"), om2 = ok.find(e => localName(e) === "outMargin")
              // 캡션 있는 개체는 뺀다(hwp5/page-flow-table.ts 와 같다)
              if (!op || !oz || op.getAttribute("treatAsChar") === "1" || (op.getAttribute("vertRelTo") ?? "PARA") !== "PARA"
                || (o.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") !== "TOP_AND_BOTTOM" || ok.some(e => localName(e) === "caption")) return []
              const height = numAttr(oz, "height")
              return height > 0 && height < 2 ** 31 ? [{ vertOffset: Math.max(0, int32(numAttr(op, "vertOffset"))), height, outTop: om2 ? numAttr(om2, "top") : 0, outBottom: om2 ? numAttr(om2, "bottom") : 0 }] : []
            })
          const segs = linesegsOf(q).map(s => ({ v: numAttr(s, "vertpos"), vs: numAttr(s, "vertsize"), th: numAttr(s, "textheight"), sp: numAttr(s, "spacing"), hs: numAttr(s, "horzsize") }))
          // 줄 정보 없는 문단은 글자 크기를 둔다(unsizedRowsMatter)
          const size = !segs.length && charSize ? childElements(q).reduce((m, r) => localName(r) === "run" ? Math.max(m, charSize(r.getAttribute("charPrIDRef") ?? "") ?? 0) : m, 0) : 0
          return {
            text: paraText(q),
            segs,
            ...(nest.length ? { nest } : {}),
            ...(inline.length ? { inline } : {}),
            ...(ext >= 0 ? { ext } : {}),
            ...(objs.length ? { objs } : {}),
            ...(size > 0 ? { size } : {}),
          }
        }) : [],
        key: tc,
      })
    }
  }
  if (tooManyRows(rows, cells.length)) return null
  return {
    key: tbl, rows, cells, cellSplit: split === "CELL", repeatHeader: tbl.getAttribute("repeatHeader") === "1",
    outTop: om ? numAttr(om, "top") : 0, outBottom: om ? numAttr(om, "bottom") : 0,
    declared: numAttr(kids.find(e => localName(e) === "sz") ?? tbl, "height"),
    vertOffset: Math.max(0, int32(pos ? numAttr(pos, "vertOffset") : 0)),
    ...(pageRel ? { pageRel } : {}),
  }
}
