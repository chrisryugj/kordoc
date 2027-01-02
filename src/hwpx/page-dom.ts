/**
 * HWPX 쪽 경계 프리패스(page-boundary.ts)가 쓰는 섹션 XML 도우미와 줄 캐시(linesegarray) 읽기.
 * 줄 캐시가 빠진 본문 문단은 글자처럼 놓은 개체만 든 문단이면 앞 문단 끝에 채운 줄로 읽는다(fillMissingSegs).
 */

import { ownColPr, zoneColumns } from "../render/column-regions.js"
import { placeColumnZones } from "../hwp-column-zones.js"
import { objectHeight, type TopPara } from "../hwp-stale-cache.js"
import { tooManyRows } from "../hwp-table-lines.js"
import { hwpxSwitchBranch } from "./chart-switch.js"

export const localName = (el: Element): string => {
  const n = el.nodeName
  const i = n.indexOf(":")
  return i >= 0 ? n.slice(i + 1) : n
}

export const childElements = (parent: Node): Element[] => {
  const out: Element[] = []
  for (let c = parent.firstChild; c; c = c.nextSibling) {
    if (c.nodeType === 1) out.push(c as Element)
  }
  return out
}

export const numAttr = (el: Element, name: string): number => {
  const v = el.getAttribute(name)
  const n = v == null ? NaN : Number(v)
  return Number.isFinite(n) ? n : 0
}

/** 표 행 수: 적힌 행 수(rowCnt)와 칸의 행 주소·병합 끝 가운데 큰 값. 칸 수에 비해 지나치게 많으면 0 (tooManyRows) */
export function tableRows(tbl: Element): number {
  let rows = numAttr(tbl, "rowCnt"), cells = 0
  for (const tr of childElements(tbl)) if (localName(tr) === "tr") for (const tc of childElements(tr)) {
    if (localName(tc) !== "tc") continue
    cells++
    const k = childElements(tc)
    const a = k.find(e => localName(e) === "cellAddr"), sp = k.find(e => localName(e) === "cellSpan")
    if (a) rows = Math.max(rows, numAttr(a, "rowAddr") + Math.max(1, sp ? numAttr(sp, "rowSpan") : 1))
  }
  return tooManyRows(rows, cells) ? 0 : rows
}

export const OBJECT_TAGS = new Set(["tbl", "pic", "rect", "ellipse", "arc", "polygon", "curve", "line", "connectLine", "container", "ole", "equation", "textart"])

/** 칸 직접 문단의 글(hp:t) */
export function paraText(p: Element): string {
  let s = ""
  for (const r of childElements(p)) if (localName(r) === "run") for (const t of childElements(r)) if (localName(t) === "t") s += t.textContent ?? ""
  return s
}

/** hp:switch 로 감싼 차트의 차트 요소 (그 밖에는 그대로) */
export function unwrapChartSwitch(el: Element): Element {
  if (localName(el) !== "switch") return el
  const selected = hwpxSwitchBranch(el)
  if (!selected) return el
  const [control, ...rest] = childElements(selected)
  return control && rest.length === 0 && localName(control) === "chart" ? control : el
}

/** hp:sz 의 높이 (hwp-stale-cache.ts objectHeight) */
export function sizeHeight(sz: Element, sheet: { paper: number; body: number }): number {
  const rel = sz.getAttribute("heightRelTo") ?? "ABSOLUTE"
  return objectHeight(numAttr(sz, "height"), rel === "PAPER" ? 0 : rel === "ABSOLUTE" ? 2 : 1, sheet)
}

/** 줄이 저장된 최상위 문단들 (hwp-stale-cache.ts) */
export function storedTops(root: Element, sheet = { paper: 0, body: 0 }): TopPara[] {
  const out: TopPara[] = []
  let head = true
  for (const p of childElements(root)) {
    if (localName(p) !== "p") continue
    const segs = linesegsOf(p), last = segs[segs.length - 1], first = head
    head = false
    if (!last) continue
    const kids = childElements(p).flatMap(r => localName(r) === "run" ? childElements(r) : []), blank = paraText(p).trim() === ""
    let tallest = 0
    for (const o of kids) {
      const k = childElements(unwrapChartSwitch(o)), pos = k.find(e => localName(e) === "pos"), sz = k.find(e => localName(e) === "sz")
      if (!pos || !sz) continue
      if (pos.getAttribute("treatAsChar") === "1") tallest = Math.max(tallest, sizeHeight(sz, sheet))
      else if (blank && (pos.getAttribute("vertRelTo") ?? "PARA") === "PARA") tallest = Math.max(tallest, Math.max(0, numAttr(pos, "vertOffset") | 0) + sizeHeight(sz, sheet))
    }
    out.push({ lines: segs.map(s => numAttr(s, "vertpos") | 0), end: (numAttr(last, "vertpos") | 0) + numAttr(last, "vertsize") + numAttr(last, "spacing"), tallest,
      fresh: p.getAttribute("pageBreak") === "1" || p.getAttribute("columnBreak") === "1" || (!first && kids.some(c => localName(c) === "ctrl" && childElements(c).some(e => localName(e) === "colPr"))) })
  }
  return out
}

/**
 * 렌더러가 찍지 않는 빈 구역인가: 최상위 문단 글이 공백뿐이고 run 에는 구역 정의(바탕쪽 없음)·단 정의 컨트롤·글만 있다.
 * 렌더러의 판정(svg-render: 글·개체 없는 문단만, 바탕쪽 없음)보다 좁게 본다 — 여기서 빈 구역이면 렌더러도 빈 구역이다
 */
export function blankSection(root: Element): boolean {
  return childElements(root).every(p => localName(p) === "p" && childElements(p).every(r => {
    const n = localName(r)
    if (n === "linesegarray") return true
    return n === "run" && childElements(r).every(c => {
      const m = localName(c)
      if (m === "secPr") return !childElements(c).some(x => localName(x) === "masterPage")
      if (m === "ctrl") return childElements(c).every(x => localName(x) === "colPr")
      return m === "t" && childElements(c).length === 0 && (c.textContent ?? "").trim() === ""
    })
  }))
}

/** 줄 캐시 없는 본문 문단에 앞 문단 끝으로 채운 줄(fillMissingSegs)과 쪽 좌표로 옮긴 단 영역 줄(placeZones) */
const FILLED = new WeakMap<Element, Element[]>()

/** 문단의 linesegarray → lineseg 요소들 (없으면 빈 배열, 채우거나 옮긴 문단은 그 줄) */
export function linesegsOf(p: Element): Element[] {
  const filled = FILLED.get(p)
  if (filled) return filled
  const lsa = childElements(p).find(c => localName(c) === "linesegarray")
  return lsa ? childElements(lsa).filter(s => localName(s) === "lineseg") : []
}

/**
 * 줄 캐시(linesegarray)가 빠진 본문 문단이 글자처럼 놓은 개체만 든 문단뿐이면 그 줄을 앞 문단 끝에 채운다: 줄 높이는 가장 큰 개체 높이(바깥 위아래
 * 여백 포함), 앞 문단 끝에서 본문에 들지 않으면 다음 쪽 맨 위. 뒤 문단 캐시는 그 개체 높이를 담고 있다(korea-kr 보도참고자료 가향담배 한컴 PDF 6쪽:
 * 첫 문단 "보도참고자료" 머리 표와 본문 사진 표 문단만 캐시가 없고, 앞뒤 캐시 사이 틈이 개체 높이다. 채우지 않으면 쪽을 세지 못해 섹션 근사 1쪽이었다).
 * 개체 없는 빈 문단은 높이 0 줄로 채운다. 글이 든 문단이나 높이를 모르는 개체(떠 있는 개체·차트)만 든 문단이 캐시 없이 있으면 채우지 않는다
 * (줄 수·높이를 모른다)
 */
export function fillMissingSegs(paragraphs: Element[], body: number): void {
  if (body <= 0) return
  const fills = new Map<Element, number>()
  for (const p of paragraphs) {
    if (FILLED.has(p) || childElements(p).some(c => localName(c) === "linesegarray")) continue
    if (paraText(p).trim() !== "") return
    let h = 0
    for (const r of childElements(p)) if (localName(r) === "run") for (const o of childElements(r)) {
      const k = childElements(o)
      if (!OBJECT_TAGS.has(localName(o)) || k.find(e => localName(e) === "pos")?.getAttribute("treatAsChar") !== "1") continue
      const sz = k.find(e => localName(e) === "sz"), om = k.find(e => localName(e) === "outMargin")
      if (sz) h = Math.max(h, numAttr(sz, "height") + (om ? numAttr(om, "top") + numAttr(om, "bottom") : 0))
    }
    // 글·조판 부호 밖의 것(개체·차트)이 있는데 글자처럼 놓은 개체 높이를 모르면(떠 있는 개체만, 차트) 줄 자리를 모른다
    if (h <= 0 && childElements(p).some(r => localName(r) === "run" && childElements(r).some(o => !["t", "ctrl", "secPr"].includes(localName(o))))) return
    fills.set(p, h)
  }
  // 개체 없는 빈 문단(빈 줄)은 높이 0 줄로 채운다: 뒤 문단 캐시가 그 자리를 담는다(rhwp
  // issue2063_continuation_bottom_reserve 한컴 PDF 12쪽: 본문 문단 9개 중 끝 빈 문단 둘만 캐시가 없다). 캐시 있는 문단이 하나도 없으면(캐시 없는 문서)
  // 채우지 않는다
  if (!fills.size || ([...fills.values()].some(h => h <= 0) && !paragraphs.some(p => !fills.has(p) && !FILLED.has(p)))) return
  let end = 0
  for (const p of paragraphs) {
    const h = fills.get(p)
    if (h === undefined) {
      const segs = linesegsOf(p)
      const last = segs[segs.length - 1]
      if (last) end = numAttr(last, "vertpos") + numAttr(last, "vertsize") + numAttr(last, "spacing")
      continue
    }
    const v = p.getAttribute("pageBreak") === "1" || (end > 0 && end + h > body) ? 0 : end
    const seg = p.ownerDocument!.createElement("hp:lineseg")
    for (const [k, val] of Object.entries({ textpos: 0, vertpos: v, vertsize: h, textheight: h, baseline: Math.round(h * 0.85), spacing: 0, horzpos: 0, horzsize: 0, flags: 0 })) {
      seg.setAttribute(k, String(val))
    }
    FILLED.set(p, [seg])
    end = v + h
  }
}

/** 단 영역에서 다음 단으로 넘어간 줄: 되돌아갔지만 쪽 나눔이 아니다 */
const TURNS = new WeakSet<Element>()
/** 줄을 옮긴 구역의 최상위 문단마다 단 수 */
const ZONED = new WeakMap<Element, number[]>()
export const turnsColumn = (seg: Element): boolean => TURNS.has(seg)

/** 구역 중간 단 영역이 있으면 최상위 문단 줄을 쪽 좌표로 옮긴 사본으로 읽게 하고(hwp-column-zones.ts) 문단마다 단 수를 돌려준다. 없으면 null */
export function placeZones(root: Element, tops: Element[], body: number, bodyW: number, between: number): number[] | null {
  const done = ZONED.get(root)
  if (done) return done
  const own = tops.map(p => { const cp = ownColPr(p); return cp ? zoneColumns(cp, bodyW) : undefined })
  if (body <= 0 || !own[0] || !own.some((z, i) => i > 0 && z)) return null
  const segs = tops.map(linesegsOf)
  const placed = placeColumnZones(own[0], tops.map((p, i) => ({
    columns: own[i], pageBreak: p.getAttribute("pageBreak") === "1", columnBreak: p.getAttribute("columnBreak") === "1",
    lines: segs[i].map(s => ({ v: numAttr(s, "vertpos"), h: numAttr(s, "horzpos"), vs: numAttr(s, "vertsize"), hs: numAttr(s, "horzsize") })),
  })), body, between)
  if (!placed) return null
  tops.forEach((p, i) => {
    if (!segs[i].length) return
    FILLED.set(p, segs[i].map((s, k) => {
      const c = s.cloneNode(true) as Element, l = placed[i][k]
      c.setAttribute("vertpos", String(l.v))
      c.setAttribute("horzpos", String(l.h))
      if (l.turn) TURNS.add(c)
      return c
    }))
  })
  let n = own[0].n
  const cols = own.map(z => (n = z?.n ?? n))
  ZONED.set(root, cols)
  return cols
}
