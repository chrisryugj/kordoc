/**
 * 구역 중간 단 영역(다단 설정 나누기): 줄 좌표를 쪽 좌표로.
 *
 * 구역 첫 문단이 아닌 본문 문단에 단 정의(colPr)가 있으면 그 문단부터 새 단 영역이다. 한컴은 그 영역 줄의 vertpos 를 영역 위부터 0 으로 다시 세고,
 * 단 안 horzpos 를 단 기준(오른쪽 단도 0)으로 저장한다(한컴 저장본: 제목 1단 뒤 2단 영역 첫 줄 vertpos 0, 단 나누기 뒤 오른쪽 단도 0·0).
 * 쪽 나눔 앞 패스는 구역의 첫 단 정의만 보고 vertpos 가 되돌아가면 새 쪽으로 읽어 단마다 쪽이 하나씩 늘었다(한컴 PDF 2쪽 문서가 4쪽).
 * 여기서 그런 영역의 줄을 쪽 좌표(영역 위 + vertpos, 단 오프셋 + horzpos)로 옮긴다. 영역 줄이 이미 쪽 좌표로 저장됐으면(되돌아가지 않음) 그대로 둔다.
 */
import { columnGeom, columnLeft, columnWidth, elements, findFirst, ln, num, startsColumnZone, type ColumnGeom } from "./para-model.js"
import { findChildByLocalName } from "../hwpx/parser-shared.js"

interface Zone { nCol: number; colW: number; gap: number; g: ColumnGeom }

function zoneOf(colPr: Element | null, BODY_W: number): Zone {
  const g = columnGeom(colPr, BODY_W)
  return { nCol: g.n, colW: g.w, gap: g.gap, g }
}

/** 문단 run 의 단 정의 (칸 안 문단 것은 아니다: 최상위 문단만 부른다) */
function ownColPr(p: Element): Element | null {
  for (const run of elements(p)) if (ln(run) === "run") for (const c of elements(run)) if (ln(c) === "ctrl") { const cp = findChildByLocalName(c, "colPr"); if (cp) return cp }
  return null
}

/** 단 구분선 하나: 쪽과 본문 영역 왼쪽 위에서 잰 자리, 모양을 적은 colLine */
export interface ColumnLine { page: number; x: number; top: number; bottom: number; style: Element }

/**
 * 단 구분선(colPr colLine): 단 사이 가운데에, 단 영역의 첫 줄 위(문단 위 간격은 뺀다)부터 그 쪽 마지막 줄 바닥까지. 각주가 있는 쪽은 본문 바닥까지다
 * (한컴 PDF: 두 단 시험지 297.6pt·68.0 → 쪽마다 내용 끝, 미주만 이어지는 쪽도 같다. 143E433F 는 자리차지 제목 상자가 민 첫 줄 87.86 → 본문 바닥 756.13).
 * 미주가 시작한 단은 미주 구분선 위·아래 간격(gap)만큼 더 길다(시험지 PDF 7종: 위 20mm·아래 20mm 면 113.4pt).
 * paraPages 의 문단은 구역 차례이고 끝에 미주 문단이 온다(미주는 구역 끝의 단으로 흐른다). later = 구역 중간 단 영역도 단으로 놓였나
 */
export function columnLines(paraPages: ReadonlyMap<Element, number[]>, body: { w: number; h: number }, spaceBefore: (p: Element) => number, footPages?: ReadonlySet<number>, later = false, note?: { page: number; x: number; gap: number }): ColumnLine[] {
  const out: ColumnLine[] = []
  let zone: Zone | null = null, style: Element | null = null, spans = new Map<number, { top: number; bottom: number }>()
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
      spans = new Map()
    }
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
  // 구역 첫 문단 뒤에 단 정의가 있고, 그 단 수가 앞 영역과 다를 때만
  let zone = zoneOf(findFirst(root, "colPr"), BODY_W)
  let any = false
  for (let i = 1; i < paras.length; i++) {
    if (!startsColumnZone(paras[i])) continue
    const z = zoneOf(ownColPr(paras[i]), BODY_W)
    if (z.nCol !== zone.nCol) { any = true; break }
    zone = z
  }
  if (!any) return null

  zone = zoneOf(findFirst(root, "colPr"), BODY_W)
  const colSwitch = new Set<Element>()
  const paraCols = new Map<Element, ColumnGeom>()
  /** 지금 영역의 위(쪽 좌표)와 단 */
  let top = 0, col = 0
  /** 지금 쪽에서 내려온 가장 아래(모든 단 중): 다음 영역 위 */
  let pageBottom = 0
  /** 앞 줄 vertpos: 영역 좌표(되돌아감 판정)와 쪽 좌표(영역이 지역 좌표로 저장됐나) */
  let prevV = Number.NEGATIVE_INFINITY, prevPageV = Number.NEGATIVE_INFINITY
  paras.forEach((p, i) => {
    const lsa = findChildByLocalName(p, "linesegarray")
    const segs = lsa ? elements(lsa).filter(s => ln(s) === "lineseg") : []
    if (!segs.length) return
    const pb = p.getAttribute("pageBreak") === "1"
    if (i > 0 && startsColumnZone(p)) {
      zone = zoneOf(ownColPr(p), BODY_W)
      col = 0
      const v0 = num(segs[0], "vertpos")
      if (pb) top = 0
      else if (v0 <= prevPageV) {
        // 영역 첫 줄이 앞 줄 자리나 그 위로 되돌아갔다: 영역 기준으로 저장된 것. 앞 내용 아래부터, 쪽에 안 들면 다음 쪽 맨 위
        top = pageBottom + v0 + num(segs[0], "vertsize") > BODY_H ? 0 : pageBottom
      } else top = 0
      if (top === 0) pageBottom = 0
      // 영역 첫 줄은 단을 넘기지 않는다
      prevV = Number.NEGATIVE_INFINITY
    }
    if (zone.nCol > 1) paraCols.set(p, zone.g)
    segs.forEach((s, k) => {
      const v = num(s, "vertpos"), h = num(s, "horzpos")
      // 단 나누기 문단은 앞 줄과 같은 높이(둘 다 단 맨 위 0)로 저장돼도 다음 단이다
      if (v < prevV || (k === 0 && v === prevV && p.getAttribute("columnBreak") === "1")) {
        // 되돌아감: 다단이면 다음 단, 마지막 단 다음(또는 1단)이면 새 쪽: 쪽 나누기 문단은 남은 단을 건넌다
        if (zone.nCol > 1 && !(k === 0 && pb) && col + 1 < zone.nCol) { col++; colSwitch.add(s) }
        else { col = 0; top = 0; pageBottom = 0 }
      }
      prevV = v
      if (top > 0) s.setAttribute("vertpos", String(top + v))
      if (zone.nCol > 1 && col > 0 && h < zone.colW) s.setAttribute("horzpos", String(h + Math.round(columnLeft(zone.g, col))))
      prevPageV = top + v
      pageBottom = Math.max(pageBottom, top + v + num(s, "vertsize") + num(s, "spacing"))
    })
  })
  return { colSwitch, paraCols }
}
