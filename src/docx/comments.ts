/**
 * DOCX 메모(word/comments.xml) → MemoNote. 붙은 글은 본문 w:commentRangeStart ~ w:commentRangeEnd 사이 글, 문단은 범위가 시작한
 * 문단 글. 범위 표시가 없는 메모(w:commentReference 만)는 붙은 글이 비고 문단만. HWP·HWPX 메모(#180)와 같은 꼴
 */
import { localName } from "../shared/xml.js"
import { isRemoved } from "./xml.js"
import type { MemoNote } from "../types.js"

const attr = (el: Element, name: string): string | null => {
  for (let i = 0; i < el.attributes.length; i++) if (el.attributes[i].localName === name) return el.attributes[i].value
  return null
}

/** w:p 글(w:t 이음, w:tab 은 공백). 글상자 문단(w:txbxContent)은 따로 세는 문단이고 mc:Fallback 은 mc:Choice 의 사본이라 들지 않는다
 *  (들면 글상자 글이 바깥 문단 글에 Choice·Fallback 두 벌, 글상자 문단으로 또 한 벌 나왔다) */
function paraText(p: Element): string {
  let out = ""
  const walk = (e: Element) => {
    for (const c of Array.from(e.childNodes)) {
      if (c.nodeType !== 1 || isRemoved(c as Element)) continue
      const n = localName(c as Element)
      if (n === "t") out += (c as Element).textContent ?? ""
      else if (n === "tab") out += " "
      // w:pPr/w:tabs 의 w:tab 은 탭 위치 정의다 (글자가 아니다)
      else if (n !== "delText" && n !== "instrText" && n !== "tabs" && n !== "txbxContent" && n !== "Fallback") walk(c as Element)
    }
  }
  walk(p)
  return out
}

/** 메모 안 문단(글상자 문단 포함, mc:Fallback 사본 아래는 빼고) 문서 차례 */
function commentParagraphs(c: Element): Element[] {
  const out: Element[] = []
  const walk = (e: Element) => {
    for (const k of Array.from(e.childNodes)) {
      if (k.nodeType !== 1) continue
      const n = localName(k as Element)
      if (n === "Fallback") continue
      if (n === "p") out.push(k as Element)
      walk(k as Element)
    }
  }
  walk(c)
  return out
}

export function docxComments(commentsXml: Document, body: Element): MemoNote[] {
  const meta = new Map<string, { text: string; author?: string; createdAt?: string }>()
  for (const c of [...commentsXml.getElementsByTagName("*")].filter(e => localName(e) === "comment")) {
    const id = attr(c, "id")
    if (id === null) continue
    const text = commentParagraphs(c).map(paraText).map(s => s.trim()).filter(Boolean).join("\n")
    if (!text) continue
    const author = attr(c, "author") ?? undefined, date = attr(c, "date") ?? undefined
    meta.set(id, { text, ...(author ? { author } : {}), ...(date ? { createdAt: date } : {}) })
  }
  if (!meta.size) return []
  // 본문을 문서 순서로 걸으며 열린 범위가 있는 동안의 글을 조각으로 모은다. 범위는 시작·끝 자리만 들고 다 걸은 뒤 한 번 이은 글에서
  // 자른다: 범위마다 글을 따로 이으면 열린 범위 수 × 글 길이였다. 문단 글도 문단마다 한 번만 만든다(메모마다 다시 만들면 메모 수 × 문단 길이)
  const open = new Map<string, { start: number; para: Element | null; offset: number }>()
  const found = new Map<string, { start: number; end: number; paragraph: string; offset: number }>()
  const order: string[] = []
  const paraTexts = new Map<Element, string>()
  const textOf = (p: Element): string => {
    let s = paraTexts.get(p)
    if (s === undefined) paraTexts.set(p, s = paraText(p))
    return s
  }
  const pieces: string[] = []
  let size = 0
  const add = (t: string) => { if (open.size) { pieces.push(t); size += t.length } }
  let para: Element | null = null, paraPos = 0
  const walk = (e: Element) => {
    for (const c of Array.from(e.childNodes)) {
      if (c.nodeType !== 1 || isRemoved(c as Element)) continue
      const el = c as Element, n = localName(el)
      if (n === "p") { const prev = para, prevPos = paraPos; para = el; paraPos = 0; walk(el); para = prev; paraPos = prevPos; continue }
      if (n === "commentRangeStart") { const id = attr(el, "id"); if (id !== null && meta.has(id)) open.set(id, { start: size, para, offset: paraPos }) }
      else if (n === "commentRangeEnd" || n === "commentReference") {
        const id = attr(el, "id")
        if (id === null || !meta.has(id) || found.has(id)) continue
        const o = open.get(id)
        found.set(id, { start: o?.start ?? size, end: size, paragraph: o?.para ? textOf(o.para) : para ? textOf(para) : "", offset: o?.offset ?? 0 })
        order.push(id)
        open.delete(id)
      } else if (n === "t") {
        const t = el.textContent ?? ""
        add(t)
        paraPos += t.length
      } else if (n === "tab") {
        // paraText 가 탭을 공백 하나로 적으므로 offset 도 한 글자로 센다 (안 세면 탭 뒤 메모 자리가 탭 수만큼 앞으로 밀렸다)
        add(" ")
        paraPos += 1
      } else if (n !== "delText" && n !== "instrText" && n !== "tabs" && n !== "Fallback") walk(el) // Fallback 은 Choice 의 사본
    }
  }
  walk(body)
  const all = pieces.join("")
  return order.map(id => ({ ...meta.get(id)!, ...found.get(id)! })).map(m => ({ text: m.text, anchor: all.slice(m.start, m.end).trim(), paragraph: m.paragraph, offset: m.offset, ...(m.author ? { author: m.author } : {}), ...(m.createdAt ? { createdAt: m.createdAt } : {}) }))
}
