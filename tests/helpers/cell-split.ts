import assert from "node:assert/strict"
import { createXmlParser } from "../../src/hwpx/parser-shared.js"
import { planTableRows, cellLineBoxes } from "../../src/render/table-pages.js"
import { cellFloatSpan } from "../../src/render/svg-objects.js"
import { collectCells, measureTableRowHeights, reflowedParas } from "../../src/render/para-model.js"
import * as reflow from "../../src/render/reflow-tables.js"

/** 칸 나눔 표의 조각을 그리기 계획과 다시 짜기로 함께 푸는 시험 도우미. 숫자는 HWPUNIT, 본문 높이는 10000 */
export const BODY = 10000
export const NS = 'xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"'
const seg = ([v, h]: [number, number]) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="${h}" textheight="${h}" baseline="${Math.round(h * 0.85)}" spacing="600" horzpos="0" horzsize="8000"/>`
/** 문단 하나. lines 는 줄 위 자리(높이 1000) 또는 [위, 높이] */
export const para = (lines: Array<number | [number, number]>, body = "<hp:t>글</hp:t>") =>
  `<hp:p paraPrIDRef="0"><hp:run>${body}</hp:run><hp:linesegarray>${lines.map(l => seg(typeof l === "number" ? [l, 1000] : l)).join("")}</hp:linesegarray></hp:p>`

export interface Cell { row: number; col?: number; span?: number; h: number; sub?: string; va?: string; head?: boolean }
export interface Opt { mode?: string; fixed?: boolean; out?: [number, number]; sz?: number; head?: boolean; cap?: "TOP" | "BOTTOM"; inline?: boolean }
export function table(rows: number, cells: Cell[], o: Opt = {}): string {
  const [oT, oB] = o.out ?? [0, 0], cols = Math.max(...cells.map(c => c.col ?? 0)) + 1
  const tr = (r: number) => `<hp:tr>${cells.filter(c => c.row === r).map(c =>
    `<hp:tc header="${c.head ? 1 : 0}"><hp:subList vertAlign="${c.va ?? "CENTER"}">${c.sub ?? para([0])}</hp:subList><hp:cellAddr colAddr="${c.col ?? 0}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="${c.span ?? 1}"/>` +
    `<hp:cellSz width="9000" height="${c.h}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`).join("")}</hp:tr>`
  const cap = o.cap ? `<hp:caption side="${o.cap}" fullSz="0" width="9000" gap="850" lastWidth="9000"><hp:subList>${para([0])}</hp:subList></hp:caption>` : ""
  return `<hp:tbl ${NS} textWrap="TOP_AND_BOTTOM" pageBreak="${o.mode ?? "CELL"}" noAdjust="${o.fixed ? 1 : 0}" repeatHeader="${o.head ? 1 : 0}" rowCnt="${rows}" colCnt="${cols}" cellSpacing="0">` +
    `<hp:sz width="${9000 * cols}" height="${o.sz ?? 0}"/><hp:pos treatAsChar="${o.inline ? 1 : 0}" vertRelTo="PARA" vertOffset="0"/><hp:outMargin left="0" right="0" top="${oT}" bottom="${oB}"/>` +
    `<hp:inMargin left="141" right="141" top="141" bottom="141"/>${cap}${Array.from({ length: rows }, (_, r) => tr(r)).join("")}</hp:tbl>`
}
export const host = (xml: string): Element => createXmlParser().parseFromString(`<hp:p ${NS}><hp:run>${xml}</hp:run></hp:p>`, "text/xml").documentElement as unknown as Element
export const tblOf = (p: Element): Element => p.getElementsByTagName("hp:tbl")[0]
const margins = (t: Element): [number, number] => { const om = Array.from(t.childNodes as unknown as Element[]).find(c => c.nodeName === "hp:outMargin")!; return [Number(om.getAttribute("top")), Number(om.getAttribute("bottom"))] }

/** 표 위(바깥 위 여백 포함) top 에서 그리기 계획. 캡션이 있으면 그 몫(줄 1000 + 간격 850)도 */
export function draw(p: Element, top: number, slack = 0) {
  const t = tblOf(p), cells = collectCells(t), [oT] = margins(t), cap = t.getElementsByTagName("hp:caption")[0]?.getAttribute("side")
  const span = cellFloatSpan(0, BODY, { cell: new WeakMap(), table: new WeakMap(), paraGeom: new Map() }, 0)
  return planTableRows(t, cells, measureTableRowHeights(t), top + oT + (cap === "TOP" ? 1850 : 0), 0, BODY, slack, span)
}
/** 행마다 조각 [쪽, 위, 높이] */
export const pieces = (rows: ReturnType<typeof draw>) => rows.map(ps => ps.map(q => [q.page, Math.round(q.y), Math.round(q.h)]))
/** 앵커 문단을 다시 짠 표의 그리기 계획. 다시 짜기가 낸 끝 쪽·끝 자리가 다시 적은 줄로 그린 계획과 같아야 한다 */
export function both(xml: string, top: number) {
  const p = host(xml)
  reflowedParas.add(p)
  const re = reflow.splitFloatTableRemainder(p, top, BODY, BODY), turns = reflow.splitTurnsLast
  let rows = draw(p, top)
  // 표째 넘어가면 새 쪽 맨 위에서 다시 정한다(svg-section 과 같다)
  const moved = rows[0][0].page
  if (moved > 0) rows = draw(p, 0).map(ps => ps.map(q => ({ ...q, page: q.page + moved })))
  const all = rows.flat(), last = Math.max(...all.map(q => q.page))
  const end = Math.max(...all.filter(q => q.page === last).map(q => q.y + q.h)) + margins(tblOf(p))[1] + (/side="BOTTOM"/.test(xml) ? 1850 : 0)
  assert.deepEqual([turns, Math.round(re ?? -1)], [last, Math.round(end)], "다시 짜기와 그리기 계획의 끝")
  return rows
}
/** 행 r 의 첫 칸이 다음 쪽 조각에서 처음 그리는 줄 번호(0 부터) */
export function nextLine(xml: string, top: number, r = 0): number {
  const p = host(xml), rows = draw(p, top), c = collectCells(tblOf(p)).find(x => x.ra === r && x.rs === 1)!
  return cellLineBoxes(c, BODY).findIndex(b => b.top >= rows[r][1].range!.get(c.el)![0])
}
/** 칸 안 표를 앵커한 문단(줄은 표 위 자리)과 뒤 문단 */
export const nested = (inner: string, after?: number) => para([0], `${inner}<hp:t/>`) + (after === undefined ? "" : para([after]))
