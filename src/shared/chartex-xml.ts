/**
 * 확장 차트(cx:chartSpace, [MS-ODRAWXML] 2.24) 읽기: Office 2016 부터의 폭포·트리맵·선버스트·깔때기·히스토그램·파레토·상자 수염·지도 차트.
 * c:chartSpace 와 달리 값이 계열 안이 아니라 cx:chartData 의 cx:data 묶음에 있고 계열은 cx:dataId 로 그 묶음을 가리킨다.
 * 막대·꺾은선 같은 c:chartSpace 는 chart-xml.ts 가 읽는다. 표기(숫자 정리·이스케이프)도 거기서 같이 한다
 */
import { chartCells, chartChild, chartChildren, MAX_CHART_POINTS, type ChartReading } from "./chart-render-xml.js"

export const CHARTEX_NS = "http://schemas.microsoft.com/office/drawing/2014/chartex"

/** 계열 배치(ST_SeriesLayout, 2.24.4.21) → 종류 이름 */
const LAYOUT_LABEL: Record<string, string> = {
  waterfall: "폭포", treemap: "트리맵", sunburst: "선버스트", funnel: "깔때기", boxWhisker: "상자 수염", regionMap: "지도",
  clusteredColumn: "세로 막대형", paretoLine: "파레토",
}

/** 계열이 그리는 값의 종류(ST_NumericDimensionType). 트리맵·선버스트는 size, 지도는 colorVal 에 값을 둔다 */
const VALUE_TYPES = ["val", "size", "colorVal", "y", "x"]

const tidy = (s: string | null | undefined): string => (s ?? "").replace(/\s+/g, " ").trim()
const isTrue = (v: string | null): boolean => v === "1" || v === "true"

/** 항목의 단 상한과, 같은 글을 되풀이해 적어 늘어나는 글의 상한(글자): 이어 적는 위 단 이름, 여러 계열이 같이 쓰는 값 */
const MAX_LEVELS = 16
const MAX_REPEATED_TEXT = 1_000_000

/** cx:tx(CT_Text): cx:txData 의 cx:v(수식 cx:f 는 글이 아니다. cx:v 가 없으면 수식이 가리키는 칸) 또는 cx:rich 문단들 */
function textOf(holder: Element | null, reading?: ChartReading): string {
  const tx = holder && chartChild(holder, "tx")
  if (!tx) return ""
  const data = chartChild(tx, "txData")
  const stored = data && chartChild(data, "v")
  if (data) return tidy(stored ? stored.textContent : chartCells(data, reading)?.flat().filter(Boolean).join(" "))
  const rich = chartChild(tx, "rich")
  const named = (el: Element, name: string) => [...el.getElementsByTagName("*")].filter(e => e.localName === name)
  return rich ? named(rich, "p").map(p => tidy(named(p, "t").map(t => t.textContent ?? "").join(""))).filter(Boolean).join(" ") : ""
}

/** cx:lvl 하나의 점(cx:pt idx) → idx 자리 글. 점 상한은 c:chartSpace 와 같다 */
function levelValues(lvl: Element, reading?: ChartReading): string[] {
  const out: string[] = []
  for (const pt of chartChildren(lvl, "pt")) {
    const idx = Number(pt.getAttribute("idx") ?? out.length)
    if (Number.isInteger(idx) && idx >= 0 && idx < MAX_CHART_POINTS) out[idx] = tidy(pt.textContent)
    else if (idx >= MAX_CHART_POINTS && reading) reading.cut = true
  }
  return Array.from(out, v => v ?? "")
}

/** 차원(cx:strDim·cx:numDim)의 단마다 점 글, 첫 단이 가장 안쪽. 저장된 점(cx:lvl)이 없으면 수식이 가리키는 시트 칸: 엑셀은 XLSX 에 값을 저장하지 않는다 */
function dimLevels(dim: Element | undefined, reading?: ChartReading, along?: Element): string[][] {
  const stored = dim ? chartChildren(dim, "lvl").slice(0, MAX_LEVELS).map(l => levelValues(l, reading)) : []
  return stored.some(l => l.length) ? stored : chartCells(dim, reading, along, stored.length > 0) ?? stored
}

/**
 * 항목 글. 여러 단(트리맵·선버스트)이면 첫 단이 가장 안쪽이라 바깥 단부터 " / " 로 잇는다. 바깥 단의 빈칸은 병합한 칸처럼 위 이름을 잇되
 * 더 바깥 단의 이름이 바뀌면 잇지 않는다. 맨 안쪽 단의 빈칸은 그 가지에 더 나눈 것이 없다는 뜻이라 잇지 않는다
 */
function categoryValues(levels: string[][]): string[] {
  if (levels.length < 2) return levels[0] ?? []
  const n = levels.reduce((m, l) => Math.max(m, l.length), 0)
  const last: string[] = new Array(levels.length).fill("")
  let repeated = 0
  return Array.from({ length: n }, (_, i) => {
    const path: string[] = []
    for (let k = levels.length - 1; k >= 0; k--) {
      const own = levels[k][i] ?? ""
      if (k > 0 && own && own !== last[k]) {
        last[k] = own
        last.fill("", 0, k)
      }
      if (k > 0 && !own) repeated += last[k].length
      const shown = k > 0 && repeated <= MAX_REPEATED_TEXT ? last[k] : own
      if (shown) path.push(shown)
    }
    return path.join(" / ")
  })
}

export interface ChartExData {
  title: string
  kinds: string[]
  categories: string[]
  series: Array<{ name: string; values: string[] }>
  /** maxSeries 나 되풀이 글자 상한을 넘어 읽지 않은 계열 수 */
  cut: number
}

/** cx:chartSpace 요소 → 제목·종류·항목·계열(값은 저장된 글 그대로). 값을 가진 계열이 없으면 null */
export function chartExData(root: Element, maxSeries: number, reading?: ChartReading): ChartExData | null {
  if (root.namespaceURI !== CHARTEX_NS || root.localName !== "chartSpace") return null
  const chart = chartChild(root, "chart"), source = chartChild(root, "chartData")
  const region = chart && chartChild(chart, "plotArea") && chartChild(chartChild(chart, "plotArea")!, "plotAreaRegion")
  if (!chart || !source || !region) return null
  const data = new Map<string, Element>()
  for (const d of chartChildren(source, "data")) {
    const id = d.getAttribute("id") ?? ""
    if (!data.has(id)) data.set(id, d)
  }
  const kinds = new Set<string>()
  const series: ChartExData["series"] = []
  let categories: string[] = [], cut = 0
  // 여러 계열이 한 묶음을 가리키면 항목과 값을 한 번만 읽고, 되풀이해 적는 값의 글자도 센다(묶음 하나의 긴 글이 계열 수만큼 늘지 않게)
  const read = new Map<Element, { cats: string[]; values: string[]; size: number }>()
  let repeated = 0
  for (const ser of chartChildren(region, "series")) {
    if (isTrue(ser.getAttribute("hidden"))) continue // 그리지 않는 계열(히스토그램에 딸린 누적선)
    const layout = ser.getAttribute("layoutId") ?? ""
    const props = chartChild(ser, "layoutPr")
    const kind = layout === "clusteredColumn" && props && chartChild(props, "binning") ? "히스토그램" : LAYOUT_LABEL[layout] ?? layout
    const from = data.get(chartChild(ser, "dataId")?.getAttribute("val") ?? "")
    const dims = from ? chartChildren(from, "numDim") : []
    const values = VALUE_TYPES.map(t => dims.find(d => d.getAttribute("type") === t)).find(Boolean)
    // 파레토 누적선은 막대 계열에서 셈한 것이라 제 값이 없다: 종류만 남긴다
    if (!from || !values) { if (layout === "paretoLine" && kind) kinds.add(kind); continue }
    if (series.length >= maxSeries) { cut++; continue }
    if (kind) kinds.add(kind)
    let own = read.get(from)
    if (own) repeated += own.size
    else {
      const points = dimLevels(values, reading)[0] ?? []
      const cats = categoryValues(dimLevels(chartChildren(from, "strDim").find(d => d.getAttribute("type") === "cat"), reading, values))
      read.set(from, own = { cats, values: points, size: points.reduce((n, v) => n + v.length, 0) })
    }
    if (repeated > MAX_REPEATED_TEXT) { cut++; continue }
    if (own.cats.length > categories.length) categories = own.cats
    series.push({ name: textOf(ser, reading), values: own.values })
  }
  if (!series.length) return null
  return { title: textOf(chartChild(chart, "title"), reading), kinds: [...kinds], categories, series, cut }
}
