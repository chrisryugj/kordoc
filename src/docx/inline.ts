/** DOCX 문단 인라인: 각주·미주, OMML 수식, 실행(w:r) 글, 하이퍼링크·필드 코드 (parser.ts 에서 나눔) */

import { escapeLiteralTags, wrapScript, tidyScriptTags, type ScriptKind } from "../script-tags.js"
import { symbolChar, symbolFieldChar } from "./symbol-font.js"
import { eqFieldValue } from "./eq-field.js"
import type { ParseWarning } from "../types.js"
import { sanitizeHref, escapeLinkLabel } from "../utils.js"
import { escapeLiteralDollar } from "../table/builder.js"
import { buttonPieces, type FieldPiece } from "./field-shown.js"
import { ommlElementToLatex, isDisplayMath } from "./equation.js"
import { MATH_SPANS, mathSpan } from "../math-span.js"
import { depthCutWarning, markDepthCut } from "../shared/xml.js"
import type { StyleInfo } from "./parts.js"
import { effectiveChildElements, findElements, getAttr, getChildElements, inlineChildElements, inlineItems, isRemoved, matchesLocal, parseXml } from "./xml.js"

// ─── 각주 파싱 ─────────────────────────────────────────

/** 각주 글 안의 인라인 수집에 넘기는 빈 표: 각주 안 각주 참조는 읽지 않는다 */
const NO_NOTES: Map<string, string> = new Map()

/**
 * 각주(footnotes.xml) 또는 미주(endnotes.xml, kind "endnote" — id 앞에 "e:" 를 붙여 같은 표에 둔다).
 * rels 는 그 파트의 관계(word/_rels/footnotes.xml.rels·endnotes.xml.rels): 각주 안 링크(w:hyperlink r:id)의 주소가 든다.
 * 종전엔 읽지 않아 각주 출처의 주소가 경고 없이 빠졌다
 */
export function parseFootnotes(
  xml: string, warnings?: ParseWarning[], kind: "footnote" | "endnote" = "footnote", rels: Map<string, string> = new Map(),
): Map<string, string> {
  const doc = parseXml(xml, warnings, `word/${kind}s.xml`)
  const notes = new Map<string, string>()
  const fnElements = findElements(doc, kind)
  for (const fn of fnElements) {
    const id = getAttr(fn, "id")
    // 구분선·이어짐 구분선·이어짐 안내는 w:type 으로 가린다(ECMA-376 1부 ST_FtnEdn, 없으면 normal). 번호로 가리면 첫 각주에 0 을 쓰는
    // 문서에서 그 각주 글이 경고 없이 빠졌다. Word 가 구분선에 쓰는 -1·0 은 관례일 뿐이다
    if (!id || (getAttr(fn, "type") ?? "normal") !== "normal") continue
    // 문단마다 본문과 같은 인라인 수집(collectInline → extractRun)으로 — 종전엔 w:t 만 이어 붙여 여러 문단이 한 덩어리로 붙고
    // ("출처: 통계청.자료는 잠정치") 탭·줄 나눔 없는 하이픈·줄바꿈·기호 글꼴 글자가 빠졌으며, 윗주는 위에 단 글까지 들어갔다
    const texts: string[] = []
    // mc:Fallback 은 mc:Choice 글상자의 사본이라 건너뛴다: 각주 안 글상자 글이 두 번 나왔다
    for (const p of findElements(fn, "p", true)) {
      const t = collectInline(p, NO_NOTES, rels).text.replace(/\s*\n\s*/g, " ")
      if (t) texts.push(t)
    }
    notes.set(kind === "endnote" ? `e:${id}` : id, texts.join(" ").trim())
  }
  depthCutWarning(doc, `DOCX word/${kind}s.xml`, warnings)
  return notes
}

// ─── OMML 수집 ────────────────────────────────────────

/**
 * paragraph 내부의 최상위 OMML 엘리먼트(`<m:oMath>` / `<m:oMathPara>`) 수집.
 * `<m:oMathPara>` 안의 중첩 `<m:oMath>` 는 중복 제외.
 */
function collectOmmlRoots(p: Element): Element[] {
  const out: Element[] = []
  // 재귀 대신 스택으로(차례는 같다): 콘텐츠 컨트롤 6,000겹 문단이 호출 스택을 넘겨 문서 전체가 실패했다
  const stack: Array<{ list: ArrayLike<Node>; i: number }> = [{ list: p.childNodes as unknown as ArrayLike<Node>, i: 0 }]
  while (stack.length) {
    const top = stack[stack.length - 1]
    if (top.i >= top.list.length) { stack.pop(); continue }
    const child = top.list[top.i++]
    if (child.nodeType !== 1) continue
    const el = child as Element
    if (isRemoved(el)) continue
    const tag = el.localName || el.tagName?.replace(/^[^:]+:/, "") || ""
    if (tag === "oMath" || tag === "oMathPara") {
      out.push(el)
      // 내부는 재귀하지 않음 (oMathPara 안의 oMath 중복 방지)
    } else if (tag === "txbxContent" || tag === "Fallback") {
      // 텍스트박스 내용은 별도 블록으로 처리되고 mc:Fallback은 mc:Choice의 사본이다.
      // 여기서 재귀하면 같은 수식이 앵커 문단 + 텍스트박스 블록으로 이중/삼중 방출
    } else {
      stack.push({ list: el.childNodes as unknown as ArrayLike<Node>, i: 0 })
    }
  }
  return out
}

// ─── Run 텍스트 추출 ──────────────────────────────────

interface RunResult {
  text: string
  bold: boolean
  italic: boolean
}

/** rPr·trPr 의 켜고 끄는 속성(w:b·w:i·w:vanish·w:tblHeader, ST_OnOff)이 켜졌는가 — 요소가 있고 w:val 이 없거나 0·false·off 가 아닐 때.
 *  `<w:b w:val="0"/>` 은 굵게를 끈다(굵은 제목 스타일 안에서 일부 글만 보통 굵기로 되돌릴 때 Word 가 쓴다) */
export function isOn(rPr: Element | undefined, name: string): boolean {
  const el = rPr ? getChildElements(rPr, name)[0] : undefined
  if (!el) return false
  const val = getAttr(el, "val")
  return val === null || !/^(?:0|false|off)$/i.test(val)
}

/** 스타일로 숨긴 실행(markStyleHidden) */
const STYLE_HIDDEN = new WeakSet<Element>()

/** 숨긴 글(w:vanish) — Word 가 화면에도 인쇄에도 내지 않는 글. w:val 이 0·false·off 면 숨김이 아니다 (w:webHidden 은 웹 보기만이라 대상 아님) */
export function isHiddenRun(r: Element): boolean {
  return STYLE_HIDDEN.has(r) || isOn(getChildElements(r, "rPr")[0], "vanish")
}

/**
 * 문단·글자 스타일에 건 숨김을 실행마다 표시한다. 웹 쪽을 붙여 넣은 문서의 "양식의 맨 위"(z-Top of Form)처럼 스타일로만 숨긴 글이
 * 본문에 나왔다. 실행에 직접 건 w:vanish 가 글자 스타일보다, 글자 스타일이 문단 스타일보다 앞선다. 숨긴 실행이 있으면 true
 */
export function markStyleHidden(part: Document, xml: string, styles: Map<string, StyleInfo>): boolean {
  const ids = new Set([...styles].flatMap(([id, s]) => s.vanish ? [id] : []))
  // 스타일마다 xml 을 찾으면 스타일 수 × 본문 길이다. 따옴표 사이를 한 번만 훑는다(뒤 따옴표를 먹지 않아 글 속 따옴표에 짝이 어긋나지 않는다)
  let used = false
  if (ids.size) for (const m of xml.matchAll(/"([^"]*)(?=")/g)) if (ids.has(m[1])) { used = true; break }
  if (!used) return false
  const styleOf = (el: Element, props: string, name: string): boolean | undefined =>
    styles.get(getChildElements(el, props).flatMap(pr => getChildElements(pr, name)).map(s => getAttr(s, "val"))[0] ?? "")?.vanish
  const paraHidden = new Map<Element, boolean | undefined>() // 문단마다 한 번만 읽는다: 실행마다 문단의 자식을 훑으면 실행 수의 제곱이다
  let found = false
  for (const r of findElements(part, "r")) {
    if (getChildElements(r, "rPr").some(pr => getChildElements(pr, "vanish").length > 0)) continue
    let p = r.parentNode as Element | null
    while (p && !matchesLocal(p, "p")) p = p.parentNode as Element | null
    if (p && !paraHidden.has(p)) paraHidden.set(p, styleOf(p, "pPr", "pStyle"))
    if (!(styleOf(r, "rPr", "rStyle") ?? (p && paraHidden.get(p)))) continue
    STYLE_HIDDEN.add(r)
    found = true
  }
  return found
}

/** 문서 XML 에 숨긴 글을 단 실행(w:r 의 rPr)이 있는가 — 경고용(문서당 한 번). 문단 표지(pPr 의 rPr) 숨김은 글을 숨기지 않아 제외 */
export const HIDDEN_RUN_RE = /<w:r(?:\s[^>]*)?>\s*<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*?<w:vanish(?!\s+w:val="(?:0|false|off)")[\s/>]/i

/** 윗주 안 윗주 겹 상한. 더 안쪽 본 글은 읽지 않고 문서에 표시한다(파서가 경고). 2,000겹이 호출 스택을 넘겨 문서 전체가 실패했다 */
const MAX_RUBY_DEPTH = 16

/** 실행 서식 가운데 글을 낼 때 쓰는 것 */
interface RunStyle { hidden: boolean; bold: boolean; italic: boolean; script?: ScriptKind }

function runStyle(r: Element): RunStyle {
  const rPr = getChildElements(r, "rPr")[0]
  // 위·아래첨자 — w:vertAlign(직접 서식). 글자 스타일(rStyle)로 건 첨자는 보지 않는다
  const va = rPr && getChildElements(rPr, "vertAlign")[0]
  const v = va ? getAttr(va, "val") : null
  return {
    hidden: isHiddenRun(r),
    // w:val="0"·"false"·"off" 는 끈 것 — 요소가 있다는 것만 보면 굵게를 끈 글이 굵게로 잡힌다
    bold: isOn(rPr, "b"),
    italic: isOn(rPr, "i"),
    script: v === "superscript" ? "sup" : v === "subscript" ? "sub" : undefined,
  }
}

/** children 은 실행의 자식 가운데 읽을 것(splitAtFieldMarks 의 조각). style 은 조각마다 실행을 다시 훑지 않게 한 번 읽은 것을 받는다 */
function extractRun(r: Element, depth = 0, children = effectiveChildElements(r), style = runStyle(r)): RunResult {
  // 숨긴 글은 내지 않는다 — PPTX 숨긴 슬라이드·HWPX 숨은 설명과 같은 정책(보이는 문서 그대로)
  if (style.hidden) return { text: "", bold: false, italic: false }
  // t/br/cr/tab/sym을 문서 순서대로 수집 — br·cr은 줄바꿈, tab은 공백 (무시하면 텍스트 융합), sym은 기호 글꼴 글자(°·×·μ, #105).
  // 위치 탭(w:ptab — 머리글·바닥글의 "왼쪽 ⇥ 가운데 ⇥ 오른쪽" 정렬에 쓰는 탭)도 tab 과 같은 공백
  let text = ""
  for (const el of children) {
    // IR 규약 — 리터럴 $ 는 \$ (OMML 수식이 $…$ 라 그대로 두면 "$10 ~ $20" 이 수식이 된다), 태그 모양 글자 "<sub>" 는 \<sub> (#122)
    if (matchesLocal(el, "t")) text += escapeLiteralTags(escapeLiteralDollar(el.textContent ?? ""))
    else if (matchesLocal(el, "br") || matchesLocal(el, "cr")) text += "\n"
    else if (matchesLocal(el, "tab") || matchesLocal(el, "ptab")) text += " "
    else if (matchesLocal(el, "sym")) text += symbolChar(getAttr(el, "font"), getAttr(el, "char"))
    // 줄 나눔 없는 하이픈 — Word 는 보이는 "-" 로 그린다("02-1234-5678"·"COVID-19"). 선택 하이픈(w:softHyphen)은 줄 끝에서만 보여 내지 않는다
    else if (matchesLocal(el, "noBreakHyphen")) text += "-"
    // 이모지(Word 2016 부터): mc:Choice 에는 새 요소 w16se:symEx 의 부호로, mc:Fallback 에는 같은 글자가 w:t 로 있다("회의 😊" 가 "회의" 였다).
    // 그림·글상자의 Fallback 은 w:pict 라 바로 아래 w:t 가 없다
    else if (matchesLocal(el, "AlternateContent")) {
      for (const t of getChildElements(el, "Fallback").flatMap(fb => getChildElements(fb, "t"))) text += escapeLiteralTags(escapeLiteralDollar(t.textContent ?? ""))
    }
    // 윗주(w:ruby) — 본 글(rubyBase)만 낸다. 위에 작게 단 글(rt)은 HWP 덧말처럼 내지 않는다
    else if (matchesLocal(el, "ruby")) {
      if (depth >= MAX_RUBY_DEPTH) { markDepthCut(el); continue }
      for (const base of getChildElements(el, "rubyBase")) {
        for (const br of getChildElements(base, "r")) text += extractRun(br, depth + 1).text
      }
    }
  }

  return { text: style.script ? wrapScript(text, style.script) : text, bold: style.bold, italic: style.italic }
}

/** 실행의 자식을 필드 표지(w:fldChar) 앞에서 나눈 조각. 표지와 글이 한 실행에 같이 들면 표지 앞뒤의 글이 놓일 자리가 다르다 */
function splitAtFieldMarks(r: Element): Array<{ mark?: Element; children: Element[] }> {
  const out: Array<{ mark?: Element; children: Element[] }> = [{ children: [] }]
  for (const el of effectiveChildElements(r)) {
    if (matchesLocal(el, "fldChar")) out.push({ mark: el, children: [] })
    else out[out.length - 1].children.push(el)
  }
  return out
}

// ─── 인라인 하이퍼링크 ─────────────────────────────────

/**
 * 필드 코드 instr 문자열에서 HYPERLINK URL 추출.
 * ` HYPERLINK "http://..." `, ` HYPERLINK "http://..." \l "anchor" `,
 * ` HYPERLINK \l "bookmark" ` (문서 내부 앵커) 모두 처리. HYPERLINK 필드가
 * 아니면 null. 따옴표는 인수에 공백이 있을 때만 꼭 있어야 한다(ECMA-376 1부 §17.16.1,
 * §17.16.5.25 의 예 `HYPERLINK http://www.example.com/`).
 */
function fieldUrlFromInstr(instr: string): string | null {
  const words = instr.match(/"[^"]*"|\S+/g) ?? []
  const field = words.findIndex(w => /^HYPERLINK$/i.test(w))
  if (field < 0) return null
  // 스위치(\o)나 닫히지 않은 따옴표가 오면 인수가 없는 것이다
  const argument = (word = ""): string => /^"[^"]*"$/.test(word) ? word.slice(1, -1) : /^["\\]/.test(word) ? "" : word
  const url = argument(words[field + 1])
  const toAnchor = words.findIndex(w => /^\\l$/i.test(w))
  const anchor = toAnchor < 0 ? "" : argument(words[toAnchor + 1])
  if (url) return anchor ? `${url}#${anchor}` : url
  return anchor ? `#${anchor}` : null
}

/** 쪽 번호 필드(PAGE·NUMPAGES·SECTIONPAGES) — 표시값은 마지막으로 그린 쪽의 캐시("2"·"－ii－")라 내지 않는다
 *  (HWPX 쪽 번호 컨트롤과 같은 정책). 코퍼스 docx 머리글·바닥글 PAGE 18개, 본문 0개 — PAGEREF(목차 쪽 참조)는 대상 아님 */
const PAGE_FIELD_RE = /^\s*(?:PAGE|NUMPAGES|SECTIONPAGES)\b/i

/**
 * 파트(머리글·바닥글)에 쪽 번호 필드가 있는가. 지시부(w:instrText)는 실행 여럿으로 나뉘어 저장되기도 해("PA" + "GE") 필드 표지(w:fldChar) 사이를
 * 이어서 본다(collectInline 이 표시값을 뺄 때와 같은 판정). XML 글에서 "w:instrText" 를 찾던 정규식은 나뉜 지시부와 다른 이름공간 접두사를 놓쳐
 * "- 3 -" 의 숫자만 빠진 "- -" 가 본문에 남았다
 */
export function hasPageNumberField(part: Document): boolean {
  let instr = ""
  const stack: Array<{ list: ArrayLike<Node>; i: number }> = [{ list: part.childNodes as unknown as ArrayLike<Node>, i: 0 }]
  while (stack.length) {
    const top = stack[stack.length - 1]
    if (top.i >= top.list.length) { stack.pop(); continue }
    const el = top.list[top.i++] as Element
    if (el.nodeType !== 1) continue
    if (matchesLocal(el, "fldSimple") && PAGE_FIELD_RE.test(getAttr(el, "instr") ?? "")) return true
    if (matchesLocal(el, "fldChar")) {
      if (PAGE_FIELD_RE.test(instr)) return true
      instr = ""
    } else if (matchesLocal(el, "instrText")) instr += el.textContent ?? ""
    else stack.push({ list: el.childNodes as unknown as ArrayLike<Node>, i: 0 })
  }
  return PAGE_FIELD_RE.test(instr)
}

/** 링크 라벨의 [·] 를 문자 참조로. 수식 스팬 안은 문자 참조가 글자로 보이므로 같은 모양의 LaTeX 명령으로 바꾼다(\sqrt[3] 의 짝 맞는 인수는 그대로) */
function linkLabel(text: string): string {
  let out = "", at = 0
  for (const m of text.includes("$") ? text.matchAll(MATH_SPANS) : []) {
    out += escapeLinkLabel(text.slice(at, m.index)) +
      m[0].replace(/(\\sqrt\[[^[\]]*\])|\[|\]/g, (c, root?: string) => root ?? (c === "[" ? "\\lbrack " : "\\rbrack "))
    at = m.index + m[0].length
  }
  return out + escapeLinkLabel(text.slice(at))
}

/** 표시 텍스트를 안전한 href로 감싸 마크다운 인라인 링크 생성 (스킴 미허용 시 평문) */
function makeLink(text: string, rawHref: string | null | undefined): string {
  if (!text) return ""
  if (!rawHref) return text
  const href = sanitizeHref(rawHref)
  return href ? `[${linkLabel(text)}](${href})` : text // 라벨 [·] 는 문자 참조로 ("[a]b](주소)" 방지)
}

/**
 * 옛 양식 필드의 값(ECMA-376 1부 §17.16 의 w:fldChar > w:ffData, 이스케이프 전 글). 체크 상자(FORMCHECKBOX)와 목록 상자(FORMDROPDOWN)는 화면에
 * 보이는 값이 실행 글이 아니라 필드 시작 표지의 속성에만 있다: w:checkBox 의 w:checked(없으면 w:default), w:ddList 의 w:result 번째
 * w:listEntry. 없는 항목을 가리킨 w:result 는 없는 것으로 보아 w:default, 그것도 없으면 첫 항목이다(§17.16.28).
 * 글 상자(w:textInput)의 값은 표시 구간의 실행 글이라 여기서 보지 않는다. 표시한 상자는 Word 화면처럼 ☒
 */
export function formFieldValue(fldChar: Element): string {
  const data = getChildElements(fldChar, "ffData")[0]
  if (!data) return ""
  const box = getChildElements(data, "checkBox")[0]
  if (box) return isOn(box, getChildElements(box, "checked").length > 0 ? "checked" : "default") ? "☒" : "☐"
  const list = getChildElements(data, "ddList")[0]
  if (!list) return ""
  const entries = getChildElements(list, "listEntry")
  const pointed = (name: string): Element | undefined => {
    const el = getChildElements(list, name)[0]
    return el && entries[parseInt(getAttr(el, "val") ?? "", 10)]
  }
  const entry = pointed("result") ?? pointed("default") ?? entries[0]
  return entry ? getAttr(entry, "val") ?? "" : ""
}

const escapeText = (text: string): string => escapeLiteralTags(escapeLiteralDollar(text))

/** 결과를 저장하지 않고 화면에서 셈하는 필드(EQ·SYMBOL)의 값: out 은 본문에 낼 글, raw 는 이스케이프 전 글(수식이면 없음) */
function computedField(instr: string, el: Element | undefined): { out: string; raw?: string } | undefined {
  const eq = eqFieldValue(instr)
  if (eq) return "latex" in eq ? { out: mathSpan(eq.latex) } : { out: wrapScript(escapeText(eq.text), eq.script), raw: eq.text }
  const run = el?.parentNode as Element | undefined
  const fonts = run && getChildElements(run, "rPr").flatMap(pr => getChildElements(pr, "rFonts"))[0]
  const raw = symbolFieldChar(instr, fonts ? getAttr(fonts, "ascii") : null)
  return raw ? { out: escapeText(raw), raw } : undefined
}

/** 양식 필드의 시작 표지와 그 값(이스케이프 전 글) */
type FormValue = [mark: Element, value: string]

interface InlineResult {
  text: string
  bold: boolean
  italic: boolean
  footnoteText?: string
}

/**
 * 문단의 인라인 콘텐츠를 문서 순서대로 수집.
 * - `w:hyperlink` (r:id 외부링크 / w:anchor 내부링크) → `[text](url)`
 * - 필드 코드 HYPERLINK (`w:fldChar` begin/separate/end + `w:instrText`) → `[text](url)`
 * - `w:fldSimple`(instr="HYPERLINK ...") → `[text](url)`
 * - 일반 `w:r` → 텍스트(+ bold/italic/각주)
 * 하나의 문단에 링크가 여러 개 있어도 각각 보존한다(문단당 1개 href 붕괴 수정).
 * shownForms 를 주면 글에 나온 체크 상자·목록 상자 값은 필드 시작 표지별로, 단추 필드·EQ·SYMBOL 의 글은 w:instrText 별로 담는다(메모 자리 세기, comments.ts).
 */
export function collectInline(
  p: Element,
  footnotes: Map<string, string>,
  rels: Map<string, string>,
  shownForms?: Map<Element, string>,
): InlineResult {
  // 수식: 문단 직속(sdt·ins·dir 펼침 포함)과 링크·단순 필드 안의 m:oMath·m:oMathPara 는 제자리에 (#104)
  const placedMath = new Set<Element>()
  const found = collectItems(inlineChildElements(p), footnotes, rels, placedMath, shownForms)

  // 더 깊이 든 수식(실행 안 mc:AlternateContent 등)은 제자리를 모르니 종전대로 문단 끝에 덧붙인다
  const tail: string[] = []
  for (const om of collectOmmlRoots(p)) {
    if (placedMath.has(om)) continue
    const m = mathText(om)
    if (m) tail.push(isDisplayMath(om) ? m : " " + m + " ")
  }

  const text = tidyScriptTags(found.text + tail.join("")).replace(/[ \t]{2,}/g, " ").trim()
  return { ...found, text }
}

/** 수식 → 인라인은 `$...$`, display 는 `$$...$$`. 링크 글 안에서는 늘 인라인으로 */
function mathText(om: Element, inLink = false): string {
  const latex = ommlElementToLatex(om)
  return !latex ? "" : isDisplayMath(om) && !inLink ? " " + mathSpan(latex, true) + " " : mathSpan(latex)
}

/**
 * 인라인 요소들의 글을 차례대로(다듬기 전 글). inner 는 링크·단순 필드 안(inlineItems)을 모을 때: 그 안의 링크는 글만 낸다(링크 안 링크 방지).
 * 링크 안도 문단과 같은 걸음으로 모아야 필드(EQ·SYMBOL·양식 상자·단추)와 수식이 링크 밖과 같은 글로 나온다
 */
function collectItems(
  items: Element[],
  footnotes: Map<string, string>,
  rels: Map<string, string>,
  placedMath: Set<Element>,
  shownForms?: Map<Element, string>,
  inner?: "link" | "field",
): InlineResult {
  const parts: string[] = []
  let bold = false
  let italic = false
  let footnoteText: string | undefined

  // 각주·미주 참조 → footnoteText. 한 문단에 여럿이면 앞 주석을 덮지 않고 잇는다. 링크·단순 필드 안 참조와 한 실행의 둘째 참조부터는 글이 빠졌다
  // 숨긴 실행(w:vanish)의 참조는 글과 같이 내지 않는다
  const addNote = (note: string | undefined): void => {
    if (note) footnoteText = footnoteText ? `${footnoteText} ${note}` : note
  }
  const addNotes = (r: Element): void => {
    if (isHiddenRun(r)) return
    for (const ref of effectiveChildElements(r)) {
      const kind = matchesLocal(ref, "footnoteReference") ? "" : matchesLocal(ref, "endnoteReference") ? "e:" : undefined
      addNote(kind === undefined ? undefined : footnotes.get(kind + (getAttr(ref, "id") ?? "")))
    }
  }
  /** 링크·단순 필드 안의 글. 굵게·기울임은 문단 서식 판정에 넣지 않는다 */
  const innerText = (children: Element[], kind: "link" | "field"): string => {
    const found = collectItems(children, footnotes, rels, placedMath, shownForms, kind)
    addNote(found.footnoteText)
    return found.text
  }
  const link = (text: string, url: string | null): string => (inner || !url ? text : makeLink(text, url))

  // 필드 코드 상태 머신 (fldChar begin~separate=instr, separate~end=display)
  let fieldActive = false
  let fieldStage: "instr" | "display" = "instr"
  let fieldInstr = ""
  let fieldDisplay = ""
  let fieldForm: FormValue | undefined // 체크 상자·목록 상자 값(ffData): 표시부에 글이 없을 때 낸다
  // 지시부 안에 겹친 필드({ IF { MERGEFIELD 구분 } = "면제" … })의 깊이와, 첫 겹친 필드부터의 글. 화면에는 바깥 결과만 보이니 버린다
  // (종전엔 안쪽 값이 본문에 나와 "귀하는 면제납부 대상이 아님 입니다." 가 됐다). 표시부 없이 끝나는 필드는 겹친 글이 곧 보이는 글이라 남긴다:
  // 수식 번호 { MACROBUTTON … ({ SEQ MTEqn }) }, 식 참조 { GOTOBUTTON … { REF … } }. 이 문단에서 끝나지 않은 깨진 필드도 같다
  let nested = 0
  let nestedText: string | null = null
  let nestedForms: FormValue[] = []
  // 지시부 글과 겹친 필드 글의 차례: 단추 필드(MACROBUTTON·GOTOBUTTON)는 지시부 글도 화면에 보인다. 숨긴 필드면 모으지 않는다
  let pieces: FieldPiece[] = []
  let fieldHidden = false
  const addNested = (text: string) => { nestedText = (nestedText ?? "") + text; if (text) pieces.push({ text }) }
  const formText = escapeText
  const flushField = () => {
    if (!fieldActive) return
    const button = fieldStage === "instr" && !fieldHidden ? buttonPieces(pieces) : undefined
    if (button) {
      button.forEach((shown, i) => {
        const { el } = pieces[i]
        if (!shown) return
        parts.push(el ? formText(shown) : shown)
        if (el) shownForms?.set(el, shown)
      })
      for (const form of nestedForms) shownForms?.set(...form)
    } else if (fieldStage === "instr" && nestedText) {
      parts.push(nestedText)
      for (const form of nestedForms) shownForms?.set(...form)
    }
    const computed = !button && !fieldDisplay && !fieldHidden && nestedText === null ? computedField(fieldInstr, pieces[0]?.el) : undefined
    if (computed) {
      parts.push(computed.out)
      if (computed.raw && pieces[0]?.el) shownForms?.set(pieces[0].el, computed.raw)
    } else if (fieldDisplay && !PAGE_FIELD_RE.test(fieldInstr)) {
      parts.push(link(fieldDisplay, fieldUrlFromInstr(fieldInstr)))
    } else if (fieldForm) {
      parts.push(formText(fieldForm[1]))
      shownForms?.set(...fieldForm)
    }
    fieldActive = false
    fieldStage = "instr"
    fieldInstr = ""
    fieldDisplay = ""
    fieldForm = undefined
    nested = 0
    nestedText = null
    nestedForms = []
    pieces = []
  }

  for (const el of items) {
    if (matchesLocal(el, "oMath") || matchesLocal(el, "oMathPara")) {
      placedMath.add(el)
      const shown = fieldActive && fieldStage === "display"
      const m = mathText(el, inner === "link" || (shown && fieldUrlFromInstr(fieldInstr) !== null))
      if (shown) fieldDisplay += m
      else parts.push(m)
      continue
    }

    if (matchesLocal(el, "hyperlink")) {
      const rId = getAttr(el, "id")
      const anchor = getAttr(el, "anchor")
      const t = innerText(inlineItems(el), "link")
      if (!t) continue
      let raw: string | null = null
      if (rId && rels.has(rId)) {
        raw = rels.get(rId)!
        // Word 는 바깥 주소의 # 조각을 w:anchor 에 따로 담기도 한다(필드 HYPERLINK "주소" \l "조각" 과 같다).
        // 주소에 조각이 없을 때만 잇는다
        if (anchor && !raw.includes("#")) raw = `${raw}#${anchor}`
      } else if (anchor) raw = `#${anchor}`
      // 필드 표시 구간 안이면 평문으로 합류(중첩 링크 방지), 아니면 인라인 링크
      if (fieldActive && fieldStage === "display") fieldDisplay += t
      else parts.push(makeLink(t, raw))
      continue
    }

    if (matchesLocal(el, "fldSimple")) {
      const code = getAttr(el, "instr") ?? ""
      const url = fieldUrlFromInstr(code)
      const runs = inlineItems(el)
      const t = innerText(runs, url ? "link" : "field")
      const button = t || runs.length || fieldActive ? undefined : buttonPieces([{ text: code, el }])?.[0]
      const shown = button ? formText(button) : t || runs.length || fieldActive ? undefined : computedField(code, undefined)?.out
      if (shown) { parts.push(shown); continue }
      if (!t || PAGE_FIELD_RE.test(code)) continue
      if (fieldActive && fieldStage === "instr") { addNested(t); continue }
      parts.push(link(t, url))
      continue
    }

    if (matchesLocal(el, "r")) {
      // 표지를 다 처리한 뒤에 글을 붙이면 필드 시작 표지 앞의 글이 지시부로 읽혀 빠지고("자세한 것은 " + REF), 한 실행에 다 든 필드는 차례가 바뀐다
      const style = runStyle(el)
      for (const { mark, children } of splitAtFieldMarks(el)) {
        // fldChar 경계 처리
        if (mark) {
          const ty = getAttr(mark, "fldCharType")
          const form = ty === "begin" && !style.hidden ? formFieldValue(mark) : ""
          if (ty === "begin" && fieldActive && fieldStage === "instr") {
            nested++
            addNested(formText(form))
            if (form) nestedForms.push([mark, form])
          } else if (ty === "begin") { flushField(); fieldActive = true; fieldHidden = style.hidden; fieldStage = "instr"; fieldForm = form ? [mark, form] : undefined }
          else if (ty === "separate") { if (fieldActive && !nested) fieldStage = "display" }
          else if (ty === "end") { if (nested) nested--; else flushField() }
        }
        // instr 텍스트 누적 (필드 지시부)
        if (fieldActive && fieldStage === "instr" && !nested) {
          for (const it of children) {
            if (!matchesLocal(it, "instrText")) continue
            fieldInstr += it.textContent ?? ""
            pieces.push({ text: it.textContent ?? "", el: it })
          }
        }

        const rr = extractRun(el, 0, children, style)
        if (rr.bold) bold = true
        if (rr.italic) italic = true
        if (rr.text) {
          if (fieldActive && fieldStage === "display") fieldDisplay += rr.text
          else if (fieldActive && fieldStage === "instr") { if (nestedText !== null) addNested(rr.text) /* 그 밖은 instrText로 처리됨 — 잔여 t 무시 */ }
          else parts.push(rr.text)
        }
      }

      addNotes(el)
      continue
    }
  }
  flushField() // 닫히지 않은 필드 방어

  return { text: parts.join(""), bold, italic, footnoteText }
}
