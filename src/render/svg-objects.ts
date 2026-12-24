/**
 * 레이아웃 렌더의 표·그림 그리기(svg-render 에서 나눔). 구역 렌더(svg-section)가 쪽 프리패스에 표 쪽 계산(tableContPages·cellFloatSpan)을,
 * 문단 그리기(svg-content drawPara)가 ctx.draw 로 표·그림 그리기를 부른다
 */
// slop-gate: off (svg-render.ts 의 코드를 글자 그대로 옮겼다: 경고 글과 주석을 바꾸지 않는다)

import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { toInt32, maxOf, minOf } from "./layout.js"
import { ln, elements, num, findFirst, columnAt, columnLeft, buildPara, type ExtentMemo, cellContentExtent, collectCells, tableColumns, columnsWidth, measureTableHeight, measureTableRowHeights, MAX_TABLE_CELLS, MAX_TABLE_SPAN_ROWS, droppedCells, tableRowCount, cellColumns, startsColumnZone, captionExtra } from "./para-model.js"
import { cellLineBoxes, floatEnd, planTableRows, pushedLead, pushedLeads, repeatHeaderRows, spanTextRanges, tableCutBottom, vertposResets, type CellFloatSpan, type RowPiece } from "./table-pages.js"
import { subFloatBottoms } from "./reflow-tables.js"
import { objectGeometry } from "./shape-geometry.js"
import { cellParaTop, linePushedBy } from "./object-anchor.js"
import { imageClipSpace } from "./image-clip.js"
import { imageLookAttrs, imageSymbol } from "./fill-paint.js"
import { pictureEffects } from "./pic-effects.js"
import { pictureBorder } from "./shape-draw.js"
import { parseImageLook } from "./head-styles.js"
import { drawTableFills, drawTableLines, type CellFrame } from "./table-borders.js"
import { pt, pageNo, bboxOf, regionOpenTag, parentId, emit, warnOnce, drawPara, type Ctx } from "./svg-content.js"

// ─── 표 ───────────────────────────────────────────

/**
 * 본문 표가 이어지는 쪽 수 — drawTable 과 같은 행 조각 계획(planTableRows: 행 단위 넘김, CELL 표는 칸 줄 경계에서 가름).
 * 프리패스가 표 뒤 문단의 쪽을 표가 끝나는 쪽으로 보내는 데 쓴다(한컴 저장본: 쪽을 넘는 표 뒤 문단 vertpos 는 표 끝 쪽 기준)
 */
export function tableContPages(tbl: Element, ty: number, MT: number, BODY_H: number, memo: ExtentMemo, slack = 0, floatSpan?: CellFloatSpan, nested = false, contMT = MT, bottom = MT + BODY_H): { pages: number; endY: number; firstPage: number; ends: number[] } {
  const pcs = planTableRows(tbl, collectCells(tbl), measureTableRowHeights(tbl, memo), ty, MT, BODY_H, slack, floatSpan, nested, contMT, bottom).flat()
  const last = pcs.reduce((a, b) => (b.page > a.page || (b.page === a.page && b.y + b.h > a.y + a.h) ? b : a), pcs[0] ?? { page: 0, y: ty, h: 0 })
  const ends: number[] = [], outB = num(findChildByLocalName(tbl, "outMargin"), "bottom")
  for (const pc of pcs) ends[pc.page] = Math.max(ends[pc.page] ?? 0, pc.y + pc.h + outB)
  return { pages: last.page, endY: last.y + last.h, firstPage: pcs[0]?.page ?? 0, ends }
}

/**
 * 갈린 칸 줄에 앵커한 떠 있는 표가 쪽을 넘는 만큼(planTableRows 의 CellFloatSpan) — 표 위 = 앵커 줄 위 + 바깥 위 여백 + 세로 오프셋.
 * 칸 안 개체는 글을 밀지 않으므로 줄 위 기준이다(한컴 저장본: 칸 안 70행 표의 앵커 줄 horzsize 0, 표는 그 줄 자리부터 세 쪽)
 */
export function cellFloatSpan(MT: number, BODY_H: number, memo: ExtentMemo, slack: number): CellFloatSpan {
  /** 줄마다 마지막으로 답한 자리와 값. 행 계획이 같은 자리를 두 번 묻는데, 그때마다 다시 구하면 겹친 표마다 곱으로 늘어난다 */
  const asked = new Map<Element, { at: string; span: ReturnType<CellFloatSpan> }>()
  return (seg, top, contMT, bottom) => {
    const lsa = seg.parentNode as Element | null, p = lsa?.parentNode as Element | null
    if (!p || ln(p) !== "p") return undefined
    // 표를 품지 않은 문단은 바로 돌아간다. 줄마다 문단 모델을 다시 만들어 칸 줄 수의 제곱이었다(칸 하나 4,000줄이 89쪽에 7.7초)
    if (!elements(p).some(r => ln(r) === "run" && elements(r).some(o => ln(o) === "tbl"))) return undefined
    const at = `${top} ${contMT} ${bottom}`, hit = asked.get(seg)
    if (hit?.at === at) return hit.span
    const segs = elements(lsa!).filter(e => ln(e) === "lineseg"), k = segs.indexOf(seg)
    const m = buildPara(p)
    let best: ReturnType<CellFloatSpan>
    for (const o of m.objs) {
      if (o.tag !== "tbl" || o.inline) continue
      const pos = findChildByLocalName(o.el, "pos")
      if ((pos?.getAttribute("vertRelTo") ?? "PARA") !== "PARA") continue
      const segK = Math.max(0, m.segs.findIndex((sg, i) => sg.textpos <= o.index && (i === m.segs.length - 1 || m.segs[i + 1].textpos > o.index)))
      if (segK !== k) continue
      // 앵커 줄이 이 표에 밀려 저장됐으면(줄 = 앞 문단 끝 + 표) 표는 줄 위가 아니라 문단 위에서 시작한다 — 그릴 때와 같다
      const segV = num(seg, "vertpos"), pTop = cellParaTop(p, memo.paraGeom ?? new Map())
      const start = linePushedBy(o, segV, pTop) ? top - (segV - (pTop ?? segV)) : top
      const ty = start + num(findChildByLocalName(o.el, "outMargin"), "top") + Math.max(0, toInt32(pos?.getAttribute("vertOffset") ?? undefined, 0))
      const span = tableContPages(o.el, ty, MT, BODY_H, memo, slack, cellFloatSpan(MT, BODY_H, memo, slack), true, contMT, bottom)
      if ((span.pages > 0 || span.endY < ty + measureTableHeight(o.el, memo) - 1) && (!best || span.pages > best.pages)) best = { ...span, el: o.el }
    }
    asked.set(seg, { at, span: best })
    return best
  }
}

/** 돌려주는 것은 다음 쪽이나 단으로 넘어간 표의 끝(쪽, 가로 옮김, 마지막 행 바닥). 시작 쪽에서 끝난 표는 undefined */
export function drawTable(tbl: Element, tx: number, ty: number, ctx: Ctx, depth: number): { page: number; dx: number; y: number } | undefined {
  if (depth > 64) { warnOnce(ctx, "depth", "중첩 깊이 64 초과: 이하 생략"); return }
  ctx.stats.tables++
  const tblSz = findChildByLocalName(tbl, "sz")
  const cells = collectCells(tbl)
  if (cells.length === 0 || cells.length > MAX_TABLE_CELLS) return
  if (droppedCells.has(tbl)) warnOnce(ctx, "table-span-rows", `표 병합 칸 ${droppedCells.get(tbl)}개 생략: 병합이 덮는 행 수 합 한도(${MAX_TABLE_SPAN_ROWS}) 초과`)

  const nCols = cells.reduce((n, c) => Math.max(n, c.ca + c.cs), 0)
  const nRows = tableRowCount(cells)
  // 간격을 칸 너비에 나눠 섞으면 열마다 2.5pt 씩 왼쪽으로 밀렸다. 세로는 칸 위마다 간격(행 높이가 품는다)
  const cols = tableColumns(tbl, cells), { x: colX, gap: sp } = cols
  // 행 높이는 쪽 프리패스(tableContPages)·재배치와 같은 모델 — 칸 간격(cellSpacing)도 행에 든다
  const rowH = measureTableRowHeights(tbl, ctx.extentMemo)
  const rowY: number[] = [0]
  for (let r = 0; r < nRows; r++) rowY.push(rowY[r] + rowH[r])

  // 표 region — 페이지에 걸친 표는 시작 페이지에서 잘려 그려지므로(조판 캐시에 분할점 없음) 시작 페이지
  // 조각만 기록하고 경고한다. sourceId = hp:tbl id (IR 표와의 조인 키, #76)
  const tblH = rowY[nRows]
  if (ty + tblH > ctx.pageH + 100) warnOnce(ctx, "table-split", "페이지에 걸친 표 — 분할 지오메트리가 없어 시작 페이지 영역만 region 으로 기록")
  const tblId = ctx.regions.add("table", bboxOf(ctx, tx, ty, colX[nCols] + (sp > 0 ? sp * (nCols + 1) : 0), tblH), { sourceId: tbl.getAttribute("id") ?? undefined, parentId: parentId(ctx) })
  emit(ctx, regionOpenTag(tblId, "table", pageNo(ctx)))
  ctx.parentStack.push(tblId)

  // 본문 쪽을 넘는 표는 행 단위로 다음 쪽에 이어 그린다 — 행 바닥이 본문 바닥을 넘으면 그 행부터 다음 쪽 맨 위(쪽이 모자라면 늘린다).
  // repeatHeader 면 머리 행(칸 header="1")을 이어진 쪽마다 다시 그린다. 쪽마다 적어도 한 행은 놓는다(행보다 낮은 쪽은 잘린다)
  const startPage = ctx.page
  const hdrRows = repeatHeaderRows(tbl, cells, nRows)
  // 행 조각 계획 — 칸 안 나눔(CELL) 표는 행을 칸 줄 경계에서 갈라 다음 쪽에 잇는다(table-pages.ts, 쪽 프리패스와 같은 계획)
  const slack = ctx.geom.PH - ctx.geom.MT - ctx.geom.BODY_H
  // 갈린 칸 안의 떠 있는 표도 쪽에서 가른다(칸 안 중첩 표 — 그 칸 계획이 이 표가 끝나는 쪽을 셌다)
  const splitHere = depth === 1 || (!!ctx.splitCell && findChildByLocalName(tbl, "pos")?.getAttribute("treatAsChar") !== "1")
  const floatSpan = cellFloatSpan(ctx.geom.MT, ctx.geom.BODY_H, ctx.extentMemo, slack)
  const frame = depth !== 1 ? ctx.splitFrame : undefined
  /** 바깥 칸 조각이 세로 정렬로 내려간 몫(시작 쪽에서 pg 째 쪽) */
  const leadAt = (pg: number): number => frame?.leads.get(startPage + pg) ?? 0
  /** 시작 쪽 각주 영역의 높이. 갈린 칸 안의 표는 바깥 표가 시작한 쪽에서만 */
  const notes = frame ? (frame.notes?.page === startPage ? frame.notes.h : 0) : pushedLead(tbl, ty)?.notes ?? 0
  if (splitHere && frame) pushedLeads.set(tbl, { ty, lead: leadAt(0), notes, later: leadAt })
  const cutBottom = tableCutBottom(tbl, frame?.bottom ?? ctx.geom.MT + ctx.geom.BODY_H)
  const plan = splitHere ? planTableRows(tbl, cells, rowH, ty, ctx.geom.MT, ctx.geom.BODY_H, slack, floatSpan, depth !== 1, frame?.top, frame?.bottom) : rowH.map((h, r) => [{ page: 0, y: ty + rowY[r], h }] as RowPiece[])
  const splitSaved = ctx.splitCell
  ctx.splitCell = false
  // 지역 좌표 다단 구역의 최상위 표는 쪽 대신 다음 단에 잇는다 — 조각 k 는 시작 단 + k 번째 단(마지막 단 다음은 다음 쪽 첫 단).
  // 한컴 PDF: 2단 가로 쪽의 11행 설계기준 별표가 단마다 머리 행을 되풀이하며 다섯 단(종전엔 첫 단 한 쪽에 겹쳐 그렸다)
  const flow = depth === 1 && ctx.colFlow && plan.some(ps => ps.some(pc => pc.page > 0)) ? ctx.colFlow : undefined
  const c0 = flow ? Math.min(flow.n - 1, columnAt(flow, tx - flow.x0)) : 0
  const pageAt = (pg: number): number => flow ? startPage + Math.floor((c0 + pg) / flow.n) : startPage + pg
  const dxAt = (pg: number): number => !flow ? 0 : flow.xs ? columnLeft(flow, (c0 + pg) % flow.n) - columnLeft(flow, c0) : ((c0 + pg) % flow.n - c0) * (flow.w + flow.gap)
  for (const pc of plan.flat()) for (const [el, py] of pc.place ?? []) (ctx.objPlace ??= new Map()).set(el, { page: pageAt(pc.page), y: py })
  const contParts = [...new Set(plan.flat().map(pc => pc.page).filter(pg => pg > 0))]
  while (ctx.pages.length <= maxOf(contParts.map(pageAt), startPage)) ctx.pages.push([])
  // 1패스: 배경 → 2패스: 콘텐츠 → 3패스: 테두리 (테두리가 배경/콘텐츠 위)
  type CellGeom = CellFrame & { c: typeof cells[number]; pieces?: RowPiece[] }
  const xw = (c: typeof cells[number], pg = 0) => ({ x: tx + dxAt(pg) + colX[c.ca] + sp * c.ca, w: columnsWidth(cols, c) })
  const geom: CellGeom[] = []
  for (const c of cells) {
    const pcs = plan[c.ra]
    if (c.rs === 1 && (pcs.length > 1 || pcs[0].cross && cellLineBoxes(c, ctx.geom.BODY_H).some(b => pcs[0].cross!.has(b.seg)))) {
      // 갈린 행: 조각마다 칸 틀, 내용은 첫 조각에서 조각별로 나눠 그린다. 안쪽 표의 끝 행이 쪽 바닥에서 잘려 끝나는 칸도 같다
      pcs.forEach((pc, k) => geom.push({ c, page: pageAt(pc.page), part: pc.page, ...xw(c, pc.page), y: pc.y, h: pc.h, pieces: k === 0 ? pcs : [] }))
      continue
    }
    // 쪽을 넘는 여러 행 칸은 쪽마다 그 쪽에 놓인 행만큼 칸 틀을 두고, 글은 spanTextRanges 대로 쪽마다 나눠 그린다
    if (c.rs > 1) {
      const span = plan.slice(c.ra, Math.min(c.ra + c.rs, nRows)).flat()
      const pages = [...new Set(span.map(pc => pc.page))]
      if (pages.length > 1) {
        const bs = cellLineBoxes(c, ctx.geom.BODY_H)
        const frames = pages.map(pg => {
          const on = span.filter(pc => pc.page === pg)
          return { y0: minOf(on.map(pc => pc.y)), y1: maxOf(on.map(pc => pc.y + pc.h)) }
        })
        const ranges = spanTextRanges(c, bs, frames.map((f, i) => f.y0 + (pages[i] ? 0 : notes)), floatSpan, cutBottom)
        const groups: RowPiece[] = pages.map((pg, i) => ({ page: pg, y: frames[i].y0, h: frames[i].y1 - frames[i].y0, range: new Map([[c.el, ranges[i]]]) }))
        groups.forEach((pc, k) => geom.push({ c, page: pageAt(pc.page), part: pc.page, ...xw(c, pc.page), y: pc.y, h: pc.h, pieces: k === 0 ? groups : [] }))
        continue
      }
    }
    const end = plan[Math.min(c.ra + c.rs, nRows) - 1][0], h = end.y + end.h - pcs[0].y
    geom.push({ c, page: pageAt(pcs[0].page), part: pcs[0].page, ...xw(c, pcs[0].page), y: pcs[0].y, h })
  }
  // 반복 머리 행은 이어진 쪽 표 위에, 갈린 칸 안 표면 그 칸 내용 위(splitFrame)에서
  const contBase = frame?.top ?? ctx.geom.MT
  const hdrCells = hdrRows > 0 ? cells.filter(c => c.ra < hdrRows) : []
  // 머리 행 자체가 놓인 쪽(표째 다음 쪽으로 옮긴 표)에는 다시 그리지 않는다
  const hdrPages = new Set(plan.slice(0, hdrRows).flat().map(pc => pc.page))
  for (const pg of contParts) if (!hdrPages.has(pg)) for (const c of hdrCells) geom.push({ c, page: pageAt(pg), part: pg, head: true, ...xw(c, pg), y: contBase + leadAt(pg) + num(findChildByLocalName(tbl, "outMargin"), "top") + rowY[c.ra], h: rowY[Math.min(c.ra + c.rs, nRows)] - rowY[c.ra] })
  // 행 높이(measureTableRowHeights)는 칸 위 간격을 품고 마지막 행은 아래 간격까지 품는다 — 칸 틀은 그 간격을 뺀 자리
  if (sp > 0) for (const g of geom) { g.y += sp; g.h -= sp + (g.c.ra + g.c.rs >= nRows ? sp : 0) }
  drawTableFills(tbl, geom, ctx)
  // 칸 안 표의 그림은 바깥 칸에서도 잘린다. 쪽 영역 제한을 끈(flowWithText 0) 떠 있는 표는 칸을 벗어난다
  const boxSaved = ctx.cellBox, around = staysInCell(tbl) ? boxSaved : undefined, fixedRows = tblSz?.getAttribute("protect") === "1"
  for (const g of geom) {
    const { c } = g
    if (!c.sub || (g.pieces && g.pieces.length === 0)) continue
    ctx.page = g.page
    // 여러 단에 갈린 칸은 조각마다 가로 자리가 달라 바깥 칸의 범위만 쓴다
    ctx.cellBox = g.pieces && flow ? around : {
      x0: Math.max(g.x, around?.x0 ?? -Infinity), x1: Math.min(g.x + g.w, around?.x1 ?? Infinity),
      y1: Math.min(fixedRows && !g.pieces ? g.y + g.h - c.marginB : Infinity, around?.y1 ?? Infinity),
    }
    if (g.pieces) {
      // 갈린 칸 — 줄마다 그 줄이 든 조각의 쪽·위치로(첫 조각 위 기준 vertpos 로 잠시 바꿔 그린 뒤 되돌린다)
      const boxes = cellLineBoxes(c, ctx.geom.BODY_H)
      const contV = new Map(boxes.map(b => [b.seg, b.top]))
      const pieceOf = (v: number): number => Math.max(0, g.pieces!.findIndex(pc => { const r = pc.range?.get(c.el); return !!r && v >= r[0] && v < r[1] }))
      // 세로 가운데·아래 칸은 조각마다 그 조각 내용([조각 원점, 마지막 줄 바닥])을 조각 안에서 맞춘다(칸 나눔 표가 쪽을 넘는 633개 문서의 한컴 PDF: 줄이 있는
      // 가운데 정렬 조각은 첫 쪽·사이 쪽·끝 쪽 모두 남는 높이의 절반만큼 내려간다. 18095317 11~15쪽 칸 틀 75401 안 39줄이 3.4pt)
      const va = c.sub.getAttribute("vertAlign") ?? "TOP"
      const pieceOff = g.pieces.map(() => 0)
      if (va !== "TOP") {
        const at = new Map(boxes.map(b => [b.seg, { b, k: pieceOf(b.top) }] as const))
        const bottoms = g.pieces.map(() => Number.NEGATIVE_INFINITY)
        const grow = (k: number, bottom: number): void => { bottoms[k] = Math.max(bottoms[k], bottom - (g.pieces![k].range?.get(c.el)?.[0] ?? 0)) }
        /** 앵커 줄과 다른 조각에 옮겨 그릴 이 칸의 그림과 그 조각. 쪽을 넘는 표는 끝 조각의 내용으로 이미 본다 */
        const placed = new Map<Element, number>()
        g.pieces.forEach((pc, k) => { for (const el of pc.place?.keys() ?? []) if (ln(el) !== "tbl") { let a = el.parentNode; while (a && a !== c.sub) a = a.parentNode; if (a) placed.set(el, k) } })
        for (const { b, k } of at.values()) grow(k, b.bottom)
        for (const f of subFloatBottoms(c.sub)) { const hit = f.seg && at.get(f.seg); if (hit && !placed.has(f.obj) && !g.pieces[hit.k].cross?.has(hit.b.seg)) grow(hit.k, floatEnd(f, hit.b)) }
        for (const [el, k] of placed) bottoms[k] = Math.max(bottoms[k], g.pieces[k].place!.get(el)! - g.pieces[k].y - c.marginT + num(findChildByLocalName(el, "sz"), "height") + captionExtra(el) + num(findChildByLocalName(el, "outMargin"), "bottom"))
        g.pieces.forEach((pc, k) => {
          // 쪽을 넘는 안쪽 표는 글 앞·뒤 배치라도 이 쪽 조각 바닥까지가 내용이다(rhwp task2097 75544 한컴 PDF 59쪽: 가운데 정렬 칸의 글 앞 표가 쪽 바닥까지, 글은 칸 맨 위)
          for (const [seg, end] of pc.cross ?? []) if (at.get(seg)?.k === k) bottoms[k] = Math.max(bottoms[k], end - pc.y - c.marginT)
          const free = pc.h - c.marginT - c.marginB - bottoms[k]
          if (Number.isFinite(free)) pieceOff[k] = Math.max(0, va === "CENTER" ? free / 2 : free)
        })
        for (const [el, k] of placed) ctx.objPlace!.get(el)!.y += pieceOff[k]
      }
      // 칸 문단 줄을 모두 조각 좌표로 바꿔 둔 뒤 그리고 끝에 되돌린다. 문단 원점은 그 문단 첫 줄이 든 조각 칸 위라 줄 자리가 조각 안 저장 자리(음수 아님)다.
      // 문단마다 첫 조각 기준으로 바꿨다 되돌리면 뒤 조각 줄이 음수가 되고 앞 문단 끝(cellParaTop)은 저장 좌표로 읽혀, 표에 밀려 저장된 빈 문단 줄의
      // 표를 줄 아래에 그렸다(rhwp issue6795 1371000 한컴 2020 PDF 9쪽: 칸 셋째 부분의 조직도 표는 밀린 줄 29784 위, 부분 맨 위)
      const laid = elements(c.sub).filter(p => ln(p) === "p").map(p => {
        const lsa = findChildByLocalName(p, "linesegarray"), segs = lsa ? elements(lsa).filter(e => ln(e) === "lineseg") : []
        const saved = segs.map(sg => sg.getAttribute("vertpos")), savedH = segs.map(sg => sg.getAttribute("horzpos"))
        // 정렬로 내린 몫도 문단 원점에 넣는다. 첫 문단에 앵커한 안쪽 표는 줄이 아니라 문단 위에서 잰다(rhwp pr9349 grow-bottom-align 한컴 2020 PDF 1쪽:
        // 아래 정렬 칸의 안쪽 표가 338 내려가 있다)
        const k0 = segs.length ? pieceOf(contV.get(segs[0]) ?? num(segs[0], "vertpos")) : 0
        const pBase = g.pieces![k0].y + c.marginT + pieceOff[k0]
        const pages = segs.map(sg => {
          const v = contV.get(sg) ?? num(sg, "vertpos")
          const k = pieceOf(v)
          const pc = g.pieces![k], from = pc.range?.get(c.el)?.[0] ?? 0
          sg.setAttribute("vertpos", String(v - from + pc.y + c.marginT + pieceOff[k] - pBase))
          // 다음 단에 놓인 조각의 줄은 단만큼 오른쪽(첫 조각 칸 왼쪽 기준으로 그린다)
          const dx = dxAt(pc.page) - dxAt(g.pieces![0].page)
          if (dx) sg.setAttribute("horzpos", String(num(sg, "horzpos") + Math.round(dx)))
          return pageAt(pc.page)
        })
        return { p, segs, saved, savedH, pages, pBase }
      })
      for (const { p, pages, pBase } of laid) {
        ctx.splitCell = splitHere
        // 이 칸 안 표가 이어지는 쪽의 시작(바깥 표의 이어진 쪽 위, 머리 행 아래 + 칸 위 여백)과 쪽마다 내려갈 수 있는 맨 아래(이 표 조각의 맨 아래 − 칸 아래 여백)
        // 겹친 중첩이면 바깥 겹이 이어진 쪽에서 시작하는 자리부터 쌓는다(이 표가 갈린 칸 안 표면 그 칸 내용 위)
        const frameSaved = ctx.splitFrame
        ctx.splitFrame = { top: contBase + num(findChildByLocalName(tbl, "outMargin"), "top") + rowY[hdrRows] + c.marginT, bottom: cutBottom - c.marginB, leads: new Map(g.pieces.map((pc, k) => [pageAt(pc.page), pieceOff[k] + leadAt(pc.page)])), notes: notes ? { page: startPage, h: notes } : undefined }
        drawPara(p, g.x + c.marginL, pBase, g.w - c.marginL - c.marginR, ctx, depth + 1, pages)
        ctx.splitFrame = frameSaved
        ctx.splitCell = false
      }
      for (const { segs, saved, savedH } of laid) segs.forEach((sg, i) => { sg.setAttribute("vertpos", saved[i] ?? "0"); if (savedH[i] != null) sg.setAttribute("horzpos", savedH[i]!) })
      continue
    }
    const innerW = g.w - c.marginL - c.marginR
    const innerH = g.h - c.marginT - c.marginB
    const extent = cellContentExtent(c, ctx.extentMemo)
    const va = c.sub.getAttribute("vertAlign") ?? "TOP"
    let yoff = 0
    if (va === "CENTER") yoff = Math.max(0, (innerH - extent) / 2)
    else if (va === "BOTTOM") yoff = Math.max(0, innerH - extent)
    // 칸 안 다단 — 줄 vertpos 가 되돌아갈 때마다 다음 단: 그 줄들을 단 폭 + 간격만큼 오른쪽에 그린다(줄 horzpos 를 잠시 옮긴다)
    // (한컴 PDF: 2단 칸의 17~31번 항목이 오른쪽 단)
    const cols = cellColumns(c.sub)
    const moved: Array<[Element, string | null]> = []
    if (cols) {
      const colW = (innerW - cols.gap * (cols.n - 1)) / cols.n
      let col = 0, prevV = Number.NEGATIVE_INFINITY
      for (const p of elements(c.sub)) if (ln(p) === "p") {
        const lsa = findChildByLocalName(p, "linesegarray")
        for (const sg of lsa ? elements(lsa) : []) if (ln(sg) === "lineseg") {
          const v = num(sg, "vertpos")
          if (v < prevV) col = Math.min(cols.n - 1, col + 1)
          prevV = v
          if (col > 0) { moved.push([sg, sg.getAttribute("horzpos")]); sg.setAttribute("horzpos", String(num(sg, "horzpos") + Math.round(col * (colW + cols.gap)))) }
        }
      }
    }
    // 한 조각으로 그리는 칸의 되돌아간 줄은 앞 줄 아래 연속 자리로 잠시 옮겨 그린다(cellLineBoxes 의 top) — 단 정의 문단에서 0 부터 다시 센 줄,
    // 이 쪽에 다 들어 따르지 않은 저장 갈림(같은 판 한컴 PDF: 두 줄 칸의 둘째 줄이 첫 줄 아래 — 저장 vertpos 0 그대로면 첫 줄에 겹쳤다)
    const zoneMoved: Array<[Element, string | null]> = []
    if (!cols) {
      const zone = elements(c.sub).some((q, k) => k > 0 && ln(q) === "p" && startsColumnZone(q))
      const bs = zone || vertposResets(c.sub) ? cellLineBoxes(c, ctx.geom.BODY_H) : []
      if (zone || bs.some(b => b.part > 0)) for (const b of bs) if (b.top !== num(b.seg, "vertpos")) { zoneMoved.push([b.seg, b.seg.getAttribute("vertpos")]); b.seg.setAttribute("vertpos", String(b.top)) }
    }
    for (const p of elements(c.sub)) {
      if (ln(p) !== "p") continue
      drawPara(p, g.x + c.marginL, g.y + c.marginT + yoff, g.w - c.marginL - c.marginR, ctx, depth + 1)
    }
    for (const [sg, hp] of moved) sg.setAttribute("horzpos", hp ?? "0")
    for (const [sg, v] of zoneMoved) sg.setAttribute("vertpos", v ?? "0")
  }
  ctx.cellBox = boxSaved
  drawTableLines(tbl, geom, ctx)
  ctx.page = startPage
  ctx.splitCell = splitSaved
  ctx.parentStack.pop()
  emit(ctx, "</g>")
  const last = plan[nRows - 1]?.at(-1)
  if (depth === 1 && ctx.hosts) {
    const at = new Map<number, number>()
    for (const pc of plan.flat()) at.set(pageAt(pc.page), Math.max(at.get(pageAt(pc.page)) ?? 0, pc.y + pc.h))
    ctx.hosts.set(tbl, at)
  }
  return last && last.page > 0 ? { page: pageAt(last.page), dx: dxAt(last.page), y: last.y + last.h } : undefined
}

// ─── 이미지 ───────────────────────────────────────

/** 칸 안에 놓이는 개체인가. 쪽 영역 안으로 제한을 끈(flowWithText 0) 떠 있는 개체는 칸을 벗어나고, 묶음 안 그림(pos 없음)은 묶음을 따른다 */
const staysInCell = (el: Element): boolean => {
  const pos = findChildByLocalName(el, "pos")
  return !!pos && (pos.getAttribute("treatAsChar") === "1" || pos.getAttribute("flowWithText") !== "0")
}

/**
 * 칸을 넘는 그림은 칸 바깥 변에서 잘린다. 글과 표는 안 잘린다(한컴 PDF: 바깥 변을 넘은 글자처럼 취급 그림 362장 중 356장이 그 변까지 보이고, 안쪽
 * 여백만 넘은 155장 중 151장은 다 보인다. 떠 있는 그림도 같다: 156776114 4쪽 가로 오프셋 −887 인 사진은 왼쪽 3.72pt 가 잘린다).
 * 크기를 고정한 표(sz protect)는 행이 자라지 않아 칸 안쪽 아래 변에서도 잘린다(156776047 13쪽 도표 2.88pt)
 */
export function drawPic(pic: Element, x: number, y: number, ctx: Ctx): void {
  const sz = findChildByLocalName(pic, "sz"), box = ctx.cellBox
  let w = num(sz, "width", 5669), h = num(sz, "height", 5669)
  const cut = !!box && (x < box.x0 - 1 || x + w > box.x1 + 1 || y + h > box.y1 + 1) && staysInCell(pic)
  if (cut) {
    const cid = `cclip${ctx.defs.length}`
    ctx.defs.push(`<clipPath id="${cid}"><rect x="${pt(box.x0)}" y="0" width="${pt(Math.max(0, box.x1 - box.x0))}" height="${pt(Math.max(0, Math.min(box.y1, ctx.pageH)))}"/></clipPath>`)
    emit(ctx, `<g clip-path="url(#${cid})">`)
  }
  // 돌린 사진: sz 는 돌린 외접 상자, 그림은 curSz 틀(원래 크기 그대로면 0)로 그 상자 중심에 놓고 돌린다 (objectGeometry, #116)
  const cur = findChildByLocalName(pic, "curSz"), org = findChildByLocalName(pic, "orgSz"), flip = findChildByLocalName(pic, "flip")
  const cw = num(cur, "width"), ch = num(cur, "height")
  const rotated = objectGeometry(pic, x, y, Math.abs(cw) || num(org, "width") || w, Math.abs(ch) || num(org, "height") || h, w, h)
  if (rotated.rotation) { x = rotated.x; y = rotated.y; w = rotated.w; h = rotated.h; ctx.regionRotations.push(rotated.rotation) }
  let flipX = flip?.getAttribute("horizontal") === "1", flipY = flip?.getAttribute("vertical") === "1"
  // 음수 크기는 돌리거나 뒤집은 그림에서만 거꾸로다(한컴 PDF: 14177679 6쪽의 180도 돌린 그림은 좌우만 바뀌고, 돌리지 않은 보도자료 로고는 바로 선다)
  if (rotated.rotation || flipX || flipY) { flipX = flipX !== cw < 0; flipY = flipY !== ch < 0 }
  drawPicFrame(pic, x, y, w, h, rotated.transform, ctx, flipX, flipY)
  if (rotated.rotation) ctx.regionRotations.pop()
  if (cut) emit(ctx, "</g>")
}

/** 묶음 안 그림은 행렬(transform)에 뒤집기까지 들어 있다 */
export function drawPicFrame(pic: Element, x: number, y: number, w: number, h: number, transform: string, ctx: Ctx, flipX = false, flipY = false): void {
  // 차트·OLE 개체는 참조가 개체 요소에 있다
  const img = pic.hasAttribute("binaryItemIDRef") ? pic : findFirst(pic, "img")
  const ref = img?.getAttribute("binaryItemIDRef")
  const loaded = ref != null ? ctx.images.get(ref) : undefined
  const imgId = ctx.regions.add("image", bboxOf(ctx, x, y, w, h), { sourceId: ref ?? undefined, parentId: parentId(ctx) })
  emit(ctx, regionOpenTag(imgId, "image", pageNo(ctx)))
  const close = transform ? "</g></g>" : "</g>"
  if (transform) emit(ctx, `<g transform="${transform}">`)
  // 문서에 자료가 없는 그림은 자리만 비운다(한컴 PDF: rhwp missing_picture_print, 36483048_approval_body). 자료는 있는데 못 푼 그림의 상자는 page-images.ts
  if (!loaded) {
    warnOnce(ctx, `img:${ref}`, `이미지 바이너리 누락: ${ref ?? "(ref 없음)"}`)
    emit(ctx, close)
    return
  }
  // 쪽 아래나 위로 완전히 나간 그림은 싣지 않는다: 보이지 않고 한컴 PDF 에도 없다(korea-kr 156782412 꼬리말 글상자에서 넘친 둘째 표의 그림 셋이
  // 용지 바닥 841.88pt 아래 842.2 ~ 845pt 에 놓이는데 PDF 에는 첫 표의 그림만 있다). 돌리거나 묶음 행렬이 걸린 그림은 그린 자리가 달라 그대로 둔다
  // 용지 왼쪽·오른쪽으로 완전히 나간 그림도 같다(한컴 2020·2022·2024 PDF: rhwp issue7333 aaaaaa 쪽마다 용지 폭 595.28pt 밖 694.3pt 의 그림 49개,
  // issue10263 press_release_square_header_title_table 790.8pt, issue6787 electronic-ballot-form 697.9pt 둘이 모두 PDF 에 없다).
  // 거울 여백으로 옮겨 그리는 쪽은 옮긴 뒤의 자리로 본다
  const px = x + (ctx.bodyDx?.(ctx.page) ?? 0)
  if (!transform && !ctx.regionRotations.length && (y >= ctx.pageH || y + h <= 0 || px >= ctx.geom.PW || px + w <= 0)) {
    emit(ctx, close)
    return
  }
  ctx.stats.images++
  const on = pageNo(ctx), placed = (loaded.placed ??= new Map())
  placed.set(on, (placed.get(on) ?? 0) + 1)
  // imgClip 좌표계는 imgDim(이미지 내용 상자) 기준이다 — orgSz(최초 삽입 크기)가 아니다.
  // 실측(데모 코퍼스 pic 267개): clip==dim 254개(크롭 없음)·실제 크롭 8개 모두 dim 기준.
  // orgSz 로 비교하면 리사이즈된 로고(dim<org)가 좌상단 코너로 잘못 잘려 로고가 깨진다.
  const clip = findChildByLocalName(pic, "imgClip")
  const imgDim = findChildByLocalName(pic, "imgDim")
  const orgSz = findChildByLocalName(pic, "orgSz")
  const dimW = num(imgDim, "dimwidth"), dimH = num(imgDim, "dimheight")
  // 오른쪽·아래가 왼쪽·위보다 앞선 상자는 한컴도 무시하고 온 그림을 그린다(rhwp 156564340·156638890: left 0·right 304·top 6240·bottom 2619)
  const cl = num(clip, "left"), ct = num(clip, "top"), cr = num(clip, "right"), cb = num(clip, "bottom")
  // 참조(전체 내용) 공간: imgDim 우선, 없으면 그림의 제 크기(imageClipSpace — orgSz 로 보면 hwpspec 표본 내용 38700 × 5400 에
  // 15000 × 15000 상자가 왼쪽 일부만 늘여 그렸다), 그것도 모르면 orgSz 폴백
  const ownSpace = !(dimW > 0 && dimH > 0) && clip ? imageClipSpace(loaded, cr, cb) : null
  const refW = ownSpace ? ownSpace[0] : dimW > 0 ? dimW : num(orgSz, "width")
  const refH = ownSpace ? ownSpace[1] : dimH > 0 ? dimH : num(orgSz, "height")
  const cropped =
    refW > 0 && refH > 0 && clip != null && (cl > 0 || ct > 0 || cr < refW || cb < refH) && cr > cl && cb > ct
  const box = { x, y, w, h }, fx = pictureEffects(pic, box, ctx.paint)
  if (fx.under) emit(ctx, fx.under)
  const symId = imageSymbol(loaded, ctx.defs), look = imageLookAttrs(parseImageLook(img!), ctx.paint) + fx.attrs
  if (look) emit(ctx, `<g${look}>`)
  // 자른 뒤에 뒤집는다(rhwp exam_eng 4쪽: 원본 위에서 28px 를 자른 그림이 한컴 PDF 에서 위아래로 뒤집혀 있다)
  if (flipX || flipY) emit(ctx, `<g transform="matrix(${flipX ? -1 : 1} 0 0 ${flipY ? -1 : 1} ${flipX ? pt(2 * x + w) : 0} ${flipY ? pt(2 * y + h) : 0})">`)
  if (cropped) {
    // 참조 좌표계 viewBox로 크롭 창을 내고, 이미지는 전체 내용 크기로 깐다
    emit(ctx,
      `<svg x="${pt(x)}" y="${pt(y)}" width="${pt(w)}" height="${pt(h)}" viewBox="${pt(cl)} ${pt(ct)} ${pt(cr - cl)} ${pt(cb - ct)}" preserveAspectRatio="none">` +
      `<use href="#${symId}" x="0" y="0" width="${pt(refW)}" height="${pt(refH)}"/></svg>`,
    )
  } else {
    emit(ctx, `<use href="#${symId}" x="${pt(x)}" y="${pt(y)}" width="${pt(w)}" height="${pt(h)}"/>`)
  }
  if (flipX || flipY) emit(ctx, "</g>")
  if (look) emit(ctx, "</g>")
  const border = pictureBorder(pic, box)
  if (border) emit(ctx, border)
  emit(ctx, close)
}
