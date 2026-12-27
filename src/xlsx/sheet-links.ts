/**
 * XLSX 칸 하이퍼링크(시트 <hyperlinks><hyperlink ref r:id>) → 칸 글을 "[글](주소)" 로. DOCX 링크와 같은 꼴이고 주소는 sanitizeHref 로
 * 거른다(허용 스킴이 아니면 평문). 같은 문서 안 위치(location 만 있는 링크)는 바깥 주소가 없어 그대로 둔다.
 * HYPERLINK("주소", 글) 수식 칸도 같은 꼴로: 주소는 <hyperlinks> 가 아니라 수식에만 있어 종전엔 글만 남고 주소가 빠졌다
 */
import type JSZip from "jszip"
import { getAttr } from "../docx/xml.js"
import { childrenByLocalName } from "../shared/xml.js"
import { DOMParser } from "../xml/dom.js"
import { readRels } from "./sheet-charts.js"
import { escapeLinkLabel, sanitizeHref } from "../utils.js"

const cellAt = (ref: string): [number, number] | null => {
  const m = /^([A-Z]{1,3})(\d+)/.exec(ref.toUpperCase())
  if (!m) return null
  let col = 0
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64)
  return [Number(m[2]) - 1, col - 1]
}

/** 수식 글의 at 자리에서 시작하는 문자열 상수("…", 안의 큰따옴표는 "" 로)를 읽는다. 문자열이 아니거나 닫히지 않으면 null */
function stringLiteral(f: string, at: number): { text: string; end: number } | null {
  const m = /"((?:[^"]|"")*)"/y
  m.lastIndex = at
  const hit = m.exec(f)
  return hit ? { text: hit[1].replace(/""/g, '"'), end: m.lastIndex } : null
}

/**
 * 칸 전체가 HYPERLINK 함수 하나이고 주소가 문자열 상수인 수식 → 주소와 보이는 글(ECMA-376 1부 §18.17.7 의 HYPERLINK 함수).
 * label 은 둘째 인자도 문자열 상수일 때만, 둘째 인자가 없으면 주소가 곧 보이는 글이다. 주소가 셀 참조나 이어 붙인 식이면 셈해야 알 수 있어 null
 */
export function hyperlinkFormula(formula: string): { target: string; label?: string } | null {
  const head = /^\s*HYPERLINK\(\s*/i.exec(formula)
  const link = head && stringLiteral(formula, head[0].length)
  if (!link) return null
  const rest = formula.slice(link.end).trim()
  if (rest === ")") return { target: link.text, label: link.text }
  if (!rest.startsWith(",") || !rest.endsWith(")")) return null
  // 둘째 인자가 마지막 괄호에서 끝나는지: 따옴표 밖 괄호 깊이가 그 앞에서 닫히면 HYPERLINK(…)&"…" 같은 더 큰 식이다
  const arg = rest.slice(1, -1).trim()
  let depth = 0, quote = ""
  for (const ch of arg) {
    if (quote) { if (ch === quote) quote = "" }
    else if (ch === '"' || ch === "'") quote = ch
    else if (ch === "(") depth++
    else if (ch === ")" && --depth < 0) return null
  }
  const name = stringLiteral(arg, 0)
  return { target: link.text, ...(name?.end === arg.length ? { label: name.text } : {}) }
}

/** 시트 XML 의 <hyperlinks> 안 <hyperlink> 요소. 칸 자료(sheetData)까지 DOM 으로 만들지 않게 그 구간만 잘라 읽는다 */
function hyperlinkElements(sheetXml: string): Element[] {
  const tail = sheetXml.slice(Math.max(0, sheetXml.lastIndexOf("sheetData>")))
  const from = tail.search(/<(?:[\w.-]+:)?hyperlinks[\s>]/)
  const end = /<\/(?:[\w.-]+:)?hyperlinks\s*>/.exec(from < 0 ? "" : tail.slice(from))
  if (!end) return []
  const doc = new DOMParser().parseFromString(tail.slice(from, from + end.index + end[0].length), "text/xml")
  return childrenByLocalName(doc.documentElement as unknown as Element, "hyperlink")
}

/** 시트 XML 의 하이퍼링크를 rows(행 → 열별 글)에 입힌다. formulaLinks 는 HYPERLINK 수식 칸의 링크. 입힌 칸 수 */
export async function applySheetLinks(
  zip: JSZip, sheetPath: string, sheetXml: string, rows: Map<number, string[]>, formulaLinks: SheetLink[] = [],
): Promise<number> {
  const links = hyperlinkElements(sheetXml)
  if (!links.length) return linkSheetCells(rows, formulaLinks)
  const rels = new Map((await readRels(zip, sheetPath)).map(r => [r.id, r]))
  const found: SheetLink[] = []
  for (const el of links) {
    const rid = getAttr(el, "id")
    const target = rid ? rels.get(rid)?.target : undefined
    const at = cellAt(getAttr(el, "ref") ?? "")
    // r:id 와 함께 든 location 은 그 대상 문서 안 위치다(ECMA-376 §18.3.1.47). location 만 있는 링크는 이 문서 안이라 그대로 둔다
    const location = getAttr(el, "location")
    if (target && at) found.push({ row: at[0], col: at[1], target, ...(location ? { location } : {}) })
  }
  // 한 칸에 둘 다 있으면 칸에 건 <hyperlink> 를 쓴다(linkSheetCells 는 같은 칸의 첫 링크만 입힌다)
  for (const l of formulaLinks) found.push(l)
  return linkSheetCells(rows, found)
}

/** 칸 링크 하나: 칸(0 기준 행·열)과 거르기 전 주소, 그 주소 문서 안 위치(XLSX location·XLS HLink location) */
export interface SheetLink { row: number; col: number; target: string; location?: string }

/**
 * 칸 링크를 rows(행 → 열별 글)에 "[글](주소)" 로 입힌다. XLSX·XLS 가 같이 쓴다. 주소는 sanitizeHref 로 거르고(허용 스킴이 아니면 평문),
 * 글 없는 칸은 건너뛰며, 같은 칸에 링크가 둘이면 첫 것만. 입힌 칸 수
 */
export function linkSheetCells(rows: Map<number, string[]>, links: SheetLink[]): number {
  let n = 0
  // 이미 링크를 입힌 칸(같은 칸에 hyperlink 가 둘이면 첫 것만). 종전엔 "[" 로 시작하는 칸 글을 입힌 칸으로 보고 링크를 버렸다
  const linked = new Set<string>()
  for (const l of links) {
    // 위치는 주소 뒤 #위치 로. 주소에 이미 # 조각이 있으면 그 조각을 둔다
    const loc = l.location?.replace(/^#/, "")
    const href = sanitizeHref(loc && !l.target.includes("#") ? `${l.target}#${loc}` : l.target)
    if (!href) continue
    const row = rows.get(l.row), text = row?.[l.col]
    if (!row || !text || linked.has(`${l.row},${l.col}`)) continue
    linked.add(`${l.row},${l.col}`)
    // 라벨의 [·] 는 문자 참조로(ODT 링크와 같다). 그대로 두면 "a]b" 가 링크를 "[a]" 에서 닫았다
    row[l.col] = `[${escapeLinkLabel(text)}](${href})`
    n++
  }
  return n
}
