/**
 * 조판 캐시로 쪽을 셀 수 없는 HWPX 구역의 쪽(ParseOptions.reflowPages, 기본 끔). 글 문단의 줄 캐시가 빠졌거나(가린 글·고친 글·프로그램이 만든 문서),
 * 최상위 문단 줄이 모두 같은 자리인 망가진 캐시는 page-boundary.ts 가 섹션 근사로 돌린다. reflowPages 면 렌더러가 문서를 다시 짜 그린 쪽
 * (render/page-probe.ts: 문단 줄·개체마다 그린 쪽)으로 쪽 감지 결과를 만든다.
 *
 * 렌더러 DOM 과 파서 DOM 은 같은 구역 XML 을 읽은 것이라 요소 차례(앞 순회)로 짝짓는다. 개수나 요소 이름이 하나라도 다르면 쓰지 않는다(섹션 근사).
 * 문단 쪽은 첫 줄을 그린 쪽, 표 행 쪽은 그 행에서 시작하는 칸 문단의 첫 줄 쪽, 칸 문단 쪽은 여러 쪽에 그린 칸만, 개체 쪽은 든 문단 첫 줄과 다른 쪽에 그린 개체만
 */

import { elementOrder, type ProbedSection } from "../render/page-probe.js"
import { tooManyRows, type CellParaPage } from "../hwp-table-lines.js"
import type { SectionPageDetect } from "./page-boundary.js"
import { childElements, localName, numAttr, OBJECT_TAGS, paraText } from "./page-dom.js"

/** 표 행 수 상한: 넘는 표는 행 쪽을 내지 않는다(표 시작 쪽만) */
const MAX_FLOW_ROWS = 65536

export function renderedSectionPages(root: Element, sec: ProbedSection | null): SectionPageDetect | null {
  if (!sec) return null
  const order = elementOrder(root)
  if (order.length !== sec.names.length) return null
  const index = new Map<Element, number>()
  for (let i = 0; i < order.length; i++) {
    if (localName(order[i]) !== sec.names[i]) return null
    index.set(order[i], i)
  }
  // 렌더러가 그리지 않은 구역(문서 끝 빈 구역, 글·개체 없음)은 쪽을 세지 않는다 — 그 구역 자리는 앞 구역 끝 쪽(-1)
  // (licbyl2 검찰사건사무규칙 재수용 지휘 서식 HWP·HWPX 한컴 PDF 1쪽: 서식 뒤 빈 구역 하나를 한 쪽으로 세 reflowPages 가 2쪽이었다. 렌더는 1쪽)
  const pages = sec.pages
  const at = (n: number): number => pages === 0 ? -1 : Math.min(Math.max(0, n), pages - 1)
  const lines = (el: Element): number[] => {
    const i = index.get(el), l = i === undefined ? undefined : sec.line(i)
    return l ? l.filter(n => n !== undefined).map(at) : []
  }
  const objAt = (el: Element): number | undefined => {
    const i = index.get(el), g = i === undefined ? undefined : sec.obj(i)
    return g === undefined ? undefined : at(g)
  }

  const tops = childElements(root).filter(p => localName(p) === "p")
  const paraPage = new Map<Element, number>()
  let prev = 0
  for (const p of tops) {
    const l = lines(p)
    if (l.length) prev = l[0]
    paraPage.set(p, prev)
  }

  const rowPages = new Map<Element, number[]>(), rowEnds = new Map<Element, number[]>()
  const cellPages = new Map<Element, CellParaPage[]>(), ctrlPages = new Map<Element, number>()
  const tableStart = new Map<Element, number>()
  for (const tbl of order) {
    if (localName(tbl) !== "tbl") continue
    const first: number[] = [], last: number[] = []
    let nRows = numAttr(tbl, "rowCnt"), nCells = 0
    for (const tr of childElements(tbl)) if (localName(tr) === "tr") for (const tc of childElements(tr)) {
      if (localName(tc) !== "tc") continue
      nCells++
      const kids = childElements(tc)
      const addr = kids.find(e => localName(e) === "cellAddr"), span = kids.find(e => localName(e) === "cellSpan"), sub = kids.find(e => localName(e) === "subList")
      const row = addr ? numAttr(addr, "rowAddr") : 0, rs = span ? Math.max(1, numAttr(span, "rowSpan")) : 1
      nRows = Math.max(nRows, row + rs)
      if (row >= MAX_FLOW_ROWS) continue
      const paras = sub ? childElements(sub).filter(p => localName(p) === "p") : []
      const pl = paras.map(lines)
      let lo = Infinity, hi = -1, head: number | undefined
      for (const l of pl) for (const n of l) { head ??= n; if (n < lo) lo = n; if (n > hi) hi = n }
      if (head === undefined) continue
      first[row] = Math.min(first[row] ?? Infinity, head)
      if (rs === 1) last[row] = Math.max(last[row] ?? -1, hi)
      if (lo !== hi) {
        let p0 = head
        cellPages.set(tc, paras.map((p, k) => ({ text: paraText(p), page: (p0 = pl[k][0] ?? p0) })))
      }
    }
    const start = first.find(n => n !== undefined)
    if (start === undefined) continue
    tableStart.set(tbl, start)
    if (tooManyRows(nRows, nCells)) continue
    const rp: number[] = [], re: number[] = []
    let cur = start
    for (let r = 0; r < nRows; r++) {
      cur = first[r] ?? cur
      rp.push(cur)
      re.push(Math.max(last[r] ?? cur, cur))
    }
    const ends = re.some((e, r) => e > rp[r])
    if (ends || rp.some(n => n !== start)) {
      rowPages.set(tbl, rp)
      if (ends) rowEnds.set(tbl, re)
    }
  }

  for (const el of order) {
    if (!OBJECT_TAGS.has(localName(el))) continue
    const pg = localName(el) === "tbl" ? tableStart.get(el) : objAt(el)
    if (pg === undefined) continue
    let host = el.parentNode as Element | null
    while (host && host.nodeType === 1 && localName(host) !== "p") host = host.parentNode as Element | null
    if (!host || host.nodeType !== 1) continue
    const hl = lines(host), hp = hl.length ? hl[0] : paraPage.get(host)
    if (hp !== undefined && pg !== hp) ctrlPages.set(el, pg)
  }

  // 여러 쪽에 그린 최상위 문단의 개체(차트·OLE 등) 쪽
  const splitChartPages = new Map<Element, Map<Element, number>>()
  for (const p of tops) {
    const l = lines(p)
    if (!l.length || l[l.length - 1] === l[0]) continue
    const m = new Map<Element, number>()
    for (const run of childElements(p)) if (localName(run) === "run") for (const c of childElements(run)) {
      const g = objAt(c)
      if (g !== undefined && g !== l[0]) m.set(c, g)
    }
    if (m.size) splitChartPages.set(p, m)
  }

  return { paraPage, splitChartPages, pages, usable: true, rowPages, rowEnds, cellPages, ctrlPages, reflowed: true }
}
