import { chartCacheValues, chartDataFromPart } from "../shared/chart-xml.js"
import { chartChild, chartChildren, chartFlag, chartGroupAxes, isChartText, parseChartPart } from "../shared/chart-render-xml.js"
import { findChildByLocalName as child } from "../shared/xml.js"
import { charWidthEm1000 } from "../hwpx/text-metrics.js"
import { escapeHtml } from "../utils.js"

const COLORS = ["#285da8", "#bb4c37", "#267c69", "#794a9a", "#a6731d", "#24768e"]
const GRID = "#dce3eb"
const AXIS = "#6b7b8d"
const INK = "#243447"
const LABEL_SIZE = 11
const VALUE_LABEL_SIZE = 13
const PAD = 12
const MAX_CELLS = 20_000
const TAU = 2 * Math.PI

type Point = [number, number]
type Range = [number, number]
type Box = { left: number; top: number; right: number; bottom: number }
type Series = { element: Element; name: string; color: string; values: (number | null)[] }
type Legend = Array<{ label: string; color: string }>
type Slice = { label: string; title: string; value: number; color: string; index: number }
type CategoryFamily = "bar" | "area" | "line"
type Family = CategoryFamily | "scatter" | "radar" | "pie" | "doughnut"
type PlotGroup<K extends Family = Family> = { element: Element; family: K; series: Series[] }

function chartFamily(kind: string): Family | undefined {
  switch (kind) {
    case "barChart": case "bar3DChart": return "bar"
    case "areaChart": case "area3DChart": return "area"
    case "lineChart": case "line3DChart": return "line"
    case "pieChart": case "pie3DChart": return "pie"
    case "scatterChart": return "scatter"
    case "radarChart": return "radar"
    case "doughnutChart": return "doughnut"
  }
}

function isCategoryGroup(group: PlotGroup): group is PlotGroup<CategoryFamily> {
  return group.family === "bar" || group.family === "area" || group.family === "line"
}

function number(value: string | undefined): number | null {
  if (!value || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

const setting = (el: Element, name: string) => chartChild(el, name)?.getAttribute("val") ?? undefined
const colorAt = (index: number) => COLORS[index % COLORS.length]
const coord = (v: number) => Number(v.toFixed(3))
const pair = ([x, y]: Point) => `${coord(x)} ${coord(y)}`
const xmlText = (s: string) => escapeHtml(s.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, ""))
const tooltip = (s: string) => `<title>${xmlText(s)}</title>`

function colorOf(element: Element, line = false): string | undefined {
  const shape = chartChild(element, "spPr")
  const brush = shape && (line ? child(shape, "ln") : shape)
  const fill = brush && child(brush, "solidFill")
  const rgb = fill && child(fill, "srgbClr")?.getAttribute("val")
  return rgb && /^[a-f\d]{6}$/i.test(rgb) ? `#${rgb}` : undefined
}

function labelWidth(label: string, size = LABEL_SIZE): number {
  let width = 0
  for (const c of label) width += charWidthEm1000(c.codePointAt(0) ?? 0)
  return width * size / 1000
}

function fitLabel(label: string, max: number, size: number): string {
  if (labelWidth(label, size) <= max) return label
  let width = labelWidth("…", size)
  let prefix = ""
  for (const c of label) {
    width += labelWidth(c, size)
    if (width > max) break
    prefix += c
  }
  return prefix + "…"
}

function label(s: string, [x, y]: Point, max: number, anchor = "middle", size = LABEL_SIZE): string {
  return `<text x="${coord(x)}" y="${coord(y)}" text-anchor="${anchor}" font-size="${size}">${xmlText(fitLabel(s, max, size))}</text>`
}

function line(a: Point, b: Point, stroke = GRID): string {
  return `<path d="M ${pair(a)} L ${pair(b)}" fill="none" stroke="${stroke}"/>`
}

function trace(points: Point[], stroke: string, fill = "none", close = false): string {
  return `<path d="M ${points.map(pair).join(" L ")}${close ? " Z" : ""}" fill="${fill}" stroke="${stroke}" stroke-width="1.6" stroke-linejoin="round"/>`
}

function dot([x, y]: Point, color: string, description: string): string {
  return `<circle cx="${coord(x)}" cy="${coord(y)}" r="2.7" fill="${color}">${tooltip(description)}</circle>`
}

function legendRows(entries: Legend, width: number, height: number): { rows: string; height: number } {
  if (!entries.length) return { rows: "", height: 0 }
  const rowHeight = 17
  const maxRows = Math.max(1, Math.floor(height * 0.25 / rowHeight))
  let row = 0, x = PAD
  const items: string[] = []
  for (const { label: str, color } of entries) {
    const itemWidth = Math.min(labelWidth(str) + 32, width - 2 * PAD)
    if (x > PAD && x + itemWidth > width - PAD) {
      row++
      x = PAD
    }
    if (row >= maxRows) break
    const y = (row + 1) * rowHeight
    items.push(`<rect x="${x}" y="${y - 9}" width="10" height="9" rx="1.5" fill="${color}"/>`)
    items.push(label(str, [x + 15, y], itemWidth - 20, "start"))
    x += itemWidth
  }
  const usedHeight = Math.min(row + 1, maxRows) * rowHeight
  const overflow = row >= maxRows ? label("…", [width - PAD, usedHeight], PAD, "end") : ""
  return { rows: `<g transform="translate(0 ${height - PAD - usedHeight})">${items.join("")}${overflow}</g>`, height: usedHeight }
}

function axisSettings(axis?: Element) {
  const scaling = axis && chartChild(axis, "scaling")
  const read = (name: string) => scaling ? setting(scaling, name)?.trim() : undefined
  const base = number(read("logBase"))
  return {
    min: number(read("min")),
    max: number(read("max")),
    reverse: read("orientation") === "maxMin",
    logBase: base !== null && base >= 2 && base <= 1000 ? base : null,
  }
}

function axisScale(values: Iterable<number>, includeZero = true, config = axisSettings()) {
  const { logBase, reverse } = config
  let transform = (n: number) => n
  if (logBase === 10) transform = Math.log10
  else if (logBase === 2) transform = Math.log2
  else if (logBase) {
    const divisor = Math.log(logBase)
    transform = n => {
      const exponent = Math.log(n) / divisor
      const integer = Math.round(exponent)
      return logBase ** integer === n ? integer : exponent
    }
  }
  const useZero = includeZero && !logBase
  let min = useZero ? 0 : Infinity, max = useZero ? 0 : -Infinity
  for (const n of values) {
    if (logBase && n <= 0) continue
    const value = transform(n)
    min = Math.min(min, value)
    max = Math.max(max, value)
  }
  if (min > max) { min = 0; max = 1 }
  if (logBase) {
    min = Math.floor(min)
    max = Math.ceil(max)
    if (min === max) { min--; max++ }
    min = Math.max(min, transform(Number.MIN_VALUE))
    max = Math.min(max, transform(Number.MAX_VALUE))
  } else if (min === max) {
    if (min > 0) min = 0
    else if (max < 0) max = 0
    else max = 1
  }
  const bound = (n: number | null) => n === null || logBase && n <= 0 ? null : transform(n)
  const minimum = bound(config.min), maximum = bound(config.max)
  if (minimum !== null && maximum === null) {
    const end = minimum + (logBase ? 1 : Math.max(1, Math.abs(minimum)))
    const next = max > minimum ? max : Math.min(end, transform(Number.MAX_VALUE))
    if (minimum < next) { min = minimum; max = next }
  } else if (maximum !== null && minimum === null) {
    const start = maximum - (logBase ? 1 : Math.max(1, Math.abs(maximum)))
    const next = min < maximum ? min : Math.max(start, transform(logBase ? Number.MIN_VALUE : -Number.MAX_VALUE))
    if (next < maximum) { min = next; max = maximum }
  } else if (minimum !== null && maximum !== null && minimum < maximum) {
    min = minimum
    max = maximum
  }
  // 먼저 최대 절댓값으로 나누면 범위 양끝이 큰 값이어도 좌표가 넘치지 않는다.
  const unit = Math.max(Math.abs(min), Math.abs(max))
  const low = min / unit, high = max / unit
  const oriented = (fraction: number) => reverse ? 1 - fraction : fraction
  const fractionAt = (value: number) => (value / unit - low) / (high - low)
  const position = (value: number) => oriented(Math.max(-10_000, Math.min(10_000, fractionAt(transform(value)))))
  let ticks: Array<{ fraction: number; value: number }>
  if (logBase) {
    const exponents = [min]
    const step = Math.max(1, Math.ceil((max - min) / 5))
    for (let exponent = Math.floor(min) + 1; exponent < max; exponent += step) exponents.push(exponent)
    exponents.push(max)
    ticks = exponents.map(exponent => ({
      fraction: oriented(fractionAt(exponent)),
      value: Math.min(Number.MAX_VALUE, Math.max(Number.MIN_VALUE, logBase ** exponent)),
    }))
  } else {
    ticks = Array.from({ length: 5 }, (_, i) => ({
      fraction: oriented(i / 4),
      value: (low + (high - low) * i / 4) * unit,
    }))
  }
  return {
    position,
    baseline: logBase ? oriented(0) : position(0),
    bounded: minimum === min || maximum === max,
    ticks,
  }
}

function percentDigits(axis?: Element): number | undefined {
  const format = axis && chartChild(axis, "numFmt")?.getAttribute("formatCode")
  const match = format && /^0(?:\.(0{1,20}))?%$/.exec(format)
  return match ? match[1]?.length ?? 0 : undefined
}

function tickLabel(value: number, percent: boolean | number = false) {
  const n = percent === false ? value : value * 100
  if (typeof percent === "number") return `${n.toFixed(percent)}%`
  const precise = n.toPrecision(4)
  const rounded = Number(precise)
  return `${Number.isFinite(rounded) ? rounded : precise}${percent ? "%" : ""}`
}

function barLabelFormat(code: string): (value: number) => string {
  const sections = code.split(";").slice(0, 3).map(section => {
    if (/^general$/i.test(section)) return String
    if (section === "-") return () => "-"
    const match = /^(\()?(-)?(#,##)?(0{1,20})(?:\.(0*)(#*))?(%)?(\))?$/.exec(section)
    if (!match) return undefined
    const [, open, sign, grouping, integer, required = "", optional = "", percent, close] = match
    if (!!open !== !!close || required.length + optional.length > 20) return undefined
    const { format } = new Intl.NumberFormat("en-US", {
      style: percent ? "percent" : "decimal",
      useGrouping: !!grouping,
      minimumIntegerDigits: integer.length,
      minimumFractionDigits: required.length,
      maximumFractionDigits: required.length + optional.length,
    })
    return (value: number) => (open || "") + (sign || "") + format(value) + (close || "")
  })
  return value => {
    if (value < 0 && sections.length > 1) return sections[1]?.(-value) ?? ""
    const index = value === 0 && sections.length > 2 ? 2 : 0
    return sections[index]?.(value) ?? ""
  }
}

function pointLabelOverrides(labels: Element | null): Map<number, Element> {
  const overrides = new Map<number, Element>()
  if (labels) for (const point of chartChildren(labels, "dLbl")) {
    const i = number(setting(point, "idx"))
    if (i !== null && Number.isSafeInteger(i) && i >= 0) overrides.set(i, point)
  }
  return overrides
}

function contrastText(color: string): string {
  const rgb = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16) / 255)
    .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
  const luminance = rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722
  return luminance < 0.179 ? "#fff" : "#000"
}

function barValueLabel(
  text: string, position: string, startEnd: Point, center: number, band: number, color: string,
  plot: Box, horizontal: boolean, stacked: boolean,
) {
  const [a, b] = startEnd
  const min = horizontal ? plot.left : plot.top
  const max = horizontal ? plot.right : plot.bottom
  if (Math.min(a, b) > max || Math.max(a, b) < min) return ""
  const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n))
  const start = clamp(a, min, max), end = clamp(b, min, max)
  const direction = Math.sign(b - a) || (horizontal ? 1 : -1)
  const size = stacked ? 10 : VALUE_LABEL_SIZE
  const width = labelWidth(text, size) + 2, height = size + 2
  const half = (horizontal ? width : height) / 2
  const crossHalf = (horizontal ? height : width) / 2
  const crossMin = horizontal ? plot.top : plot.left, crossMax = horizontal ? plot.bottom : plot.right
  if (max - min < 2 * half || crossMax - crossMin < 2 * crossHalf) return ""
  const midpoint = (start + end) / 2
  const gap = half + 3
  const fitsInside = Math.abs(end - start) >= 2 * gap
  let along = midpoint
  if (position === "inBase" && fitsInside) along = start + direction * gap
  if (position === "inEnd" && fitsInside) along = end - direction * gap
  if (position === "outEnd" && !stacked) {
    const outside = end + direction * gap
    along = outside >= min + half && outside <= max - half ? outside : fitsInside ? end - direction * gap : midpoint
  }
  along = clamp(along, min + half, max - half)
  const cross = clamp(center, crossMin + crossHalf, crossMax - crossHalf)
  const x = horizontal ? along : cross, y = horizontal ? cross : along
  const inside = along - half >= Math.min(start, end) && along + half <= Math.max(start, end) &&
    Math.abs(cross - center) + crossHalf <= band / 2
  const outline = inside ? `fill="${contrastText(color)}"` : 'stroke="#fff" stroke-width="2" stroke-linejoin="round" paint-order="stroke"'
  return `<text x="${coord(x)}" y="${coord(y + size * 0.34)}" font-size="${size}" text-anchor="middle" ${outline}>${xmlText(text)}</text>`
}

function contiguous<T>(points: (T | null)[]): T[][] {
  const runs: T[][] = []
  let run: T[] = []
  for (const point of points) {
    if (point !== null) run.push(point)
    else if (run.length) { runs.push(run); run = [] }
  }
  if (run.length) runs.push(run)
  return runs
}

function ranges(series: Series[], count: number, grouping: string, blanks: string, logarithmic: boolean): (Range | null)[][] {
  const stacked = grouping === "stacked" || grouping === "percentStacked"
  const positive = new Float64Array(count)
  const negative = new Float64Array(count)
  const magnitudes = new Float64Array(count)
  const totals = new Float64Array(count)
  if (grouping === "percentStacked") {
    for (const { values } of series) values.forEach((v, i) => { magnitudes[i] = Math.max(magnitudes[i], Math.abs(v ?? 0)) })
    for (const { values } of series) values.forEach((v, i) => { totals[i] += Math.abs(v ?? 0) / (magnitudes[i] || 1) })
  }
  return series.map(({ values }) => Array.from({ length: count }, (_, i): Range | null => {
    const raw = values[i] ?? (blanks === "zero" ? 0 : null)
    if (raw === null) return null
    const value = grouping === "percentStacked" ? raw / (magnitudes[i] || 1) / (totals[i] || 1) : raw
    if (logarithmic && value <= 0) return null
    if (!stacked) return [0, value]
    const offsets = value < 0 ? negative : positive
    const start = offsets[i]
    offsets[i] += value
    return [start, offsets[i]]
  }))
}

function axes(box: Box, scale: ReturnType<typeof axisScale>, horizontal: boolean, percent: boolean | number, depth: number, secondary = false): string {
  const { left, top, right, bottom } = box
  const xAt = (fraction: number) => left + (right - left) * fraction
  const yAt = (fraction: number) => bottom - (bottom - top) * fraction
  const marks: string[] = []
  for (const { fraction, value } of scale.ticks) {
    const stroke = value === 0 ? AXIS : GRID
    const x = xAt(fraction), y = yAt(fraction)
    if (horizontal) {
      if (!secondary) marks.push(line([x, top], [x, bottom], stroke))
      marks.push(label(tickLabel(value, percent), [x, secondary ? top - 7 : bottom + 16], 60))
    } else if (secondary) {
      marks.push(label(tickLabel(value, percent), [right + 7, y + 4], 47, "start"))
    } else {
      marks.push(line([left + depth, y - depth], [right + depth, y - depth], stroke))
      if (depth) marks.push(line([left, y], [left + depth, y - depth], GRID))
      marks.push(label(tickLabel(value, percent), [left - 7, y + 4], left - PAD, "end"))
    }
  }
  const origin = scale.baseline
  if (!secondary && origin > 0 && origin < 1) {
    if (horizontal) marks.push(line([xAt(origin), top], [xAt(origin), bottom], AXIS))
    else marks.push(line([left, yAt(origin)], [right, yAt(origin)], AXIS))
  }
  return marks.join("")
}

function drawCategoryChart(
  groups: PlotGroup<CategoryFamily>[], plotArea: Element, box: Box, categories: string[], blanks: string,
): string | undefined {
  const plotAxes = chartChildren(plotArea).filter(axis => ["catAx", "dateAx", "valAx"].includes(axis.localName))
  const horizontal = groups.some(g => g.family === "bar" && setting(g.element, "barDir") === "bar")
  if (horizontal && groups.some(g => g.family === "bar" && setting(g.element, "barDir") !== "bar")) return undefined
  const hasBars = groups.some(g => g.family === "bar")
  const layers = groups.map(group => {
    const grouping = setting(group.element, "grouping") ?? "standard"
    const stacked = grouping === "stacked" || grouping === "percentStacked"
    const axes = chartGroupAxes(group.element, plotAxes)
    const axis = axes.find(axis => axis.localName === "valAx")
    const depth = group.element.localName.endsWith("3DChart") ? 11 : 0
    const points = ranges(group.series, categories.length, grouping, blanks, !!axisSettings(axis).logBase)
    const barSlots = group.family === "bar" ? (stacked ? 1 : group.series.length) : 0
    const categoryAxis = axes.find(axis => axis.localName !== "valAx")
    const reverse = axisSettings(categoryAxis).reverse
    return { ...group, axis, categoryAxis, depth, points, stacked, percent: grouping === "percentStacked", barSlots, reverse }
  })
  const usedCategoryAxes = [...new Set(layers.map(layer => layer.categoryAxis))]
  if (usedCategoryAxes.length > 2) return undefined
  const categoryLabels = new Map<Element | undefined, string[]>()
  for (const axis of usedCategoryAxes) {
    let source: string[] = []
    if (usedCategoryAxes.length > 1) {
      for (const layer of layers) {
        if (layer.categoryAxis !== axis) continue
        for (const { element } of layer.series) {
          const labels = chartCacheValues(chartChild(element, "cat"), "reject")
          if (!labels) return undefined
          if (labels.length > source.length) source = labels
        }
      }
    }
    categoryLabels.set(axis, categories.map((label, i) => source[i] || label))
  }
  const visibleCategories = usedCategoryAxes.filter(axis => !axis || !chartFlag(axis, "delete", false))
  const first = visibleCategories[0]
  if (first && setting(first, "axPos") === (horizontal ? "r" : "t")) visibleCategories.reverse()
  const primary = layers.find(layer => layer.categoryAxis === visibleCategories[0])
  const primaryLabels = categoryLabels.get(visibleCategories[0]) ?? categories
  const secondary = visibleCategories.length === 2 ? layers.find(layer => layer.categoryAxis === visibleCategories[1]) : undefined
  const secondaryLabels = secondary && categoryLabels.get(secondary.categoryAxis)
  const separateCategories = !!secondaryLabels && (secondary?.reverse !== primary?.reverse ||
    secondaryLabels.some((label, i) => label !== primaryLabels[i]))
  const usedAxes = [...new Set(layers.map(layer => layer.axis))]
  if (usedAxes.length > 2) return undefined
  if (usedAxes[0] && setting(usedAxes[0], "axPos") === (horizontal ? "t" : "r")) usedAxes.reverse()
  const scales = new Map<Element | undefined, ReturnType<typeof axisScale>>()
  for (const axis of usedAxes) {
    const assigned = layers.filter(layer => layer.axis === axis)
    const domain = assigned.flatMap(layer => layer.points.flatMap(row => row.flatMap(point => point ?? [])))
    if (domain.some(v => !Number.isFinite(v))) return undefined
    scales.set(axis, axisScale(domain, true, axisSettings(axis)))
  }
  const depth = Math.max(...layers.map(layer => layer.depth))
  const twoAxes = usedAxes.length === 2
  const plot = {
    left: horizontal ? Math.max(box.left, 66) : box.left,
    top: box.top + depth + ((horizontal ? twoAxes : separateCategories) ? 18 : 0),
    right: box.right - depth - (horizontal ? (separateCategories ? 30 : 0) : (twoAxes ? 23 : 0)),
    bottom: box.bottom,
  }
  const { left, top, right, bottom } = plot
  const marks: string[] = []
  usedAxes.forEach((axis, i) => {
    const scale = scales.get(axis)
    if (scale && (!axis || !chartFlag(axis, "delete", false))) {
      const percent = percentDigits(axis) ?? layers.every(layer => layer.axis !== axis || layer.percent)
      marks.push(axes(plot, scale, horizontal, percent, depth, i > 0))
    }
  })
  const categoryLength = horizontal ? bottom - top : right - left
  const slot = categoryLength / (hasBars ? categories.length : Math.max(1, categories.length - 1))
  const center = (i: number, reverse: boolean) => {
    const index = horizontal !== reverse ? categories.length - 1 - i : i
    return (((hasBars || categories.length === 1) ? 0.5 : 0) + index) * slot
  }
  const fitsSlot = (text: string) => labelWidth(text) + 4 <= slot
  const allFit = !horizontal && primaryLabels.every(fitsSlot) && (!separateCategories || secondaryLabels.every(fitsSlot))
  const step = allFit ? 1 : Math.max(1, Math.ceil((horizontal ? 15 : 48) / slot))
  if (primary) primaryLabels.forEach((c, i) => {
    if (i % step !== 0) return
    if (horizontal) marks.push(label(c, [left - 7, top + center(i, primary.reverse) + 4], left - PAD, "end"))
    else marks.push(label(c, [left + center(i, primary.reverse), bottom + 17], Math.min(96, slot * step - 4)))
  })
  if (secondary && separateCategories) secondaryLabels.forEach((c, i) => {
    if (i % step !== 0) return
    if (horizontal) marks.push(label(c, [right + depth + 7, top + center(i, secondary.reverse) + 4], 59 - PAD, "start"))
    else marks.push(label(c, [left + center(i, secondary.reverse), top - 6], Math.min(96, slot * step - 4)))
  })
  const painted: string[] = []
  const valueLabels: string[] = []
  const labelFormats = new Map<string, (value: number) => string>()
  const slotCounts = layers.reduce((count, layer) => count + layer.barSlots, 0)
  const band = slot * 0.72 / Math.max(1, slotCounts)
  const paintOrder: Record<CategoryFamily, number> = { area: 0, bar: 1, line: 2 }
  const ordered = [...layers].sort((a, b) => paintOrder[a.family] - paintOrder[b.family])
  let usedSlots = 0
  for (const layer of ordered) {
    const { series, points, family, stacked, reverse } = layer
    const labels = categoryLabels.get(layer.categoryAxis) ?? categories
    const scale = scales.get(layer.axis)
    if (!scale) continue
    const position = (n: number) => n === 0 ? scale.baseline : scale.position(n)
    const valueY = (n: number) => bottom - (bottom - top) * position(n)
    const valueX = (n: number) => left + (right - left) * position(n)
    const pointAt = (i: number, value: number): Point => horizontal
      ? [valueX(value), top + center(i, reverse)]
      : [left + center(i, reverse), valueY(value)]
    const groupLabels = family === "bar" ? chartChild(layer.element, "dLbls") : null
    const groupOverrides = pointLabelOverrides(groupLabels)
    series.forEach(({ element, name, color, values }, j) => {
      if (family === "bar") {
        const seriesLabels = chartChild(element, "dLbls")
        const seriesOverrides = pointLabelOverrides(seriesLabels)
        const val = (groupLabels || seriesLabels) && chartChild(element, "val")
        const ref = val && chartChild(val, "numRef")
        const cache = val && (ref ? chartChild(ref, "numCache") : chartChild(val, "numLit"))
        const sourceFormat = cache && chartChild(cache, "formatCode")?.textContent?.trim()
        points[j].forEach((p, i) => {
          if (p === null) return
          const [a, b] = horizontal ? p.map(valueX) : p.map(valueY)
          const offset = center(i, reverse) - band * slotCounts / 2 + (usedSlots + (stacked ? 0 : j)) * band
          const length = Math.abs(a - b)
          const x = horizontal ? Math.min(a, b) : left + offset
          const y = horizontal ? top + offset : Math.min(a, b)
          const w = horizontal ? length : band
          const h = horizontal ? band : length
          const value = values[i]
          const title = tooltip(`${labels[i]} · ${name}: ${value ?? 0}`)
          painted.push(`<rect x="${coord(x)}" y="${coord(y)}" width="${coord(w)}" height="${coord(h)}" fill="${color}">${title}</rect>`)
          if (value == null || (!groupLabels && !seriesLabels)) return
          const settings = [seriesOverrides.get(i), seriesLabels, groupOverrides.get(i), groupLabels]
          const property = (name: string) => settings.find(label => label && chartChild(label, name))
          const show = property("showVal"), hidden = property("delete")
          if (hidden && chartFlag(hidden, "delete", false)) return
          const content = property("tx")
          const tx = content && chartChild(content, "tx")
          if (!tx && (!show || !chartFlag(show, "showVal", false))) return
          const custom = property("numFmt")
          const format = custom && chartChild(custom, "numFmt")
          const linked = format?.getAttribute("sourceLinked")?.trim()
          const code = ((linked === "0" || linked === "false" ? "" : sourceFormat) || format?.getAttribute("formatCode"))?.trim() || "General"
          let formatter = labelFormats.get(code)
          if (!formatter) {
            formatter = barLabelFormat(code)
            labelFormats.set(code, formatter)
          }
          const placement = property("dLblPos")
          const position = placement ? setting(placement, "dLblPos") ?? "outEnd" : "outEnd"
          const barCenter = horizontal ? y + h / 2 : x + w / 2
          const text = tx ? Array.from(tx.getElementsByTagName("*")).filter(el => isChartText(el, tx.namespaceURI))
            .map(el => el.textContent).join("").trim() : formatter(value)
          if (text) valueLabels.push(barValueLabel(text, position, [a, b], barCenter, band, color, plot, horizontal, stacked))
        })
        return
      }
      const indexes = points[j].map((point, i) => point === null ? null : i)
      const runs = blanks === "span" ? [indexes.filter(i => i !== null)] : contiguous(indexes)
      for (const run of runs) {
        const upper = run.map(i => pointAt(i, points[j][i]?.[1] ?? 0))
        if (!upper.length) continue
        if (family === "area" && upper.length > 1) {
          const lower = [...run].reverse().map(i => pointAt(i, points[j][i]?.[0] ?? 0))
          painted.push(`<g fill-opacity="${stacked ? 0.73 : 0.36}">${trace(upper.concat(lower), "none", color, true)}</g>`)
          if (layer.depth) {
            const back = upper.map(([x, y]): Point => [x + layer.depth, y - layer.depth]).reverse()
            painted.push(`<g fill-opacity="0.22">${trace(upper.concat(back), "none", color, true)}</g>`)
          }
        }
        painted.push(trace(upper, color))
        if (family === "line" || run.length === 1) run.forEach((i, k) => {
          painted.push(dot(upper[k], color, `${labels[i]} · ${name}: ${series[j].values[i] ?? 0}`))
        })
      }
    })
    usedSlots += layer.barSlots
  }
  if (!painted.length) return undefined
  const bounded = [...scales.values()].some(scale => scale.bounded)
  const padX = bounded && horizontal ? 0 : 3
  const padY = bounded && !horizontal ? 0 : 3
  const clip = `<clipPath id="plot"><rect x="${left - padX}" y="${top - depth - padY}" width="${right - left + depth + 2 * padX}" height="${bottom - top + depth + 2 * padY}"/></clipPath>`
  const text = valueLabels.join("")
  const overlay = text ? `<g pointer-events="none">${text}</g>` : ""
  return marks.join("") + clip + `<g clip-path="url(#plot)">${painted.join("")}</g>` + overlay
}

function drawScatter(group: Element, plotArea: Element, box: Box, series: Series[], xs: (number | null)[][], blanks: string): string | undefined {
  const style = setting(group, "scatterStyle") ?? "marker"
  const valueAxes = chartGroupAxes(group, chartChildren(plotArea, "valAx"))
  const unpositioned = valueAxes.filter(axis => setting(axis, "axPos") === undefined)
  const xAxis = valueAxes.find(axis => ["b", "t"].includes(setting(axis, "axPos") ?? "")) ?? unpositioned.shift()
  const yAxis = valueAxes.find(axis => ["l", "r"].includes(setting(axis, "axPos") ?? "")) ?? unpositioned.shift()
  const xSettings = axisSettings(xAxis), ySettings = axisSettings(yAxis)
  const rows = series.map(({ values }, j) => xs[j].map((x, i): Point | null => {
    const y = values[i] ?? (blanks === "zero" ? 0 : null)
    return x === null || y === null || xSettings.logBase && x <= 0 || ySettings.logBase && y <= 0 ? null : [x, y]
  }))
  const domain = rows.flat().filter(point => point !== null)
  if (!domain.length) return undefined
  const xScale = axisScale(domain.map(([x]) => x), false, xSettings)
  const yScale = axisScale(domain.map(([, y]) => y), true, ySettings)
  const { left, top, right, bottom } = box
  const marks: string[] = []
  if (!yAxis || !chartFlag(yAxis, "delete", false)) {
    marks.push(axes(box, yScale, false, percentDigits(yAxis) ?? false, 0))
  }
  const plotX = (fraction: number) => left + (right - left) * fraction
  const plotY = (fraction: number) => bottom - (bottom - top) * fraction
  if (!xAxis || !chartFlag(xAxis, "delete", false)) {
    const xPercent = percentDigits(xAxis)
    for (const { fraction, value } of xScale.ticks) {
      const x = plotX(fraction)
      marks.push(line([x, top], [x, bottom]), label(tickLabel(value, xPercent), [x, bottom + 17], 60))
    }
  }
  const painted: string[] = []
  series.forEach(({ element, name, color }, j) => {
    const shape = chartChild(element, "spPr")
    const outline = shape && child(shape, "ln")
    const customMarker = chartChild(element, "marker")
    const symbol = customMarker && setting(customMarker, "symbol")
    const marked = symbol ? symbol !== "none" : style === "marker" || style.endsWith("Marker")
    const connected = style.startsWith("line") || style.startsWith("smooth")
    const runs = blanks === "span" ? [rows[j].filter(point => point !== null)] : contiguous(rows[j])
    for (const run of runs) {
      const points = run.map(([x, y]): Point => [plotX(xScale.position(x)), plotY(yScale.position(y))])
      if (points.length > 1 && connected && !(outline && child(outline, "noFill"))) painted.push(trace(points, color))
      if (marked || points.length === 1) run.forEach(([x, y], i) => painted.push(dot(points[i], color, `${name}: (${x}, ${y})`)))
    }
  })
  if (xScale.bounded || yScale.bounded) {
    const padX = xScale.bounded ? 0 : 3
    const padY = yScale.bounded ? 0 : 3
    const clip = `<clipPath id="plot"><rect x="${left - padX}" y="${top - padY}" width="${right - left + 2 * padX}" height="${bottom - top + 2 * padY}"/></clipPath>`
    return marks.join("") + clip + `<g clip-path="url(#plot)">${painted.join("")}</g>`
  }
  return marks.concat(painted).join("")
}

function polar([x, y]: Point, r: number, angle: number): Point {
  return [x + r * Math.cos(angle), y + r * Math.sin(angle)]
}

function drawRadar(group: Element, box: Box, series: Series[], categories: string[], blanks: string): string | undefined {
  const count = categories.length
  if (!count) return undefined
  const { left, top, right, bottom } = box
  const center: Point = [(left + right) / 2, (top + bottom) / 2]
  const radius = Math.min((right - left) / 2 - 44, (bottom - top) / 2 - 14)
  const scale = axisScale(series.flatMap(({ values }) => values.filter(v => v !== null)))
  const angle = (i: number) => i * TAU / count - Math.PI / 2
  const vertex = (i: number, fraction: number) => polar(center, radius * fraction, angle(i))
  const marks: string[] = []
  for (const { fraction, value } of scale.ticks) {
    if (fraction > 0) marks.push(trace(categories.map((_, i) => vertex(i, fraction)), value === 0 ? AXIS : GRID, "none", true))
    marks.push(label(tickLabel(value), [center[0] + 5, center[1] - radius * fraction + 4], 55, "start"))
  }
  const origin = scale.position(0)
  if (origin > 0 && origin < 1 && !scale.ticks.some(tick => tick.value === 0)) {
    marks.push(trace(categories.map((_, i) => vertex(i, origin)), AXIS, "none", true))
  }
  const categoryStep = Math.max(1, Math.ceil(count / 14))
  categories.forEach((c, i) => {
    marks.push(line(center, vertex(i, 1)))
    if (i % categoryStep !== 0) return
    const slope = Math.cos(angle(i))
    const p = polar(center, radius + 10, angle(i))
    marks.push(label(c, [p[0], p[1] + 3], 81, slope > 0.2 ? "start" : slope < -0.2 ? "end" : "middle"))
  })
  const style = setting(group, "radarStyle")
  for (const { values, color, name } of series) {
    const points = categories.map((_, i) => {
      const v = values[i] ?? (blanks === "zero" ? 0 : null)
      return v === null ? null : vertex(i, scale.position(v))
    })
    const gap = blanks === "span" ? -1 : points.indexOf(null)
    const runs = gap < 0 ? [points.filter(p => p !== null)] : contiguous(points.slice(gap).concat(points.slice(0, gap)))
    for (const run of runs) {
      if (run.length < 2) continue
      if (gap < 0 && style === "filled") marks.push(`<g fill-opacity="0.3">${trace(run, color, color, true)}</g>`)
      else marks.push(trace(run, color, "none", gap < 0))
    }
    points.forEach((p, i) => {
      if (p !== null && (style === "marker" || gap >= 0 || count < 3)) marks.push(dot(p, color, `${categories[i]} · ${name}: ${values[i] ?? 0}`))
    })
  }
  return marks.join("")
}

function sector(center: Point, outer: number, inner: number, start: number, end: number): string {
  const arc = (r: number, from: number, to: number) => {
    const length = Math.abs(to - from)
    const sweep = from < to ? 1 : 0
    const dest = (angle: number) => pair(polar(center, r, angle))
    if (length >= TAU - 1e-10) return `A ${r} ${r} 0 1 ${sweep} ${dest((from + to) / 2)} A ${r} ${r} 0 1 ${sweep} ${dest(from)}`
    return `A ${r} ${r} 0 ${length > Math.PI ? 1 : 0} ${sweep} ${dest(to)}`
  }
  const edge = `M ${pair(polar(center, outer, start))} ${arc(outer, start, end)}`
  return inner > 0
    ? `${edge} L ${pair(polar(center, inner, end))} ${arc(inner, end, start)} Z`
    : `${edge} L ${pair(center)} Z`
}

function pieSlices(series: Series[], categories: string[], varying: boolean): Slice[][] {
  return series.map(({ element, name, values, color }) => {
    const pointColors = new Map<number, string>()
    for (const point of chartChildren(element, "dPt")) {
      const index = number(setting(point, "idx"))
      const fill = colorOf(point)
      if (index !== null && fill) pointColors.set(index, fill)
    }
    return values.flatMap((value, index): Slice[] => {
      if (value === null) return []
      const label = categories[index]
      const fill = pointColors.get(index) ?? (varying ? colorAt(index) : color)
      return [{ label, title: `${label} · ${name}: ${value}`, value, color: fill, index }]
    })
  })
}

function drawPie(group: Element, box: Box, rings: Slice[][], doughnut: boolean, threeD: boolean): string | undefined {
  const { left, top, right, bottom } = box
  const center: Point = [(left + right) / 2, (top + bottom) / 2]
  const hole = doughnut ? Math.min(90, Math.max(10, number(setting(group, "holeSize")) ?? 50)) / 100 : 0
  const firstAngle = ((number(setting(group, "firstSliceAng")) ?? 0) % 360) * Math.PI / 180 - Math.PI / 2
  const radius = Math.min(right - left, bottom - top) * 0.46
  const width = (radius - radius * hole) / rings.length
  const marks: string[] = []
  rings.forEach((slices, j) => {
    const weights = slices.map(s => Math.abs(s.value))
    const max = Math.max(0, ...weights)
    if (!max) return
    const total = weights.reduce((sum, v) => sum + v / max, 0)
    const outer = radius - width * (rings.length - j - 1)
    const inner = radius * hole + width * j
    let start = firstAngle
    slices.forEach(({ title, color }, i) => {
      if (weights[i] === 0) return
      const extent = (weights[i] / max / total) * TAU
      const end = start + extent
      const d = sector(center, coord(outer), coord(inner), start, end)
      marks.push(`<path d="${d}" fill="${color}" stroke="#fff" stroke-width="1.1">${tooltip(title)}</path>`)
      start = end
    })
  })
  if (!marks.length) return undefined
  const markup = marks.join("")
  return threeD ? `<g transform="translate(0 ${coord(center[1] * 0.18)}) scale(1 0.82)">${markup}</g>` : markup
}

/** 캐시 값으로 그리는 차트 그림. 지원하지 않는 종류와 자료 없는 차트는 호출부에서 처리한다. */
// 조판 그림에서 범례와 다른 막대색을 쓰는 경우가 있다. 항목마다 같은 계열 순서가 확인될 때만 막대색을 따른다.
function useBarColors(drawing: Element, series: Series[], count: number): void {
  const bars = Array.from(drawing.getElementsByTagName("rect")).filter(rect => !rect.hasAttribute("class")).slice(2)
  if (!count || bars.length !== count * series.length) return
  const colors = bars.slice(0, series.length).map(rect => rect.getAttribute("fill"))
  if (colors.some(color => !color || !/^#[a-f0-9]{6}$/i.test(color)) ||
    bars.some((rect, i) => rect.getAttribute("fill") !== colors[i % colors.length])) return
  series.forEach((item, i) => {
    const shape = chartChild(item.element, "spPr")
    const fill = shape && child(shape, "solidFill")
    if (fill && child(fill, "schemeClr")) item.color = colors[i]!
  })
}

export function chartDataSvg(xml: string, width: number, height: number, drawing?: Element): string | undefined {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return undefined
  const part = parseChartPart(xml)
  if (!part) return undefined
  const chart = chartDataFromPart(part, { maxCells: MAX_CELLS })
  if (!chart) return undefined
  const groups: PlotGroup[] = []
  let index = 0
  for (const element of chartChildren(part.plot).filter(el => /Chart$/.test(el.localName))) {
    const family = chartFamily(element.localName)
    if (!family) return undefined
    const elements = chartChildren(element, "ser")
    if (!elements.length) continue
    const series = elements.map((el): Series => {
      const { name, values } = chart.series[index]
      const color = colorOf(el, family === "scatter" || family === "line" || family === "radar") ?? colorAt(index)
      index++
      return { element: el, name, color, values: values.map(number) }
    })
    groups.push({ element, family, series })
  }
  if (index !== chart.series.length || !groups.length) return undefined
  if (groups.length > 1 && !groups.every(isCategoryGroup)) return undefined
  const { element, family } = groups[0]
  const series = groups.flatMap(g => g.series)
  if (family === "pie" && series.length !== 1) return undefined

  const scatter = family === "scatter"
  const pie = family === "pie" || family === "doughnut"
  const blanks = setting(part.chart, "dispBlanksAs") ?? "gap"
  const count = Math.max(chart.categories.length, ...series.map(s => s.values.length))
  if ((!scatter && count * series.length > MAX_CELLS) || !series.some(s => s.values.some(v => v !== null))) return undefined
  if (drawing && family === "bar" && groups.length === 1) useBarColors(drawing, series, count)
  const categories = Array.from({ length: count }, (_, i) => chart.categories[i] || String(i + 1))

  const unit = Math.min(width, height) / 240
  const w = width / unit, h = height / unit
  if (!Number.isFinite(w) || !Number.isFinite(h)) return undefined
  const varying = chartFlag(element, "varyColors", true)
  const rings = pie ? pieSlices(series, categories, varying) : []
  let entries = series.map(s => ({ label: s.name, color: s.color }))
  if (pie && (varying || rings.length === 1)) {
    const slices = new Map<number, Slice>()
    for (const ring of rings) for (const slice of ring) if (!slices.has(slice.index)) slices.set(slice.index, slice)
    entries = [...slices.values()].sort((a, b) => a.index - b.index)
  }
  const legend = legendRows(chartChild(part.chart, "legend") ? entries : [], w, h)
  const top = chart.title ? 35 : PAD
  const bottom = h - PAD - legend.height
  let markup: string | undefined
  if (pie) {
    markup = drawPie(element, { left: PAD, top, right: w - PAD, bottom }, rings, family === "doughnut", element.localName.endsWith("3DChart"))
  } else if (family === "radar") {
    markup = drawRadar(element, { left: PAD, top, right: w - PAD, bottom }, series, categories, blanks)
  } else {
    const box = { left: 58, top, right: w - 36, bottom: bottom - 23 }
    if (family === "scatter") {
      const xs = series.map(({ element, values }, j) => chartChild(element, "xVal")
        ? chart.series[j].x?.map(number) ?? [] : values.map((_, i) => i + 1))
      markup = drawScatter(element, part.plot, box, series, xs, blanks)
    } else if (groups.every(isCategoryGroup)) {
      markup = drawCategoryChart(groups, part.plot, box, categories, blanks)
    }
  }
  if (!markup) return undefined
  const title = chart.title ? tooltip(chart.title) + label(chart.title, [w / 2, 23], w - 2 * PAD, "middle", 15) : ""
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#fff"/><g fill="${INK}" font-family="Noto Sans CJK KR, Malgun Gothic, sans-serif">${title}${markup}${legend.rows}</g></svg>`
}
