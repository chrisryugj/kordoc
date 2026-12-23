/**
 * 조판 캐시(PARA_LINE_SEG)로 쪽을 셀 수 없는 HWP5 구역의 쪽(ParseOptions.reflowPages, hwpx/page-reflow-fallback.ts 와 같은 길).
 * 렌더러는 HWP 를 HWPX 로 바꿔(또는 레코드 어댑터로) 그린다(render/document.ts probeRenderedPages). 그 구역 사본에서 센 쪽을 레코드 자리로 되돌린다:
 * 최상위 문단은 차례로, 표는 표 순번(table-ids.ts, hp:tbl id)으로, 칸 문단 쪽은 칸 주소(행·열)로 표 컨트롤 뒤 칸 문단 리스트 헤더에.
 * 개수가 다르면 그 부분은 쓰지 않는다(최상위 문단 수가 다르면 구역 전체)
 */

import { extractText, TAG_CTRL_HEADER, TAG_LIST_HEADER, TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_TABLE, type HwpRecord } from "./record.js"
import type { Hwp5SectionPageDetect } from "./page-boundary.js"
import type { CellParaPage } from "../hwp-table-lines.js"
import type { ProbedSection, ProbeSize } from "../render/page-probe.js"
import { renderedSectionPages } from "../hwpx/page-reflow-fallback.js"
import { childElements, localName, numAttr } from "../hwpx/page-dom.js"

/** 기본 경로 상한(reflow-notices.ts MAX_AUTO_REFLOW)과 비교할 문서 크기. HWPX 로 바꾸기 전에 레코드로 구한다: 바꾼 HWPX 를 렌더러가 읽을 때 구하면
 *  변환에 이미 메모리를 쓴 뒤다(rhwp issue8481 mode4 최대 RSS 727MB, 여기서 구하면 276MB). 단위는 PageProbe.section 과 같은 문단과 표 칸이다.
 *  칸은 TABLE 레코드 뒤 같은 레벨의 리스트 헤더다(캡션은 TABLE 앞에 오고, 글상자·각주에는 TABLE 이 없다) */
export function hwp5ProbeSize(sections: (HwpRecord[] | null)[]): ProbeSize {
  const size: ProbeSize = { chars: 0, units: 0 }, inTable: boolean[] = []
  for (const records of sections) for (const r of records ?? []) {
    if (r.tagId === TAG_CTRL_HEADER) inTable[r.level + 1] = false
    else if (r.tagId === TAG_TABLE) inTable[r.level] = true
    else if (r.tagId === TAG_PARA_HEADER || (r.tagId === TAG_LIST_HEADER && inTable[r.level])) size.units++
    else if (r.tagId === TAG_PARA_TEXT) size.chars += extractText(r.data).length
  }
  return size
}

/** 표 컨트롤(CTRL_HEADER 자리 k)의 칸 문단 리스트 헤더 자리를 칸 주소("행,열", 열 u16@8·행 u16@10)로: 렌더 어댑터 tableXml 의 칸 나누기와 같다.
 *  HWPX 변환본은 칸을 행 주소로 다시 묶어 칸 차례가 레코드 차례와 다를 수 있어 주소로 짝짓는다. 같은 주소가 둘이면 없음 */
function cellListHeaders(records: HwpRecord[], k: number): Map<string, number> | null {
  const level = records[k].level, out = new Map<string, number>()
  let seenTable = false
  for (let j = k + 1; j < records.length && records[j].level > level; j++) {
    const r = records[j]
    if (r.level !== level + 1) continue
    if (r.tagId === TAG_TABLE) seenTable = true
    else if (seenTable && r.tagId === TAG_LIST_HEADER && r.data.length >= 34) {
      const key = `${r.data.readUInt16LE(10)},${r.data.readUInt16LE(8)}`
      if (out.has(key)) return null
      out.set(key, j)
    }
  }
  return out
}

/** 렌더러가 그린 구역(sec, 사본 copy 를 든다)의 쪽을 레코드 자리로. tableIds: 표 컨트롤 자리 → 표 id(파서·렌더가 같은 번호) */
export function hwp5RenderedPages(records: HwpRecord[], tableIds: Map<number, string>, sec: ProbedSection | null): Hwp5SectionPageDetect | null {
  if (!sec?.copy) return null
  const d = renderedSectionPages(sec.copy, sec)
  if (!d) return null
  // 변경 추적 사본(ViewText)에서 앞 문단에 합쳐진 문단은 최종본 레코드에 없다
  const tops = childElements(sec.copy).filter(p => localName(p) === "p" && p.getAttribute("merged") !== "1")
  const nTop = records.filter(r => r.tagId === TAG_PARA_HEADER && r.level === 0).length
  if (tops.length !== nTop) return null
  const byId = new Map<string, number>()
  for (const [k, id] of tableIds) byId.set(id, k)
  const recOf = (el: Element): number | undefined => localName(el) === "tbl" ? byId.get(el.getAttribute("id") ?? "") : undefined
  const toRec = <V>(m: Map<Element, V>): Map<number, V> => {
    const out = new Map<number, V>()
    for (const [el, v] of m) { const k = recOf(el); if (k !== undefined) out.set(k, v) }
    return out
  }
  const cellPages = new Map<number, CellParaPage[]>()
  const hosts = new Set<Element>()
  for (const tc of d.cellPages.keys()) { const tbl = tc.parentNode?.parentNode as Element | null; if (tbl && localName(tbl) === "tbl") hosts.add(tbl) }
  for (const tbl of hosts) {
    const k = recOf(tbl)
    if (k === undefined) continue
    const lists = cellListHeaders(records, k)
    if (!lists) continue
    for (const tr of childElements(tbl)) if (localName(tr) === "tr") for (const tc of childElements(tr)) {
      const m = localName(tc) === "tc" ? d.cellPages.get(tc) : undefined
      const addr = m && childElements(tc).find(e => localName(e) === "cellAddr")
      const lh = addr ? lists.get(`${numAttr(addr, "rowAddr")},${numAttr(addr, "colAddr")}`) : undefined
      if (m && lh !== undefined) cellPages.set(lh, m)
    }
  }
  return {
    pageAtPara: tops.map(p => d.paraPage.get(p) ?? 0), splitParagraphs: new Map(), pages: d.pages, usable: true, reflowed: true,
    rowPages: toRec(d.rowPages), rowEnds: toRec(d.rowEnds), cellPages, ctrlPages: toRec(d.ctrlPages),
  }
}
