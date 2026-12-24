/**
 * XLSX 칸 메모(xl/commentsN.xml, 시트 관계 type .../comments) → MemoNote. HWP·HWPX 메모(#180)와 같은 꼴이라 결과 `memos` 와
 * `memos` 옵션의 끝 "메모" 절을 같이 쓴다. 붙은 글은 그 칸 글(없으면 칸 주소), 문단도 칸 글.
 * 스레드 댓글(xl/threadedComments, [MS-XLSX] 2.1.17)은 댓글·답글마다 메모 하나로 읽는다.
 */
import type JSZip from "jszip"
import { DOMParser } from "../xml/dom.js"
import { localName } from "../shared/xml.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { stripDtd } from "../utils.js"
import { firstRead, readRels, resolvePart, type SheetPartReads } from "./sheet-charts.js"
import { decodeXstring } from "./xstring.js"
import type { MemoNote } from "../types.js"

/** "B12" → [행, 열] (0부터) */
function cellRef(ref: string): [number, number] | null {
  const m = /^([A-Z]{1,3})(\d+)$/.exec(ref.toUpperCase())
  if (!m) return null
  let col = 0
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64)
  return [Number(m[2]) - 1, col - 1]
}

const textOf = (el: Element): string => {
  // 메모 글 = 모든 t 이음(r 마다 서식만 다른 조각). rPh(읽기 표기)는 뺀다
  let out = ""
  const walk = (e: Element) => {
    for (const c of Array.from(e.childNodes)) {
      if (c.nodeType !== 1) continue
      const n = localName(c as Element)
      if (n === "rPh") continue
      if (n === "t") out += decodeXstring((c as Element).textContent ?? "")
      else walk(c as Element)
    }
  }
  walk(el)
  return out.replace(/\r\n?/g, "\n").trim()
}

/** 스레드 댓글 하나 ([MS-XLSX] 2.6.205 CT_ThreadedComment) */
interface ThreadedComment {
  ref: string
  parent: string
  text: string
  author?: string
  createdAt?: string
}

const elements = (doc: Document, name: string): Element[] => [...doc.getElementsByTagName("*")].filter(e => localName(e) === name)

/** GUID 는 대소문자를 가리지 않고 견준다 */
const guid = (el: Element, name: string): string => (el.getAttribute(name) ?? "").trim().toLowerCase()

/** 스레드 댓글 작성자: 통합 문서 관계 .../person 파트의 person@id → displayName ([MS-XLSX] 2.6.203). 읽지 못하면 빈 표(댓글 글은 낸다) */
async function readPersons(zip: JSZip): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  try {
    for (const rel of (await readRels(zip, "xl/workbook.xml")).filter(r => !r.external && /\/person$/.test(r.type))) {
      const file = zip.file(resolvePart("xl/workbook.xml", rel.target))
      if (!file) continue
      const doc = new DOMParser().parseFromString(stripDtd(await readZipEntry(file, "text")), "text/xml")
      for (const p of elements(doc, "person")) {
        const name = decodeXstring(p.getAttribute("displayName") ?? "").trim()
        if (name) out.set(guid(p, "id"), name)
      }
    }
  } catch { /* 작성자 이름만 빠진다 */ }
  return out
}

/** 시트의 스레드 댓글: id → 댓글 (파일에 적힌 차례) */
async function readThreads(zip: JSZip, sheetPath: string, rels: Awaited<ReturnType<typeof readRels>>, reads?: SheetPartReads): Promise<Map<string, ThreadedComment>> {
  const out = new Map<string, ThreadedComment>()
  for (const rel of rels.filter(r => !r.external && /\/threadedComment$/.test(r.type))) {
    const path = resolvePart(sheetPath, rel.target)
    const file = zip.file(path)
    if (!file || !firstRead(reads, "threads", path)) continue
    const doc = new DOMParser().parseFromString(stripDtd(await readZipEntry(file, "text")), "text/xml")
    const found = elements(doc, "threadedComment")
    if (!found.length) continue
    const persons = reads?.persons ?? await readPersons(zip)
    if (reads) reads.persons = persons
    for (const c of found) {
      const id = guid(c, "id")
      const body = [...c.childNodes].find(n => n.nodeType === 1 && localName(n as Element) === "text")
      const text = decodeXstring(body?.textContent ?? "").replace(/\r\n?/g, "\n").trim()
      if (!id || !text || out.has(id)) continue
      const author = persons.get(guid(c, "personId"))
      // dT 는 시간대 표기 없는 UTC 다
      const at = c.getAttribute("dT")?.trim()
      out.set(id, {
        ref: (c.getAttribute("ref") ?? "").trim(), parent: guid(c, "parentId"), text,
        ...(author ? { author } : {}),
        ...(at ? { createdAt: /(?:Z|[+-]\d\d:\d\d)$/i.test(at) ? at : `${at}Z` } : {}),
      })
    }
  }
  return out
}

/** 스레드마다 첫 댓글과 그 답글(파일에 적힌 차례)을 묶는다. 부모가 없는 답글은 제 스레드로 둔다 */
function groupThreads(all: Map<string, ThreadedComment>): Map<string, ThreadedComment[]> {
  const out = new Map<string, ThreadedComment[]>()
  const isReply = (c: ThreadedComment) => c.parent !== "" && all.get(c.parent)?.parent === ""
  for (const [id, c] of all) if (!isReply(c)) out.set(id, [c])
  for (const c of all.values()) if (isReply(c)) out.get(c.parent)!.push(c)
  return out
}

export async function sheetComments(zip: JSZip, sheetPath: string, rows: Map<number, string[]>, reads?: SheetPartReads): Promise<MemoNote[]> {
  const out: MemoNote[] = []
  const rels = await readRels(zip, sheetPath)
  const threads = groupThreads(await readThreads(zip, sheetPath, rels, reads))
  const cellOf = (ref: string): string => {
    const at = cellRef(ref)
    return at ? (rows.get(at[0])?.[at[1]] ?? "").trim() : ""
  }
  const pushThread = (id: string, comments: ThreadedComment[], ref: string): void => {
    threads.delete(id)
    const cell = cellOf(ref)
    for (const { text, author, createdAt } of comments) {
      out.push({ text, anchor: cell || ref, paragraph: cell, offset: 0, ...(author ? { author } : {}), ...(createdAt ? { createdAt } : {}) })
    }
  }
  for (const rel of rels.filter(r => /\/comments$/.test(r.type))) {
    const path = resolvePart(sheetPath, rel.target)
    const file = zip.file(path)
    // 관계 여럿이 같은 메모 파트를 가리키면 한 번만(관계마다 같은 메모를 다시 냈다)
    if (!file || !firstRead(reads, "comments", path)) continue
    const doc = new DOMParser().parseFromString(stripDtd(await readZipEntry(file, "text")), "text/xml")
    const authors = [...doc.getElementsByTagName("*")].filter(e => localName(e) === "author").map(e => (e.textContent ?? "").trim())
    for (const c of [...doc.getElementsByTagName("*")].filter(e => localName(e) === "comment")) {
      const ref = c.getAttribute("ref") ?? ""
      const body = [...c.childNodes].find(n => n.nodeType === 1 && localName(n as Element) === "text") as Element | undefined
      const text = body ? textOf(body) : ""
      if (!text) continue
      const author = authors[Number(c.getAttribute("authorId") ?? -1)]
      // 엑셀은 스레드 댓글마다 옛 엑셀용 사본 메모를 하나 둔다: 작성자가 "tc={스레드 댓글 id}" 이고 글은 "[Threaded comment] Your version of
      // Excel allows you to read…" 안내 뒤에 댓글·답글을 이어 붙인 것이다. 원래 댓글을 읽었으면 그것으로 낸다(못 읽었으면 사본 그대로)
      const id = /^tc=(.+)$/i.exec(author ?? "")?.[1].trim().toLowerCase()
      const thread = id !== undefined ? threads.get(id) : undefined
      if (thread) { pushThread(id!, thread, thread[0].ref || ref); continue }
      const cell = cellOf(ref)
      // 엑셀 옛 메모는 글 첫 줄에 작성자 이름("작성자:")을 굵게 넣는다 — 작성자는 따로 있으니 뗀다
      const body2 = author && text.startsWith(author + ":") ? text.slice(author.length + 1).trim() : text
      if (!body2) continue
      out.push({ text: body2, anchor: cell || ref, paragraph: cell, offset: 0, ...(author ? { author } : {}) })
    }
  }
  // 사본 메모가 없는 스레드
  for (const [id, comments] of [...threads]) pushThread(id, comments, comments[0].ref)
  return out
}
