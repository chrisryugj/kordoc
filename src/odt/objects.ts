/** ODT 개체: 그림 프레임의 draw:object 가 가리키는 Object N/content.xml 을 차트(charts 옵션)와 수식(MathML)으로 */
import type JSZip from "jszip"
import { fmtNum, MAX_CHART_POINTS, MAX_CHART_SERIES, type ChartData } from "../shared/chart-xml.js"
import { isMathmlRoot, mathmlToLatex } from "../shared/mathml.js"
import { depthCutWarning, elementChildren } from "../shared/xml.js"
import { MAX_COLS } from "../table/builder.js"
import type { ParseWarning } from "../types.js"
import { CHART, child, DRAW, integer, literal, OFFICE, packagePath, readXml, STYLE, TABLE, tableRows, TEXT, XLINK } from "./common.js"
import { nameTable } from "../shared/name-table.js"

// ─── 차트 ────────────────────────────────────────

/** chart:class 값 → 캡션 종류 이름(DrawingML 차트 표와 같은 낱말) */
const CHART_KIND_LABEL: Record<string, string> = nameTable({
  bar: "막대형", line: "꺾은선형", area: "영역형", circle: "원형", ring: "도넛형", scatter: "분산형",
  radar: "방사형", "filled-radar": "방사형", bubble: "거품형", stock: "주식형", surface: "표면형",
})
/** DrawingML 에 3차원 꼴이 있는 종류(bar3DChart·line3DChart·pie3DChart·area3DChart·surface3DChart) */
const THREE_D_KINDS = new Set(["bar", "line", "circle", "area", "surface"])

/** 그림 영역(chart:plot-area)의 chart:style-name 이 가리키는 자동 스타일의 style:chart-properties */
function plotProperties(root: Element, plot: Element): Element | undefined {
  const name = plot.getAttributeNS(CHART, "style-name")
  const styles = name ? child(root, OFFICE, "automatic-styles") : undefined
  if (!styles) return undefined
  for (const style of elementChildren(styles)) {
    if (style.namespaceURI === STYLE && style.localName === "style" && style.getAttributeNS(STYLE, "name") === name) return child(style, STYLE, "chart-properties")
  }
  return undefined
}

/** 칸 주소 끝 하나: 표 이름(따옴표 이름 가능, 생략 가능) + "." + 열 글자 + 행 번호 ($ 는 무시). ODF 1.3 스키마의 cellAddress 꼴 */
const CELL_END = String.raw`\$?(?:[^.' ]+|'(?:[^']|'')+')?\.\$?([A-Z]+)\$?(\d+)`
const CELL_RANGE_RE = new RegExp(`^${CELL_END}(?::${CELL_END})?$`)

function columnIndex(letters: string): number {
  let n = 0
  for (const ch of letters) n = n * 26 + ch.charCodeAt(0) - 64
  return n - 1
}

/**
 * 칸 범위 목록(공백으로 나눈 cellRangeAddress) → 칸 자리들. 차트 자체 표 하나만 읽으므로 표 이름은 보지 않는다.
 * 2차원 범위는 행 순서로 펼치고, 전체를 점 상한(MAX_CHART_POINTS)에서 멈춘다. 꼴이 다른 주소(열·행 전체)는 버린다
 */
function rangeCells(list: string | null): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (const range of (list ?? "").trim().split(/\s+/)) {
    const m = CELL_RANGE_RE.exec(range)
    if (!m) continue
    const c1 = columnIndex(m[1]), r1 = Number(m[2]) - 1
    const c2 = m[3] ? columnIndex(m[3]) : c1, r2 = m[4] ? Number(m[4]) - 1 : r1
    for (let r = Math.min(r1, r2); r <= Math.max(r1, r2); r++) {
      for (let c = Math.min(c1, c2); c <= Math.max(c1, c2); c++) {
        if (out.length >= MAX_CHART_POINTS) return out
        out.push([r, c])
      }
    }
  }
  return out
}

/** 차트 자체 표(table:table) → 칸 글 격자. 반복 행·칸은 점·계열 상한까지만 펼친다 */
function chartGrid(table: Element): string[][] {
  const grid: string[][] = []
  const maxRows = MAX_CHART_POINTS + 1, maxCols = MAX_CHART_SERIES + 1
  for (const row of tableRows(table, 0)) {
    if (grid.length >= maxRows) break
    const cells: string[] = []
    for (const cell of elementChildren(row)) {
      if (cell.namespaceURI !== TABLE || (cell.localName !== "table-cell" && cell.localName !== "covered-table-cell")) continue
      const type = cell.getAttributeNS(OFFICE, "value-type")
      const number = type === "float" || type === "percentage" || type === "currency" ? cell.getAttributeNS(OFFICE, "value") : null
      const text = number !== null ? fmtNum(number.trim()) : elementChildren(cell)
        .filter(el => el.namespaceURI === TEXT && el.localName === "p").map(el => el.textContent ?? "").join(" ").replace(/\s+/g, " ").trim()
      const repeat = Math.min(integer(cell.getAttributeNS(TABLE, "number-columns-repeated")) ?? 1, maxCols - cells.length)
      for (let i = 0; i < repeat; i++) cells.push(text)
      if (cells.length >= maxCols) break
    }
    const repeat = Math.min(integer(row.getAttributeNS(TABLE, "number-rows-repeated")) ?? 1, maxRows - grid.length)
    for (let i = 0; i < repeat; i++) grid.push(cells)
  }
  return grid
}

/**
 * 차트 개체(Object N/content.xml 의 office:chart)를 차트 표 자료로. 값은 차트가 품은 자체 표(local-table)에서, 계열마다
 * chart:values-cell-range-address(값)·chart:label-cell-address(이름), 항목은 축의 chart:categories(분산형은 첫 계열의 chart:domain)
 * 범위로 찾는다. 범위가 하나도 없으면 첫 행을 계열 이름, 첫 열을 항목으로 본다. 계열이 없으면 null
 */
function readOdfChart(root: Element, warnings: ParseWarning[]): ChartData | null {
  const body = root.namespaceURI === OFFICE && root.localName === "document-content" ? child(root, OFFICE, "body") : undefined
  const office = body && child(body, OFFICE, "chart")
  const chart = office && child(office, CHART, "chart")
  // 값은 자체 표에만 있다. 자체 표가 없는 차트(바깥 표를 가리키는 범위만 든 차트)는 빈 칸 표 대신 다음 대체 표현(미리보기)으로
  const table = chart && child(chart, TABLE, "table")
  if (!chart || !table) return null
  const grid = chartGrid(table)
  const at = ([r, c]: [number, number]): string => grid[r]?.[c] ?? ""
  const plot = child(chart, CHART, "plot-area")
  // 그림 영역 스타일의 chart:vertical(막대가 가로)·chart:three-dimensional: DrawingML 차트와 같은 "세로 막대형"·"3차원 원형" 낱말로
  const props = plot && plotProperties(root, plot)
  const vertical = props?.getAttributeNS(CHART, "vertical") === "true"
  const threeD = props?.getAttributeNS(CHART, "three-dimensional") === "true"
  const kindOf = (el: Element): string | undefined => {
    const value = el.getAttributeNS(CHART, "class")?.replace(/^chart:/, "")
    if (!value) return undefined
    const label = (threeD && THREE_D_KINDS.has(value) ? "3차원 " : "") + (CHART_KIND_LABEL[value] ?? value)
    return value === "bar" ? `${vertical ? "가로" : "세로"} ${label}` : label
  }
  const kinds: string[] = []
  const chartKind = kindOf(chart)
  if (chartKind) kinds.push(chartKind)
  let categories: string[] = []
  const series: ChartData["series"] = []
  let cut = 0
  if (plot) {
    for (const axis of elementChildren(plot)) {
      if (axis.namespaceURI !== CHART || axis.localName !== "axis" || categories.length) continue
      const cats = child(axis, CHART, "categories")
      if (cats) categories = rangeCells(cats.getAttributeNS(TABLE, "cell-range-address")).map(at)
    }
    for (const ser of elementChildren(plot)) {
      if (ser.namespaceURI !== CHART || ser.localName !== "series") continue
      const address = ser.getAttributeNS(CHART, "values-cell-range-address")
      // 상한 밖 계열은 범위를 펼치지 않고 세기만 한다: 펼치면 계열 수 × 점 상한을 훑는다(DrawingML 차트도 상한부터 본다)
      if (series.length >= MAX_CHART_SERIES) {
        if ((address ?? "").trim().split(/\s+/).some(range => CELL_RANGE_RE.test(range))) cut++
        continue
      }
      const values = rangeCells(address)
      if (!values.length) continue
      const kind = kindOf(ser)
      if (kind && !kinds.includes(kind)) kinds.push(kind)
      if (!categories.length) {
        const domain = child(ser, CHART, "domain")
        if (domain) categories = rangeCells(domain.getAttributeNS(TABLE, "cell-range-address")).map(at)
      }
      const name = rangeCells(ser.getAttributeNS(CHART, "label-cell-address")).map(at).filter(Boolean).join(" ")
      series.push({ name: name || `계열 ${series.length + 1}`, values: values.map(at) })
    }
  }
  // 범위가 없는 차트: 자체 표의 첫 행이 계열 이름, 첫 열이 항목
  if (!series.length && grid.length > 1) {
    const width = grid.reduce((m, row) => Math.max(m, row.length), 0)
    categories = grid.slice(1).map(row => row[0] ?? "")
    for (let c = 1; c < width; c++) {
      if (series.length >= MAX_CHART_SERIES) { cut++; continue }
      series.push({ name: grid[0][c] || `계열 ${series.length + 1}`, values: grid.slice(1).map(row => row[c] ?? "") })
    }
  }
  if (cut) warnings.push({ code: "TRUNCATED_TABLE", message: `차트 계열 ${series.length + cut}개 가운데 앞 ${series.length}개만 표로 냈습니다(차트 표 열 상한 ${MAX_COLS})` })
  if (!series.length) return null
  const titleEl = child(chart, CHART, "title")
  const title = titleEl ? elementChildren(titleEl).filter(el => el.namespaceURI === TEXT && el.localName === "p")
    .map(el => (el.textContent ?? "").replace(/\s+/g, " ").trim()).filter(Boolean).join(" ") : ""
  // 차트 글의 리터럴 $·태그 모양 글자는 본문 글처럼(DrawingML 차트 표와 같다)
  return { title: title ? literal(title) : undefined, kinds, categories: categories.map(literal), series: series.map(s => ({ name: literal(s.name), values: s.values.map(literal) })) }
}

// ─── 개체 읽기 ────────────────────────────────────────

/** 수식 개체의 LaTeX 와 display(display="block") */
export interface OdtFormula { latex: string; display: boolean }

/**
 * 본문 draw:object 가 가리키는 개체(Object N/content.xml)를 경로마다 한 번 읽어 차트와 수식으로 나눈다.
 * 수식(MathML math 뿌리)은 늘 읽고, 차트(office:chart)는 withCharts(charts 옵션)일 때만 담는다. 그 밖 개체는 담지 않는다
 */
export async function loadObjects(zip: JSZip, text: Element, withCharts: boolean, warnings: ParseWarning[]): Promise<{ charts: Map<string, ChartData>; formulas: Map<string, OdtFormula> }> {
  const charts = new Map<string, ChartData>()
  const formulas = new Map<string, OdtFormula>()
  const seen = new Set<string>()
  const refs = text.getElementsByTagNameNS(DRAW, "object")
  for (let i = 0; i < refs.length; i++) {
    const path = packagePath(refs[i].getAttributeNS(XLINK, "href") ?? "")
    if (!path || seen.has(path)) continue
    seen.add(path)
    const root = await readXml(zip, `${path}/content.xml`, warnings)
    if (!root) continue
    if (isMathmlRoot(root)) {
      const formula = mathmlToLatex(root)
      depthCutWarning(root, `ODT ${path}/content.xml`, warnings)
      if (formula.latex) formulas.set(path, formula)
    } else if (withCharts) {
      const chart = readOdfChart(root, warnings)
      if (chart) charts.set(path, chart)
    }
  }
  return { charts, formulas }
}
