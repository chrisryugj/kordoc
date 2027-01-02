/**
 * OOXML 패키지(DOCX·XLSX·PPTX) 열기와 파트 찾기 (ECMA-376 Part 2)
 *
 * 파트 이름은 관례일 뿐이고 정본은 관계다: 웹에서 고친 문서는 word/document2.xml·styles2.xml 처럼 번호가 붙는다. 이름은 대소문자를
 * 가리지 않고, ZIP 이름을 역슬래시나 앞 빗금으로 적는 도구도 있다. 파서는 관례 이름만 찾아서 그런 문서는 통째로 실패하거나
 * ("HWPX에서 섹션 파일을 찾을 수 없습니다") 스타일·번호·공유 문자열이 경고 없이 빠졌다. 실제 파트를 관례 이름으로도 찾게 해 둔다
 */

import JSZip from "jszip"
import { DOMParser } from "../xml/dom.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { KordocError, stripDtd } from "../utils.js"
import { childrenByLocalName } from "./xml.js"
import type { ParseWarning } from "../types.js"

export type OoxmlKind = "docx" | "xlsx" | "pptx"

/** 파서가 찾는 주 파트 이름 */
const MAIN: Record<OoxmlKind, string> = { docx: "word/document.xml", xlsx: "xl/workbook.xml", pptx: "ppt/presentation.xml" }
const KINDS = Object.keys(MAIN) as OoxmlKind[]

/** 주 파트의 관계로 찾는 파트: 관계 형식의 끝 이름 → [파서가 찾는 이름, 경고에 적을 이름] */
const PARTS: Record<OoxmlKind, Record<string, [name: string, label: string]>> = {
  docx: {
    styles: ["word/styles.xml", "스타일(제목·번호)"],
    numbering: ["word/numbering.xml", "번호 매기기"],
    footnotes: ["word/footnotes.xml", "각주"],
    endnotes: ["word/endnotes.xml", "미주"],
    comments: ["word/comments.xml", "메모"],
  },
  xlsx: {
    styles: ["xl/styles.xml", "서식(날짜)"],
    sharedStrings: ["xl/sharedStrings.xml", "공유 문자열(칸 글)"],
  },
  pptx: {},
}

/** 압축 해제 사전 검사가 합계에서 빼고 세는 그림·개체 폴더. 그 파트를 다른 이름으로 찾게 하면 상한 밖에서 XML 로 풀린다 */
const MEDIA_RE = /^(?:word|ppt)\/(?:media|embeddings)\//

/** 파트 기준 상대 경로 → ZIP 경로 */
function resolveTarget(dir: string, target: string): string {
  let path = target.replace(/\\/g, "/")
  try { path = decodeURIComponent(path) } catch { /* 퍼센트 표기가 아닌 % */ }
  const out = path.startsWith("/") ? [] : dir.split("/")
  for (const seg of path.split("/")) {
    if (seg === "..") out.pop()
    else if (seg && seg !== ".") out.push(seg)
  }
  return out.filter(Boolean).join("/")
}

const dirOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")))
const relsPath = (part: string): string => { const dir = dirOf(part); return `${dir ? `${dir}/` : ""}_rels/${part.slice(part.lastIndexOf("/") + 1)}.rels` }

/** part 의 문서 안 관계. 없거나 읽지 못하면 빈 목록(파서가 같은 파일을 읽으며 경고한다) */
async function readTargets(zip: JSZip, part: string): Promise<Array<{ type: string; raw: string; path: string }>> {
  const file = zip.file(relsPath(part))
  if (!file) return []
  try {
    const doc = new DOMParser().parseFromString(stripDtd(await readZipEntry(file, "xml")), "text/xml")
    return childrenByLocalName(doc.documentElement, "Relationship").flatMap(rel => {
      const raw = rel.getAttribute("Target") ?? ""
      if (!raw || rel.getAttribute("TargetMode") === "External") return []
      const type = rel.getAttribute("Type") ?? ""
      return [{ type: type.slice(type.lastIndexOf("/") + 1), raw, path: resolveTarget(dirOf(part), raw) }]
    })
  } catch {
    return []
  }
}

/** 실제 파트를 파서가 찾는 이름으로도 찾게 한다. main 은 패키지 관계가 가리키는 본문 파트, missing 은 관계는 있는데 파일에 없는 파트 */
async function linkParts(zip: JSZip): Promise<{ kind?: OoxmlKind; main?: string; missing: Array<{ label: string; path: string }> }> {
  for (const [name, file] of Object.entries(zip.files)) {
    const clean = name.replace(/\\/g, "/").replace(/^\/+/, "")
    if (clean && clean !== name && !zip.files[clean]) {
      zip.files[clean] = Object.assign(Object.create(Object.getPrototypeOf(file)) as JSZip.JSZipObject, file, { name: clean })
    }
  }
  const byLower = new Map(Object.keys(zip.files).map(n => [n.toLowerCase(), n]))
  const find = (path: string): string | undefined => zip.files[path] ? path : byLower.get(path.toLowerCase())
  const link = (name: string, real: string): void => {
    if (name !== real && (MEDIA_RE.test(name) || !MEDIA_RE.test(real))) zip.files[name] = zip.files[real]
  }
  // 관계 파일도 파트 이름의 대소문자와 다를 수 있다: 시트 Sheet1.xml 의 관계가 _rels/sheet1.xml.rels 로 든 통합 문서에서 차트·그림·메모가 빠졌다
  for (const name of Object.keys(zip.files)) {
    const rels = name.endsWith(".rels") ? undefined : find(relsPath(name))
    if (rels) link(relsPath(name), rels)
  }

  const root = (await readTargets(zip, "")).find(r => r.type === "officeDocument")
  const main = root && find(root.path)
  const kind = KINDS.find(k => main ? /\.xml$/i.test(main) && main.toLowerCase().startsWith(`${dirOf(MAIN[k])}/`) : find(MAIN[k]))
  const missing: Array<{ label: string; path: string }> = []
  if (!kind) return { main, missing }
  const real = main ?? find(MAIN[kind])!
  const rels = find(relsPath(real))
  link(MAIN[kind], real)
  if (rels) link(relsPath(MAIN[kind]), rels)

  for (const { type, raw, path } of await readTargets(zip, MAIN[kind])) {
    const part = Object.hasOwn(PARTS[kind], type) ? PARTS[kind][type] : undefined
    const found = find(path)
    if (!found || (part && MEDIA_RE.test(found))) {
      if (part) missing.push({ label: part[1], path })
      continue
    }
    if (part) link(part[0], found)
    for (const name of [path, `${dirOf(MAIN[kind])}/${raw}`]) if (!zip.files[name]) link(name, found)
  }
  return { kind, main, missing }
}

/** 관례 이름이 없는 ZIP 이 OOXML 문서인지 관계로 가른다. OOXML 이 아니면 undefined */
export async function ooxmlKind(zip: JSZip): Promise<OoxmlKind | "unsupported-ooxml" | undefined> {
  const { kind, main } = await linkParts(zip)
  if (kind || !zip.file("[Content_Types].xml")) return kind
  // 본문 파트가 빠진 문서는 폴더로 가른다(무엇이 없는지는 파서가 알린다). 본문이 XML 이 아닌 XLSB 등은 읽지 않는 형식이다
  const names = Object.keys(zip.files)
  return (main ? undefined : KINDS.find(k => names.some(n => n.startsWith(`${dirOf(MAIN[k])}/`)))) ?? "unsupported-ooxml"
}

/**
 * 끝이 잘린 ZIP 안에 압축 없이 든 다른 ZIP(첨부 문서)의 끝 표지가 남았는지. JSZip 은 그 안쪽 ZIP 을 문서로 연다
 * (95% 에서 자른 DOCX 가 첨부 문서의 글 357자로 경고 없이 성공했다). 파일은 지역 헤더로 시작하는데 끝 표지가 가리키는
 * 중앙 디렉터리는 앞에 다른 바이트가 붙은 자리에 있다
 */
export function readsInnerZip(buffer: ArrayBuffer): boolean {
  const raw = Buffer.from(buffer) // detectZipFormat 에 Buffer 를 넘기는 호출도 있어 DataView 로 읽지 않는다
  const isAt = (pos: number, signature: number): boolean => pos >= 0 && pos + 4 <= raw.length && raw.readUInt32LE(pos) === signature
  const end = raw.lastIndexOf("PK\x05\x06", undefined, "latin1")
  if (!isAt(0, 0x04034b50) || end < 0 || end + 22 > raw.length) return false
  const at = raw.readUInt32LE(end + 16)
  const start = end - raw.readUInt32LE(end + 12) - at
  return start > 0 && isAt(start + at, 0x02014b50) && !isAt(at, 0x02014b50)
}

/** DOCX·XLSX·PPTX 를 연다. 열 수 없는 ZIP 은 까닭을 적은 오류로, 관계는 있는데 파일에 없는 파트는 경고로 알린다 */
export async function openOoxml(buffer: ArrayBuffer, kind: OoxmlKind, warnings: ParseWarning[]): Promise<JSZip> {
  const name = kind.toUpperCase()
  let zip: JSZip | undefined
  try {
    if (!readsInnerZip(buffer)) zip = await JSZip.loadAsync(buffer)
  } catch (err) {
    if (err instanceof Error && /encrypted zip/i.test(err.message)) throw new KordocError(`암호화된 ZIP 이라 ${name} 를 열 수 없습니다`)
  }
  if (!zip) throw new KordocError(`${name} 파일이 끝까지 저장되지 않았거나 손상되어 복구할 수 없습니다. 원본을 다시 받아 시도하세요`)
  for (const { label, path } of (await linkParts(zip)).missing) {
    warnings.push({ code: "PARTIAL_PARSE", message: `${name} ${label} 파트가 파일에 없어 그 내용 없이 읽었습니다: ${path}` })
  }
  return zip
}
