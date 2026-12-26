/** ODT 글자 스타일: 숨김·첨자·기호 글꼴 (parser.ts 에서 나눔) */

import { wrapScript, type ScriptKind } from "../script-tags.js"
import { elementChildren } from "../shared/xml.js"
import { sanitizePua } from "../table/md-escape.js"
import { symbolChar } from "../docx/symbol-font.js"
import { child, NS, OFFICE, STYLE, TEXT } from "./common.js"

const FO = NS + "xsl-fo-compatible:1.0"

/**
 * 글자 숨김을 정하는 스타일 — style:text-properties 의 text:display, 부모 스타일에서 물려받는다.
 * text 는 글자 스타일 이름 → 숨김(true)·보임(false), paragraph 는 숨기는 문단 스타일 이름.
 */
export interface HiddenStyles {
  text: Map<string, boolean>
  paragraph: Set<string>
}

export function readHiddenStyles(...roots: (Element | undefined)[]): HiddenStyles {
  const declared = new Map<string, { display?: boolean; parent: string }>()
  for (const root of roots) {
    if (!root || root.namespaceURI !== OFFICE) continue
    for (const group of elementChildren(root)) {
      if (group.namespaceURI !== OFFICE || !["styles", "automatic-styles"].includes(group.localName)) continue
      for (const el of elementChildren(group)) {
        if (el.namespaceURI !== STYLE || el.localName !== "style") continue
        const family = el.getAttributeNS(STYLE, "family")
        const name = el.getAttributeNS(STYLE, "name")
        if ((family !== "text" && family !== "paragraph") || !name) continue
        const display = child(el, STYLE, "text-properties")?.getAttributeNS(TEXT, "display")
        declared.set(`${family}:${name}`, {
          display: display === "none" ? false : display === "true" ? true : undefined,
          parent: el.getAttributeNS(STYLE, "parent-style-name") ?? "",
        })
      }
    }
  }
  const hidden: HiddenStyles = { text: new Map(), paragraph: new Set() }
  // 스타일마다 찾은 값을 기억해 사슬의 각 단을 한 번만 읽는다. 스타일마다 사슬을 처음부터 다시 읽으면 n 단 사슬이 n²/2 번이었다(2만 단 104KB 25초)
  const resolved = new Map<string, boolean | undefined>()
  for (const key of declared.keys()) {
    const [family, name] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)]
    const path: string[] = []
    const onPath = new Set<string>()
    let value: boolean | undefined
    // 부모 사슬을 따라 처음 정해진 값을 쓴다. 없는 부모·고리에서 멈춘다.
    for (let at: string | undefined = key; at !== undefined;) {
      if (resolved.has(at)) { value = resolved.get(at); break }
      const style = declared.get(at)
      if (!style || onPath.has(at)) break
      path.push(at)
      onPath.add(at)
      if (style.display !== undefined) { value = style.display; break }
      at = style.parent ? `${family}:${style.parent}` : undefined
    }
    for (const step of path) resolved.set(step, value)
    if (value === undefined) continue
    if (family === "text") hidden.text.set(name, !value)
    else if (!value) hidden.paragraph.add(name)
  }
  return hidden
}

/**
 * 글자 스타일 이름 → 첨자(style:text-position "super 58%"·"sub 58%"·"33% 58%"). 숨김처럼 부모 스타일에서 물려받는다.
 * null 은 보통 위치("0% 100%")로 바깥 span 의 첨자를 끈다
 */
export function readScriptStyles(...roots: (Element | undefined)[]): Map<string, ScriptKind | null> {
  const declared = new Map<string, { position?: ScriptKind | null; parent: string }>()
  for (const root of roots) {
    if (!root || root.namespaceURI !== OFFICE) continue
    for (const group of elementChildren(root)) {
      if (group.namespaceURI !== OFFICE || !["styles", "automatic-styles"].includes(group.localName)) continue
      for (const el of elementChildren(group)) {
        if (el.namespaceURI !== STYLE || el.localName !== "style" || el.getAttributeNS(STYLE, "family") !== "text") continue
        const name = el.getAttributeNS(STYLE, "name")
        if (!name) continue
        const position = child(el, STYLE, "text-properties")?.getAttributeNS(STYLE, "text-position")
        declared.set(name, { position: position ? textPosition(position) : undefined, parent: el.getAttributeNS(STYLE, "parent-style-name") ?? "" })
      }
    }
  }
  // 사슬의 각 단은 한 번만 읽는다(readHiddenStyles 와 같다)
  const resolved = new Map<string, ScriptKind | null | undefined>()
  const out = new Map<string, ScriptKind | null>()
  for (const name of declared.keys()) {
    const path: string[] = []
    const onPath = new Set<string>()
    let value: ScriptKind | null | undefined
    for (let at: string | undefined = name; at !== undefined;) {
      if (resolved.has(at)) { value = resolved.get(at); break }
      const style = declared.get(at)
      if (!style || onPath.has(at)) break
      path.push(at)
      onPath.add(at)
      if (style.position !== undefined) { value = style.position; break }
      at = style.parent || undefined
    }
    for (const step of path) resolved.set(step, value)
    if (value !== undefined) out.set(name, value)
  }
  return out
}

/** style:text-position 첫 값: super·sub 또는 기준선에서 올린 비율(음수는 내림). 둘째 값(글자 크기)이 100% 면 첨자가 아니라 자리만 조금 옮긴
 *  보통 글이다: Word 의 글자 위치(w:position)를 LibreOffice 가 "7% 100%" 로 적어, 표 칸 글이 통째로 <sup> 로 나왔다 */
function textPosition(value: string): ScriptKind | null {
  const [head, size] = value.trim().split(/\s+/)
  if (head === "super") return "sup"
  if (head === "sub") return "sub"
  if (parseFloat(size) >= 100) return null
  const shift = parseFloat(head)
  return shift > 0 ? "sup" : shift < 0 ? "sub" : null
}

/** 글자 스타일 이름 → 기호 글꼴 이름(Symbol·Wingdings·Webdings). LibreOffice 는 기호 글자를 그 글꼴을 적은 자동 스타일의 span 에 둔다 */
export function readSymbolFonts(...roots: (Element | undefined)[]): Map<string, string> {
  const out = new Map<string, string>()
  for (const root of roots) {
    for (const group of root ? elementChildren(root) : []) {
      if (group.namespaceURI !== OFFICE || !["styles", "automatic-styles"].includes(group.localName)) continue
      for (const el of elementChildren(group)) {
        const props = el.namespaceURI === STYLE && el.localName === "style" ? child(el, STYLE, "text-properties") : undefined
        const font = (props?.getAttributeNS(FO, "font-family") || props?.getAttributeNS(STYLE, "font-name") || "").replace(/^['"]|['"]$/g, "")
        if (/^(?:symbol|wingdings|webdings)/i.test(font)) out.set(el.getAttributeNS(STYLE, "name") ?? "", font)
      }
    }
  }
  return out
}

/** 기호 글꼴 글자(U+F020~F0FF)와 한컴 기호(보조 사용자 영역)를 유니코드로: DOCX·HWPX 와 같은 표를 쓴다. 블록이 preserveWhitespace 라
 *  렌더러의 글 정리(sanitizeText)를 지나지 않아 읽을 수 없는 글자가 그대로 나왔다 */
export function symbolGlyphs(text: string, font: string | undefined): string {
  if (!/[\uE000-\uF8FF\uDB80-\uDBFF]/.test(text)) return text
  return sanitizePua(font ? text.replace(/[\uf020-\uf0ff]/g, c => symbolChar(font, c.charCodeAt(0).toString(16))) : text)
}

/**
 * 첨자 표지의 "<" 자리. 문단 끝 escapeLiteralTags(span 경계에서 나뉜 원문 글자 "<sub>" 까지)가 파서 표지를 건드리지 않게
 * 표지에는 이 글자를 쓰고 이스케이프 뒤 "<" 로 바꾼다. U+FFFE·U+FFFF 는 XML 글자가 아니라 원문에서 걷는다
 */
export const SCRIPT_LT = "\uFFFE"
export function markScript(text: string, kind: ScriptKind): string {
  return wrapScript(text.replace(/</g, "\uFFFF"), kind).replace(/</g, SCRIPT_LT).replace(/\uFFFF/g, "<")
}
