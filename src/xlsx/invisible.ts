/**
 * 시트에서 보이지 않는 글 찾기 (invisible-text.ts), XLSX·XLS 공용: 숨긴 시트·행·열의 글, 흰 바탕의 흰 글자, 3pt 미만 글자, 값을 그리지 않는
 * 표시 형식(";;;")의 칸. 글은 결과에 그대로 두고 알리기만 한다. 이어진 칸은 한 곳으로 묶고 시트 주소(cells)를 함께 낸다.
 * 조건부 서식·표 서식이 칠하는 칸의 흰 글자는 보이는 글로 본다: 어느 칸을 칠할지는 식을 계산해야 안다
 */

import { addInvisible, INVISIBLE_PT, inkLength, isWhitishHex, type InvisibleLog, type InvisibleReason } from "../invisible-text.js"
import { childrenByLocalName, findChildByLocalName } from "../shared/xml.js"
import type { IRBlock } from "../types.js"
import type { SheetMerge } from "./sheet-blocks.js"

type FontReason = "color" | "size"

/** 칸 서식(XF) 하나: 글을 안 보이게 하는 글꼴, 값을 그리지 않는 표시 형식(";;;" 는 모든 값, ";;" 는 숫자만), 칸을 칠했는가 */
export interface CellLook { font?: FontReason; mode?: "all" | "numbers"; painted?: true }

/** 칸 값의 종류: 참·거짓과 오류 값(other)은 표시 형식과 상관없이 보인다 */
export type ValueKind = "number" | "text" | "other"

/** 칸 글의 서식 조각: look 이 "shown" 이면 제 글꼴로 보이는 조각, 없으면 칸 글꼴을 따르는 조각 */
export interface TextRun { text: string; look?: FontReason | "shown" }

/** 안 보이는 칸: 칸 글 전체면 까닭, 일부면 안 보이는 조각들 */
type CellMark = FontReason | "mode" | Array<{ text: string; reason: FontReason | "mode" }>

/** 시트 하나에서 글을 안 보이게 하는 것들 (행·열은 0부터) */
export interface SheetHides {
  sheet: boolean
  rows: Set<number>
  /** 숨긴 열 범위 (양끝 포함) */
  cols: Array<[number, number]>
  /** 행 → 열(희소) → 표시 */
  cells: Map<number, CellMark[]>
  /** 흰 글자라도 보이는 칸 범위 (조건부 서식·표 서식·시트 배경 그림) */
  painted: SheetMerge[]
}

export const sheetHides = (sheet = false): SheetHides => ({ sheet, rows: new Set(), cols: [], cells: new Map(), painted: [] })

/** 글이 든 칸 하나를 본다 */
export function markCell(hides: SheetHides, row: number, col: number, look: CellLook | undefined, kind: ValueKind, runs?: TextRun[]): void {
  const own = look?.mode && (look.mode === "all" ? kind !== "other" : kind === "number") ? "mode" : look?.font
  let mark: CellMark | undefined = own
  if (runs && own !== "mode") {
    const pieces: Array<{ text: string; reason?: FontReason | "mode" }> = []
    for (const { text, look: font } of runs) {
      if (!text.trim()) continue
      const reason = font === "shown" || (font === "color" && look?.painted) ? undefined : font ?? own
      const last = pieces[pieces.length - 1]
      if (last && last.reason === reason) last.text += text
      else pieces.push({ text, reason })
    }
    mark = pieces.length > 1 ? pieces.flatMap(({ text, reason }) => (reason ? [{ text, reason }] : [])) : pieces[0]?.reason
  }
  if (!mark) return
  let cols = hides.cells.get(row)
  if (!cols) hides.cells.set(row, (cols = []))
  cols[col] = mark
}

/** 표시 형식이 값을 그리지 않는가: 숫자 구역이 모두 비면 숫자가, 넷째 구역까지 비면(";;;") 글도 안 보인다. 빈칸만 든 구역도 빈 구역이다 */
export function hidingFormat(code: string | undefined): CellLook["mode"] {
  const bare = code?.replace(/"\s*"|\[[^\]]*\]|\s/g, "") ?? ""
  return bare === ";;;" ? "all" : /^;;?$|^;;;[^;]/.test(bare) ? "numbers" : undefined
}

// ─── 시트의 안 보이는 글 모으기 ─────────────────────────

/** 한 곳에 모으는 글 길이. 알릴 때 앞 80자만 쓴다 */
const TEXT_CAP = 200
/** 시트 하나에서 따로 두는 곳 수. 넘으면 마지막 곳에 더한다(흰 칸과 보이는 칸이 번갈아 든 시트가 메모리를 불리지 않게) */
const MAX_PLACES = 10_000
/** 칠한 범위 대조 상한(시트 하나). 넘으면 흰 글자를 보이는 글로 본다 */
const PAINT_CHECKS = 5_000_000
/** 숨긴 행·열 주소에 적는 범위 수 */
const MAX_RANGES = 5
/** 조각 글꼴을 들고 있을 공유 문자열 수 상한(통합 문서 하나). 넘은 문자열은 칸 글꼴만 본다 */
export const MAX_RICH_STRINGS = 200_000
/** 시트의 열 수 상한(XLSX) */
const MAX_COLS = 16_384

/** 안 보이는 글 한 곳. context 는 첫 칸의 글, cells 는 시트 주소(숨긴 시트면 없다) */
export interface SheetPlace { text: string; chars: number; reason: InvisibleReason; context: string; cells?: string }

class Place {
  text = ""
  chars = 0
  context = ""
  constructor(readonly reason: InvisibleReason, readonly box: SheetMerge = { r1: 0, c1: 0, r2: 0, c2: 0 }) {}
  put(text: string, context = text): void {
    this.chars += inkLength(text)
    if (this.text.length < TEXT_CAP) this.text += (this.text ? " " : "") + text.slice(0, TEXT_CAP)
    if (!this.context && /[\p{L}\p{N}]/u.test(text)) this.context = context
  }
  /** 글자·숫자가 하나라도 있는 곳만 */
  done(cells?: string): SheetPlace[] {
    const { text, chars, reason, context } = this
    return context ? [{ text, chars, reason, context, ...(cells ? { cells } : {}) }] : []
  }
}

const colName = (c: number): string => (c < 26 ? "" : colName(Math.floor(c / 26) - 1)) + String.fromCharCode(65 + c % 26)
const boxName = ({ r1, c1, r2, c2 }: SheetMerge): string => {
  const from = colName(c1) + (r1 + 1), to = colName(c2) + (r2 + 1)
  return from === to ? from : `${from}:${to}`
}

/** 번호들(오름차순)을 이어진 범위로 적는다: 숨긴 행 "5:20,31:31", 열 "C:D" */
function rangeNames(numbers: number[], name: (n: number) => string): string {
  const ranges: Array<[number, number]> = []
  for (const n of numbers) {
    const last = ranges[ranges.length - 1]
    if (last && n === last[1] + 1) last[1] = n
    else ranges.push([n, n])
  }
  const more = ranges.length - MAX_RANGES
  return ranges.slice(0, MAX_RANGES).map(([a, b]) => `${name(a)}:${name(b)}`).join(",") + (more > 0 ? ` 외 ${more}곳` : "")
}

/** 시트의 안 보이는 글: 링크를 입히기 전의 행별 칸 글과 병합으로 찾는다 */
export function invisibleCells(rows: Map<number, string[]>, merges: SheetMerge[], hides: SheetHides): SheetPlace[] {
  if (!hides.sheet && !hides.rows.size && !hides.cols.length && !hides.cells.size) return []
  // 숨긴 열: 범위가 시작하고 끝나는 열만 적어 앞에서부터 더한다(같은 범위를 수만 번 적은 파일도 범위 수만큼만 돈다)
  const steps = new Int32Array(MAX_COLS + 1), hiddenCols = new Set<number>()
  for (const [a, b] of hides.cols) if (a <= b && a < MAX_COLS) { steps[a]++; steps[Math.min(b, MAX_COLS - 1) + 1]-- }
  if (hides.cols.length) for (let c = 0, open = 0; c < MAX_COLS; c++) if ((open += steps[c]) > 0) hiddenCols.add(c)
  // 병합한 칸의 글은 병합에 보이는 행과 열이 하나씩이라도 있으면 보인다
  const heads = new Map(merges.map(m => [m.r1 * MAX_COLS + m.c1, m]))
  const shows = (r: number, c: number): boolean => {
    const m = heads.get(r * MAX_COLS + c)
    if (!m) return false
    let row = m.r1, col = m.c1
    while (row <= m.r2 && hides.rows.has(row)) row++
    while (col <= m.c2 && hiddenCols.has(col)) col++
    return row <= m.r2 && col <= m.c2
  }
  let checks = PAINT_CHECKS
  const painted = (r: number, c: number): boolean => {
    checks -= hides.painted.length
    return checks < 0 || hides.painted.some(p => r >= p.r1 && r <= p.r2 && c >= p.c1 && c <= p.c2)
  }
  const sheet = new Place("hidden"), byRow = new Place("hidden"), byCol = new Place("hidden"), places: Place[] = []
  const usedRows: number[] = [], usedCols = new Set<number>()
  const open = (reason: InvisibleReason, r: number, c: number): Place => {
    if (places.length < MAX_PLACES) places.push(new Place(reason, { r1: r, c1: c, r2: r, c2: c }))
    return places[places.length - 1]
  }
  /** 글 있는 바로 윗줄의 안 보이는 칸: 열 → 곳 */
  let above = new Map<number, Place>()
  for (const r of [...rows.keys()].sort((a, b) => a - b)) {
    const cells = rows.get(r)!, marks = hides.cells.get(r), now = new Map<number, Place>()
    let run: Place | undefined, texts = 0
    for (const key of Object.keys(cells)) {
      const c = +key, text = cells[c]
      if (!text.trim()) continue
      texts++
      if (hides.sheet) { sheet.put(text); continue }
      if (hiddenCols.has(c) && !shows(r, c)) { byCol.put(text); usedCols.add(c); continue }
      if (hides.rows.has(r) && !shows(r, c)) {
        byRow.put(text)
        if (usedRows[usedRows.length - 1] !== r) usedRows.push(r)
        continue
      }
      const mark = marks?.[c], up = above.get(c)
      if (typeof mark !== "string" || (mark === "color" && painted(r, c))) {
        run = undefined
        if (typeof mark === "object") for (const { text: part, reason } of mark) if (reason !== "color" || !painted(r, c)) open(reason, r, c).put(part, text)
        continue
      }
      if (run?.reason !== mark) run = up?.reason === mark ? up : open(mark, r, c)
      run.put(text)
      const { box } = run
      box.r2 = Math.max(box.r2, r); box.c1 = Math.min(box.c1, c); box.c2 = Math.max(box.c2, c)
      now.set(c, run)
    }
    if (texts) above = now
  }
  return [
    ...sheet.done(),
    ...byRow.done(rangeNames(usedRows, n => String(n + 1))),
    ...byCol.done(rangeNames([...usedCols].sort((a, b) => a - b), colName)),
    ...places.flatMap(p => p.done(boxName(p.box))),
  ]
}

/** 숨긴 시트에 띄운 도형·글상자의 글: 모두 한 곳 */
export function hiddenTexts(texts: string[]): SheetPlace[] {
  const place = new Place("hidden")
  for (const text of texts) place.put(text)
  return place.done()
}

/** 찾은 곳을 문서의 모음에 더한다. block 은 그 글이 든 블록(시트의 표). 표를 세우지 못한 시트면 없이 부르고 글로 찾는다 */
export function noteSheetInvisible(log: InvisibleLog, places: SheetPlace[], page: number, block: IRBlock | undefined): void {
  for (const place of places) addInvisible(log, { ...place, page, para: log.paras++, ...(block ? { block } : {}) })
}

// ─── XLSX 서식 ─────────────────────────────────────────

const all = (el: Element, name: string): Element[] => Array.from(el.getElementsByTagNameNS("*", name)) as Element[]
const truthy = (v: string | null | undefined): boolean => v === "1" || v === "true"

/** 색 요소가 흰색 계열인가: RGB, 색 번호(1·9 는 흰색, 65 는 창 바탕. 문서가 바꾼 색판이 먼저), 테마 0(바탕색). 어둡게 한 바탕색은 회색이다 */
function isWhite(el: Element | null | undefined, palette: string[]): boolean {
  if (!el) return false
  if (255 * (1 + parseFloat(el.getAttribute("tint") ?? "0")) < 0xf8) return false
  const rgb = el.getAttribute("rgb"), indexed = el.getAttribute("indexed")
  if (rgb) return isWhitishHex(rgb)
  if (indexed) return palette[+indexed] ? isWhitishHex(palette[+indexed]) : ["1", "9", "65"].includes(indexed)
  return el.getAttribute("theme") === "0"
}

/** 글꼴(<font>, 조각의 <rPr>)이 글을 안 보이게 하는 까닭 */
function fontReason(font: Element | undefined, palette: string[]): FontReason | undefined {
  if (!font) return undefined
  if (parseFloat(findChildByLocalName(font, "sz")?.getAttribute("val") ?? "") < INVISIBLE_PT) return "size"
  return isWhite(findChildByLocalName(font, "color"), palette) ? "color" : undefined
}

/** 조각 글꼴(<rPr> 안쪽 XML)이 글을 안 보이게 할 수 있는가: 3 미만 크기나 흰색일 수 있는 색이 적혀 있다 */
export const mayHide = (rPr: string): boolean =>
  /<(?:[\w.-]+:)?(?:sz\b[^>]*\bval\s*=\s*["'][0-2]?(?:\.\d+)?["']|color\b[^>]*\b(?:rgb\s*=\s*["'](?:[0-9a-f]{2})?(?:f[89a-f]){3}|indexed|theme\s*=\s*["']0["']))/i.test(rPr)

/** 채움이 칸을 칠하는가: 채움 없음과 흰색 단색이 아니면 칠한 것이다 */
function paints(fill: Element | undefined, palette: string[]): boolean {
  const pattern = fill && findChildByLocalName(fill, "patternFill")
  if (!pattern) return !!fill && !!findChildByLocalName(fill, "gradientFill")
  const type = pattern.getAttribute("patternType") ?? "none"
  return type !== "none" && !(type === "solid" && isWhite(findChildByLocalName(pattern, "fgColor"), palette))
}

/** 통합 문서 서식에서 글을 안 보이게 하는 것과 칸을 칠하는 것 */
export interface HidingStyles {
  /** 칸 서식 번호 → 모양 (안 보이게 하지도 칠하지도 않는 서식은 없다) */
  xfs: Map<number, CellLook>
  /** 칸을 칠하거나 글자 색을 바꾸는 조건부 서식 번호(dxf) */
  dxfs: Set<number>
  palette: string[]
  /** 공유 문자열 번호 → 제 글꼴이 있는 조각 */
  runs: Map<number, TextRun[]>
}

export const hidingStyles = (): HidingStyles => ({ xfs: new Map(), dxfs: new Set(), palette: [], runs: new Map() })

export function readHidingStyles(styles: Document, into: HidingStyles): void {
  const items = (group: string, name: string): Element[] => {
    const el = findChildByLocalName(styles.documentElement, group)
    return el ? childrenByLocalName(el, name) : []
  }
  into.palette = all(styles.documentElement, "rgbColor").map(c => c.getAttribute("rgb") ?? "")
  const formats = new Map(items("numFmts", "numFmt").map(f => [f.getAttribute("numFmtId"), f.getAttribute("formatCode") ?? ""]))
  const fonts = items("fonts", "font").map(f => fontReason(f, into.palette)), fills = items("fills", "fill").map(f => paints(f, into.palette))
  items("cellXfs", "xf").forEach((xf, i) => {
    const painted = fills[+(xf.getAttribute("fillId") ?? 0)], own = fonts[+(xf.getAttribute("fontId") ?? 0)]
    const font = own === "color" && painted ? undefined : own, mode = hidingFormat(formats.get(xf.getAttribute("numFmtId")))
    if (font || mode || painted) into.xfs.set(i, { ...(font ? { font } : {}), ...(mode ? { mode } : {}), ...(painted ? { painted } : {}) })
  })
  items("dxfs", "dxf").forEach((dxf, i) => { if (all(dxf, "fill").length || all(dxf, "color").length) into.dxfs.add(i) })
}

/** 칸 글(<si>·<is>)의 조각마다 제 글꼴이 글을 어떻게 보이게 하는가. 제 글꼴이 있는 조각이 없으면 undefined */
export function textRuns(root: Element, palette: string[], toText: (raw: string) => string): TextRun[] | undefined {
  const runs = childrenByLocalName(root, "r").map((r): TextRun => {
    const text = childrenByLocalName(r, "t").map(t => toText(t.textContent ?? "")).join("")
    const font = findChildByLocalName(r, "rPr")
    return font ? { text, look: fontReason(font, palette) ?? "shown" } : { text }
  })
  return runs.some(r => r.look) ? runs : undefined
}

/** 시트 전체 범위 */
export const ALL_CELLS: SheetMerge = { r1: 0, c1: 0, r2: Infinity, c2: Infinity }

/** "B3:D9"·"B3" → 범위(0부터) */
function rangeOf(ref: string): SheetMerge | undefined {
  const m = /^([A-Z]{1,3})(\d+)(?::([A-Z]{1,3})(\d+))?$/.exec(ref)
  if (!m) return undefined
  const col = (s: string) => [...s].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1
  return { r1: +m[2] - 1, c1: col(m[1]), r2: +(m[4] ?? m[2]) - 1, c2: col(m[3] ?? m[1]) }
}

/** 시트의 숨긴 열과, 흰 글자를 보이게 하는 범위(칠하는 조건부 서식, 시트 배경 그림). root 는 sheetData 앞뒤가 담긴 문서의 뿌리 */
export function readSheetHides(root: Element, dxfs: Set<number>, hides: SheetHides): void {
  for (const col of all(root, "col")) {
    const min = parseInt(col.getAttribute("min") ?? "", 10), max = parseInt(col.getAttribute("max") ?? "", 10)
    if (truthy(col.getAttribute("hidden")) && min >= 1) hides.cols.push([min - 1, max - 1])
  }
  if (!hides.cells.size) return
  if (childrenByLocalName(root, "picture").length) hides.painted.push(ALL_CELLS)
  for (const cf of all(root, "conditionalFormatting")) {
    const paint = all(cf, "cfRule").some(rule => ["colorScale", "dataBar"].includes(rule.getAttribute("type") ?? "")
      || dxfs.has(parseInt(rule.getAttribute("dxfId") ?? "", 10)) || all(rule, "dxf").length > 0)
    // 확장 조건부 서식(x14)은 범위를 자식 xm:sqref 에 적는다
    const refs = paint ? cf.getAttribute("sqref") ?? all(cf, "sqref")[0]?.textContent ?? "" : ""
    for (const ref of refs.split(/\s+/)) {
      const range = rangeOf(ref)
      if (range) hides.painted.push(range)
    }
  }
}

/** 표 서식(xl/tables/tableN.xml)이 칠하는 범위: 밝은 서식은 줄무늬를 켰을 때만 본문을 칠하고, 1~7·15~21번은 머리 행도 칠하지 않는다 */
export function tablePaint(table: Element): SheetMerge[] {
  const style = findChildByLocalName(table, "tableStyleInfo"), name = style?.getAttribute("name") ?? "", range = rangeOf(table.getAttribute("ref") ?? "")
  if (!style || !name || !range) return []
  if (!/^TableStyleLight/.test(name) || truthy(style.getAttribute("showRowStripes")) || truthy(style.getAttribute("showColumnStripes"))) return [range]
  return /^TableStyleLight(?:[1-7]|1[5-9]|2[01])$/.test(name) || table.getAttribute("headerRowCount") === "0" ? [] : [{ ...range, r2: range.r1 }]
}
