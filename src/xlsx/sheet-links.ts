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
  const open = /<(?:[\w.-]+:)?hyperlinks(?:\s[^<>]*)?>/.exec(tail)
  if (!open) return []
  const rest = tail.slice(open.index + open[0].length)
  // 닫는 태그가 없는 깨진 시트는 남은 끝까지 본다
  const end = rest.search(/<\/(?:[\w.-]+:)?(?:hyperlinks|worksheet)\s*>/)
  const doc = new DOMParser().parseFromString(`<x>${end < 0 ? rest : rest.slice(0, end)}</x>`, "text/xml")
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
    const [first, last] = (getAttr(el, "ref") ?? "").split(":")
    const at = cellAt(first), end = last ? cellAt(last) : null
    // r:id 와 함께 든 location 은 그 대상 문서 안 위치다(ECMA-376 §18.3.1.47). location 만 있는 링크는 이 문서 안이라 그대로 둔다
    const location = getAttr(el, "location")
    if (target && at) found.push({ row: at[0], col: at[1], ...(end ? { endRow: end[0], endCol: end[1] } : {}), target, ...(location ? { location } : {}) })
  }
  // 한 칸에 둘 다 있으면 칸에 건 <hyperlink> 를 쓴다(linkSheetCells 는 같은 칸의 첫 링크만 입힌다)
  for (const l of formulaLinks) found.push(l)
  return linkSheetCells(rows, found)
}

/** 칸 링크 하나: 왼쪽 위 칸(0 기준 행·열)과 범위에 걸었으면 오른쪽 아래 칸, 거르기 전 주소, 그 주소 문서 안 위치(XLSX location·XLS HLink location) */
export interface SheetLink { row: number; col: number; endRow?: number; endCol?: number; target: string; location?: string }

/** 범위 링크를 펼치며 보는 칸 수와 새로 만드는 칸 글자 수(칸 글 + 주소)의 시트 상한. 시트 전체에 건 링크 수천 개나 긴 주소·긴 공유 문자열이
 *  수십만 칸에 되풀이되는 것을 막는다. 칸 글도 센다: 같은 공유 문자열을 가리키는 칸들은 링크를 입히면 저마다 사본이 된다.
 *  넘으면 그 뒤 범위 링크는 왼쪽 위 칸에만 입힌다 */
const MAX_RANGE_VISITS = 2_000_000
const MAX_RANGE_CHARS = 4_000_000

/**
 * 칸 링크를 rows(행 → 열별 글)에 "[글](주소)" 로 입힌다. XLSX·XLS 가 같이 쓴다. 주소는 sanitizeHref 로 거르고(허용 스킴이 아니면 평문),
 * 글 없는 칸은 건너뛰며, 같은 칸에 링크가 둘이면 첫 것만. 여러 칸을 고르고 건 링크는 범위 하나로 저장된다(ECMA-376 §18.3.1.47 의 ref,
 * [MS-XLS] 2.4.140 의 ref8): 엑셀에서는 그 안 어느 칸을 눌러도 열리니 글 있는 칸마다 입힌다. 입힌 칸 수
 */
export function linkSheetCells(rows: Map<number, string[]>, links: SheetLink[]): number {
  // 이미 링크를 입힌 칸(같은 칸에 hyperlink 가 둘이면 첫 것만). 종전엔 "[" 로 시작하는 칸 글을 입힌 칸으로 보고 링크를 버렸다
  const linked = new Set<string>()
  let visits = MAX_RANGE_VISITS, chars = MAX_RANGE_CHARS
  for (const l of links) {
    // 위치는 주소 뒤 #위치 로. 주소에 이미 # 조각이 있으면 그 조각을 둔다
    const loc = l.location?.replace(/^#/, "")
    const href = sanitizeHref(loc && !l.target.includes("#") ? `${l.target}#${loc}` : l.target)
    if (!href) continue
    const put = (r: number, c: number): void => {
      const row = rows.get(r), text = row?.[c]
      if (!row || !text || linked.has(`${r},${c}`)) return
      linked.add(`${r},${c}`)
      // 라벨의 [·] 는 문자 참조로(ODT 링크와 같다). 그대로 두면 "a]b" 가 링크를 "[a]" 에서 닫았다
      row[c] = `[${escapeLinkLabel(text)}](${href})`
    }
    put(l.row, l.col)
    const endRow = l.endRow ?? l.row, endCol = l.endCol ?? l.col
    if (endRow <= l.row && endCol <= l.col) continue
    const fill = (r: number): void => {
      visits--
      const to = Math.min(endCol, (rows.get(r)?.length ?? 0) - 1)
      for (let c = l.col; c <= to && visits > 0 && chars > 0; c++, visits--) {
        const text = rows.get(r)![c]
        if (!text || linked.has(`${r},${c}`)) continue
        chars -= text.length + href.length // 만들기 전에 센다
        if (chars > 0) put(r, c)
      }
    }
    // 범위의 행과 시트에 있는 행 가운데 적은 쪽을 훑는다(열 전체에 건 링크는 백만 행이다). 상한은 행마다 일하기 전에 본다
    if (endRow - l.row < rows.size) {
      for (let r = l.row; r <= endRow && visits > 0 && chars > 0; r++) fill(r)
    } else {
      for (const r of rows.keys()) {
        if (visits <= 0 || chars <= 0) break
        if (r >= l.row && r <= endRow) fill(r)
        else visits--
      }
    }
  }
  return linked.size
}
