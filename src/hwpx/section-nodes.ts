/**
 * 섹션 워커(section-walker.ts)가 쓰는 말단 판독 도우미 — 재귀 클러스터(walkSection ↔ extractParagraphInfo …)를 다시 부르지 않는
 * 요소 판정(kordoc 마커 칸·쪽 번호 autoNum·개체 하위·인라인 표)·fieldBegin 매개변수(누름틀 안내문·하이퍼링크·메모)·양식 단추 글.
 */

import { editText, formButtonLabel, pushButtonText } from "../shared/form-object.js"
import { clickHereCommandGuide, firstCommandToken, linkFieldHref } from "../shared/field-command.js"
import type { IRSpan, MemoNote } from "../types.js"
import { findChildByLocalName, MAX_XML_DEPTH, type WalkCtx } from "./parser-shared.js"
import { childrenByLocalName, elementChildren, localName } from "../shared/xml.js"

/** tbl 하위에서 __kordoc_ 마커 셀 탐색 (중첩표 안까지는 내려가지 않음) */
export function findKordocMarkedCell(el: Node, depth: number): { cell: Element; name: string } | null {
  if (depth > 6) return null
  const children = el.childNodes
  if (!children) return null
  for (let i = 0; i < children.length; i++) {
    const ch = children[i] as Element
    if (ch.nodeType !== 1) continue
    const tag = (ch.tagName || ch.localName || "").replace(/^[^:]+:/, "")
    if (tag === "tc") {
      const name = ch.getAttribute("name") || ""
      if (name.startsWith("__kordoc_")) return { cell: ch, name }
      continue // 셀 내부(중첩표)는 탐색하지 않음 — 최상위 표의 셀만
    }
    if (tag === "tbl" && depth > 0) continue // 중첩표 진입 금지
    const found = findKordocMarkedCell(ch, depth + 1)
    if (found) return found
  }
  return null
}

/** 머리말/꼬리말 subList에 페이지 번호 autoNum(numType=PAGE)이 있는지 검사 */
export function hasPageAutoNum(el: Node, depth = 0): boolean {
  if (depth > 10) return false
  const children = el.childNodes
  if (!children) return false
  for (let i = 0; i < children.length; i++) {
    const ch = children[i] as Element
    if (ch.nodeType !== 1) continue
    const tag = (ch.tagName || ch.localName || "").replace(/^[^:]+:/, "")
    if (tag === "autoNum" && ch.getAttribute?.("numType") === "PAGE") return true
    if (hasPageAutoNum(ch, depth + 1)) return true
  }
  return false
}

/** 개체 요소 태그 — 빈 문단 보존(#57) 제외 판정용. walkParagraphChildren이 별도 방출하는 것들 */
export const OBJECT_TAGS = new Set(["tbl", "pic", "shape", "drawingObject", "drawText"])

/** 문단 하위에 표·그림·글상자 등 개체가 있는지 — 있으면 "빈 문단"이 아니라 개체 문단 (#57) */
export function hasObjectDescendant(node: Node, depth = 0): boolean {
  if (depth > MAX_XML_DEPTH) return false
  const kids = node.childNodes
  if (!kids) return false
  for (let i = 0; i < kids.length; i++) {
    const ch = kids[i] as Element
    if (ch.nodeType !== 1) continue
    const tag = (ch.tagName || ch.localName || "").replace(/^[^:]+:/, "")
    if (OBJECT_TAGS.has(tag)) return true
    if (hasObjectDescendant(ch, depth + 1)) return true
  }
  return false
}

/**
 * 글자취급(treatAsChar) 인라인 표 여부 — <hp:pos treatAsChar="1"> (#49/#50).
 * inline 표만 같은 줄 텍스트와 문서 순서로 읽는다 (reflow 개체 흐름 모델과 동일 구분)
 */
export function isInlineTbl(tbl: Element): boolean {
  return findChildByLocalName(tbl, "pos")?.getAttribute("treatAsChar") === "1"
}

/** 양식 선택 상자(☐/☑)·라디오 단추(○/●)의 보이는 글: HWP5 양식 개체와 같은 규칙(shared/form-object.ts) */
export function formButtonText(el: Element, radio: boolean): string {
  const width = Number(findChildByLocalName(el, "sz")?.getAttribute("width") ?? 0)
  return formButtonLabel(el.getAttribute("value") === "CHECKED", radio, width, el.getAttribute("caption") ?? "")
}

/** 명령 단추 이름, 콤보 상자에서 고른 글(없으면 첫 항목), 암호 칸의 글. 찍지 않는 단추·콤보(printable 0)는 빈 글 */
export function formFieldText(el: Element, tag: string): string {
  if (tag === "edit") return editText(findChildByLocalName(el, "text")?.textContent ?? "", el.getAttribute("passwordChar") ?? "")
  if (el.getAttribute("printable") === "0") return ""
  if (tag === "btn") return pushButtonText(el.getAttribute("caption") ?? "")
  const item = findChildByLocalName(el, "listItem")
  return el.getAttribute("selectedValue") || item?.getAttribute("displayText") || item?.getAttribute("value") || ""
}

/** 누름틀 안내문 구간 표지 — 문단 글 정리(공백 붕괴·링크 삽입·절단)를 거친 뒤 span 으로 가른다 */
export const PH_OPEN = "\x1C"
export const PH_CLOSE = "\x1D"

/**
 * 미기입 누름틀의 안내문 — CLICK_HERE 이고 수정 안 됨(dirty≠1)일 때만. 이런 필드의 값 자리 글이 안내문과
 * 같으면 한컴은 화면에만 흐리게 보이고 인쇄하지 않는다(한컴 PDF 실측, HWP5 body.ts 수정 비트 규칙과 같은 판정).
 * 안내문은 stringParam Direction, 없으면 Command 의 안내문(shared/field-command.ts).
 */
export function clickHereGuide(fieldBegin: Element): string | undefined {
  if ((fieldBegin.getAttribute("type") || "").toUpperCase() !== "CLICK_HERE") return undefined
  if (fieldBegin.getAttribute("dirty") === "1") return undefined
  const children = findChildByLocalName(fieldBegin, "parameters")?.childNodes
  if (!children) return undefined
  let fromCommand: string | undefined
  for (let i = 0; i < children.length; i++) {
    const ch = children[i] as Element
    if (ch.nodeType !== 1) continue
    const tag = (ch.tagName || ch.localName || "").replace(/^[^:]+:/, "")
    if (tag !== "stringParam") continue
    const name = ch.getAttribute("name")
    if (name === "Direction") return ch.textContent || undefined
    if (name === "Command") fromCommand = clickHereCommandGuide(ch.textContent || "")
  }
  return fromCommand
}

/** fieldBegin이 HYPERLINK면 그 주소 (살균 포함). stringParam Path 의 주소, Path 없이 저장된 필드는 HWP 처럼 Command 의 첫 토큰 */
export function extractHyperlinkHref(fieldBegin: Element): string | undefined {
  if ((fieldBegin.getAttribute("type") || "").toUpperCase() !== "HYPERLINK") return undefined
  const params = findChildByLocalName(fieldBegin, "parameters")
  if (!params) return undefined
  const children = params.childNodes
  if (!children) return undefined
  let fromCommand: string | undefined
  for (let i = 0; i < children.length; i++) {
    const ch = children[i] as Element
    if (ch.nodeType !== 1) continue
    const tag = (ch.tagName || ch.localName || "").replace(/^[^:]+:/, "")
    if (tag !== "stringParam") continue
    const name = ch.getAttribute("name")
    if (name === "Command") fromCommand = linkFieldHref(firstCommandToken(ch.textContent || ""))
    const href = name === "Path" ? linkFieldHref(ch.textContent || "") : undefined
    if (href) return href
  }
  return fromCommand
}

/** 변경추적 삭제 구간 내부 여부 */
export function isInDeletedRange(ctx?: WalkCtx): boolean {
  return (ctx?.shared.track.deleteDepth ?? 0) > 0
}

/** 글을 내지 않는 제어 요소(단 정의·쪽 번호 위치·책갈피 등). 구역 첫 run 이 구역 정의와 함께 나른다 */
const SILENT_CTRL = new Set(["colPr", "pageNum", "pageNumCtrl", "pageHiding", "newNum", "bookmark", "indexmark"])

/** run 의 자식이 글(hp:t)·조판 캐시뿐인지 — 첨자 감싸기 대상. 구역 정의(secPr)와 글 없는 제어(단 정의 등)만 든 ctrl 은 글 자리를
 *  바꾸지 않아 함께 둔다: 종전엔 첫 문단 첫 run 이 구역 정의와 첨자 글을 함께 나르면 "<sup>1)</sup> 주석" 이 "1) 주석" 이었다 */
export function runHasOnlyText(run: Element): boolean {
  const kids = run.childNodes
  for (let i = 0; i < (kids?.length ?? 0); i++) {
    const k = kids![i] as Element
    if (k.nodeType !== 1) continue
    const t = (k.tagName || k.localName || "").replace(/^[^:]+:/, "")
    if (t === "t" || t === "linesegarray" || t === "secPr") continue
    if (t !== "ctrl") return false
    const ck = k.childNodes
    for (let j = 0; j < (ck?.length ?? 0); j++) {
      const c = ck![j] as Element
      if (c.nodeType === 1 && !SILENT_CTRL.has((c.tagName || c.localName || "").replace(/^[^:]+:/, ""))) return false
    }
  }
  return true
}

/** run 의 글(hp:t)에 글자를 더하거나 표시만 하는 요소뿐인지. 필드 경계처럼 문단 안 글 위치를 적는 요소(비표준)가 없으면 이 run 만 따로 읽어도 된다 */
export function runTextIsFlat(run: Element): boolean {
  return childrenByLocalName(run, "t").every(t => elementChildren(t).every(e =>
    !e.firstChild && /^(?:tab|br|lineBreak|[fh]wSpace|nbSpace|hyphen|titleMark|(?:markpen|insert|delete)(?:Begin|End))$/.test(localName(e))))
}

/** 자동번호 접두가 붙은 문단이면 접두를 평문 span 으로 앞에 — span 을 이으면 블록 글과 같다 */
export function withPrefixSpan(spans: IRSpan[], prefix?: string): IRSpan[] {
  return prefix ? [{ text: prefix + " " }, ...spans] : spans
}

export function stripPlaceholderMarks(s: string): string {
  return s.includes(PH_OPEN) || s.includes(PH_CLOSE) ? s.replace(/[\x1C\x1D]/g, "") : s
}

/**
 * fieldBegin 이 메모(type MEMO)면 작성자·시각·번호와 메모 글(안쪽 subList 문단, 문단 글은 paraText). 붙은 글·문단은 fieldEnd 에서 (#180)
 */
export function memoOf(fieldBegin: Element, paraText: (p: Element) => string): Pick<MemoNote, "text" | "author" | "createdAt" | "number"> | undefined {
  if ((fieldBegin.getAttribute("type") || "").toUpperCase() !== "MEMO") return undefined
  const params: Record<string, string> = {}
  const kids = findChildByLocalName(fieldBegin, "parameters")?.childNodes
  for (let i = 0; i < (kids?.length ?? 0); i++) {
    const ch = kids![i] as Element
    if (ch.nodeType === 1 && ch.getAttribute("name")) params[ch.getAttribute("name")!] = (ch.textContent || "").trim()
  }
  // 메모 글: subList 문단마다 글만 (문단 머리 번호를 풀지 않는다: 본문 번호 카운터를 건드리지 않게)
  const lines: string[] = []
  const kids2 = findChildByLocalName(fieldBegin, "subList")?.childNodes
  for (let i = 0; i < (kids2?.length ?? 0); i++) {
    const p = kids2![i] as Element
    if (p.nodeType !== 1 || (p.tagName || p.localName || "").replace(/^[^:]+:/, "") !== "p") continue
    const t = paraText(p)
    if (t) lines.push(t.replace(/\\([$<])/g, "$1"))
  }
  const num = Number(params.Number)
  const memo: Pick<MemoNote, "text" | "author" | "createdAt" | "number"> = { text: lines.join("\n") }
  if (params.Author) memo.author = params.Author
  if (params.CreateDateTime) memo.createdAt = params.CreateDateTime
  if (params.Number !== undefined && Number.isFinite(num)) memo.number = num
  return memo
}

/** 숨은 설명 글: 문단(칸·글상자 안 문단 포함)마다 한 줄. 줄 나누기와 빈칸은 HWP5 nestedText 와 같다 */
export function hiddenCommentText(el: Element): string {
  const lines: string[] = []
  const walk = (node: Node, line: { text: string }, depth: number): void => {
    if (depth > MAX_XML_DEPTH) return
    for (let i = 0; i < (node.childNodes?.length ?? 0); i++) {
      const ch = node.childNodes[i] as Element
      if (ch.nodeType === 3 || ch.nodeType === 4) {
        if ((node as Element).localName?.replace(/^[^:]+:/, "") === "t") line.text += ch.nodeValue ?? ""
        continue
      }
      if (ch.nodeType !== 1) continue
      const tag = (ch.tagName || ch.localName || "").replace(/^[^:]+:/, "")
      if (tag !== "p") {
        if (/^(?:tab|br|lineBreak|fwSpace|hwSpace|nbSpace)$/.test(tag)) line.text += " "
        walk(ch, line, depth + 1)
        continue
      }
      const own = { text: "" }
      const at = lines.push("") - 1
      walk(ch, own, depth + 1)
      lines[at] = own.text.replace(/\s+/g, " ").trim()
    }
  }
  walk(el, { text: "" }, 0)
  return lines.filter(Boolean).join("\n")
}
