import type JSZip from "jszip"
import { oleChartXml, oleHoldsChart, oleObjectBlocks } from "../hwp5/ole-chart.js"
import { budgetedChartBlocks } from "../shared/chart-budget.js"
import { parseChartXml } from "../shared/chart-xml.js"
import { prepareChartRenderXml } from "../shared/chart-render-xml.js"
import { localName } from "../shared/xml.js"
import type { TableCellBudget } from "../table/builder.js"
import type { IRBlock, ParseWarning } from "../types.js"
import { stripDtd } from "../utils.js"
import { DOMParser } from "../xml/dom.js"
import { MAX_SHEET_TEXT, type SheetTextBudget } from "../xlsx/sheet-blocks.js"
import { readBinaryEntry, utf8Text, type BinaryBudget } from "./parser-shared.js"
import { hwpxManifests } from "./zip-sections.js"

type RenderPart = NonNullable<ReturnType<typeof prepareChartRenderXml>>

export interface HwpxChartParts {
  path(ref: string): string
  olePath(ref: string): string | undefined
  readBudgetedBlocks(chart: boolean, path: string): IRBlock[] | undefined
  canDraw?: (path: string) => boolean
  render: Map<string, RenderPart>
  masterOles: WeakMap<Element, RenderPart>
  present: Set<string>
  readBytes(file: JSZip.JSZipObject): Promise<Buffer>
  readDocument(document: Document): Promise<void>
}

function partPath(path: string): string {
  return path.trim().replaceAll("\\", "/").replace(/^\/?(?:\.\/)+|^\//, "")
}

/** 본문·바탕쪽 XML 의 차트 요소(hp:chart) */
export const CHART_ELEMENT = /<(?:[A-Za-z_][\w.-]*:)?chart[\s/>]/

/**
 * chartImages 로 그릴 차트가 있을 수 있나: 이름에 chart 가 든 파트(Chart/chartN.xml), 차트를 담은 OLE 개체(oleHoldsChart, 읽지 못하면 있다고 본다),
 * 차트 요소가 든 바탕쪽. 모두 없으면 차트 준비(파트 읽기·조판용 사본·쪽 추적)를 건너뛰고 기본 경로대로 읽는다.
 * 본문 구역의 차트 요소는 구역을 읽으며 CHART_ELEMENT 로 본다(파트가 빠진 손상 문서는 다시 읽어 경고를 낸다)
 */
export async function hwpxMayHoldCharts(zip: JSZip, decompressed: BinaryBudget): Promise<boolean> {
  for (const file of Object.values(zip.files)) {
    if (file.dir) continue
    if (/chart/i.test(file.name)) return true
    try {
      if (/^BinData\/[^/]+\.(ole|bin)$/i.test(file.name)) {
        const bytes = await readBinaryEntry(file, decompressed)
        if (oleHoldsChart(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), true)) return true
      } else if (/(^|\/)masterpage[^/]*\.xml$/i.test(file.name)) {
        if (CHART_ELEMENT.test(utf8Text(await readBinaryEntry(file, decompressed)))) return true
      }
    } catch {
      return true
    }
  }
  return false
}

export async function loadHwpxChartParts(
  zip: JSZip,
  render: boolean,
  tables: { warnings: ParseWarning[]; budget: TableCellBudget } | undefined,
  decompressed: BinaryBudget,
): Promise<HwpxChartParts> {
  const readBytes = async (file: JSZip.JSZipObject): Promise<Buffer> => {
    const bytes = await readBinaryEntry(file, decompressed)
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  }
  const aliases = new Map<string, string>()
  for (const manifest of hwpxManifests(zip)) {
    try {
      const xml = utf8Text(await readBytes(manifest))
      const doc = new DOMParser().parseFromString(stripDtd(xml))
      for (const item of doc.getElementsByTagNameNS("*", "item")) {
        const id = item.getAttribute("id")
        const href = partPath(item.getAttribute("href") ?? "")
        if (id && href && !aliases.has(id)) aliases.set(id, href)
      }
    } catch {}
  }

  const path = (ref: string): string => {
    const name = partPath(ref)
    if (!name || zip.file(name)) return name
    const alias = aliases.get(name)
    if (alias) return alias
    if (/^(?:chart)?\d+$/i.test(name)) return `Chart/chart${name.replace(/^chart/i, "")}.xml`
    return name
  }
  const oleNames = new Map(Object.keys(zip.files)
    .filter(name => /^BinData\/[^/]+\.ole$/i.test(name))
    .map(name => [name.slice(8, -4), name]))
  const olePath = (ref: string): string | undefined => {
    const id = ref.trim()
    const alias = aliases.get(id)
    if (alias && /^BinData\/[^/]+\.(ole|bin)$/i.test(alias) && zip.file(alias)) return alias
    return oleNames.get(id)
  }
  const chartRaw = new Map<string, string>()
  const oleRaw = new Map<string, Buffer>()
  const done = new Map<string, IRBlock[]>()
  const sheetText: SheetTextBudget | undefined = tables && { left: MAX_SHEET_TEXT, cells: tables.budget }
  const renderParts = new Map<string, RenderPart>()
  const masterOles = new WeakMap<Element, RenderPart>()
  const embedded = new Map<string, RenderPart | null>()
  const checkedCharts = new Set<string>()
  const checkedOles = new Set<string>()
  const present = new Set<string>()
  const decoder = new TextDecoder("utf-8", { fatal: true })

  return {
    path, olePath, readBytes, masterOles, present,
    render: renderParts,
    canDraw: render ? name => renderParts.has(name) : undefined,
    readBudgetedBlocks(chart, name) {
      if (!tables) return undefined
      const key = `${chart ? "c" : "o"}:${name}`
      const cached = done.get(key)
      if (cached) return cached
      let out: IRBlock[] = []
      try {
        if (chart) {
          const xml = chartRaw.get(name)
          if (xml === undefined) return undefined
          chartRaw.delete(name)
          const data = parseChartXml(xml, tables.warnings)
          if (data) out = budgetedChartBlocks(data, tables.budget)
        } else {
          const bytes = oleRaw.get(name)
          if (!bytes) return undefined
          oleRaw.delete(name)
          out = oleObjectBlocks(bytes, tables.warnings, tables.budget, sheetText)
        }
      } catch { /* 깨진 개체는 건너뛴다. */ }
      done.set(key, out)
      return out
    },
    async readDocument(document) {
      const master = render && document.documentElement && localName(document.documentElement) === "masterPage"
      if (master || tables) {
        for (const el of document.getElementsByTagNameNS("*", "ole")) {
          const ref = el.getAttribute("binaryItemIDRef")
          const name = ref && olePath(ref)
          if (!name) continue
          if (!master) {
            if (checkedOles.has(name)) continue
            checkedOles.add(name)
            const file = zip.file(name)
            if (!file) continue
            try {
              oleRaw.set(name, await readBytes(file))
            } catch { /* 깨진 개체는 건너뛴다. */ }
            continue
          }
          // 바탕쪽 OLE는 조판 레이어에 나오지 않아 차트 스트림을 따로 읽는다.
          if (!embedded.has(name)) {
            embedded.set(name, null)
            const file = zip.file(name)
            if (!file) continue
            try {
              const bytes = oleRaw.get(name) ?? await readBytes(file)
              const xml = oleChartXml(bytes)
              if (xml) embedded.set(name, prepareChartRenderXml(decoder.decode(xml)))
            } catch {}
          }
          const part = embedded.get(name)
          if (part) masterOles.set(el, part)
        }
      }
      for (const el of document.getElementsByTagNameNS("*", "chart")) {
        const name = path(el.getAttribute("chartIDRef") ?? "")
        if (checkedCharts.has(name)) continue
        const file = zip.file(name)
        if (!file) continue
        checkedCharts.add(name)
        present.add(name)
        try {
          const bytes = await readBytes(file)
          if (tables && !master) chartRaw.set(name, utf8Text(bytes))
          const part = render ? prepareChartRenderXml(decoder.decode(bytes)) : null
          if (part) renderParts.set(name, part)
        } catch {}
      }
    },
  }
}
