import { parseLenientCfb } from "../hwp5/cfb-lenient.js"
import { charWidthEm1000 } from "../hwpx/text-metrics.js"
import { decodeCp949 } from "../shared/cp949.js"
import { escapeHtml } from "../utils.js"
import { DOMParser } from "../xml/dom.js"

const CFB_MAGIC = Buffer.from("d0cf11e0a1b11ae1", "hex")
const MAX_ARCHIVE_BYTES = 16 * 1024 * 1024
const MAX_LABEL_BYTES = 512

interface VtClass { id: number; offset: number; body: number }
interface Entry { label: string; kind: "line" | "bar"; color: string }
type Rect = [number, number, number, number]

function vtClass(data: Buffer, name: string, version: number): VtClass {
  const marker = `${name}\0`
  const at = data.indexOf(marker)
  const body = at + marker.length + 2
  if (at < 6 || data.readUInt16LE(at - 2) !== marker.length || data.readUInt16LE(body - 2) !== version) {
    throw new Error("Unknown VtChart class")
  }
  const id = data.readInt32LE(at - 6)
  if (id < 0) throw new Error("Unknown VtChart class ID")
  return { id, offset: at - 6, body }
}

function readRect(data: Buffer, at: number): Rect {
  return [0, 4, 8, 12].map(offset => data.readFloatLE(at + offset)) as Rect
}

function readText(data: Buffer): string {
  const separator = data.indexOf("\0\0")
  if (separator >= 0) {
    const unicode = data.subarray(separator + 2)
    if (unicode.length >= 4 && unicode.length % 2 === 0 && unicode.readUInt16LE(unicode.length - 2) === 0) {
      return new TextDecoder("utf-16le", { fatal: true }).decode(unicode.subarray(0, -2))
    }
    data = data.subarray(0, separator)
  }
  return decodeCp949(data, true)
}

function seriesKind(data: Buffer, end: number, index: number, object: VtClass): Entry["kind"] | undefined {
  if (end < 138 || data.readInt32LE(end - 4) !== object.id) return undefined
  // VtSeries v2 끝에는 인덱스, 그래프 종류별 그리기 방식 27개, 추가 값 목록이 있다.
  for (let extra = 0; extra <= 27; extra++) {
    const extraAt = end - 16 - extra * 2
    const selectors = extraAt - 54
    if (data.readUInt16LE(extraAt) !== extra || data.readUInt16LE(selectors - 2) !== 27 ||
      data.readUInt16LE(selectors - 4) !== index) continue
    const kind = data.readInt16LE(selectors + 9 * 2)
    if (kind === 1) return "bar"
    if (kind === 6) return "line"
  }
}

function mixedLegend(data: Buffer) {
  const find = (name: string, version = 1) => vtClass(data, name, version)
  if (find("VtChart", 6).offset !== 40) return undefined
  const object = find("VtObject"), string = find("VtString"), value = find("VtValue")
  const section = find("VtChartSection"), font = find("VtFont"), text = find("VtTextBlock", 2)
  const legend = find("VtChartLegend"), plot = find("VtChartPlot", 4), backdrop = find("VtBackdrop")
  const series = find("VtSeries", 2), label = find("VtSeriesLabel"), title = find("VtChartTitle")
  if (series.id === 0 || label.id === 0 || !(backdrop.offset < legend.offset && legend.offset < plot.offset && plot.offset < series.offset &&
    series.offset < label.offset && label.offset < title.offset)) return undefined

  // 범례의 글꼴 개체 뒤에는 VtChartSection 기반 레코드가 온다.
  const start = legend.body
  if (data.readInt32LE(start + 4) !== font.id || data.readInt32LE(start + 12) !== string.id) return undefined
  const fontAt = start + 19 + data.readUInt16LE(start + 16) + 8
  const sectionAt = fontAt + 28
  if (sectionAt + 30 >= plot.offset || data.readInt32LE(fontAt - 8) !== value.id ||
    data.readInt32LE(fontAt - 4) !== object.id || data.readInt32LE(fontAt + 14) !== object.id ||
    data.readInt32LE(sectionAt) !== section.id || data.readUInt16LE(sectionAt + 8) !== 1 ||
    data.readUInt16LE(sectionAt + 10) === 0 || data.readUInt16LE(sectionAt + 28) !== 8) return undefined
  const fontPoints = data.readFloatLE(fontAt)
  if (!(fontPoints >= 1 && fontPoints <= 72)) return undefined
  const extent = readRect(data, backdrop.offset - 20)
  const bounds = readRect(data, sectionAt + 12)
  if (!(bounds[0] >= extent[0] && bounds[0] < bounds[2] && bounds[2] <= extent[2] &&
    bounds[1] >= extent[1] && bounds[1] < bounds[3] && bounds[3] <= extent[3])) return undefined

  const idBytes = Buffer.alloc(4)
  idBytes.writeInt32LE(series.id)
  const second = []
  for (let ref = data.indexOf(idBytes, label.body); ref >= 0 && ref + 66 < title.offset; ref = data.indexOf(idBytes, ref + 1)) {
    if ([4, 26, 48].every(offset => data.readUInt16LE(ref + offset) === 1) &&
      seriesKind(data, ref - 4, 0, object)) second.push(ref)
  }
  if (second.length !== 1) return undefined
  const records = [[series.body, second[0] - 4], [second[0] + 4, title.offset - 4]]
  const entries: Entry[] = []
  idBytes.writeInt32LE(label.id)
  for (const [index, [body, end]] of records.entries()) {
    const kind = seriesKind(data, end, index, object)
    if (!kind || ![0, 22, 44].every(offset => data.readUInt16LE(body + offset) === 1)) return undefined
    const colorAt = body + (kind === "line" ? 10 : 50)
    const color = `#${data.subarray(colorAt, colorAt + 3).toString("hex")}`
    const names: string[] = []
    for (let ref = data.indexOf(idBytes, body + 62); ref >= 0 && ref + 82 < end; ref = data.indexOf(idBytes, ref + 1)) {
      const textAt = ref + 8
      // 이름 개체 바로 뒤의 VtSeriesLabel은 같은 문자열을 VtTextBlock에서 참조한다.
      if (data.readInt32LE(ref + 4) !== text.id || data.readUInt16LE(textAt) !== 1 ||
        data.readInt32LE(textAt + 12) !== -1 || data.readInt32LE(textAt + 20) !== font.id ||
        data.readInt32LE(textAt + 42) !== object.id) continue
      const name = data.readInt32LE(textAt + 70)
      if (name < 0 || data.readInt32LE(ref - 12) !== value.id || data.readInt32LE(ref - 8) !== object.id) continue
      const begin = Math.max(body + 62, ref - MAX_LABEL_BYTES - 23)
      for (let at = begin; at < ref - 23; at++) {
        if (data.readInt32LE(at) !== name || data.readInt32LE(at + 4) !== string.id) continue
        const length = data.readUInt16LE(at + 8)
        if (length < 1 || at + 11 + length !== ref - 12) continue
        const decoded = readText(data.subarray(at + 10, at + 10 + length)).trim()
        if (decoded && !/[\x00-\x1f\x7f-\x9f\ufffe\uffff]/.test(decoded)) names.push(decoded)
      }
    }
    if (names.length !== 1) return undefined
    entries.push({ label: names[0], kind, color })
  }
  if (entries[0].kind === entries[1].kind) return undefined
  return { entries, extent, bounds, fontPoints }
}

/** Rhwp 구형 혼합 차트의 플롯 위에 저장된 범례를 복원한다. */
export function withLegacyChartLegend(markup: string, data: Buffer, bbox: { x: number; y: number; width: number; height: number }): string {
  if (!markup.includes('data-ole-chart-presentation="legacy-mixed"') || data.length > MAX_ARCHIVE_BYTES ||
    markup.includes('class="kordoc-legacy-chart-legend"')) return markup
  try {
    const storage = parseLenientCfb(data.subarray(data.subarray(0, 8).equals(CFB_MAGIC) ? 0 : 4))
    if (!storage.findStream("/HWPChart.Info")) return markup
    const contents = storage.findStream("/Contents")
    const legend = contents && mixedLegend(contents)
    if (!legend) return markup

    const svg = new DOMParser({ onError: () => { throw new Error("Invalid chart SVG") } }).parseFromString(markup).documentElement
    if (svg?.tagName !== "svg" || svg.getAttribute("data-ole-chart-presentation") !== "legacy-mixed") return markup
    const [x, y, width, height] = svg.getAttribute("viewBox")?.trim().split(/\s+/).map(Number) ?? []
    if (x !== 0 || y !== 0 || ![width, height, bbox.width, bbox.height].every(Number.isFinite) ||
      !(width > 0 && height > 0) || Math.abs(width - bbox.width) > 0.01 ||
      Math.abs(height - bbox.height) > 0.01) return markup
    const [plot] = Array.from(svg.getElementsByTagName("svg"))
    const plotTop = Number(plot?.getAttribute("y"))
    if (!(plotTop > 0)) return markup

    const { extent: [left, bottom, right, top], bounds, entries, fontPoints } = legend
    const sx = width / (right - left), sy = height / (top - bottom)
    const xStart = (bounds[0] - left) * sx
    const boxWidth = (bounds[2] - bounds[0]) * sx
    const boxTop = (top - bounds[3]) * sy
    const boxHeight = (bounds[3] - bounds[1]) * sy
    if (boxTop + boxHeight > plotTop) return markup
    if (Array.from(svg.getElementsByTagName("text")).some(text => {
      const baseline = Number(text.getAttribute("y"))
      return baseline >= boxTop && baseline <= boxTop + boxHeight && entries.some(entry => entry.label === text.textContent)
    })) return markup
    const fontSize = Math.min(fontPoints * 4 / 3, boxHeight * 0.72)
    if (!(fontSize >= 4)) return markup
    const cell = boxWidth / entries.length
    const midY = boxTop + boxHeight / 2
    const lineWidth = fontSize * 0.23
    const result: string[] = []
    for (const [index, { label, color, kind }] of entries.entries()) {
      const marks = kind === "line" ? plot.getElementsByTagName("path") : plot.getElementsByTagName("rect")
      if (!Array.from(marks).some(mark => mark.getAttribute(kind === "line" ? "stroke" : "fill") === color)) return markup
      const textWidth = Array.from(label).reduce((sum, char) => sum + charWidthEm1000(char.codePointAt(0)!), 0) * fontSize / 1000
      const itemWidth = textWidth + fontSize * 1.75
      if (!(itemWidth < cell)) return markup
      const start = xStart + (index + 0.5) * cell - itemWidth / 2
      result.push(kind === "line"
        ? `<path d="M ${start} ${midY} h ${fontSize}" stroke="${color}" stroke-width="${lineWidth}"/>`
        : `<rect x="${start}" y="${midY - fontSize / 2}" width="${fontSize}" height="${fontSize}" fill="${color}"/>`)
      result.push(`<text x="${start + fontSize * 1.75}" y="${midY + fontSize * 0.34}">${escapeHtml(label)}</text>`)
    }
    const end = markup.lastIndexOf("</svg>")
    return markup.slice(0, end) + `<g class="kordoc-legacy-chart-legend" font-family="Noto Sans CJK KR, sans-serif" font-size="${fontSize}" fill="black">${result.join("")}</g>` + markup.slice(end)
  } catch {
    return markup
  }
}
