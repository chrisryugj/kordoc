import JSZip from "jszip"
import { z } from "zod"
import type { ChartLayoutBatch } from "./chart-batch.js"
import { ChartLayoutStopped, openChartLayout, type ChartLayoutDoc, type ChartLayoutEngine } from "./chart-layout.js"
import { loadSharp, type SharpFactory } from "../image/webp.js"
import { hasRequestedPagesAfter, parsePageRange } from "../page-range.js"
import { isOldHwpFile } from "../detect.js"
import type { DocumentMetadata, ExtractedImage, InternalParseResult, IRBlock, MemoNote, NativeChartImage, ParseOptions, ParseWarning } from "../types.js"
import { DOMParser } from "../xml/dom.js"
import { prepareChartRenderXml } from "../shared/chart-render-xml.js"
import { oleChartXml } from "../hwp5/ole-chart.js"
import { withLegacyChartLegend } from "./legacy-chart-legend.js"
import { chartDataSvg } from "./chart-data-svg.js"

const MAX_PAGES = 1_000
const MAX_CHARTS = 200
const MAX_TOTAL_BYTES = 128 * 1024 * 1024
const MAX_SVG_BYTES = 2 * 1024 * 1024
const MAX_SIDE = 2_048
const SVG_NS = "http://www.w3.org/2000/svg"

const chartOperation = z.object({
  type: z.literal("rawSvg"),
  svg: z.string(),
  bbox: z.object({ x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive() }),
})
type ChartOperation = z.infer<typeof chartOperation>
const pageInfo = z.object({ sectionIndex: z.number().int().nonnegative() })
const controlLayout = z.object({ controls: z.array(z.unknown()) })
const oleBounds = z.object({
  type: z.literal("ole"),
  x: z.number(),
  y: z.number(),
  w: z.number().positive(),
  h: z.number().positive(),
})
const oleControl = oleBounds.extend({
  secIdx: z.number().int().nonnegative(),
  paraIdx: z.number().int().nonnegative(),
  controlIdx: z.number().int().nonnegative(),
  plane: z.number().int(),
  zOrder: z.number().int(),
  stableIndex: z.tuple([]),
  wrap: z.string().optional(),
  headerFooter: z.object({
    kind: z.enum(["header", "footer"]),
    outerParaIdx: z.number().int().nonnegative(),
    outerControlIdx: z.number().int().nonnegative(),
  }).strict().optional(),
}).strict()
const cellOleControl = oleControl.omit({ headerFooter: true }).extend({
  cellIdx: z.number().int().nonnegative(),
  cellParaIdx: z.number().int().nonnegative(),
  outerTableControlIdx: z.number().int().nonnegative(),
  parentParaIdx: z.number().int().nonnegative(),
  cellPath: z.tuple([z.object({
    controlIndex: z.number().int().nonnegative(),
    cellIndex: z.number().int().nonnegative(),
    cellParaIndex: z.number().int().nonnegative(),
  }).strict()]),
}).strict()
type OleControl = z.infer<typeof oleControl> | z.infer<typeof cellOleControl>
type ChartSource = Pick<InternalParseResult, "completeChartOleRefs" | "chartAnchorPages" | "chartTableAnchorPages" | "nativeChartImages" | "chartRenderProxyPrefix" | "readChartOle">

interface ChartAsset {
  pageNumber?: number
  image: ExtractedImage
}

interface ChartImages {
  assets: ChartAsset[]
}

type PageChart = ChartAsset | { proxyKey: string }

function boxKey({ x, y, width, height }: ChartOperation["bbox"]): string {
  return [x, y, width, height].map(value => Math.round(value * 10)).join(":")
}

function pageOleControls(json: string | null, includeCells: boolean) {
  const anchors = new Map<string, OleControl>()
  const seen = new Set<string>()
  try {
    if (json === null) return { anchors, complete: false }
    const { controls } = controlLayout.parse(JSON.parse(json))
    for (const value of controls) {
      const bounds = oleBounds.safeParse(value)
      if (!bounds.success) continue
      const { x, y, w, h } = bounds.data
      const key = boxKey({ x, y, width: w, height: h })
      if (seen.has(key)) {
        anchors.delete(key)
        continue
      }
      seen.add(key)
      const control = oleControl.safeParse(value)
      if (control.success) anchors.set(key, control.data)
      else if (includeCells) {
        const cell = cellOleControl.safeParse(value)
        if (!cell.success) continue
        const { data } = cell
        const [path] = data.cellPath
        if (data.parentParaIdx === data.paraIdx && data.outerTableControlIdx === path.controlIndex
          && data.cellIdx === path.cellIndex && data.cellParaIdx === path.cellParaIndex) anchors.set(key, data)
      }
    }
    return { anchors, complete: controls.length === anchors.size }
  } catch {
    anchors.clear()
    return { anchors, complete: false }
  }
}

async function checkOlePages(doc: ChartLayoutDoc, total: number, source: ChartSource, pages: Array<Map<string, OleControl> | Error>): Promise<boolean> {
  const refs = source.completeChartOleRefs
  if (!refs) return false
  let expected = 0
  for (const section of refs.values()) expected += section.size
  if (!expected || expected > MAX_CHARTS) return false
  const seen = new Set<string>()
  for (let index = 0; index < total; index++) {
    const { anchors, complete } = pageOleControls(await doc.oleControls(index), true)
    pages.push(anchors)
    if (!complete) return false
    for (const control of anchors.values()) {
      const { secIdx, paraIdx, controlIdx } = control
      const cell = "outerTableControlIdx" in control
      if (!cell && control.headerFooter) return false
      const saved = cell ? source.chartTableAnchorPages?.get(secIdx)?.get(paraIdx)?.get(control.outerTableControlIdx)
        : source.chartAnchorPages?.get(secIdx)?.get(paraIdx)
      if (saved !== index + 1) return false
      const address = cell ? `${paraIdx}:${control.outerTableControlIdx}:${control.cellIdx},${control.cellParaIdx}` : `${paraIdx}:${controlIdx}:`
      const key = `${secIdx}:${address}`
      if (!refs.get(secIdx)?.has(address) || seen.has(key)) return false
      seen.add(key)
    }
  }
  return seen.size === expected
}

function proxyKey(width: number, height: number, id?: number): string {
  return `${id ?? 0}:${Math.round(width)}x${Math.round(height)}`
}

function chartOrder(native: Map<string, ChartAsset[]>, rendered: PageChart[]): ChartAsset[] | undefined {
  const bySize = new Map<string, ChartAsset[]>()
  for (const [size, assets] of native) {
    const data = assets[0]?.image.data
    if (assets.some(asset => asset.image.data !== data)) return undefined
    bySize.set(size, [...assets])
  }
  const order: ChartAsset[] = []
  let hasLegacy = false
  for (const item of rendered) {
    if ("image" in item) {
      hasLegacy = true
      order.push(item)
    } else {
      const asset = bySize.get(item.proxyKey)?.shift()
      if (!asset) return undefined
      order.push(asset)
    }
  }
  if (!hasLegacy || [...bySize.values()].some(assets => assets.length)) return undefined
  return order
}

function applyChartOrder(assets: ChartAsset[], orders: Map<number, ChartAsset[]>): void {
  if (!orders.size) return
  const counts = new Map<number, number>()
  for (const { pageNumber } of assets) {
    if (pageNumber !== undefined && orders.has(pageNumber)) counts.set(pageNumber, (counts.get(pageNumber) ?? 0) + 1)
  }
  const names = assets.map(asset => asset.image.filename)
  const ordinals = new Map<number, number>()
  for (const [index, { pageNumber }] of assets.entries()) {
    if (pageNumber === undefined) continue
    const order = orders.get(pageNumber)
    if (!order || order.length !== counts.get(pageNumber)) continue
    const ordinal = (ordinals.get(pageNumber) ?? 0) + 1
    ordinals.set(pageNumber, ordinal)
    const asset = order[ordinal - 1]
    asset.image.filename = names[index]
    assets[index] = asset
  }
}

export function placeChartImages(
  source: IRBlock[],
  memos: MemoNote[] | undefined,
  charts: ChartImages,
): { blocks: IRBlock[]; memos: MemoNote[] | undefined } {
  const insertions = new Map<number, IRBlock[]>()
  const ends = new Map<number, number>()
  const firstNumberedIndex = source.findIndex(block => block.pageNumber !== undefined)
  const firstPage = source[firstNumberedIndex]?.pageNumber
  let page = firstPage
  for (const [index, block] of source.entries()) {
    page = block.pageNumber ?? page
    if (page !== undefined) ends.set(page, index + 1)
  }
  for (const { pageNumber, image } of charts.assets) {
    const block: IRBlock = { type: "image", text: image.filename }
    let slot = source.length
    if (pageNumber !== undefined) {
      block.pageNumber = pageNumber
      const end = ends.get(pageNumber)
      if (end !== undefined) slot = end
      else {
        const next = source.findIndex(b => (b.pageNumber ?? firstPage ?? pageNumber) > pageNumber)
        if (next !== -1) slot = next
      }
    }
    const at = insertions.get(slot)
    if (at) at.push(block)
    else insertions.set(slot, [block])
  }

  const anchorLeadingBlocks = insertions.has(0) && firstNumberedIndex > 0
  const blocks: IRBlock[] = []
  for (const [index, block] of source.entries()) {
    const at = insertions.get(index)
    if (at) blocks.push(...at)
    blocks.push(anchorLeadingBlocks && index < firstNumberedIndex
      ? { ...block, pageNumber: firstPage }
      : block)
  }
  blocks.push(...(insertions.get(source.length) ?? []))
  return {
    blocks,
    memos: memos?.map(memo => {
      if (memo.blockIndex === undefined) return memo
      let blockIndex = memo.blockIndex
      for (const [slot, added] of insertions) if (slot <= memo.blockIndex) blockIndex += added.length
      return { ...memo, blockIndex }
    }),
  }
}

const DRAWING_TAGS = new Set("g svg rect circle ellipse path line polyline polygon text tspan defs linearGradient radialGradient stop clipPath title desc".split(" "))
const DRAWING_ATTRS = new Set((
  "class id xmlns x y dx dy x1 y1 x2 y2 cx cy r rx ry fx fy width height d points viewBox preserveAspectRatio overflow " +
  "fill fill-rule fill-opacity stroke stroke-width stroke-opacity stroke-dasharray stroke-dashoffset stroke-linecap " +
  "stroke-linejoin stroke-miterlimit opacity color transform font-family font-size font-style font-weight letter-spacing " +
  "text-anchor dominant-baseline alignment-baseline text-decoration clip-path clip-rule clipPathUnits vector-effect " +
  "gradientUnits gradientTransform spreadMethod stop-color stop-opacity offset data-ole-chart-presentation " +
  "data-rhwp-bin-data-id data-rhwp-ole-chart-renderer data-rhwp-ole-chart-schema data-rhwp-ole-chart-version"
).split(" "))

export function chartSvg(markup: string): Element | null {
  // Rhwp 의 rawSvg 는 차트 외 도형에도 사용된다. 실제 루트 요소에서 차트 표지를 확인한다.
  if (Buffer.byteLength(markup) > MAX_SVG_BYTES || /<!|<\?/.test(markup)) throw new Error("Unsupported chart markup")
  const parser = new DOMParser({
    reportReplacementCharacters: false,
    onError: () => { throw new Error("Invalid chart markup") },
  })
  const document = parser.parseFromString(markup)
  const root = document.documentElement
  if (!root) return null
  const classes = root.getAttribute("class")?.split(/\s+/) ?? []
  const markedGroup = root.tagName === "g" && (classes.includes("hwp-ooxml-chart") || classes.includes("hwp-ole-chart"))
  const markedLegacy = root.tagName === "svg" && root.hasAttribute("data-ole-chart-presentation")
  if (!markedGroup && !markedLegacy) return null
  for (const element of document.getElementsByTagName("*")) {
    if (!DRAWING_TAGS.has(element.tagName)) throw new Error("Unsupported chart element")
    for (const { name, value } of Array.from(element.attributes)) {
      // xml:space 는 rhwp 가 빈칸 든 차트 글에 단다(글자 사이 빈칸을 지키라는 뜻만 있다)
      const space = name === "xml:space" && (value === "preserve" || value === "default")
      if ((!DRAWING_ATTRS.has(name) && !space) || (name === "xmlns" && value !== SVG_NS)) throw new Error("Unsupported chart attribute")
      if (/\\|url\s*\(/i.test(value) && !/^url\(\s*#[\w:.-]+\s*\)$/i.test(value)) throw new Error("Unsupported chart reference")
    }
  }
  return root
}

function imageSize(width: number, height: number): [number, number] {
  const scale = Math.min(2, MAX_SIDE / Math.max(width, height))
  return [Math.ceil(width * scale), Math.ceil(height * scale)]
}

async function rasterizeSvg(sharp: SharpFactory, svg: string): Promise<Uint8Array> {
  if (Buffer.byteLength(svg) > MAX_SVG_BYTES) throw new Error("Chart SVG is too large")
  const png = await sharp(Buffer.from(svg), { limitInputPixels: MAX_SIDE ** 2, failOn: "error" }).png().toBuffer()
  return new Uint8Array(png.buffer, png.byteOffset, png.byteLength)
}

async function rasterize(sharp: SharpFactory, operation: ChartOperation, markup: string): Promise<Uint8Array> {
  const { x, y, width, height } = operation.bbox
  const [w, h] = imageSize(width, height)
  return rasterizeSvg(sharp, `<svg xmlns="${SVG_NS}" viewBox="${x} ${y} ${width} ${height}" width="${w}" height="${h}">${markup}</svg>`)
}

async function rasterizeOle(
  sharp: SharpFactory, op: ChartOperation, drawing: Element, position: OleControl | undefined, read: ChartSource["readChartOle"], warnings: ParseWarning[],
): Promise<Uint8Array> {
  const markup = op.svg
  if (read && position && !("headerFooter" in position && position.headerFooter)) {
    try {
      const data = "outerTableControlIdx" in position
        ? await read(position.secIdx, position.paraIdx, position.outerTableControlIdx, warnings, [position.cellIdx, position.cellParaIdx])
        : await read(position.secIdx, position.paraIdx, position.controlIdx, warnings)
      if (data && markup.includes("hwp-ooxml-chart")) {
        const xml = oleChartXml(data)
        const part = xml && xml.length <= MAX_SVG_BYTES && prepareChartRenderXml(xml.toString("utf8"))
        if (part && part.fallback) {
          const svg = chartDataSvg(part.xml, ...imageSize(op.bbox.width, op.bbox.height), drawing)
          if (svg) return await rasterizeSvg(sharp, svg)
        }
      } else if (data) {
        const labeled = withLegacyChartLegend(markup, data, op.bbox)
        if (labeled !== markup && chartSvg(labeled)) return await rasterize(sharp, op, labeled)
      }
    } catch { /* 원본을 읽지 못하면 검증한 조판 그림을 유지한다. */ }
  }
  return rasterize(sharp, op, markup)
}

const NATIVE_MANIFEST = '<opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="chart1" href="Chart/chart1.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="header" linear="no"/><opf:itemref idref="section0" linear="yes"/></opf:spine></opf:package>'
const NATIVE_HEADER = '<hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head"/>'
const SECTION_OPEN = '<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph">'

async function nativeChartImage(
  chart: NativeChartImage,
  engine: ChartLayoutEngine,
  sharp: SharpFactory,
): Promise<Uint8Array | undefined> {
  const drawData = async (drawing?: Element) => {
    const svg = chartDataSvg(chart.xml, ...imageSize(chart.width / 75, chart.height / 75), drawing)
    return svg ? rasterizeSvg(sharp, svg) : undefined
  }
  if (chart.fallback !== true) {
    const zip = new JSZip()
    zip.file("mimetype", "application/hwp+zip")
    zip.file("Contents/header.xml", NATIVE_HEADER)
    zip.file("Contents/content.hpf", NATIVE_MANIFEST)
    zip.file("Chart/chart1.xml", Buffer.from(chart.xml, "utf8"))  // 문자열이면 16KB 경계의 두 단위 글자가 깨진다
    const width = Math.min(Math.round(chart.width), 0x7fffffff)
    const height = Math.min(Math.round(chart.height), 0x7fffffff)
    const control = `<hp:chart id="1" chartIDRef="Chart/chart1.xml"><hp:sz width="${width}" height="${height}" widthRelTo="ABSOLUTE" heightRelTo="ABSOLUTE"/><hp:pos treatAsChar="0" flowWithText="0" allowOverlap="1" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/></hp:chart>`
    zip.file("Contents/section0.xml", `${SECTION_OPEN}<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${control}</hp:run></hp:p></hs:sec>`)
    const doc = await engine.open(await zip.generateAsync({ type: "uint8array" }))
    try {
      const operations = await doc.chartOperations(0)
      if (!operations) throw new Error("Chart layer is too large")
      for (const op of operations) {
        const parsed = chartOperation.parse(op)
        const drawing = chartSvg(parsed.svg)
        if (!drawing) continue
        if (chart.fallback === "labels") {
          // 계열 색상을 조판 그림에서 읽고, 레이블을 그릴 수 없는 큰 차트는 조판 그림을 유지한다.
          const data = await drawData(drawing).catch(() => undefined)
          if (data) return data
        }
        return await rasterize(sharp, parsed, parsed.svg)
      }
    } finally {
      await doc.free()
    }
  }
  return drawData()
}

export async function renderChartImages(
  buffer: ArrayBuffer | null,
  pagination: Required<Pick<DocumentMetadata, "pageMode" | "pageCount">>,
  options: Pick<ParseOptions, "pages" | "password" | "signal">,
  warnings: ParseWarning[],
  anchors: ChartSource,
  batch?: ChartLayoutBatch,
): Promise<ChartImages> {
  const { nativeChartImages: nativeCharts, chartRenderProxyPrefix: chartProxyPrefix, readChartOle } = anchors
  const result: ChartImages = { assets: [] }
  const { pages, password } = options
  const wanted = pages ? parsePageRange(pages, pagination.pageCount) : null
  if (wanted?.size === 0 || (!buffer && !nativeCharts?.length)) return result

  const warn = (message: string, page?: number) => warnings.push({ code: "SKIPPED_IMAGE", message, ...(page !== undefined ? { page } : {}) })
  let bytes = 0
  let attempted = 0
  const pageOrdinals = new Map<number, number>()
  const orders = new Map<number, ChartAsset[]>()
  const canDraw = (page?: number): boolean => {
    if (attempted < MAX_CHARTS && bytes < MAX_TOTAL_BYTES) {
      attempted++
      return true
    }
    warn("차트 그림 추출 상한(200개 또는 128MB)에 도달했습니다", page)
    return false
  }
  const save = (data: Uint8Array, displayPage: number, pageNumber?: number): ChartAsset | undefined => {
    bytes += data.byteLength
    if (bytes > MAX_TOTAL_BYTES) {
      warn("차트 그림 추출 상한(128MB)에 도달했습니다", pageNumber)
      return undefined
    }
    const ordinal = (pageOrdinals.get(displayPage) ?? 0) + 1
    pageOrdinals.set(displayPage, ordinal)
    const filename = `image_chart_${displayPage}_${ordinal}.png`
    const asset = { pageNumber, image: { filename, mimeType: "image/png", data } }
    result.assets.push(asset)
    return asset
  }

  // 조판은 worker 스레드에서 시간·메모리 상한을 걸고 돈다(chart-layout.ts). 상한을 넘으면 그때까지 그린 그림만 내고 본문은 그대로다
  const inputBytes = (buffer?.byteLength ?? 0) + (nativeCharts ?? []).reduce((n, chart) => n + chart.xml.length, 0)
  let engine: ChartLayoutEngine | null = null
  try {
    const sharp = await loadSharp()
    engine = sharp ? await openChartLayout(inputBytes, options.signal, batch) : null
    if (!engine || !sharp) {
      warn("차트 그림 추출에는 @rhwp/core 와 sharp 가 필요합니다 (npm install @rhwp/core sharp)")
      return result
    }
    const cache = new Map<string, Map<string, Uint8Array | undefined>>()
    const nativeByPage = new Map<number, Map<string, ChartAsset[]>>()
    const proxyLabel = chartProxyPrefix ? new RegExp(`>${chartProxyPrefix}([0-9]+)</text>`) : undefined
    const sequence = new Map<number, PageChart[]>()
    for (const chart of nativeCharts ?? []) {
      if (!canDraw(chart.pageNumber)) return result
      try {
        const bySize = cache.get(chart.xml) ?? new Map()
        cache.set(chart.xml, bySize)
        const size = `${chart.width}x${chart.height}`
        if (!bySize.has(size)) bySize.set(size, await nativeChartImage(chart, engine, sharp))
        const data = bySize.get(size)
        if (!data) warn("차트 형식을 지원하지 않거나 데이터가 처리 상한을 넘어 그림을 생략했습니다", chart.pageNumber)
        else {
          const asset = save(data, chart.pageNumber, chart.pageNumber)
          if (!asset) return result
          if (proxyLabel) {
            const bySize = nativeByPage.get(chart.pageNumber) ?? new Map<string, ChartAsset[]>()
            const key = proxyKey(chart.width, chart.height, chart.proxyId)
            const atSize = bySize.get(key) ?? []
            atSize.push(asset)
            bySize.set(key, atSize)
            nativeByPage.set(chart.pageNumber, bySize)
          }
        }
      } catch (err) {
        if (err instanceof ChartLayoutStopped) throw err
        warn("차트 그림을 그리지 못했습니다", chart.pageNumber)
      }
    }
    if (!buffer) return result
    const doc = await engine.open(new Uint8Array(buffer), password)
    try {
      const total = await doc.pageCount()
      const sectionMode = pagination.pageMode === "section"
      const countMismatch = !sectionMode && pagination.pageCount !== total
      const recoverAnchors = countMismatch && isOldHwpFile(buffer)
      const savedPages = !sectionMode && (!countMismatch || recoverAnchors) ? anchors?.chartAnchorPages : undefined
      const tablePages = recoverAnchors ? anchors?.chartTableAnchorPages : undefined
      const savedControlPage = (control: OleControl): number | undefined => {
        if ("outerTableControlIdx" in control) return tablePages?.get(control.secIdx)?.get(control.paraIdx)?.get(control.outerTableControlIdx)
        if (!control.headerFooter) return savedPages?.get(control.secIdx)?.get(control.paraIdx)
      }
      if (countMismatch && wanted && !savedPages?.size && !tablePages?.size) {
        warn("조판 엔진과 문서의 쪽 수가 달라 요청 범위의 차트 그림을 생략했습니다")
        return result
      }
      const checked: Array<Map<string, OleControl> | Error> = []
      let skipEmpty = false
      if (anchors.completeChartOleRefs && !countMismatch && !sectionMode && !nativeCharts && !chartProxyPrefix && !wanted && total <= MAX_PAGES) {
        try {
          skipEmpty = await checkOlePages(doc, total, anchors, checked)
        } catch (err) {
          if (err instanceof ChartLayoutStopped) throw err
          checked.push(err instanceof Error ? err : new Error("Invalid control layout"))
        }
      }
      let omittedUnanchored = false
      let unanchoredAtEnd = false
      const seenRunningCharts = new Set<string>()
      pageLoop: for (let index = 0; index < Math.min(total, MAX_PAGES); index++) {
        const physicalPage = index + 1
        let pageNumber = physicalPage
        try {
          if (sectionMode) {
            const info = pageInfo.parse(JSON.parse(await doc.pageInfo(index)))
            pageNumber = info.sectionIndex + 1
            if (pageNumber > pagination.pageCount) throw new Error("Unmapped chart section")
          }
          const native = !countMismatch && nativeByPage.get(pageNumber)
          const layout = checked[index]
          if (layout instanceof Error) throw layout
          const controls = layout ?? (savedPages || tablePages || sectionMode || readChartOle
            ? pageOleControls(await doc.oleControls(index), !!tablePages || !!readChartOle).anchors : undefined)
          if (skipEmpty && controls?.size === 0) continue
          if (!countMismatch && wanted && !wanted.has(pageNumber) && ![...(controls?.values() ?? [])].some(control => {
            const page = savedControlPage(control)
            return page !== undefined && wanted?.has(page)
          })) continue
          const operations = await doc.chartOperations(index)
          if (!operations) {
            warn("쪽 조판 자료가 너무 커 차트 그림을 생략했습니다", pageNumber)
            continue
          }
          const order = native ? sequence.get(pageNumber) ?? [] : undefined
          if (order) sequence.set(pageNumber, order)
          if (controls?.size) {
            const seen = new Set<string>()
            for (const shape of operations) {
              const parsed = chartOperation.safeParse(shape)
              if (!parsed.success) continue
              const key = boxKey(parsed.data.bbox)
              if (seen.has(key)) controls.delete(key)
              seen.add(key)
            }
          }
          for (const shape of operations) {
            let savedPage = pageNumber
            try {
              const op = chartOperation.parse(shape)
              const proxy = proxyLabel?.exec(op.svg)
              if (proxy) {
                order?.push({ proxyKey: proxyKey(op.bbox.width * 75, op.bbox.height * 75, Number(proxy[1])) })
                continue
              }
              const position = controls?.get(boxKey(op.bbox))
              const anchoredPage = position && savedControlPage(position)
              const atDocumentEnd = countMismatch && anchoredPage === undefined
              if (atDocumentEnd && wanted) {
                omittedUnanchored = true
                continue
              }
              savedPage = anchoredPage ?? pageNumber
              if (wanted && !wanted.has(savedPage)) continue
              const story = position && "headerFooter" in position ? position.headerFooter : undefined
              const repeating = sectionMode && position && story
                ? [position.secIdx, story.kind, story.outerParaIdx, story.outerControlIdx, position.paraIdx, position.controlIdx].join(":")
                : undefined
              if (repeating && seenRunningCharts.has(repeating)) continue
              if (!canDraw(savedPage)) break pageLoop
              const drawing = chartSvg(op.svg)
              if (!drawing) {
                warn("지원하지 않는 차트 형식의 그림을 생략했습니다", savedPage)
                continue
              }
              const data = await rasterizeOle(sharp, op, drawing, position, readChartOle, warnings)
              const asset = save(data, atDocumentEnd ? physicalPage : savedPage, atDocumentEnd ? undefined : savedPage)
              if (!asset) break pageLoop
              if (atDocumentEnd) unanchoredAtEnd = true
              if (repeating) seenRunningCharts.add(repeating)
              if (savedPage === pageNumber) order?.push(asset)
            } catch {
              if (!wanted || wanted.has(savedPage)) warn("차트 그림을 그리지 못했습니다", savedPage)
            }
          }
        } catch (err) {
          if (err instanceof ChartLayoutStopped) throw err
          warn("쪽 조판 자료를 읽지 못해 차트 그림을 생략했습니다", pageNumber)
        }
      }
      for (const [page, order] of sequence) {
        const native = nativeByPage.get(page)
        const matched = native && chartOrder(native, order)
        if (matched) orders.set(page, matched)
      }
      if (total > MAX_PAGES && (sectionMode || recoverAnchors || !pages || hasRequestedPagesAfter(pages, MAX_PAGES, total))) {
        warn("문서의 처음 1,000쪽까지만 차트 그림을 확인했습니다")
      }
      if (omittedUnanchored) warn("조판 엔진과 문서의 쪽 수가 달라 위치를 확인할 수 없는 차트 그림을 생략했습니다")
      if (unanchoredAtEnd) warn("조판 엔진과 문서의 쪽 수가 달라 차트 그림을 문서 끝에 모았습니다")
    } finally {
      await doc.free()
    }
  } catch (err) {
    if (err instanceof ChartLayoutStopped) warn(`${err.reason} 남은 차트 그림을 생략했습니다`)
    else warn("문서를 조판 엔진에서 열거나 읽지 못해 차트 그림 추출을 완료하지 못했습니다")
  } finally {
    engine?.close()
  }
  applyChartOrder(result.assets, orders)
  return result
}
