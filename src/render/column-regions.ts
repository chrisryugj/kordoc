/**
 * 구역 중간 단 영역(다단 설정 나누기)의 줄을 쪽 좌표로 옮기고(hwp-column-zones.ts) 단 구분선 자리를 잡는다.
 */
import { columnGeom, columnLeft, columnWidth, elements, findFirst, ln, num, startsColumnZone, type ColumnGeom } from "./para-model.js"
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { placeColumnZones, type ZoneColumns } from "../hwp-column-zones.js"

interface Zone { nCol: number; colW: number; gap: number; g: ColumnGeom }

function zoneOf(colPr: Element | null, BODY_W: number): Zone {
  const g = columnGeom(colPr, BODY_W)
  return { nCol: g.n, colW: g.w, gap: g.gap, g }
}

/** 단 정의 → 단 영역 놓기(placeColumnZones)에 줄 단 모양. 배분 다단 이름은 한컴 공개 OWPML 정의 BALANCED_NEWSPAPER 와 rhwp 저장본의 BalancedNewspaper */
export function zoneColumns(colPr: Element | null, bodyW: number): ZoneColumns {
  const g = columnGeom(colPr, bodyW)
  return { n: g.n, w: g.w, balanced: /^BALANCED_?NEWSPAPER$/i.test(colPr?.getAttribute("type") ?? ""), left: c => columnLeft(g, c) }
}

/** 문단 run 의 단 정의 (칸 안 문단 것은 아니다: 최상위 문단만 부른다) */
export function ownColPr(p: Element): Element | null {
  for (const run of elements(p)) if (ln(run) === "run") for (const c of elements(run)) if (ln(c) === "ctrl") { const cp = findChildByLocalName(c, "colPr"); if (cp) return cp }
  return null
}

/** 단 구분선 하나: 쪽과 본문 영역 왼쪽 위에서 잰 자리, 모양을 적은 colLine */
export interface ColumnLine { page: number; x: number; top: number; bottom: number; style: Element }

/**
 * 단 구분선(colPr colLine): 단 사이 가운데에, 단 영역의 첫 줄 위(문단 위 간격은 뺀다)부터 그 쪽 마지막 줄 바닥까지. 각주가 있는 쪽은 본문 바닥까지다
 * (한컴 PDF: 두 단 시험지 297.6pt·68.0 → 쪽마다 내용 끝, 미주만 이어지는 쪽도 같다. 143E433F 는 자리차지 제목 상자가 민 첫 줄 87.86 → 본문 바닥 756.13).
 * 미주가 시작한 단은 미주 구분선 위·아래 간격(gap)만큼 더 길다(시험지 PDF 7종: 위 20mm·아래 20mm 면 113.4pt).
 * 배분 다단은 단 나누기마다 끊는다(rhwp shortcut 한컴 2020 PDF 3쪽: 여섯 줄 옆 점선과 단 나누기 뒤 한 줄 옆 점선이 따로)
 * paraPages 의 문단은 구역 차례이고 끝에 미주 문단이 온다(미주는 구역 끝의 단으로 흐른다). later = 구역 중간 단 영역도 단으로 놓였나
 */
export function columnLines(paraPages: ReadonlyMap<Element, number[]>, body: { w: number; h: number }, spaceBefore: (p: Element) => number, footPages?: ReadonlySet<number>, later = false, note?: { page: number; x: number; gap: number }): ColumnLine[] {
  const out: ColumnLine[] = []
  let zone: Zone | null = null, style: Element | null = null, balanced = false, spans = new Map<number, { top: number; bottom: number }>()
  const close = (): void => {
    if (zone && style) for (const [page, s] of spans) for (let c = 1; c < zone.nCol; c++) {
      // 앞 단 오른쪽 끝과 이 단 왼쪽 끝의 가운데
      const left = columnLeft(zone.g, c), prevEnd = columnLeft(zone.g, c - 1) + columnWidth(zone.g, c - 1)
      out.push({ page, x: zone.g.xs ? (left + prevEnd) / 2 : c * (zone.colW + zone.gap) - zone.gap / 2, top: s.top, bottom: footPages?.has(page) ? body.h : s.bottom, style })
    }
  }
  for (const [p, pages] of paraPages) {
    if (!zone || (later && startsColumnZone(p))) {
      close()
      const colPr = ownColPr(p), line = colPr && findChildByLocalName(colPr, "colLine")
      zone = zoneOf(colPr, body.w)
      style = zone.nCol > 1 && line && (line.getAttribute("type") ?? "NONE") !== "NONE" ? line : null
      balanced = later && zoneColumns(colPr, body.w).balanced
      spans = new Map()
    } else if (balanced && p.getAttribute("columnBreak") === "1") { close(); spans = new Map() }
    if (!style) continue
    const lsa = findChildByLocalName(p, "linesegarray"), colW = zone.colW
    elements(lsa ?? p).filter(e => ln(e) === "lineseg").forEach((seg, k) => {
      const page = pages[k] ?? pages[0] ?? 0, v = num(seg, "vertpos"), h = num(seg, "horzpos"), s = spans.get(page)
      const top = Math.max(0, k ? v : v - spaceBefore(p)), bottom = v + num(seg, "vertsize") + (note && page === note.page && h >= note.x && h < note.x + colW ? note.gap : 0)
      spans.set(page, s ? { top: Math.min(s.top, top), bottom: Math.max(s.bottom, bottom) } : { top, bottom })
    })
  }
  close()
  return out
}

/** 구역 중간 단 영역이 있으면 줄 좌표를 옮기고, 다음 단으로 넘어간 줄(쪽 나눔이 아닌 되돌아감)과 다단 영역 문단의 단 폭·간격을 돌려준다.
 *  단 폭은 그리기가 개체를 앵커 줄이 든 단에 놓는 데 쓴다(줄만 옮기면 단 안 표가 첫 단 자리에 겹쳐 그려졌다). 없으면 null */
export function globalizeColumnRegions(root: Element, BODY_W: number, BODY_H: number): { colSwitch: Set<Element>; paraCols: Map<Element, ColumnGeom> } | null {
  const paras = elements(root).filter(p => ln(p) === "p")
  const own = paras.map((p, i) => i > 0 ? ownColPr(p) : null)
  if (!own.some(z => z)) return null
  const first = findFirst(root, "colPr")
  const segs = paras.map(p => { const lsa = findChildByLocalName(p, "linesegarray"); return lsa ? elements(lsa).filter(s => ln(s) === "lineseg") : [] })
  const placed = placeColumnZones(zoneColumns(first, BODY_W), paras.map((p, i) => ({
    columns: own[i] ? zoneColumns(own[i], BODY_W) : undefined, pageBreak: p.getAttribute("pageBreak") === "1", columnBreak: p.getAttribute("columnBreak") === "1",
    lines: segs[i].map(s => ({ v: num(s, "vertpos"), h: num(s, "horzpos"), vs: num(s, "vertsize"), hs: num(s, "horzsize") })),
  })), BODY_H, num(findFirst(root, "secPr"), "spaceColumns"))
  if (!placed) return null

  const colSwitch = new Set<Element>()
  const paraCols = new Map<Element, ColumnGeom>()
  let zone = zoneOf(first, BODY_W)
  paras.forEach((p, i) => {
    // 줄 없는 문단의 단 정의는 영역을 바꾸지 않는다(placeColumnZones 와 같다)
    if (!segs[i].length) return
    if (own[i]) zone = zoneOf(own[i], BODY_W)
    if (zone.nCol > 1) paraCols.set(p, zone.g)
    segs[i].forEach((s, k) => {
      const l = placed[i][k]
      if (l.v !== num(s, "vertpos")) s.setAttribute("vertpos", String(l.v))
      if (l.h !== num(s, "horzpos")) s.setAttribute("horzpos", String(l.h))
      if (l.turn) colSwitch.add(s)
    })
  })
  return { colSwitch, paraCols }
}
