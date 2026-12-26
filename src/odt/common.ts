/** ODT 파서 모듈(parser·pictures·objects)이 같이 쓰는 이름공간·XML 읽기·패키지 경로 */
import type JSZip from "jszip"
import { readZipEntry, ZipBombError } from "../hwpx/parser-shared.js"
import { escapeLiteralTags } from "../script-tags.js"
import { elementChildren, MAX_XML_DEPTH } from "../shared/xml.js"
import { escapeLiteralDollar } from "../table/builder.js"
import type { ParseWarning } from "../types.js"
import { KordocError, stripDtd } from "../utils.js"
import { DOMParser } from "../xml/dom.js"

export const NS = "urn:oasis:names:tc:opendocument:xmlns:"
export const OFFICE = NS + "office:1.0"
export const TEXT = NS + "text:1.0"
export const TABLE = NS + "table:1.0"
export const STYLE = NS + "style:1.0"
export const DRAW = NS + "drawing:1.0"
export const SVG = NS + "svg-compatible:1.0"
export const CHART = NS + "chart:1.0"
export const XLINK = "http://www.w3.org/1999/xlink"
export const XML = "http://www.w3.org/XML/1998/namespace"

const ROW_WRAPPERS = new Set(["table-header-rows", "table-rows", "table-row-group"])

export class OdtCorruptError extends KordocError {}

export function child(parent: Element, ns: string, local: string): Element | undefined {
  return elementChildren(parent).find(el => el.namespaceURI === ns && el.localName === local)
}

export function literal(text: string): string {
  return escapeLiteralTags(escapeLiteralDollar(text))
}

export function integer(value: string | null): number | undefined {
  const decimal = value?.trim()
  return decimal && /^\+?\d+$/.test(decimal) ? Number(decimal) : undefined
}

export function checkDepth(depth: number): void {
  if (depth > MAX_XML_DEPTH) throw new OdtCorruptError("ODT XML의 요소 깊이가 너무 깊습니다")
}

export async function readXml(zip: JSZip, path: string, warnings?: ParseWarning[]): Promise<Element | undefined> {
  const file = zip.file(path)
  if (!file) return undefined
  try {
    const source = await readZipEntry(file, "text")
    let malformed = false
    const doc = new DOMParser({ onError: level => { malformed ||= level !== "warning" } })
      .parseFromString(stripDtd(source), "text/xml")
    if (!doc.documentElement || malformed) throw new OdtCorruptError(`ODT의 ${path} XML이 손상되었습니다`)
    return doc.documentElement
  } catch (err) {
    if (err instanceof ZipBombError) throw err
    const message = `ODT의 ${path} XML을 읽을 수 없습니다`
    if (!warnings) throw new OdtCorruptError(message)
    warnings.push({ code: "MALFORMED_XML", message })
    return undefined
  }
}

/**
 * draw:image 의 xlink:href 가 가리키는 패키지 안 파트 경로. ODF 1.3 Part 3 §3.5: 패키지 안 파트는 패키지 뿌리에서 본 상대 IRI 다.
 * 바깥 주소(스킴이 있는 IRI)·절대 경로·패키지 밖(뿌리 위 "..")은 undefined: 내려받거나 디스크에서 읽지 않는다
 */
export function packagePath(href: string): string | undefined {
  let path: string
  try { path = decodeURIComponent(href.trim()) } catch { return undefined }
  if (!path || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/") || path.startsWith("\\")) return undefined
  const out: string[] = []
  for (const seg of path.split("/")) {
    if (seg === "..") {
      if (!out.length) return undefined
      out.pop()
    } else if (seg && seg !== ".") out.push(seg)
  }
  return out.length ? out.join("/") : undefined
}

export function* tableRows(element: Element, depth: number): Generator<Element> {
  checkDepth(depth)
  for (const el of elementChildren(element)) {
    if (el.namespaceURI !== TABLE) continue
    if (el.localName === "table-row") yield el
    else if (ROW_WRAPPERS.has(el.localName)) yield* tableRows(el, depth + 1)
  }
}
