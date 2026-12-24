/** ODT 번호: 목록 양식(text:list-style)·제목 번호 양식(text:outline-style)의 수준과 화면에 보이는 번호 라벨 (parser.ts 에서 나눔) */
import { formatNumber, type NumFmt } from "../hwp5/numbering.js"
import {
  digitByDigit, HANGUL_DIGITS, HANJA_DIGITS, nativeKoreanNumber, tableOrDigits, GAPEUL_HANJA, ZODIAC_HANJA,
} from "../shared/numbering.js"
import { nameTable } from "../shared/name-table.js"
import { checkboxGlyph } from "../shared/symbol-fonts.js"
import { elementChildren } from "../shared/xml.js"
import { child, integer, NS, OFFICE, STYLE, TEXT } from "./common.js"

const FO = NS + "xsl-fo-compatible:1.0"
const LOEXT = "urn:org:documentfoundation:names:experimental:office:xmlns:loext:1.0"

/** NumFmt 에 없는 LibreOffice 한국어 번호 — 고유어 수사(하나·둘), 자리마다 한글·한자 숫자(일영·一零) */
type OdtNumFmt = NumFmt | "nativeKorean" | "hangulDigits" | "hanjaDigits" | "tianGan" | "diZi"

/** display 는 함께 보이는 수준 수(text:display-levels, "1.2.1" 은 3), pattern 은 LibreOffice 확장 모양(loext:num-list-format "제%1%장 제%2%절") */
export type ListLevel = { type: "ordered"; start: number; format: OdtNumFmt | "none"; prefix: string; suffix: string; display: number; pattern: string | null } | { type: "unordered"; box: string }
type OrderedLevel = Extract<ListLevel, { type: "ordered" }>
/** 한 목록의 수준(1부터)별 마지막 번호. 상위 번호가 새로 나오면 그 아래는 비운다 */
export type ListCounts = (number | undefined)[]

/**
 * style:num-format → 번호 글꼴. ODF 표준 값("1"·"a"·"A"·"i"·"I")과 LibreOffice 가 쓰는 확장 값("가, 나, 다, ..."·"①, ②, ③, ..." 등)을
 * 첫 글자로 가린다. 모르는 형식은 DOCX 와 같이 아라비아 숫자.
 */
const NUM_FORMATS: Record<string, NumFmt> = {
  "1": "digit", a: "latinLower", A: "latinUpper", i: "romanLower", I: "romanUpper",
  "가": "ganada", "ㄱ": "jamo", "①": "circled", "일": "hangulNum", "一": "hanjaNum",
  "㉮": "circledGanada", "㉠": "circledJamo", "Ⓐ": "circledLatinUpper", "ⓐ": "circledLatinLower",
}

/**
 * LibreOffice 가 첫 글자가 같은 다른 형식으로 쓰는 한국어 번호 — 이름 전체로 가린다.
 * "하나, 둘, 셋, ..." 은 고유어 수사, "(ko-x-digital)"·"(ko)" 가 붙은 것은 자리 단위 없이 자리마다 쓴다
 * (LibreOffice 는 10 을 "일영"·"一零" 으로 낸다. 붙지 않은 "일, 이, 삼, ..."·"一, 二, 三, ..." 은 "십"·"十").
 */
const KOREAN_NUM_FORMATS: Record<string, OdtNumFmt> = nameTable({
  "하나, 둘, 셋, ...": "nativeKorean",
  "일, 이, 삼, ... (ko-x-digital)": "hangulDigits",
  "一, 二, 三, ... (ko)": "hanjaDigits",
})

/**
 * style:num-format 값 "甲, 乙, 丙, ..."(천간)·"子, 丑, 寅, ..."(지지). 표(10·12자)를 넘는 번호는
 * 다른 표 형식(fromTable)처럼 아라비아 숫자로 낸다(되풀이하지 않는다)
 */
const STEM_BRANCH_TABLES = { tianGan: GAPEUL_HANJA, diZi: ZODIAC_HANJA } as const
const STEM_BRANCH_FORMATS: Record<string, OdtNumFmt> = { "甲": "tianGan", "子": "diZi" }

function numberFormat(value: string | null): OdtNumFmt | "none" {
  if (value === null) return "digit"
  const known = KOREAN_NUM_FORMATS[value.trim()]
  if (known) return known
  const first = [...value.trim()][0]
  return first === undefined ? "none" : STEM_BRANCH_FORMATS[first] ?? NUM_FORMATS[first] ?? "digit"
}

function formatOdtNumber(n: number, format: OdtNumFmt): string {
  switch (format) {
    case "nativeKorean": return nativeKoreanNumber(n)
    case "hangulDigits": return digitByDigit(n, HANGUL_DIGITS)
    case "hanjaDigits": return digitByDigit(n, HANJA_DIGITS)
    case "tianGan":
    case "diZi": return tableOrDigits(n, STEM_BRANCH_TABLES[format])
    default: return formatNumber(n, format)
  }
}

/**
 * 문서에 보이는 번호 라벨: 앞뒤 글(style:num-prefix·num-suffix)과 번호 글꼴, 상위 수준 번호(1.2.1). 아라비아 숫자뿐이면
 * 마크다운 순서 목록이 되도록 "N." 로 낸다. 번호 모양이 빈 수준은 "" (번호 없는 문단)이고 하위 라벨의 상위 자리에서도 뺀다(numberLabel).
 */
export function orderedLabel(style: OrderedLevel, level: number, counts: ListCounts, levels: Map<number, ListLevel>): string {
  const label = numberLabel(style, level, counts, levels)
  return style.format === "digit" && /^\d+$/.test(label) ? `${label}.` : label
}

/**
 * 번호 모양(loext:num-list-format)을 글과 수준 자리(숫자)로 나눈 것. LibreOffice 화면과 같다: 번호 모양이 빈 수준은 다음 번호 앞까지의 이음 글째
 * 빠져 "%1%.%2%" 가 "1" 이고, 글머리표 수준은 번호 자리만 비어 ".1" 이다. 수준마다 한 번만 나눈다: 라벨마다 풀면 라벨이 비는 1,000자 모양의
 * 한 글자 제목 90만 개(25KB 파일)가 33초였다
 */
const PATTERN_PARTS = new WeakMap<OrderedLevel, Array<string | number>>()
function patternParts(style: OrderedLevel, pattern: string, levels: Map<number, ListLevel>): Array<string | number> {
  const parts: Array<string | number> = []
  let from = 0
  for (const m of pattern.matchAll(/%(\d{1,2})%(?:([^%]*)(?=%))?/g)) {
    const at = Number(m[1]), l = levels.get(at)
    parts.push(pattern.slice(from, m.index))
    if (l?.type === "unordered") parts.push(m[2] ?? "")
    else if (l && l.format !== "none") parts.push(at, m[2] ?? "")
    from = m.index + m[0].length
  }
  const out = [...parts, pattern.slice(from)].filter(p => p !== "")
  PATTERN_PARTS.set(style, out)
  return out
}

/** 화면에 보이는 번호 그대로 (제목 번호는 "1 개요" 처럼 점을 덧붙이지 않는다) */
export function numberLabel(style: OrderedLevel, level: number, counts: ListCounts, levels: Map<number, ListLevel>): string {
  if (style.format === "none") return ""
  const number = (at: number): string | undefined => {
    const l = levels.get(at)
    if (l?.type === "unordered") return ""
    return l && l.format !== "none" ? formatOdtNumber(Math.min(counts[at] ?? l.start, 999_999_999), l.format) : undefined
  }
  if (style.pattern !== null) return (PATTERN_PARTS.get(style) ?? patternParts(style, style.pattern, levels)).map(p => typeof p === "number" ? number(p) : p).join("").trim()
  const first = Math.max(1, level - style.display + 1)
  return (style.prefix + Array.from({ length: level - first + 1 }, (_, k) => number(first + k)).filter(n => n !== undefined).join(".") + style.suffix).trim()
}

/**
 * 글머리표 수준(text:list-level-style-bullet, ODF 1.3 3부 §16.33)의 글자가 체크 상자면 그 글자, 아니면 "". 판정은 DOCX·PPTX·PPT 와 같은
 * checkboxGlyph 다: 유니코드 ☐·☑·☒ 그대로이거나 Wingdings 글꼴의 ☑·☒. 글꼴은 수준 안 style:text-properties 에 있다
 */
function bulletBox(el: Element): string {
  const font = child(el, STYLE, "text-properties")
  const name = font?.getAttributeNS(STYLE, "font-name") || font?.getAttributeNS(FO, "font-family")?.replace(/^\s*['"]|['"]\s*$/g, "")
  return checkboxGlyph((el.getAttributeNS(TEXT, "bullet-char") ?? "").trim(), name)
}

export type ListStyles = Map<string, Map<number, ListLevel>>

/** 번호 모양(loext:num-list-format)과 앞뒤 글의 길이 상한. 열 수준을 다 적어도 100자 안팎이다: 손상 파일의 "%1%" 20만 번이 제목·항목마다 되풀이되지 않게 */
const MAX_PATTERN = 1000

/** 번호 수준 하나: text:list-level-style-number 와 text:outline-level-style 은 번호 속성이 같다. noFormat 은 style:num-format 이 없을 때 */
function readOrderedLevel(el: Element, level: number, noFormat: OrderedLevel["format"]): OrderedLevel {
  const start = integer(el.getAttributeNS(TEXT, "start-value"))
  const format = el.getAttributeNS(STYLE, "num-format")
  return {
    type: "ordered",
    start: start !== undefined && start <= 999_999_999 ? start : 1,
    format: format === null ? noFormat : numberFormat(format),
    prefix: el.getAttributeNS(STYLE, "num-prefix")?.slice(0, MAX_PATTERN) ?? "",
    suffix: el.getAttributeNS(STYLE, "num-suffix")?.slice(0, MAX_PATTERN) ?? "",
    display: Math.min(level, integer(el.getAttributeNS(TEXT, "display-levels")) || 1),
    pattern: el.getAttributeNS(LOEXT, "num-list-format")?.slice(0, MAX_PATTERN) ?? null,
  }
}

/** 제목 번호 수준 상한. LibreOffice 는 10 수준까지 쓴다: 손상 파일의 큰 수준 값이 번호 배열을 키우지 않게 */
export const MAX_OUTLINE_LEVEL = 10

/** 제목 번호 양식(LibreOffice "장 번호 매기기"): 수준별 번호와, 목록 이름을 따로 정했거나 비워서 이 번호를 받지 않는 문단 스타일 */
export interface OutlineNumbering {
  levels: Map<number, ListLevel>
  own: Set<string>
  /** 글상자가 든 도형의 그래픽 자동 스타일(부모가 "Frame"). LibreOffice 는 워드 글상자를 이런 draw:custom-shape 로 저장하고 안의 제목에 번호를 매긴다 */
  boxShapes: Set<string>
}

/**
 * styles.xml 의 text:outline-style(ODF 1.3 3부 §16.36): 문단 스타일이 목록 양식을 정하지 않은 모든 제목에 거는 번호. 번호를 보이는 수준이 없으면
 * undefined. style:list-style-name 은 가장 가까운 스타일의 것을 쓴다. 다른 목록 이름도 빈 값도 제목 번호를 받지 않는다는 뜻이다: LibreOffice 는
 * 번호를 끈 제목과, 제목 양식에서 파생돼 번호를 받지 않는 스타일에 빈 값을 적는다. 이 양식의 이름은 이름 있는 스타일에 적혔을 때만 번호를 받는다
 */
export function readOutlineNumbering(styles: Element | undefined, content: Element): OutlineNumbering | undefined {
  const group = styles?.namespaceURI === OFFICE ? child(styles, OFFICE, "styles") : undefined
  const outline = group && child(group, TEXT, "outline-style")
  if (!outline) return undefined
  const levels = new Map<number, ListLevel>()
  for (const el of elementChildren(outline)) {
    const level = el.namespaceURI === TEXT && el.localName === "outline-level-style" ? integer(el.getAttributeNS(TEXT, "level")) : undefined
    if (level && level <= MAX_OUTLINE_LEVEL) levels.set(level, readOrderedLevel(el, level, "none"))
  }
  if (![...levels.values()].some(l => l.type === "ordered" && l.format !== "none")) return undefined
  const outlineName = outline.getAttributeNS(STYLE, "name")
  const declared = new Map<string, { parent: string; own?: boolean }>()
  const boxShapes = new Set<string>()
  for (const root of [styles, content]) {
    for (const g of root ? elementChildren(root) : []) {
      if (g.namespaceURI !== OFFICE || !["styles", "automatic-styles"].includes(g.localName)) continue
      // styles.xml 의 자동 스타일은 머리글·바닥글용이라 본문 제목이 쓰지 않는다(§3.15.3)
      if (root === styles && g.localName === "automatic-styles") continue
      for (const el of elementChildren(g)) {
        const name = el.namespaceURI === STYLE && el.localName === "style" ? el.getAttributeNS(STYLE, "name") : null
        const family = el.getAttributeNS(STYLE, "family")
        if (name && family === "graphic" && g.localName === "automatic-styles" && el.getAttributeNS(STYLE, "parent-style-name") === "Frame") boxShapes.add(name)
        if (!name || family !== "paragraph") continue
        const list = el.getAttributeNS(STYLE, "list-style-name")
        declared.set(name, {
          parent: el.getAttributeNS(STYLE, "parent-style-name") ?? "",
          ...(list === null ? {} : { own: list !== outlineName || g.localName === "automatic-styles" }),
        })
      }
    }
  }
  // 사슬의 각 단은 한 번만 읽는다(readHiddenStyles 와 같다)
  const resolved = new Map<string, boolean>()
  const own = new Set<string>()
  for (const name of declared.keys()) {
    const path = new Set<string>()
    let found = false
    for (let at = name; at;) {
      const known = resolved.get(at)
      if (known !== undefined) { found = known; break }
      const style = declared.get(at)
      if (!style || path.has(at)) break
      path.add(at)
      if (style.own !== undefined) { found = style.own; break }
      at = style.parent
    }
    for (const step of path) resolved.set(step, found)
    if (found) own.add(name)
  }
  return { levels, own, boxShapes }
}

export function readListStyles(...roots: (Element | undefined)[]): ListStyles {
  const styles: ListStyles = new Map()
  for (const root of roots) {
    if (!root || root.namespaceURI !== OFFICE) continue
    for (const group of elementChildren(root)) {
      if (group.namespaceURI !== OFFICE || !["styles", "automatic-styles"].includes(group.localName)) continue
      for (const style of elementChildren(group)) {
        if (style.namespaceURI !== TEXT || style.localName !== "list-style") continue
        const name = style.getAttributeNS(STYLE, "name")
        if (!name) continue
        const levels = new Map<number, ListLevel>()
        for (const el of elementChildren(style)) {
          if (el.namespaceURI !== TEXT) continue
          const level = integer(el.getAttributeNS(TEXT, "level"))
          if (!level || !Number.isSafeInteger(level)) continue
          if (el.localName === "list-level-style-number") {
            levels.set(level, readOrderedLevel(el, level, "digit"))
          } else if (el.localName === "list-level-style-bullet" || el.localName === "list-level-style-image") {
            levels.set(level, { type: "unordered", box: el.localName === "list-level-style-bullet" ? bulletBox(el) : "" })
          }
        }
        styles.set(name, levels)
      }
    }
  }
  return styles
}
