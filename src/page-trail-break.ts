/**
 * 마지막 구역 끝의 쪽 나누기 빈 문단만 든 쪽(렌더 render/section-prep.ts trimTrailingBlankPages 의 쪽 나누기 갈래와 같은 판정).
 * 구역 끝 빈 문단(글·개체 없음)이 쪽 나누기로 새 쪽에 놓였을 때, 앞 쪽 내용이 본문 위 40% 밖까지 찼으면 그 쪽을 찍지 않는다
 * (한컴 PDF: 서식 표가 47% 이상 채운 법령 서식 여섯은 그 쪽 없이 끝나고, 쪽 나누기 제목 문단이 32% 에서 끝난 문서는 빈 쪽을 찍는다).
 * 끝 쪽이 개체 없는 글 문단으로 끝났으면 얼마나 찼든 찍는다(한컴 2024 PDF: 본문 66%·93% 에서 끝난 글 뒤 쪽 나누기 빈 문단이 빈 끝 쪽).
 * 이 갈림은 PDF 를 만든 프로그램과 겹쳐 있다(찍은 쪽은 모두 한글 프로그램 PDF, 안 찍은 법령 서식은 모두 변환기 PDF). 근거의 한계는 렌더 쪽 주석에 적었다.
 * 앞 쪽에서 이어진 표가 그 쪽 글보다 늦게 끝나면 렌더처럼 40% 판정 없이 찍지 않는다.
 * 조판 캐시는 그 빈 문단을 새 쪽 맨 위에 두므로 parse 쪽 수가 렌더·한컴 PDF 보다 한 쪽 많았다(licbyl 후천성면역결핍증검사확인서 2 → 1쪽)
 */

import type { HwpRecord } from "./hwp5/record.js"
import { TAG_PARA_HEADER, TAG_PARA_TEXT, TAG_PARA_LINE_SEG, TAG_CTRL_HEADER, TAG_LIST_HEADER } from "./hwp5/record.js"
import { normalizeCtrlId } from "./hwp5/body-ctrl.js"
import { recordText } from "./hwp5/page-flow-table.js"
import { OBJECT_CTRLS } from "./hwp5/page-stale.js"
import { blankHwp5Section, type Hwp5SectionPageDetect } from "./hwp5/page-boundary.js"
import { bodyHeight } from "./hwp-table-page.js"
import type { SectionPageDetect } from "./hwpx/page-boundary.js"
import { childElements, linesegsOf, localName, numAttr, OBJECT_TAGS } from "./hwpx/page-dom.js"

export interface TrailObj { inline: boolean; rel: "PAPER" | "PAGE" | "PARA"; align: "TOP" | "CENTER" | "BOTTOM"; offset: number; height: number }
/** 최상위 문단: 빈 문단(글·개체 없음)인가, 쪽 나누기, 시작 쪽, 줄(자리 v·글 높이 h), 든 개체, 문단 글(공백 아닌 글자)이 있는가 */
export interface TrailPara { blank: boolean; pageBreak: boolean; page: number; segs: Array<{ v: number; h: number }>; objs: TrailObj[]; text?: boolean }

/** 세지 않을 끝 쪽 수(0 이면 그대로). pages: 구역 쪽 수, body: 본문 높이, tableMax: 표 행·칸·개체가 놓인 가장 뒤 쪽(없으면 -1) */
export function trailBreakPages(paras: TrailPara[], pages: number, body: number, tableMax: number): number {
  let k = paras.length
  while (k > 0 && paras[k - 1].blank) k--
  if (k === 0 || k === paras.length || !paras[k].pageBreak || body <= 0) return 0
  const tp = paras[k].page, end = tp - 1
  // 빈 문단 쪽 뒤로 표·미룬 쪽이 더 있거나 빈 문단 쪽에 앞 표가 이어지면 손대지 않는다
  if (end < 0 || pages - 1 !== paras[paras.length - 1].page || tableMax >= tp) return 0
  // 끝 쪽(end)에 놓인 줄: 그 쪽에서 시작한 문단은 모든 줄, 앞 쪽에서 이어진 문단은 마지막 되감기 뒤 줄
  const onEnd: Array<{ p: TrailPara; segs: Array<{ v: number; h: number }> }> = []
  for (let j = k - 1; j >= 0 && paras[j].page >= end - 1; j--) {
    const p = paras[j]
    if (p.page > end) return 0
    if (p.page === end) { onEnd.push({ p, segs: p.segs }); continue }
    let r = -1
    for (let s = 1; s < p.segs.length; s++) if (p.segs[s].v < p.segs[s - 1].v) r = s
    if (r > 0) onEnd.push({ p, segs: p.segs.slice(r) })
    break
  }
  // 끝 쪽에 글 줄이 없고 앞 표가 그 쪽까지 이어졌다: 렌더는 표 끝 쪽까지만 둔다
  if (!onEnd.length) return tableMax === end ? pages - tp : 0
  // 끝 쪽이 개체 없는 글 문단으로 끝났으면 얼마나 찼든 빈 쪽을 찍는다(렌더와 같다. 한컴 2024 PDF: 본문 66%·93% 에서 끝난 글 뒤 쪽 나누기 빈 문단의 쪽)
  if (onEnd[0].p === paras[k - 1] && paras[k - 1].text && !paras[k - 1].objs.length) return 0
  let bottom = 0
  for (const { p, segs } of onEnd) for (const sg of segs) {
    let h = sg.h
    for (const o of p.objs) {
      if (!o.inline && o.rel !== "PARA") { bottom = Math.max(bottom, o.align === "BOTTOM" ? body : o.align === "CENTER" ? (body + o.height) / 2 : o.offset + o.height); continue }
      h = Math.max(h, o.inline ? o.height : o.offset + o.height)
    }
    bottom = Math.max(bottom, sg.v + h)
  }
  return bottom <= body * 0.4 ? 0 : pages - tp
}

const maxPage = (maps: Array<Map<unknown, number> | Map<unknown, number[]>>, cells: Map<unknown, Array<{ page: number }>>): number => {
  let m = -1
  for (const map of maps) for (const v of map.values()) for (const n of Array.isArray(v) ? v : [v]) m = Math.max(m, n)
  for (const list of cells.values()) for (const c of list) m = Math.max(m, c.page)
  return m
}

/** HWPX 구역 루트 → 그 구역이 마지막 구역이면 세지 않을 끝 쪽 수(hwpx/parser.ts 가 읽는다) */
export const hwpxSectionTrail = new WeakMap<Element, number>()

/** HWPX 구역(조판 캐시로 센 쪽 d): 세지 않을 끝 쪽 수를 hwpxSectionTrail 에 적는다 */
export function hwpxTrailBreak(root: Element, d: SectionPageDetect): void {
  const n = trailOfHwpx(root, d)
  if (n > 0) hwpxSectionTrail.set(root, n)
  else hwpxSectionTrail.delete(root)
}

function trailOfHwpx(root: Element, d: SectionPageDetect): number {
  if (!d.usable || d.reflowed) return 0
  const secPr = childElements(root).flatMap(p => childElements(p)).flatMap(r => localName(r) === "run" ? childElements(r) : []).find(e => localName(e) === "secPr")
  const paper = secPr && childElements(secPr).find(e => localName(e) === "pagePr")
  const margin = paper && childElements(paper).find(e => localName(e) === "margin")
  if (!paper || !margin) return 0
  const m = (side: string): number => numAttr(margin, side)
  const body = bodyHeight({ width: numAttr(paper, "width"), height: numAttr(paper, "height"), landscape: paper.getAttribute("landscape") === "NARROWLY",
    top: m("top"), bottom: m("bottom"), header: m("header"), footer: m("footer"), gutterTop: paper.getAttribute("gutterType") === "TOP_BOTTOM" ? m("gutter") : 0 })
  const paras: TrailPara[] = childElements(root).filter(p => localName(p) === "p").map(p => {
    const kids = childElements(p).filter(r => localName(r) === "run").flatMap(r => childElements(r))
    const objs = kids.filter(o => OBJECT_TAGS.has(localName(o))).map((o): TrailObj => {
      const ok = childElements(o), pos = ok.find(e => localName(e) === "pos"), sz = ok.find(e => localName(e) === "sz")
      const rel = pos?.getAttribute("vertRelTo"), align = pos?.getAttribute("vertAlign")
      return { inline: pos?.getAttribute("treatAsChar") === "1", rel: rel === "PAPER" || rel === "PAGE" ? rel : "PARA", align: align === "CENTER" || align === "BOTTOM" ? align : "TOP",
        offset: pos ? numAttr(pos, "vertOffset") | 0 : 0, height: sz ? numAttr(sz, "height") : 0 }
    })
    const blank = !objs.length && kids.every(c => {
      const n = localName(c)
      if (n === "secPr") return true
      if (n === "ctrl") return childElements(c).every(x => localName(x) === "colPr")
      return n === "t" && childElements(c).length === 0 && (c.textContent ?? "").trim() === ""
    })
    return { blank, pageBreak: p.getAttribute("pageBreak") === "1", page: d.paraPage.get(p) ?? 0, objs, text: kids.some(c => localName(c) === "t" && (c.textContent ?? "").trim() !== ""),
      segs: linesegsOf(p).map(s => ({ v: numAttr(s, "vertpos") | 0, h: numAttr(s, "textheight") })) }
  })
  return trailBreakPages(paras, d.pages, body, maxPage([d.rowPages, d.rowEnds, d.ctrlPages, ...d.splitChartPages.values()], d.cellPages))
}

/** "secd"·"cold" 컨트롤 (빈 문단에 들어도 된다) */
const CTRL_SECD = 0x73656364, CTRL_COLD = 0x636f6c64
const VREL = ["PAPER", "PAGE", "PARA", "PARA"] as const, VALIGN = ["TOP", "CENTER", "BOTTOM", "TOP", "BOTTOM"] as const

/** HWP5 문서 끝에서 세지 않을 쪽 수: 끝 빈 구역(blankHwp5Section)의 쪽과 내용 있는 마지막 구역 끝 쪽 나누기 빈 문단 쪽 */
export function hwp5TailPages(sectionRecords: (HwpRecord[] | null)[], detects: (Hwp5SectionPageDetect | null)[]): number {
  let n = 0, si = sectionRecords.length - 1
  for (; si > 0 && sectionRecords[si] && blankHwp5Section(sectionRecords[si]!); si--) n += detects[si]?.pages ?? 0
  const r = sectionRecords[si], d = detects[si]
  return n + (r && d ? hwp5TrailBreak(r, d) : 0)
}

/** HWP5 구역(조판 캐시로 센 쪽 d) */
export function hwp5TrailBreak(records: HwpRecord[], d: Hwp5SectionPageDetect): number {
  if (!d.usable || d.reflowed) return 0
  const paper = records.find(r => r.tagId === 0x49 && r.level === 2 && r.data.length >= 40)?.data // PAGE_DEF
  if (!paper) return 0
  const pd = (o: number): number => paper.readUInt32LE(o)
  const body = bodyHeight({ width: pd(0), height: pd(4), landscape: (pd(36) & 1) === 1, top: pd(16), bottom: pd(20), header: pd(24), footer: pd(28),
    gutterTop: ((pd(36) >>> 1) & 3) === 2 ? pd(32) : 0 })
  const paras: TrailPara[] = []
  for (let i = 0; i < records.length; i++) {
    if (records[i].tagId !== TAG_PARA_HEADER || records[i].level !== 0) continue
    let j = i + 1
    while (j < records.length && records[j].level > 0) j++
    const h = records[i].data
    const p: TrailPara = { blank: true, pageBreak: h.length >= 12 && (h.readUInt8(11) & 0x04) !== 0, page: d.pageAtPara[paras.length] ?? 0, segs: [], objs: [] }
    for (let k = i + 1; k < j; k++) {
      const r = records[k]
      if (r.level !== 1) continue
      if (r.tagId === TAG_PARA_TEXT && recordText(r.data).trim() !== "") { p.blank = false; p.text = true }
      else if (r.tagId === TAG_PARA_LINE_SEG) for (let o = 0; o + 36 <= r.data.length; o += 36) p.segs.push({ v: r.data.readInt32LE(o + 4), h: r.data.readInt32LE(o + 12) })
      else if (r.tagId === TAG_LIST_HEADER) p.blank = false
      else if (r.tagId === TAG_CTRL_HEADER && r.data.length >= 4) {
        const id = normalizeCtrlId(r.data.readUInt32LE(0))
        if (id !== CTRL_SECD && id !== CTRL_COLD) p.blank = false
        if (OBJECT_CTRLS.has(id) && r.data.length >= 24) {
          const a = r.data.readUInt32LE(4)
          p.objs.push({ inline: (a & 1) !== 0, rel: VREL[(a >>> 3) & 3], align: VALIGN[(a >>> 5) & 7] ?? "TOP", offset: r.data.readInt32LE(8), height: r.data.readUInt32LE(20) })
        }
      }
    }
    paras.push(p)
    i = j - 1
  }
  return trailBreakPages(paras, d.pages, body, maxPage([d.rowPages, d.rowEnds, d.ctrlPages], d.cellPages))
}
