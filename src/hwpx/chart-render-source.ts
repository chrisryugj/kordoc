import { randomUUID } from "node:crypto"
import type JSZip from "jszip"
import { headerRowCount } from "../hwp-table-page.js"
import { parsePageRange } from "../page-range.js"
import { childrenByLocalName, elementChildren, findChildByLocalName, localName, MAX_XML_DEPTH } from "../shared/xml.js"
import type { DocumentMetadata, NativeChartImage, ParseOptions, ParseWarning } from "../types.js"
import type { HwpxChartParts } from "./chart-parts.js"
import { hwpxSwitchBranch } from "./chart-switch.js"
import { oleHoldsChart } from "../hwp5/ole-chart.js"
import { createXmlParser, utf8Text, type WalkCtx } from "./parser-shared.js"
import { inheritMasterParity, masterPageIds, masterStories, runningStories, sectionPageNumbers } from "./running-stories.js"
import { DELETABLE_OBJECT_TAGS, orphanDeleteBegins } from "./section-shape.js"
import { tablePageMeta } from "./table-page-meta.js"
import { stripDtd } from "../utils.js"

const INDEPENDENT_STORIES = new Set(["tbl", "subList", "drawText", "caption", "header", "footer", "footNote", "endNote", "fn", "en"])
const NON_CONTENT = new Set(["hiddenComment", "shapeComment", "parameters", "memo", "memogroup"])
const MAX_IDENTIFIED_PROXIES = 63
const SHARED_PROXY = 64
const proxyPath = (id: number) => `Chart/chart${id}.xml`

function proxyPart(label: string): string {
  const title = `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${label}</a:t></a:r></a:p></c:rich></c:tx></c:title>`
  const plot = '<c:plotArea><c:barChart><c:barDir val="col"/><c:ser><c:idx val="0"/><c:order val="0"/><c:val><c:numLit><c:ptCount val="1"/><c:pt idx="0"><c:v>1</c:v></c:pt></c:numLit></c:val></c:ser></c:barChart></c:plotArea>'
  return `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart>${title}${plot}</c:chart></c:chartSpace>`
}
const EMPTY_SECTION = '<hs:sec xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:p><hp:run><hp:t/></hp:run></hp:p></hs:sec>'
const MAX_PAGES = 1_000
const MAX_CHARTS = 200

type Repeat = { el: Element; kind: "header" | "footer"; from: number; through: number }
type MasterSection = {
  section: number
  from: number
  through: number
  refs: string[]
  hiddenPages: Set<number>
}
type Location = { page: number; repeat?: Repeat; tableHeader?: { from: number; through: number; pages: Set<number> } }
type Candidate = Location & (
  | { kind: "chart"; payload: Omit<NativeChartImage, "pageNumber"> }
  | { kind: "missing"; description: string }
  | { kind: "geometry" }
)

const cellRow = (cell: Element) => Number(findChildByLocalName(cell, "cellAddr")?.getAttribute("rowAddr") ?? NaN)

function tableHeaderRows(table: Element, rows: number): number {
  const starts = []
  for (const tr of childrenByLocalName(table, "tr")) {
    for (const tc of childrenByLocalName(tr, "tc")) {
      const row = cellRow(tc)
      const rowSpan = Number(findChildByLocalName(tc, "cellSpan")?.getAttribute("rowSpan") ?? 1)
      if (!Number.isInteger(row) || row < 0 || row >= rows || !findChildByLocalName(tc, "cellSz")) continue
      if (!Number.isInteger(rowSpan) || rowSpan < 1 || rowSpan > rows - row) continue
      starts.push({ row, rowSpan, header: tc.getAttribute("header") === "1" })
    }
  }
  return headerRowCount(rows, starts)
}

// 중첩 표 안의 차트도 쪽 프리패스가 행을 나눈 바깥 표의 칸을 따른다.
function tableChartLocator(ctx?: WalkCtx) {
  const cache = new Map<Element, Location[]>()
  return (chart: Element, paragraphPage: number): Location | undefined => {
    if (!ctx?.rowPages?.size) return
    let cell = chart.parentNode as Element | null
    for (let depth = 0; cell && depth < MAX_XML_DEPTH; depth++, cell = cell.parentNode as Element | null) {
      if (localName(cell) !== "tc") continue
      const table = cell.parentNode?.parentNode as Element | null
      if (!table || !ctx.rowPages.has(table)) continue
      let locations = cache.get(table)
      if (!locations) {
        const { rowPages: detected, repeatHeader } = tablePageMeta(table, null, ctx)
        if (!detected?.length) return
        const rowPages = detected.map(page => Math.max(paragraphPage, page))
        locations = rowPages.map(page => ({ page }))
        if (repeatHeader) {
          const count = tableHeaderRows(table, rowPages.length)
          const tableHeader = { from: rowPages[0], through: rowPages[rowPages.length - 1], pages: new Set(rowPages) }
          for (let i = 0; i < count; i++) locations[i].tableHeader = tableHeader
        }
        cache.set(table, locations)
      }
      return locations[cellRow(cell)]
    }
  }
}

// inspectStory에서 선택되지 않은 switch 분기와 삭제 개체를 제거한 뒤 호출한다.
function paragraphObjects(p: Element): Element[] {
  const objects: Element[] = []
  const inspect = (parent: Element) => {
    for (const child of elementChildren(parent)) {
      const tag = localName(child)
      if (tag === "ole" || tag === "tbl") objects.push(child)
      if (tag === "switch") for (const branch of elementChildren(child)) inspect(branch)
    }
  }
  for (const run of elementChildren(p)) if (localName(run) === "run") inspect(run)
  return objects
}

export class HwpxChartRenderSource {
  private readonly rewrittenXml = new Map<string, string>()
  private readonly candidates: Array<Candidate & { section: number }> = []
  private oleCount = 0
  /** 본문이 가리키는 OLE 개체 참조(binaryItemIDRef). 차트를 담은 개체가 없으면 문서 조판을 부르지 않는다 */
  private readonly oleRefs = new Set<string>()
  private readonly oleFiles = new Map<string, string>()

  private readonly omittedSections = new Set<string>()
  private readonly proxyIds = new Map<string, number>()
  private sharedProxy = false
  private readonly anchorPages = new Map<number, Map<number, number>>()
  /** 구역마다 쪽 범위와 머리말·꼬리말 정의(렌더와 같은 기준: 찍는 쪽 번호의 홀짝, 앞 구역 정의 잇기) */
  private readonly sectionPages: Array<{ section: number; from: number; through: number; stories: ReturnType<typeof runningStories> }> = []
  /** 앞 구역까지의 끝 쪽 번호와 이어 쓸 머리말·꼬리말 정의 */
  private pageNumBase = 0
  private runningCarry: Element[] = []
  private readonly masterSections: MasterSection[] = []

  constructor(private readonly zip: JSZip, private readonly parts: HwpxChartParts) {}

  async readOle(section: number, paragraph: number, cell?: [number, number]): Promise<Buffer | undefined> {
    const name = this.oleFiles.get(`${section}:${paragraph}:${cell ?? ""}`)
    const file = name && this.zip.file(name)
    if (file) return this.parts.readBytes(file)
  }

  /** 본문 OLE 개체 가운데 rhwp 가 차트로 그리는 개체가 있나(oleHoldsChart). 읽다 실패하면 있다고 본다(종전처럼 조판) */
  private async hasChartOle(): Promise<boolean> {
    for (const ref of this.oleRefs) {
      const name = this.parts.olePath(ref)
      const file = name && this.zip.file(name)
      if (!file) continue
      try {
        if (oleHoldsChart(await this.parts.readBytes(file))) return true
      } catch {
        return true
      }
    }
    return false
  }

  private indexOles(p: Element, section: number, paragraph: number): void {
    const save = (objects: Element[], cell?: [number, number]) => {
      const refs = new Set(objects.filter(el => localName(el) === "ole").map(el => el.getAttribute("binaryItemIDRef")?.trim()))
      const ref = refs.size === 1 && refs.values().next().value
      const file = ref && this.parts.olePath(ref)
      if (file) this.oleFiles.set(`${section}:${paragraph}:${cell ?? ""}`, file)
    }
    const objects = paragraphObjects(p)
    save(objects)
    const tables = objects.filter(el => localName(el) === "tbl")
    if (tables.length !== 1) return
    let index = 0
    for (const row of elementChildren(tables[0])) {
      if (localName(row) !== "tr") continue
      for (const cell of elementChildren(row)) {
        if (localName(cell) !== "tc") continue
        const list = findChildByLocalName(cell, "subList")
        if (list) {
          let para = 0
          for (const child of elementChildren(list)) {
            if (localName(child) === "p") save(paragraphObjects(child), [index, para++])
          }
        }
        index++
      }
    }
  }

  skip(path: string): void { this.omittedSections.add(path) }

  inspectSection(path: string, document: Document, ctx: WalkCtx): void {
    const root = document.documentElement
    if (!root) { this.skip(path); return }
    const section = ctx.sectionNum ?? 1
    const startPage = (ctx.pageBase ?? 0) + 1
    const endPage = ctx.shared.pageState.base
    const chartPages = new WeakMap<Element, number>()
    for (const anchors of ctx.splitChartPages?.values() ?? []) {
      for (const [control, page] of anchors) chartPages.set(control, startPage + page)
    }
    const pageOf = (p: Element) => startPage + (ctx.paraPage?.get(p) ?? 0)
    try {
      const { candidates, oleCount, changed, hidden, sectionStarts } = this.inspectStory(root, startPage, endPage, ctx, chartPages)
      if (changed) this.rewrittenXml.set(path, document.toString())
      const masterParts = sectionStarts.map(({ properties, from }, index) => ({
        properties, from, through: (sectionStarts[index + 1]?.from ?? endPage + 1) - 1,
        refs: masterPageIds(properties, el => hidden.has(el)),
      })).filter(part => part.refs.length)
      // 머리말·꼬리말은 모든 구역에서 센다: 다음 구역이 이 구역 정의를 이어 쓰고 쪽 번호도 잇는다
      const numberOf = sectionPageNumbers(root, p => ctx.paraPage?.get(p) ?? 0, el => hidden.has(el), this.pageNumBase)
      const stories = runningStories(root, startPage, pageOf, el => hidden.has(el), this.runningCarry, page => numberOf(page - startPage))
      this.runningCarry = stories.carry()
      this.pageNumBase = numberOf(endPage - startPage)
      this.sectionPages.push({ section, from: startPage, through: endPage, stories })
      if (masterParts.length) {
        for (const { properties, from, through, refs } of masterParts) {
          const hides = stories.pageHiding(from, properties)
          const hiddenPages = new Set<number>()
          for (let page = from; page <= Math.min(through, MAX_PAGES); page++) {
            if (hides("MasterPage", page)) hiddenPages.add(page)
          }
          this.masterSections.push({ section, from, through, refs, hiddenPages })
        }
      }
      if (oleCount) {
        const paragraphs = elementChildren(root).filter(child => localName(child) === "p")
        const saved = new Map<number, number>()
        for (const [index, p] of paragraphs.entries()) {
          const oles = Array.from(p.getElementsByTagNameNS("*", "ole"))
          if (oles.length) this.indexOles(p, section - 1, index)
          if (!ctx.splitChartPages?.has(p)) {
            saved.set(index, pageOf(p))
            continue
          }
          // OLE 조판과 비교하는 키는 문단 단위다. 모든 후보가 같은 쪽일 때만 덮어쓴다.
          const page = oles.length ? chartPages.get(oles[0]) : undefined
          if (page !== undefined && oles.every(ole => chartPages.get(ole) === page)) saved.set(index, page)
        }
        this.anchorPages.set(section - 1, saved)
      }
      for (const candidate of candidates) this.candidates.push({ ...candidate, section })
      this.oleCount += oleCount
    } catch {
      this.skip(path)
    }
  }

  private inspectStory(root: Element, startPage: number, endPage: number, ctx?: WalkCtx, chartPages?: WeakMap<Element, number>) {
    const tableLocation = tableChartLocator(ctx)
    const deletedObjects = ctx?.shared.track.deletedObjects
    const orphanBegins = ctx ? ctx.shared.track.orphanBegins : orphanDeleteBegins(root)
    const candidates: Candidate[] = []
    const hidden = new WeakSet<Element>()
    let oleCount = 0
    let secPr: Element | undefined
    let previousSectionParagraph: Node | null = null
    const sectionStarts: Array<{ properties: Element; from: number }> = []
    let changed = false
    let removedControls = 0

    const walk = (parent: Element, deletedStory: boolean, deleteDepth: number, page: number, repeat: Repeat | undefined, depth: number): number => {
      if (depth > MAX_XML_DEPTH) throw new Error("HWPX chart source depth exceeded")
      for (const child of elementChildren(parent)) {
        const tag = localName(child)
        const physicalPage = parent === root ? startPage + (ctx?.paraPage?.get(child) ?? 0) : page
        if (tag === "deleteBegin") { if (!orphanBegins?.has(child)) deleteDepth++; continue }
        if (tag === "deleteEnd") { if (deleteDepth > 0) deleteDepth--; continue }

        const story = INDEPENDENT_STORIES.has(tag)
        const control = tag === "chart" || tag === "ole"
        const memo = tag === "fieldBegin" && child.getAttribute("type")?.toUpperCase() === "MEMO"
        const deleted = deletedStory || deletedObjects?.has(child) || NON_CONTENT.has(tag) || memo ||
          (deleteDepth > 0 && (story || DELETABLE_OBJECT_TAGS.has(tag) || tag === "pageHiding" || tag === "masterPage"))
        if (deleted) hidden.add(child)
        else if (ctx && tag === "secPr") {
          secPr ??= child
          const paragraph = parent.parentNode
          // Like the renderer, start a new section at a top-level paragraph carrying secPr.
          if (paragraph?.parentNode === root && paragraph !== previousSectionParagraph &&
            localName(parent) === "run" && localName(paragraph as Element) === "p") {
            sectionStarts.push({ properties: child, from: physicalPage })
            previousSectionParagraph = paragraph
          }
        }
        if (control && deleted) {
          parent.removeChild(child)
          changed = true
          removedControls++
          continue
        }
        const embedded = tag === "ole" && !ctx ? this.parts.masterOles.get(child) : undefined
        if (tag === "chart" || embedded) {
          const ref = child.getAttribute("chartIDRef")?.trim() ?? ""
          const name = this.parts.path(ref)
          const part = embedded ?? this.parts.render.get(name)
          const loc = tableLocation(child, physicalPage) ?? { page: chartPages?.get(child) ?? physicalPage, repeat }
          if (!part) {
            const reason = this.parts.present.has(name) ? "손상 또는 그릴 계열 없음" : "없음"
            candidates.push({ ...loc, kind: "missing", description: `원본 차트 그림 생략 — 차트 XML ${reason} (${name.slice(0, 200) || "참조 없음"})` })
            parent.removeChild(child)
          } else {
            const size = findChildByLocalName(child, "sz")
            const width = Number(size?.getAttribute("width"))
            const height = Number(size?.getAttribute("height"))
            let proxyId: number | undefined
            if (embedded) parent.removeChild(child)
            else {
              proxyId = this.proxyIds.get(name)
              if (proxyId === undefined && this.proxyIds.size < MAX_IDENTIFIED_PROXIES) {
                proxyId = this.proxyIds.size + 1
                this.proxyIds.set(name, proxyId)
              }
              if (proxyId === undefined) this.sharedProxy = true
              child.setAttribute("chartIDRef", proxyPath(proxyId ?? SHARED_PROXY))
            }
            if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
              candidates.push({ ...loc, kind: "chart", payload: { ...part, width, height, proxyId } })
            } else candidates.push({ ...loc, kind: "geometry" })
          }
          changed = true
          continue
        }
        if (tag === "ole") {
          oleCount++
          const ref = child.getAttribute("binaryItemIDRef")?.trim()
          if (ref) this.oleRefs.add(ref)
        }
        if (tag === "switch") {
          const branches = elementChildren(child)
          const initial = hwpxSwitchBranch(child)
          const fallback = branches.find(branch => localName(branch) === "default")
          let selected = initial
          const priorDepth = deleteDepth
          const priorCandidates = candidates.length
          const priorOle = oleCount
          const priorRemoved = removedControls
          if (selected) {
            const after = walk(selected, deleted, priorDepth, physicalPage, repeat, depth + 1)
            if (!deleted) deleteDepth = after
          }
          const primary = candidates.slice(priorCandidates)
          if (!deleted && fallback && fallback !== selected && primary.length && primary.every(item => item.kind !== "chart")
            && oleCount === priorOle && removedControls === priorRemoved) {
            const fallbackStart = candidates.length
            const after = walk(fallback, false, priorDepth, physicalPage, repeat, depth + 1)
            if (oleCount > priorOle || candidates.slice(fallbackStart).some(item => item.kind === "chart")) {
              selected = fallback
              deleteDepth = after
            } else candidates.length = fallbackStart
          }
          for (const branch of branches) {
            if (branch === selected) continue
            child.removeChild(branch)
            changed = true
          }
        } else if (deleted || story) {
          const schedule: Repeat | undefined = tag === "header" || tag === "footer"
            ? { el: child, kind: tag, from: physicalPage, through: endPage }
            : repeat
          const storyPage = tag === "endNote" || tag === "en" ? endPage : physicalPage
          walk(child, deleted, 0, storyPage, schedule, depth + 1)
        } else {
          deleteDepth = walk(child, false, deleteDepth, physicalPage, repeat, depth + 1)
        }
      }
      return deleteDepth
    }

    walk(root, false, 0, startPage, undefined, 0)
    if (secPr && secPr !== sectionStarts[0]?.properties) sectionStarts.unshift({ properties: secPr, from: startPage })
    return { candidates, oleCount, changed, hidden, sectionStarts }
  }

  private async inspectMasters(
    mode: DocumentMetadata["pageMode"],
    wanted: Set<number> | null,
  ): Promise<Array<{ candidates: Candidate[]; pages: Set<number> }>> {
    if (!this.masterSections.length) return []
    const refs = new Set(this.masterSections.flatMap(section => section.refs))
    const masters = new Map<string, { path: string; doc: Document }>()
    for (const file of this.zip.file(/^Contents\/masterpage[^/]*\.xml$/i)) {
      try {
        const xml = utf8Text(await this.parts.readBytes(file))
        const doc = createXmlParser().parseFromString(stripDtd(xml), "text/xml")
        const root = doc.documentElement
        if (root && localName(root) === "masterPage") {
          const id = root.getAttribute("id") || file.name.replace(/^.*\/|\.xml$/gi, "")
          if (refs.has(id)) masters.set(id, { path: file.name, doc })
        }
      } catch {
        // A damaged master does not invalidate the section body or its other masters.
      }
    }
    const visiblePages = new Map<Element, Set<number>>()
    const lastParity = new Map<string, Element>()
    for (const { section, from, through, refs, hiddenPages } of this.masterSections) {
      const referenced = refs.map(id => masters.get(id)?.doc.documentElement).filter(el => el !== undefined)
      const select = masterStories(inheritMasterParity(referenced, lastParity), from, through)
      if (mode === "section" && (section > MAX_PAGES || (wanted && !wanted.has(section)))) continue
      for (let physical = from; physical <= Math.min(through, MAX_PAGES); physical++) {
        const page = mode !== "section" ? physical : section
        if (hiddenPages.has(physical) || (wanted && !wanted.has(page))) continue
        for (const master of select(physical)) {
          const pages = visiblePages.get(master) ?? new Set<number>()
          pages.add(page)
          visiblePages.set(master, pages)
        }
      }
    }
    const out: Array<{ candidates: Candidate[]; pages: Set<number> }> = []
    for (const { path, doc } of masters.values()) {
      const master = doc.documentElement
      if (!master) continue
      const pages = visiblePages.get(master)
      if (!pages && !this.oleCount) continue
      const sub = findChildByLocalName(master, "subList")
      if (!sub) continue
      try {
        if (pages) await this.parts.readDocument(doc)
        const { candidates, changed } = this.inspectStory(sub, 0, 0)
        if (changed && this.oleCount) this.rewrittenXml.set(path, doc.toString())
        if (pages) out.push({ candidates, pages })
      } catch {
        // Keep rendering other stories when a master cannot be inspected.
      }
    }
    return out
  }

  /** 머리말·꼬리말 정의가 걸린 쪽과 그 구역(정의한 쪽부터, 뒤 구역이 이어 쓴 쪽까지). 쪽 순서 */
  private repeatPages(repeat: Repeat): Array<{ page: number; section: number }> {
    const out: Array<{ page: number; section: number }> = []
    for (const { section, from, through, stories } of this.sectionPages) {
      for (let page = Math.max(from, repeat.from); page <= Math.min(through, MAX_PAGES); page++) {
        if (stories.active(repeat.kind, page) === repeat.el) out.push({ page, section })
      }
    }
    return out
  }

  async prepare(
    pagination: Required<Pick<DocumentMetadata, "pageMode" | "pageCount">>,
    pages: ParseOptions["pages"],
    warnings: ParseWarning[],
  ): Promise<{ charts: NativeChartImage[]; legacy: ArrayBuffer | null | undefined; proxyPrefix?: string; anchors?: Map<number, Map<number, number>> }> {
    const wanted = pages ? parsePageRange(pages, pagination.pageCount) : null
    const charts: NativeChartImage[] = []
    const warn = (message: string, page?: number) => warnings.push({ code: "SKIPPED_IMAGE", message, page })
    if (wanted?.size === 0) return { charts, legacy: null }
    const masters = await this.inspectMasters(pagination.pageMode, wanted)
    for (const item of this.candidates) {
      // 머리말·꼬리말 차트는 그 정의가 걸린 쪽(뒤 구역이 이어 쓴 쪽 포함), 구역 단위면 그 쪽들의 구역
      const places = item.repeat ? this.repeatPages(item.repeat) : undefined
      const region = item.tableHeader ?? { from: item.page, through: item.page }
      const targets = pagination.pageMode === "section"
        ? (places ? [...new Set(places.map(place => place.section))] : [item.section])
        : places ? places.map(place => place.page) : Array.from({ length: Math.max(0, Math.min(region.through, MAX_PAGES) - region.from + 1) }, (_, k) => region.from + k)
      for (const page of targets) {
        if (page > MAX_PAGES) break
        if (pagination.pageMode !== "section" && item.tableHeader && !item.tableHeader.pages.has(page)) continue
        if (wanted && !wanted.has(page)) continue
        if (item.kind === "chart") {
          charts.push({ ...item.payload, pageNumber: page })
          if (charts.length > MAX_CHARTS) break
        } else {
          warn(item.kind === "missing" ? item.description : "차트 그림을 그리지 못했습니다", page)
          break
        }
      }
      if (charts.length > MAX_CHARTS) break
    }
    masterLoop: for (const { candidates, pages } of masters) {
      for (const item of candidates) {
        for (const page of pages) {
          if (charts.length > MAX_CHARTS) break masterLoop
          if (item.kind === "chart") charts.push({ ...item.payload, pageNumber: page })
          else {
            warn(item.kind === "missing" ? item.description : "차트 그림을 그리지 못했습니다", page)
            break
          }
        }
      }
    }
    if (this.candidates.some(item => pagination.pageMode === "section" ? item.section > MAX_PAGES : (item.repeat?.through ?? item.tableHeader?.through ?? item.page) > MAX_PAGES)
      && (!wanted || [...wanted].some(page => page > MAX_PAGES))) {
      warn("문서의 처음 1,000쪽까지만 차트 그림을 확인했습니다")
    }
    if (this.omittedSections.size) warn("일부 섹션을 읽지 못해 해당 구역의 차트 그림을 확인하지 못했습니다")
    if (!this.oleCount || !this.omittedSections.size && !(await this.hasChartOle())) return { charts, legacy: null }
    const anchors = pagination.pageMode !== "section" ? this.anchorPages : undefined
    if (!this.rewrittenXml.size && !this.omittedSections.size) return { charts, legacy: undefined, anchors }
    try {
      const proxyPrefix = this.proxyIds.size ? `kordoc-proxy-${randomUUID()}-` : undefined
      if (proxyPrefix) {
        for (const id of this.proxyIds.values()) this.zip.file(proxyPath(id), proxyPart(proxyPrefix + id), { createFolders: false })
        if (this.sharedProxy) this.zip.file(proxyPath(SHARED_PROXY), proxyPart(proxyPrefix + 0), { createFolders: false })
      }
      for (const path of this.omittedSections) this.zip.file(path, EMPTY_SECTION, { createFolders: false })
      // JSZip 은 문자열을 16KB 씩 나눠 인코딩해 그 경계의 두 단위 글자(전용 글자·이모지)를 깨뜨린다. 바이트로 넘긴다
      for (const [path, xml] of this.rewrittenXml) this.zip.file(path, Buffer.from(xml, "utf8"), { createFolders: false })
      const legacy = await this.zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
      return { charts, legacy, anchors, proxyPrefix }
    } catch {
      warn("OLE 차트 그림용 HWPX를 준비하지 못했습니다")
      return { charts, legacy: null }
    }
  }
}
