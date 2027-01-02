import { DOMParser } from "../xml/dom.js"
import { elementChildren, MAX_XML_DEPTH } from "./xml.js"

const CHART_NAMESPACES = new Set([
  "http://schemas.openxmlformats.org/drawingml/2006/chart",
  "http://purl.oclc.org/ooxml/drawingml/chart",
])
const DRAWING_NAMESPACES = new Set([
  "http://schemas.openxmlformats.org/drawingml/2006/main",
  "http://purl.oclc.org/ooxml/drawingml/main",
])
const MC_NS = "http://schemas.openxmlformats.org/markup-compatibility/2006"
const XMLNS_NS = "http://www.w3.org/2000/xmlns/"
const NUMERIC_CACHES = new Set(["numCache", "numLit"])
const STRING_CACHES = new Set(["strCache", "strLit"])
const CHART_DATA_NAMES = new Set([
  "chart", "plotArea", "ser", "cat", "val", "xVal", "yVal", "tx", "numRef", "strRef",
  "multiLvlStrRef", "multiLvlStrCache", "lvl", "ptCount", "pt", "v", ...NUMERIC_CACHES, ...STRING_CACHES,
])
const NUMBER_LITERAL = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

export const MAX_CHART_POINTS = 10_000

/** 차트 수식(c:f·cx:f)이 가리키는 시트 칸의 글: 단마다 점 글이고 첫 단이 가장 안쪽(자료에 가까운 마지막 열이나 행)이다. 항목을 읽을 때는 그
 *  항목들의 값이 든 수식을 along 으로 준다(여러 단의 방향을 그 범위로 가린다). 값과 이름은 한 단이다. 못 읽으면 undefined */
export type ChartCells = (formula: string, along?: string) => string[][] | undefined

/** 차트 하나를 읽는 동안 함께 쓰는 것 */
export interface ChartReading {
  /** 값이 저장되지 않은 수식이 가리키는 칸을 읽는다. 시트가 같은 파일에 있는 XLSX 만 준다 */
  cells?: ChartCells
  /** 점이 상한(MAX_CHART_POINTS)을 넘어 뒤를 뺐다 */
  cut?: boolean
  /** 값이 저장되지 않았고 칸도 읽지 못한 수식들 */
  unread: Set<string>
}

/** 저장된 점이 없는 참조(c:val·c:cat·cx:numDim …)가 가리키는 시트 칸의 글. cached 는 빈 캐시가 저장돼 있다는 뜻이다(빈칸을 가리키는 차트) */
export function chartCells(ref: Element | null | undefined, reading: ChartReading | undefined, along?: Element | null, cached = false): string[][] | undefined {
  // 시트 이름의 겹친 빈칸도 이름이라 앞뒤만 다듬는다
  const formulaOf = (el: Element): string => el.getElementsByTagNameNS(el.namespaceURI, "f")[0]?.textContent?.trim() ?? ""
  const formula = ref && reading ? formulaOf(ref) : ""
  if (!formula) return undefined
  const levels = reading!.cells?.(formula, along === undefined ? undefined : along ? formulaOf(along) : "")
  if (!levels && !cached) reading!.unread.add(formula)
  if (levels?.some(l => l.length > MAX_CHART_POINTS)) reading!.cut = true
  return levels?.map(l => l.slice(0, MAX_CHART_POINTS))
}

export function chartChildren(parent: Element, name?: string): Element[] {
  return elementChildren(parent).filter(el => el.namespaceURI === parent.namespaceURI && (name === undefined || el.localName === name))
}

export function chartChild(parent: Element, name: string): Element | null {
  return chartChildren(parent, name)[0] ?? null
}

export function chartFlag(parent: Element, name: string, defaultValue: boolean): boolean {
  const flag = chartChild(parent, name)
  if (!flag) return defaultValue
  const value = flag.getAttribute("val")?.trim()
  return value !== "0" && value !== "false"
}

export function chartGroupAxes(group: Element, axes: Element[]): Element[] {
  const axisId = (el: Element | null) => el?.getAttribute("val")?.trim().replace(/^\+?0*(?=\d)/, "")
  const ids = new Set(chartChildren(group, "axId").map(axisId))
  if (!ids.size) return axes
  const byId = new Map<string, Element>()
  for (const axis of axes) {
    const id = axisId(chartChild(axis, "axId"))
    if (id && !byId.has(id)) byId.set(id, axis)
  }
  return [...ids].flatMap(id => {
    const axis = id && byId.get(id)
    return axis ? [axis] : []
  })
}

export function isChartText(el: Element, chartNamespace: string | null): boolean {
  return !!el.namespaceURI && (el.namespaceURI === chartNamespace && el.localName === "v" ||
    DRAWING_NAMESPACES.has(el.namespaceURI) && el.localName === "t")
}

function isElement(node: Node): node is Element {
  return node.nodeType === 1
}

function requiredNamespace(choice: Element, prefix: string): string | null {
  for (let node: Node | null = choice; node && isElement(node); node = node.parentNode) {
    const uri = node.getAttribute(`xmlns:${prefix}`)
    if (uri !== null) return uri
  }
  return null
}

function selectAlternative(alternate: Element): Element | undefined {
  const branches = elementChildren(alternate).filter(el => el.namespaceURI === MC_NS)
  return branches.find(branch => {
    if (branch.localName !== "Choice") return false
    const requires = branch.getAttribute("Requires")?.trim()
    return !!requires && requires.split(/\s+/).every(prefix => {
      const uri = requiredNamespace(branch, prefix)
      return !!uri && (CHART_NAMESPACES.has(uri) || DRAWING_NAMESPACES.has(uri))
    })
  }) ?? branches.find(branch => branch.localName === "Fallback")
}

function selectAlternatives(parent: Element, depth: number): boolean {
  if (depth > MAX_XML_DEPTH) throw new Error("DrawingML chart depth exceeded")
  let changed = false
  for (const el of elementChildren(parent)) {
    if (el.namespaceURI !== MC_NS || el.localName !== "AlternateContent") {
      if (selectAlternatives(el, depth + 1)) changed = true
      continue
    }
    const branch = selectAlternative(el)
    for (const candidate of elementChildren(el)) selectAlternatives(candidate, depth + 2)
    if (branch) {
      const declarations = [...Array.from(branch.attributes), ...Array.from(el.attributes)].filter(attr => attr.namespaceURI === XMLNS_NS)
      for (const child of elementChildren(branch)) {
        for (const { name, value } of declarations) if (!child.hasAttribute(name)) child.setAttribute(name, value)
        parent.insertBefore(child, el)
      }
    }
    parent.removeChild(el)
    changed = true
  }
  return changed
}

interface ChartPart {
  document: Document
  chart: Element
  plot: Element
  changed: boolean
}

function orderSeries(group: Element): boolean {
  const series = chartChildren(group, "ser")
  if (series.length < 2) return false
  const ordered = series.map(el => ({ el, order: Number(chartChild(el, "order")?.getAttribute("val") ?? NaN) }))
  if (ordered.some(({ order }) => !Number.isSafeInteger(order) || order < 0)) return false
  ordered.sort((a, b) => a.order - b.order)
  if (ordered.every(({ el }, i) => el === series[i])) return false
  const after = series.at(-1)?.nextSibling ?? null
  for (const { el } of ordered) group.insertBefore(el, after)
  return true
}

/** ISO/IEC 29500-3:2012 §10.2와 같은 분기를 그림과 값 표에 적용한다. */
export function parseChartPart(xml: string): ChartPart | null {
  try {
    const parser = new DOMParser({
      reportReplacementCharacters: false,
      onError: (_level, message) => { throw new Error(message) },
    })
    const document = parser.parseFromString(xml.replace(/^\uFEFF/, ""))
    const root = document.documentElement
    if (!root?.namespaceURI || !CHART_NAMESPACES.has(root.namespaceURI) || root.localName !== "chartSpace") return null
    let changed = selectAlternatives(root, 0)
    const chart = chartChild(root, "chart")
    const plot = chart && chartChild(chart, "plotArea")
    if (!chart || !plot) return null
    for (const group of chartChildren(plot)) {
      if (group.localName.endsWith("Chart") && orderSeries(group)) changed = true
    }
    return { document, chart, plot, changed }
  } catch {
    return null
  }
}

type CacheStatus = "unchanged" | "reordered" | "fallback"

function orderCache(cache: Element, numeric: boolean): CacheStatus {
  const points = chartChildren(cache, "pt")
  const count = chartChild(cache, "ptCount")?.getAttribute("val")
  if (points.length > MAX_CHART_POINTS || count != null && Number(count) !== points.length) return "fallback"
  const indexed = new Map<number, Element>()
  let nextIndex = 0
  for (const point of points) {
    const index = Number(point.getAttribute("idx") ?? nextIndex)
    if (!Number.isInteger(index) || index < 0 || index >= points.length || indexed.has(index)) return "fallback"
    nextIndex = Math.max(nextIndex, index + 1)
    if (numeric) {
      const value = chartChild(point, "v")?.textContent?.trim() ?? ""
      if (!NUMBER_LITERAL.test(value) || !Number.isFinite(Number(value))) return "fallback"
    }
    indexed.set(index, point)
  }
  if (points.every((point, index) => indexed.get(index) === point)) return "unchanged"
  const after = points.at(-1)?.nextSibling ?? null
  for (let index = 0; index < points.length; index++) {
    const point = indexed.get(index)
    if (point) cache.insertBefore(point, after)
  }
  return "reordered"
}

/** Rhwp가 XML 이벤트를 그대로 읽는 캐시는 일반 텍스트와 인덱스 순으로 맞춘다. */
export function prepareChartRenderXml(xml: string): { xml: string; fallback: boolean | "labels" } | null {
  const part = parseChartPart(xml)
  if (!part) return null
  const { document, chart, plot } = part
  const plotElements = chartChildren(plot)
  const groups = plotElements.filter(el => el.localName.endsWith("Chart"))
  const drawable = groups.some(group =>
    chartChildren(group, "ser").some(series => {
      const values = chartChild(series, group.localName === "scatterChart" || group.localName === "bubbleChart" ? "yVal" : "val")
      return values && Array.from(values.getElementsByTagName("*")).some(el => {
        if (el.namespaceURI !== series.namespaceURI || el.localName !== "v") return false
        const value = el.textContent?.trim() ?? ""
        return NUMBER_LITERAL.test(value) && Number.isFinite(Number(value))
      })
    }))
  if (!drawable) return null

  let changed = part.changed || /&#|&(?:apos|quot);/.test(xml)
  const axes = plotElements.filter(el => ["catAx", "dateAx", "valAx"].includes(el.localName))
  // Rhwp는 축의 반전·로그 눈금과 분산형의 축 범위를 그림에 반영하지 않는다.
  const scatter = groups.length === 1 && groups[0].localName === "scatterChart"
  const category = groups.every(group => /^(bar|line|area)(3D)?Chart$/.test(group.localName))
  const radial = groups.length === 1 && /^(pie(3D)?|doughnut|radar)Chart$/.test(groups[0].localName)
  let fallback = (scatter || category) && groups.some(group => chartGroupAxes(group, axes).some(axis => {
    const scaling = chartChild(axis, "scaling")
    return scaling && (chartChild(scaling, "orientation")?.getAttribute("val")?.trim() === "maxMin" ||
      axis.localName === "valAx" && (chartChild(scaling, "logBase") ||
        scatter && (chartChild(scaling, "min") || chartChild(scaling, "max"))))
  }))
  // 막대 계열의 값 표시는 차트 전체 설정을 덮어쓸 수 있다.
  const labeledBars = category && groups.some(group => {
    if (group.localName !== "barChart") return false
    return [group, ...chartChildren(group, "ser")].some(parent => {
      const labels = chartChild(parent, "dLbls")
      return labels && [labels, ...chartChildren(labels, "dLbl")].some(el => chartFlag(el, "showVal", false))
    })
  })
  let greaterThan = false
  for (const el of chart.getElementsByTagName("*")) {
    const name = el.localName
    if (el.namespaceURI === chart.namespaceURI) {
      if (name === "multiLvlStrCache") fallback = true
      if (NUMERIC_CACHES.has(name) || STRING_CACHES.has(name)) {
        const status = orderCache(el, NUMERIC_CACHES.has(name))
        if (status === "fallback") fallback = true
        if (status === "reordered") changed = true
      }
    } else if (CHART_DATA_NAMES.has(name) || name.endsWith("Chart")) {
      // 렌더러는 접두사를 벗긴 이름으로만 읽으므로 다른 네임스페이스의 동명 태그도 섞인다.
      fallback = true
    }
    if (!isChartText(el, chart.namespaceURI)) continue
    const value = el.textContent ?? ""
    if (/[&<]/.test(value)) fallback = true
    if (value.includes(">")) greaterThan = true
    const children = Array.from(el.childNodes)
    if (children.some(node => node.nodeType !== 3) && !children.some(isElement)) {
      for (const node of children) el.removeChild(node)
      el.appendChild(document.createTextNode(value))
      changed = true
    }
  }
  // XML 직렬화 뒤에도 남는 문자 참조는 Rhwp가 그릴 때 잃어버린다.
  if (greaterThan && (changed || xml.includes("&gt;"))) fallback = true
  if (radial && groups[0].localName !== "radarChart" && !chartFlag(groups[0], "varyColors", true)) fallback = true
  if (fallback && !scatter && !category && !radial) return null
  if (groups.every(group => group.localName === "surfaceChart" || group.localName === "surface3DChart")) return null
  return { xml: changed ? document.toString() : xml, fallback: fallback || (labeledBars && "labels") }
}
