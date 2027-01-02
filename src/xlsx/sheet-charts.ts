/**
 * XLSX 시트의 차트·SmartArt: 시트 → 그리기 파트(xl/drawings/drawingN.xml) → 차트 파트(xl/charts/chartN.xml)·SmartArt 데이터.
 * 그리기 파트에 놓인 차례대로 표·목록 블록을 만든다. 종전에는 시트 칸 글만 읽고 차트를 버렸다.
 */
import type JSZip from "jszip"
import { DOMParser } from "../xml/dom.js"
import { childrenByLocalName, localName } from "../shared/xml.js"
import { blipEmbedId } from "../docx/xml.js"
import { cleanImageAlt } from "../shared/image-alt.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { parseChartXml, readsAsXml, smartArtBlocks } from "../shared/chart-xml.js"
import { budgetedChartBlocks } from "../shared/chart-budget.js"
import { stripDtd } from "../utils.js"
import { escapeLiteralDollar, type TableCellBudget } from "../table/builder.js"
import { escapeLiteralTags } from "../script-tags.js"
import type { IRBlock, ParseWarning } from "../types.js"
import type { ChartRanges } from "./chart-ranges.js"
import type { SheetTextBudget } from "./sheet-blocks.js"

/** base 파트 기준 상대 경로 → zip 경로("xl/worksheets/sheet1.xml" + "../drawings/drawing1.xml" → "xl/drawings/drawing1.xml") */
export function resolvePart(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1)
  const parts = base.split("/").slice(0, -1)
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop()
    else if (seg && seg !== ".") parts.push(seg)
  }
  return parts.join("/")
}

const relsPathOf = (part: string) => {
  const i = part.lastIndexOf("/")
  return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`
}

/** 파트의 관계(_rels/이름.rels). 속성 따옴표 종류·이름공간 접두사·문자 참조는 XML 표기일 뿐이라 DOM 으로 읽는다:
 *  큰따옴표와 접두사 없는 꼴만 찾던 정규식은 Id='rId1' 로 적은 관계를 놓쳐 메모·링크·차트·그림이 경고 없이 빠졌다 */
export async function readRels(zip: JSZip, part: string): Promise<Array<{ id: string; type: string; target: string; external: boolean }>> {
  const file = zip.file(relsPathOf(part))
  if (!file) return []
  // 압축 해제 상한을 넘거나 깨진 엔트리의 오류는 삼키지 않는다: 시트를 못 읽었다는 경고가 된다
  const xml = stripDtd(await readZipEntry(file, "xml"))
  let root: Element
  try {
    root = new DOMParser().parseFromString(xml, "text/xml").documentElement as unknown as Element
  } catch {
    return [] // XML 이 아닌 관계 파트: 관계가 없는 것과 같다. 시트 글은 그대로 낸다
  }
  return childrenByLocalName(root, "Relationship").map(rel => ({
    id: rel.getAttribute("Id") ?? "",
    type: rel.getAttribute("Type") ?? "",
    target: rel.getAttribute("Target") ?? "",
    external: rel.getAttribute("TargetMode") === "External",
  })).filter(r => r.id && r.target)
}

/**
 * 통합 문서에서 읽은 도형·메모·차트 파트. 시트 관계 여럿이 같은 파트를 가리키면 관계마다 다시 풀어 냈다(3.6KB XLSX 관계 400개가
 * 10만 자 도형 파트 하나를 가리켜 마크다운 4,000만 자). 파트 경로로 한 번만 읽고 뒤 관계는 건너뛰며 repeats 에 센다
 */
export interface SheetPartReads {
  seen: Set<string>
  repeats: number
  /** 스레드 댓글 작성자 id → 표시 이름(xl/persons). 스레드 댓글이 있는 시트를 처음 만날 때 읽는다 */
  persons?: Map<string, string>
}

export const sheetPartReads = (): SheetPartReads => ({ seen: new Set(), repeats: 0 })

/** kind(쓰임)·path 를 처음 읽으면 true. reads 가 없으면(단독 호출) 늘 true. count 가 false 면 건너뛴 관계를 세지 않는다
 *  (차트를 찾으려 그리기 파트를 읽는 것은 도형 글 읽기와 같은 관계라 한 번만 센다) */
export function firstRead(reads: SheetPartReads | undefined, kind: string, path: string, count = true): boolean {
  if (!reads) return true
  const key = `${kind}:${path}`
  if (reads.seen.has(key)) { if (count) reads.repeats++; return false }
  reads.seen.add(key)
  return true
}

/** 시트 하나의 차트·SmartArt 블록(pageNumber = 시트 순번). warnings: 차트에서 빠진 계열·점 알림. ranges: 값이 저장되지 않은 차트가 가리키는 시트 칸 */
export async function sheetChartBlocks(zip: JSZip, sheetPath: string, page: number, reads?: SheetPartReads, warnings?: ParseWarning[], budget?: TableCellBudget, ranges?: ChartRanges): Promise<IRBlock[]> {
  const out: IRBlock[] = []
  for (const drawingRel of (await readRels(zip, sheetPath)).filter(r => r.type.endsWith("/drawing"))) {
    const drawingPath = resolvePart(sheetPath, drawingRel.target)
    const drawingFile = zip.file(drawingPath)
    if (!drawingFile || !firstRead(reads, "drawing", drawingPath, false)) continue
    const rels = new Map((await readRels(zip, drawingPath)).map(r => [r.id, resolvePart(drawingPath, r.target)]))
    const doc = new DOMParser().parseFromString(stripDtd(await readZipEntry(drawingFile, "xml")), "text/xml")
    for (const el of [...doc.getElementsByTagName("*")]) {
      const name = localName(el)
      if (name !== "chart" && name !== "relIds") continue
      let id: string | null = null
      for (let i = 0; i < el.attributes.length; i++) {
        const a = el.attributes[i]
        if ((name === "chart" && a.localName === "id") || (name === "relIds" && a.localName === "dm")) id = a.value
      }
      const part = id ? rels.get(id) : undefined
      const file = part ? zip.file(part) : null
      if (!file || !firstRead(reads, "chart", part!)) continue
      // 깨진 차트 파트는 건너뛰고 알린다(시트 표는 막지 않는다). 종전엔 경고 없이 버렸다
      const broken = (reason: string) => warnings?.push({ code: "PARTIAL_PARSE", page, message: `XLSX 차트·SmartArt 파트를 읽지 못해 건너뜁니다(${part}): ${reason}` })
      try {
        const xml = await readZipEntry(file, "xml")
        const before = out.length
        if (name === "relIds") { for (const b of smartArtBlocks(xml, page)) out.push(b) } // 펼침 인자는 노드 수십만 개에서 스택을 넘긴다
        else {
          // 값이 저장되지 않은 수식이 있으면 그 칸이 든 시트를 읽은 뒤 다시 만든다
          const asked = new Set<string>()
          let notes: ParseWarning[] = []
          let chart = parseChartXml(xml, notes, formula => { asked.add(formula); return undefined })
          if (asked.size && ranges) chart = parseChartXml(xml, (notes = []), await ranges.cells(asked))
          for (const note of notes) warnings?.push({ page, ...note })
          if (chart) for (const b of budgetedChartBlocks(chart, budget, page)) out.push(b)
        }
        if (out.length === before && !readsAsXml(xml)) broken("XML 이 아닙니다")
      } catch (err) {
        broken(err instanceof Error ? err.message : String(err))
      }
    }
  }
  return out
}

/** 시트 그리기 파트에 놓인 것 하나: 도형·글상자 글 또는 그림(xdr:pic, 그림 파트 zip 경로. part 가 없으면 패키지 밖 링크 그림) */
export type SheetDrawingItem = { kind: "text"; text: string } | { kind: "picture"; part?: string; alt?: string }

/**
 * 시트 그리기 파트의 도형·글상자 글(xdr:sp > xdr:txBody 의 a:p) — 놓인 차례대로 문단 하나씩. 칸 밖에 띄운 안내 글도 문서 내용이다
 * (XLS 글상자·도형 글과 같다). 차트 틀(graphicFrame)은 도형이 아니라 여기에 안 든다.
 * 도형 글도 시트 표 글자 예산(budget)에 든다: 넘는 글부터 빼고 budget.shapeCut 에 센다
 */
export async function sheetShapeTexts(zip: JSZip, sheetPath: string, reads?: SheetPartReads, budget?: SheetTextBudget): Promise<string[]> {
  const out: string[] = []
  for (const item of await sheetDrawingItems(zip, sheetPath, reads, budget)) if (item.kind === "text") out.push(item.text)
  return out
}

/**
 * 시트 그리기 파트의 도형·글상자 글과 그림(xdr:pic)을 놓인 차례대로. 그리기 파트를 한 번만 걸으며 둘을 함께 모은다.
 * 그림은 withPictures(xlsxImages)일 때만: a:blip 의 r:embed(없으면 svgBlip 의 r:embed)가 가리키는 그리기 파트 관계의 대상 파트다.
 * 바깥 링크(r:link·TargetMode="External" 관계)는 읽지 않고 part 없는 그림으로 알린다.
 * withAlt(imageAlt)면 그림 설명 xdr:nvPicPr > xdr:cNvPr@descr 도 담는다(PPTX p:cNvPr@descr 와 같다, 자동 생성·경로·파일 이름은 cleanImageAlt 가 뺀다)
 */
export async function sheetDrawingItems(zip: JSZip, sheetPath: string, reads?: SheetPartReads, budget?: SheetTextBudget, withPictures = false, withAlt = false): Promise<SheetDrawingItem[]> {
  const out: SheetDrawingItem[] = []
  for (const drawingRel of (await readRels(zip, sheetPath)).filter(r => r.type.endsWith("/drawing"))) {
    const drawingPath = resolvePart(sheetPath, drawingRel.target)
    const file = zip.file(drawingPath)
    if (!file || !firstRead(reads, "shapes", drawingPath)) continue
    const doc = new DOMParser().parseFromString(stripDtd(await readZipEntry(file, "xml")), "text/xml")
    // mc:Fallback 은 Choice 의 사본이거나 옛 Excel 용 안내 도형("This shape represents a table slicer…")이라 글이 아니다.
    // 문서 차례로 한 번 걸으며 Fallback 아래로는 내려가지 않는다: 도형마다 조상을 거슬러 Fallback 을 찾으면 그룹 2만 겹(21KB)이 23초였다
    const shapes: Element[] = []
    const stack: Array<{ list: ArrayLike<Node>; i: number }> = [{ list: doc.childNodes as unknown as ArrayLike<Node>, i: 0 }]
    while (stack.length) {
      const top = stack[stack.length - 1]
      if (top.i >= top.list.length) { stack.pop(); continue }
      const node = top.list[top.i++]
      if (node.nodeType !== 1) continue
      const name = localName(node as Element)
      if (name === "Fallback") continue
      // 그림 안에는 도형·그림이 없다: 내려가지 않는다
      if (name === "pic" && withPictures) { shapes.push(node as Element); continue }
      if (name === "sp") shapes.push(node as Element)
      stack.push({ list: node.childNodes as unknown as ArrayLike<Node>, i: 0 })
    }
    // 그림 관계는 그림이 있을 때만 읽는다. 바깥 관계는 null(패키지 밖 링크)
    let rels: Map<string, string | null> | undefined
    for (const sp of shapes) {
      if (localName(sp) === "pic") {
        const blip = [...sp.getElementsByTagName("*")].find(e => localName(e) === "blip")
        const embed = blip ? blipEmbedId(blip) : null
        if (!embed) {
          // r:link 만 있는 그림: 패키지 밖 파일·주소를 가리킨다
          if (blip && [...blip.attributes].some(a => a.localName === "link" && a.value)) out.push({ kind: "picture" })
          continue
        }
        rels ??= new Map((await readRels(zip, drawingPath)).map(r => [r.id, r.external ? null : resolvePart(drawingPath, r.target)]))
        const part = rels.get(embed)
        if (part === undefined) continue
        if (part === null) { out.push({ kind: "picture" }); continue }
        const alt = withAlt ? pictureAlt(sp) : null
        out.push({ kind: "picture", part, ...(alt ? { alt } : {}) })
        continue
      }
      const body = [...sp.childNodes].find(n => n.nodeType === 1 && localName(n as Element) === "txBody") as Element | undefined
      if (!body) continue
      const paras = [...body.childNodes].filter(n => n.nodeType === 1 && localName(n as Element) === "p")
        .map(p => [...(p as Element).getElementsByTagName("*")].filter(e => localName(e) === "t").map(t => t.textContent ?? "").join("").replace(/\s+/g, " ").trim())
        .filter(Boolean)
      if (!paras.length) continue
      // IR 규약: 칸 글과 같게 리터럴 $ 는 \$, 글자 "<sub>" 는 \<sub>
      const text = escapeLiteralTags(escapeLiteralDollar(paras.join("\n")))
      if (budget) {
        if (text.length > budget.left) { budget.left = 0; budget.shapeCut = (budget.shapeCut ?? 0) + 1; continue }
        budget.left -= text.length
      }
      out.push({ kind: "text", text })
    }
  }
  return out
}

/** 그림(xdr:pic)의 설명 xdr:nvPicPr > xdr:cNvPr@descr. 리터럴 $·첨자 태그 모양 글자는 칸 글처럼(DOCX·PPTX 그림 설명과 같다) */
function pictureAlt(pic: Element): string | null {
  const nv = [...pic.childNodes].find(n => n.nodeType === 1 && localName(n as Element) === "nvPicPr") as Element | undefined
  const c = nv && [...nv.childNodes].find(n => n.nodeType === 1 && localName(n as Element) === "cNvPr") as Element | undefined
  const alt = cleanImageAlt(c?.getAttribute("descr"))
  return alt ? escapeLiteralTags(escapeLiteralDollar(alt)) : null
}
