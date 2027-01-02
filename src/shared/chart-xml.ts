/**
 * DrawingML 차트(c:chartSpace)와 SmartArt 데이터(dgm:dataModel) 읽기: PPTX·DOCX·XLSX·HWPX 공통.
 *
 * 차트는 계열 값 캐시(c:strCache·c:numCache)를 표로 옮긴다: 첫 열이 항목(c:cat, 분산형은 x 값), 그 뒤가 계열(c:tx 이름).
 * 분산형 계열들의 x 가 달라 한 표에 맞추면 빈칸이 대부분일 때는 x 가 같은 계열끼리 표를 나눈다(chartTables).
 * 캡션은 「차트: 제목 (종류)」. 종전에는 네 형식 모두 차트 글을 버렸다(PPTX 는 UNSUPPORTED_ELEMENT 경고만).
 * SmartArt 는 데이터 파트의 노드 글(dgm:pt 의 dgm:t)을 연결(dgm:cxn parOf)대로 중첩 목록으로 옮긴다.
 */
import { DOMParser } from "../xml/dom.js"
import { chartCells, chartChild, chartChildren, isChartText, MAX_CHART_POINTS, parseChartPart, type ChartCells, type ChartReading } from "./chart-render-xml.js"
import { CHARTEX_NS, chartExData } from "./chartex-xml.js"
import { localName, elementChildren, findChildByLocalName, childrenByLocalName } from "./xml.js"
import { buildTable, escapeLiteralDollar } from "../table/builder.js"
import { escapeLiteralTags } from "../script-tags.js"
import { stripDtd } from "../utils.js"
import type { IRBlock } from "../types.js"
import { MAX_COLS } from "../table/builder.js"
import type { ParseWarning } from "../types.js"

export interface ChartData {
  title?: string
  kinds: string[]
  categories: string[]
  series: Array<{ name: string; values: string[] }>
}

/** 분산형 계열들의 x 가 달라 categories 에 맞춰 놓은 차트 → 계열마다 자신의 점 [x, 값] (둘 다 빈 점은 빼고, 빈 x 는 그 점의 순번). chartTables 가 읽는다 */
const ownPoints = new WeakMap<ChartData, Array<Array<[string, string]>>>()

interface CachedChartData extends ChartData {
  series: Array<ChartData["series"][number] & { x?: string[] }>
}

type ChartPart = Pick<NonNullable<ReturnType<typeof parseChartPart>>, "chart" | "plot">

const KIND_LABEL: Record<string, string> = {
  barChart: "막대형", bar3DChart: "3차원 막대형", lineChart: "꺾은선형", line3DChart: "3차원 꺾은선형",
  pieChart: "원형", pie3DChart: "3차원 원형", ofPieChart: "원형", doughnutChart: "도넛형",
  areaChart: "영역형", area3DChart: "3차원 영역형", scatterChart: "분산형", radarChart: "방사형",
  bubbleChart: "거품형", stockChart: "주식형", surfaceChart: "표면형", surface3DChart: "3차원 표면형",
}

const parse = (xml: string): Document | null => {
  try {
    return new DOMParser().parseFromString(stripDtd(xml), "text/xml")
  } catch {
    return null
  }
}

/** 파트 글이 XML 로 읽히는가(루트 요소가 있는가). 차트·SmartArt 블록이 비었을 때 깨진 파트인지 가려 알리는 데 쓴다 */
export const readsAsXml = (xml: string): boolean => parse(xml)?.documentElement != null

/** 하위에서 이름이 name 인 첫 요소(깊이 우선) */
function findDeep(el: Element, name: string): Element | null {
  for (const c of elementChildren(el)) {
    if (localName(c) === name) return c
    const hit = findDeep(c, name)
    if (hit) return hit
  }
  return null
}
const textOf = (el: Element | null): string => (el?.textContent ?? "").replace(/\s+/g, " ").trim()

/** 계열 하나에서 읽는 점 상한(chart-render-xml.ts 정본, ODT 차트도 쓴다) */
export { MAX_CHART_POINTS }

/** 차트 하나에서 읽는 계열 상한: 표 열 상한(MAX_COLS)에서 항목 열 하나를 뺀 수. 종전엔 상한이 없어 빈 계열 "<c:ser/>" 3천 개 +
 *  항목 1만 개 차트(HWPX 53KB)가 항목 × 계열 칸을 다 만들어 RSS 2.5GB 를 넘었다(표 빌더는 그 뒤에야 200열로 자른다) */
export const MAX_CHART_SERIES = MAX_COLS - 1

/** 값 캐시(c:strCache·c:numCache·c:multiLvlStrCache) → idx 자리 값. 다단 항목은 단을 「 / 」로 잇는다. 저장된 점이 없으면 수식(c:f)이 가리키는 칸(reading),
 *  along 은 항목의 값이 든 c:val */
export function chartCacheValues(ref: Element | null, overflow: "truncate" | "reject", reading?: ChartReading, along?: Element | null): string[] | null {
  if (!ref) return []
  const direct = chartChild(ref, "v")
  if (direct) return [textOf(direct)]
  const descendant = (name: string) => ref.getElementsByTagNameNS(ref.namespaceURI, name)[0]
  const multi = descendant("multiLvlStrCache")
  const levels = chartChildren(multi ?? ref, "lvl")
  const groups = levels.length ? levels : [descendant("strCache") ?? descendant("numCache") ?? descendant("strLit") ?? descendant("numLit") ?? ref]
  const pointCount = (el: Element) => Number(chartChild(el, "ptCount")?.getAttribute("val") ?? 0)
  if (overflow === "reject" && multi && pointCount(multi) > MAX_CHART_POINTS) return null
  let count = 0
  let cols: string[][] = []
  for (const g of groups) {
    const declared = pointCount(g)
    if (overflow === "reject" && declared > MAX_CHART_POINTS) return null
    count = Math.max(count, declared)
    const numeric = g.localName === "numCache" || g.localName === "numLit"
    const out: string[] = []
    for (const pt of chartChildren(g, "pt")) {
      const idx = Number(pt.getAttribute("idx") ?? out.length)
      if (!Number.isInteger(idx) || idx < 0) continue
      if (idx >= MAX_CHART_POINTS) {
        if (overflow === "reject") return null
        if (reading) reading.cut = true
        continue
      }
      const value = textOf(chartChild(pt, "v"))
      out[idx] = numeric ? fmtNum(value) : value
    }
    cols.push(out)
  }
  const read = cols.some(c => c.length) ? undefined : chartCells(ref, reading, along, groups[0] !== ref)
  if (read) cols = read
  const multiLevel = read ? read.length > 1 : levels.length > 0
  const n = Math.min(MAX_CHART_POINTS, cols.reduce((m, c) => Math.max(m, c.length), Number.isFinite(count) ? count : 0))
  // 다단 항목: 첫 lvl 이 가장 안쪽 단이다. 바깥 단 이름은 그 묶음의 첫 칸에만 있어 앞 값을 이어 쓴다
  const filled = cols.map(c => { let last = ""; return Array.from({ length: n }, (_, i) => (c[i] ? (last = c[i]) : multiLevel ? last : "")) })
  return Array.from({ length: n }, (_, i) => filled.slice().reverse().map(c => c[i]).filter(Boolean).join(" / "))
}

/** 0.30000000000000004 같은 이진 부동소수 꼬리를 유효숫자 15자리(배정밀도가 지키는 자리)로 정리. 12자리로 자르면 1000000000001 같은
 *  13자리 시각 값이 서로 같아졌다. 숫자가 아니면 그대로 */
export function fmtNum(v: string): string {
  if (!/^-?\d+(\.\d+)?(e[-+]?\d+)?$/i.test(v)) return v
  const n = Number(v)
  return Number.isFinite(n) ? String(Number(n.toPrecision(15))) : v
}

/** 차트 글(제목·항목·계열 이름·값)의 리터럴 $·태그 모양 글자는 본문 글처럼 \$·\<sub>: 그대로 두면 "$10 ~ $20" 항목이 마크다운 수식이 된다 */
const lit = (s: string): string => escapeLiteralTags(escapeLiteralDollar(s))

const seriesCutWarning = (shown: number, cut: number): ParseWarning =>
  ({ code: "TRUNCATED_TABLE", message: `차트 계열 ${shown + cut}개 가운데 앞 ${shown}개만 표로 냈습니다(차트 표 열 상한 ${MAX_COLS})` })

/** 차트에서 빠진 점을 알린다: 상한을 넘은 점, 값이 저장되지 않아 읽지 못한 범위 */
function warnReading({ cut, unread }: ChartReading, warnings?: ParseWarning[]): void {
  if (cut) warnings?.push({ code: "TRUNCATED_TABLE", message: `차트 계열의 점이 ${MAX_CHART_POINTS.toLocaleString("en-US")}개를 넘어 그 앞까지만 표로 냈습니다` })
  if (!unread.size) return
  const [first] = unread, more = unread.size > 1 ? ` 외 ${unread.size - 1}곳` : ""
  warnings?.push({ code: "PARTIAL_PARSE", message: `차트에 값이 저장돼 있지 않고 가리키는 칸(${first.slice(0, 80)}${more})도 읽지 못해 비웠습니다` })
}

export function chartDataFromPart(
  { chart, plot }: ChartPart,
  limits: { maxCells: number } | { maxSeries: number; warnings?: ParseWarning[]; reading?: ChartReading },
): CachedChartData | null {
  const titleEl = chartChild(chart, "title")
  const runText = (el: Element) => [...el.getElementsByTagName("*")].filter(e => isChartText(e, chart.namespaceURI)).map(e => e.textContent ?? "").join("").replace(/\s+/g, " ").trim()
  const titleParas = titleEl ? [...titleEl.getElementsByTagName("*")].filter(e => e.localName === "p") : []
  let title = titleEl ? (titleParas.length ? titleParas.map(runText).filter(Boolean).join(" ") : runText(titleEl)) : ""
  const kinds: string[] = []
  let categories: string[] = []
  const series: CachedChartData["series"] = []
  const overflow = "maxCells" in limits ? "reject" : "truncate"
  const reading = "maxSeries" in limits ? limits.reading : undefined
  let firstName = "", cells = 0, seriesCut = 0
  for (const group of chartChildren(plot)) {
    const kind = group.localName
    if (!/Chart$/.test(kind)) continue
    const barDir = chartChild(group, "barDir")?.getAttribute("val")
    kinds.push(kind === "barChart" || kind === "bar3DChart" ? `${barDir === "bar" ? "가로" : "세로"} ${KIND_LABEL[kind]}` : KIND_LABEL[kind] ?? kind)
    for (const ser of chartChildren(group, "ser")) {
      if ("maxSeries" in limits && series.length >= limits.maxSeries) { seriesCut++; continue }
      const scatter = kind === "scatterChart" || kind === "bubbleChart"
      const valueRef = chartChild(ser, scatter ? "yVal" : "val")
      const cat = scatter ? chartCacheValues(chartChild(ser, "xVal"), overflow, reading) : chartCacheValues(chartChild(ser, "cat"), overflow, reading, valueRef)
      const values = chartCacheValues(valueRef, overflow, reading)
      // c:tx 는 c:strRef(c:f 수식 + 캐시) 또는 c:v 다. textContent 로 읽으면 수식 「Sheet1!$B$1」까지 붙는다
      const labels = chartCacheValues(chartChild(ser, "tx"), overflow, reading)
      if (!cat || !values || !labels) return null
      if (cat.length > categories.length) categories = cat
      cells += Math.max(1, cat.length, values.length, labels.length)
      if ("maxCells" in limits && cells > limits.maxCells) return null
      const name = labels.filter(Boolean).join(" ")
      if (!series.length) firstName = name
      series.push({ name: name || `계열 ${series.length + 1}`, values, ...(scatter ? { x: cat } : {}) })
    }
  }
  if (seriesCut && "maxSeries" in limits) limits.warnings?.push(seriesCutWarning(series.length, seriesCut))
  if (!series.length) return null
  if (!title && titleEl) title = (chartCacheValues(chartChild(titleEl, "tx"), overflow, reading) ?? []).filter(Boolean).join(" ")
  // 글 없는 c:title 은 자동 제목이다: 계열이 하나면 그 계열 이름을 제목으로 그린다
  if (!title && titleEl && !chartChild(titleEl, "tx") && series.length === 1) title = firstName
  return { title: title || undefined, kinds: [...new Set(kinds)], categories, series }
}

/** 확장 차트(cx:chartSpace: 폭포·트리맵·히스토그램 등) XML → c:chartSpace 와 같은 꼴. 확장 차트가 아니거나 계열이 없으면 null */
function parseChartExXml(xml: string, warnings?: ParseWarning[], cells?: ChartCells): ChartData | null {
  const root = parse(xml)?.documentElement
  const reading: ChartReading = { cells, unread: new Set() }
  const data = root && chartExData(root, MAX_CHART_SERIES, reading)
  if (!data) return null
  if (data.cut) warnings?.push(seriesCutWarning(data.series.length, data.cut))
  warnReading(reading, warnings)
  return {
    title: data.title ? lit(data.title) : undefined,
    kinds: data.kinds,
    categories: data.categories.map(lit),
    series: data.series.map(({ name, values }, i) => ({ name: lit(name || `계열 ${i + 1}`), values: values.map(v => lit(fmtNum(v))) })),
  }
}

/** c:chartSpace 또는 cx:chartSpace XML → 제목·종류·항목·계열. 계열이 없으면 null. cells 는 값이 저장되지 않은 수식이 가리키는 칸을 읽는다(XLSX) */
export function parseChartXml(xml: string, warnings?: ParseWarning[], cells?: ChartCells): ChartData | null {
  if (xml.includes(CHARTEX_NS)) {
    const extended = parseChartExXml(xml, warnings, cells)
    if (extended) return extended
  }
  const part = parseChartPart(xml)
  const reading: ChartReading = { cells, unread: new Set() }
  const data = part && chartDataFromPart(part, { maxSeries: MAX_CHART_SERIES, warnings, reading })
  if (!data) return null
  warnReading(reading, warnings)
  let { categories } = data
  const { title, kinds, series } = data
  let points: Array<Array<[string, string]>> | undefined
  // 분산형 계열마다 x 가 다르면 가장 긴 계열의 x 아래에 다른 계열 값을 두면 틀린다. x 값마다 한 행에 맞춘다
  // (한 계열에 같은 x 가 또 나오면 새 행)
  if (series.every(s => s.x) && series.some(s => s.x?.some((v, i) => v !== categories[i]))) {
    const rows: string[] = []
    const rowsOf = new Map<string, number[]>()
    const cols = series.map(() => [] as string[])
    const own: Array<Array<[string, string]>> = series.map(() => [])
    series.forEach((s, j) => {
      const used = new Map<string, number>()  // 이 계열이 x 마다 쓴 행 수
      const xs = s.x ?? []
      for (let i = 0; i < Math.max(xs.length, s.values.length); i++) {
        const x = xs[i] ?? ""
        const same = rowsOf.get(x) ?? []
        const n = used.get(x) ?? 0
        if (n === same.length) { same.push(rows.length); rows.push(x); rowsOf.set(x, same) }
        used.set(x, n + 1)
        cols[j][same[n]] = s.values[i] ?? ""
        if (x || s.values[i]) own[j].push([x || String(i + 1), s.values[i] ?? ""])
      }
    })
    categories = rows
    points = own
    series.forEach((s, j) => { s.values = Array.from({ length: rows.length }, (_, k) => cols[j][k] ?? "") })
  }
  const chart = { title: title ? lit(title) : undefined, kinds, categories: categories.map(lit), series: series.map(({ name, values }) => ({ name: lit(name), values: values.map(lit) })) }
  if (points) ownPoints.set(chart, points.map(own => own.map(([x, y]) => [lit(x), lit(y)])))
  return chart
}

/** GFM 표가 칸 하나에 글 밖으로 쓰는 글자 수(" | ")와 행 하나에 쓰는 글자 수("|" 와 줄바꿈), 표 하나에 쓰는 글자 수(캡션 줄의 "**차트: … (…)**" 와 빈 줄, 머리 행의 "항목") */
const CELL_CHARS = 3
const ROW_CHARS = 2
const TABLE_CHARS = 16

/** chartBlock 표를 GFM 으로 냈을 때의 글자 수 어림: 캡션, 머리 행·구분 행, 글 있는 행마다 칸 글과 구분자 */
function tableChars(c: ChartData): number {
  const cols = c.series.length + 1
  const n = Math.max(c.categories.length, ...c.series.map(s => s.values.length))
  let chars = TABLE_CHARS + (c.title?.length ?? 0) + c.kinds.join("·").length + c.series.reduce((m, s) => m + s.name.length, 0) + cols * "---".length
  let rows = 2
  for (let i = 0; i < n; i++) {
    let text = (c.categories[i] ?? "").length
    for (const s of c.series) text += (s.values[i] ?? "").length
    if (text) { chars += text; rows++ }
  }
  return chars + rows * (cols * CELL_CHARS + ROW_CHARS)
}

/**
 * 표로 낼 단위. 분산형 계열들의 x 가 다르면 맞춘 표는 행마다 몇 계열만 차고 나머지가 빈칸이다: 계열 45개 × 점 30개가 행 1,350 × 열 46
 * (빈칸 59,400)이었다. x 목록이 같은 계열끼리 표 하나로 나누되(측정값·예측값처럼 x 가 같은 계열은 나란히 둔다), 캡션이 표마다
 * 되풀이되고 표가 흩어지므로 글자 수가 절반 이하로 줄 때만 나눈다. 그 밖에는 차트 그대로 하나
 */
export function chartTables(c: ChartData): ChartData[] {
  const points = ownPoints.get(c)
  if (!points) return [c]
  const groups = new Map<string, ChartData>()
  c.series.forEach(({ name }, j) => {
    const xs = points[j].map(p => p[0])
    const key = JSON.stringify(xs)
    const table = groups.get(key) ?? { title: c.title, kinds: c.kinds, categories: xs, series: [] }
    table.series.push({ name, values: points[j].map(p => p[1]) })
    groups.set(key, table)
  })
  const tables = [...groups.values()]
  return 2 * tables.reduce((n, t) => n + tableChars(t), 0) <= tableChars(c) ? tables : [c]
}

/** 차트 → 캡션 달린 표 블록. 항목이 없으면 1, 2, 3 … */
export function chartBlock(c: ChartData, pageNumber?: number): IRBlock {
  const n = Math.max(c.categories.length, ...c.series.map(s => s.values.length))
  const head = [{ text: "항목", colSpan: 1, rowSpan: 1 }, ...c.series.map(s => ({ text: s.name, colSpan: 1, rowSpan: 1 }))]
  // 항목도 값도 없는 자리(캐시의 빈 pt)는 뺀다
  const rows = Array.from({ length: n }, (_, i) => i)
    .filter(i => c.categories[i] || c.series.some(s => s.values[i]))
    .map(i => [
      { text: c.categories[i] || String(i + 1), colSpan: 1, rowSpan: 1 },
      ...c.series.map(s => ({ text: s.values[i] ?? "", colSpan: 1, rowSpan: 1 })),
    ])
  const table = buildTable([head, ...rows])
  table.caption = `차트${c.title ? `: ${c.title}` : ""}${c.kinds.length ? ` (${c.kinds.join("·")})` : ""}`
  return { type: "table", table, ...(pageNumber ? { pageNumber } : {}) }
}

/** SmartArt 데이터 파트(dgm:dataModel) → 중첩 목록 블록들. 글 있는 노드가 없으면 빈 배열 */
export function smartArtBlocks(xml: string, pageNumber?: number): IRBlock[] {
  const doc = parse(xml)
  const root = doc?.documentElement
  if (!root) return []
  const ptList = findDeep(root, "ptLst")
  const pts = ptList ? childrenByLocalName(ptList, "pt") : []
  const text = new Map<string, string>()
  let docId = ""
  for (const pt of pts) {
    const type = pt.getAttribute("type") ?? "node"
    const id = pt.getAttribute("modelId") ?? ""
    if (type === "doc") docId = id
    if (type !== "node" && type !== "asst") continue
    const t = findChildByLocalName(pt, "t")
    const body = t ? childrenByLocalName(t, "p").map(textOf).filter(Boolean).join(" ") : ""
    // 노드 글도 차트 글·본문 글처럼 리터럴 $ 는 \$, 태그 모양 글자는 \<sub>: 그대로 두면 "$10 ~ $20" 이 마크다운 수식이 됐다
    if (body) text.set(id, escapeLiteralTags(escapeLiteralDollar(body)))
  }
  const kids = new Map<string, Array<{ id: string; ord: number }>>()
  const cxnList = findDeep(root, "cxnLst")
  for (const cxn of cxnList ? childrenByLocalName(cxnList, "cxn") : []) {
    if ((cxn.getAttribute("type") ?? "parOf") !== "parOf") continue
    const src = cxn.getAttribute("srcId") ?? ""
    // 제자리에 더한다: 연결마다 배열을 펼쳐 복사하면 한 부모를 가리키는 연결 32만 개가 118초였다(제곱)
    let list = kids.get(src)
    if (!list) kids.set(src, (list = []))
    list.push({ id: cxn.getAttribute("destId") ?? "", ord: Number(cxn.getAttribute("srcOrd") ?? 0) })
  }
  const seen = new Set<string>()
  const build = (id: string, depth: number): IRBlock[] => {
    if (depth > 20) return []
    const out: IRBlock[] = []
    for (const k of (kids.get(id) ?? []).sort((a, b) => a.ord - b.ord)) {
      if (seen.has(k.id)) continue
      seen.add(k.id)
      const children = build(k.id, depth + 1)
      const t = text.get(k.id)
      // 부호(listMarker "-")를 단다: 부호 없는 목록은 마크다운이 둘째 단까지만 그려 조직도 셋째 단(팀)부터 글이 빠졌다
      if (t) out.push({ type: "list", text: t, listType: "unordered", listMarker: "-", ...(children.length ? { children } : {}), ...(pageNumber ? { pageNumber } : {}) })
      else for (const c of children) out.push(c) // 펼침 인자로 넘기면 자식 수십만 개에서 호출 스택이 넘친다
    }
    return out
  }
  const tree = docId ? build(docId, 0) : []
  // 연결이 없거나 끊긴 노드는 나온 차례대로 덧붙인다
  for (const [id, t] of text) if (!seen.has(id)) tree.push({ type: "list", text: t, listType: "unordered", listMarker: "-", ...(pageNumber ? { pageNumber } : {}) })
  return tree
}
