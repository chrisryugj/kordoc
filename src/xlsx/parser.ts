/**
 * XLSX (Office Open XML Spreadsheet) 파서
 *
 * ZIP + XML 구조를 jszip + XML 파서(src/xml/dom)로 파싱하여 IRBlock[]로 변환.
 * 각 시트 → heading(시트명) + table(데이터) 블록.
 */

import JSZip from "jszip"
import { DOMParser, warnInto } from "../xml/dom.js"
import type {
  IRBlock, IRTable, IRCell, DocumentMetadata, InternalParseResult,
  ParseOptions, ParseWarning, ExtractedImage, MemoNote,
} from "../types.js"
import { KordocError, precheckZipSize, unzipLimitBytes, stripDtd } from "../utils.js"
import { blocksToMarkdown, escapeLiteralDollar, MAX_TABLE_CELLS, newTableCellBudget, SPARSE_GRID_RATIO } from "../table/builder.js"
import { escapeLiteralTags } from "../script-tags.js"
import { MAX_SHEET_COLS, MAX_SHEET_TEXT, MAX_SHEETS, sheetCapWarning, sheetToBlocks, type SheetMerge, type SheetTextBudget } from "./sheet-blocks.js"
import { readZipEntry } from "../hwpx/parser-shared.js"
import { sheetChartBlocks, sheetPartReads, sheetShapeTexts } from "./sheet-charts.js"
import { sheetComments } from "./sheet-comments.js"
import { applySheetLinks } from "./sheet-links.js"
import { decodeXstring } from "./xstring.js"
import { locateMemoBlocks } from "../memo-notes.js"

// ─── 상수 ────────────────────────────────────────────

/** ZIP 압축 해제 누적 최대 크기 (100MB) — ZIP bomb 방지 */
const MAX_DECOMPRESS_SIZE = unzipLimitBytes(100 * 1024 * 1024)
/** 셀 주소 행 상한 — 엑셀 시트 최대 행(1,048,576). 표로 펼치는 행 수는 sheet-blocks 칸 예산이 따로 막는다 */
const MAX_SHEET_ROWS = 1_048_576

// ─── 숫자값 정리 ──────────────────────────────────────

/** 부동소수점 아티팩트 정리 (132.30000000000001 → 132.3, 지수 표기 7.0000000000000007E-2 → 0.07). 숫자 칸에만 쓴다 */
function cleanNumericValue(raw: string): string {
  if (!/^-?\d+(?:\.\d+|(?:\.\d+)?E[+-]?\d+)$/i.test(raw)) return raw
  const num = parseFloat(raw)
  if (!isFinite(num)) return raw
  // 정수는 정리할 꼬리가 없다. 15자리로 자르면 큰 수의 끝자리를 잃는다 (XLS 경로와 같은 규칙)
  if (Number.isInteger(num)) return num.toString()
  // toPrecision(15)로 IEEE 754 오차 제거 후 불필요한 후행 0 제거
  const cleaned = parseFloat(num.toPrecision(15)).toString()
  return cleaned
}

// ─── 셀 참조 파싱 ──────────────────────────────────────

/** "A1" → { col: 0, row: 0 }, "AB123" → { col: 27, row: 122 } */
function parseCellRef(ref: string): { col: number; row: number } | null {
  const m = ref.match(/^([A-Z]+)(\d+)$/)
  if (!m) return null
  let col = 0
  for (const ch of m[1]) col = col * 26 + (ch.charCodeAt(0) - 64)
  return { col: col - 1, row: parseInt(m[2], 10) - 1 }
}

/** "A1:C3" → { startCol, startRow, endCol, endRow } */
function parseMergeRef(ref: string): { startCol: number; startRow: number; endCol: number; endRow: number } | null {
  const parts = ref.split(":")
  if (parts.length !== 2) return null
  const start = parseCellRef(parts[0])
  const end = parseCellRef(parts[1])
  if (!start || !end) return null
  return { startCol: start.col, startRow: start.row, endCol: end.col, endRow: end.row }
}

// ─── XML 헬퍼 ──────────────────────────────────────────

function getElements(parent: Element, tagName: string): Element[] {
  const nodes = parent.getElementsByTagName(tagName)
  const result: Element[] = []
  for (let i = 0; i < nodes.length; i++) result.push(nodes[i] as Element)
  if (result.length > 0) return result
  // 한셀(HCell) 등은 spreadsheetml을 접두사로 선언(<x:sheet>) — localName 폴백 매칭
  const nsNodes = parent.getElementsByTagNameNS?.("*", tagName)
  if (nsNodes) for (let i = 0; i < nsNodes.length; i++) result.push(nsNodes[i] as Element)
  return result
}

function getTextContent(el: Element): string {
  return el.textContent?.trim() ?? ""
}

/** 칸 글 → IR 글: 엑셀 이스케이프(_x000D_)를 풀고, 리터럴 $ 는 \$, "<sub>" 는 \<sub> (#122) */
function cellText(raw: string): string {
  return escapeLiteralTags(escapeLiteralDollar(decodeXstring(raw)))
}

function parseXml(text: string, warnings?: ParseWarning[], part = ""): Document {
  return new DOMParser(warnInto(warnings, `XLSX ${part}`)).parseFromString(stripDtd(text), "text/xml") as unknown as Document
}

// ─── 공유 문자열 파싱 ──────────────────────────────────

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }
const TAG_RE: Record<string, RegExp> = {}

/** xml 에서 이름이 name 인 요소(접두사 무관)마다 [여는 태그 시작, 안쪽 시작, 안쪽 끝, 닫는 태그 끝]. 자기 닫는 요소는 안쪽이 빈 구간.
 *  같은 이름이 겹치거나 닫히지 않거나 짝 없는 닫는 태그가 있으면 null (DOM 으로).
 *  여는 태그마다 정규식 [\s\S]*? 로 닫는 태그를 찾으면, 닫히지 않는 여는 태그(이름이 si 로 시작하는 si.a 포함)마다 끝까지 훑어
 *  제곱 시간이었다(6KB XLSX, 12만 개 64.8초). 태그를 한 번만 앞에서 뒤로 짝짓는다 */
function elementSpans(xml: string, name: string): Array<[number, number, number, number]> | null {
  const re = (TAG_RE[name] ??= new RegExp(`<(/?)(?:[\\w.-]+:)?${name}(?=[\\s/>])[^>]*?(/?)>`, "g"))
  re.lastIndex = 0
  const out: Array<[number, number, number, number]> = []
  let start = -1, body = -1
  for (let m = re.exec(xml); m; m = re.exec(xml)) {
    const end = m.index + m[0].length
    if (m[1]) {
      if (body < 0) return null
      out.push([start, body, m.index, end])
      start = body = -1
    } else if (body >= 0) return null
    else if (m[2]) out.push([m.index, end, end, end])
    else { start = m.index; body = end }
  }
  return body >= 0 ? null : out
}

/** 공유 문자열의 흔한 꼴(si 안 t·r·rPh, 기본 엔티티)은 DOM 없이 읽는다: 묶음 DOM 으로도 82MB(300만 항목)에 RSS 2GB 를 썼다.
 *  CDATA·주석·DTD·모르는 엔티티·짝이 맞지 않는 태그가 있으면 null (DOM 으로). 규칙은 collectRichText 와 같다: rPh(후리가나) 글은 빼고 t 글을 잇는다 */
function sharedStringsFast(xml: string): string[] | null {
  if (/<!\[CDATA\[|<!--|<!DOCTYPE|<!ENTITY/.test(xml)) return null
  const out: string[] = []
  const sis = elementSpans(xml, "si")
  if (!sis) return null
  for (const [, from, to] of sis) {
    let body = xml.slice(from, to)
    const rph = elementSpans(body, "rPh")
    if (!rph) return null
    if (rph.length) {
      let kept = "", at = 0
      for (const [s, , , e] of rph) { kept += body.slice(at, s); at = e }
      body = kept + body.slice(at)
    }
    const ts = elementSpans(body, "t")
    if (!ts) return null
    let text = ""
    for (const [, a, b] of ts) text += body.slice(a, b)
    // 글 안에 태그·엔티티 아닌 & 가 있으면 DOM 으로 (깨진 XML 은 DOM 이 경고를 낸다)
    if (text.includes("<") || /&(?!(?:#\d+|#x[0-9a-fA-F]+|\w+);)/.test(text)) return null
    let bad = false
    // XML 줄 끝 정규화(\r\n·\r → \n)와 기본·숫자 엔티티 풀기
    const decoded = text.replace(/\r\n?/g, "\n").replace(/&(?:#(\d+)|#x([0-9a-fA-F]+)|(\w+));/g, (all, dec, hex, name) => {
      if (dec || hex) { const cp = parseInt(dec ?? hex, dec ? 10 : 16); if (cp > 0 && cp <= 0x10ffff) return String.fromCodePoint(cp) }
      else if (NAMED[name]) return NAMED[name]
      bad = true
      return all
    })
    if (bad) return null
    out.push(cellText(decoded))
  }
  return out
}

/** si/is 하위 t 텍스트 수집 — rPh(후리가나) 하위 t는 본문이 아니므로 제외 */
function collectRichText(root: Element): string {
  let out = ""
  // 재귀 대신 스택으로(차례는 같다): si 안 8,000겹이 호출 스택을 넘겨 문서 전체가 실패했다
  const stack: Array<{ list: ArrayLike<Node>; i: number }> = [{ list: root.childNodes as unknown as ArrayLike<Node>, i: 0 }]
  while (stack.length) {
    const top = stack[stack.length - 1]
    if (top.i >= top.list.length) { stack.pop(); continue }
    const child = top.list[top.i++]
    if (child.nodeType !== 1) continue
    const el = child as Element
    const local = el.localName || el.tagName?.replace(/^[^:]+:/, "") || ""
    if (local === "rPh") continue
    if (local === "t") out += cellText(el.textContent ?? "")
    else stack.push({ list: el.childNodes as unknown as ArrayLike<Node>, i: 0 })
  }
  return out
}

/** 공유 문자열: 통째로 DOM 을 만들면 82MB(300만 항목)에 RSS 3.6GB 를 썼다. 시트처럼 </si> 경계에서 잘라 묶음마다 DOM 을 만들고 버린다
 *  (루트 여는 태그를 다시 씌워 네임스페이스는 같다). CDATA·주석이 있으면 경계 문자열이 글로 끼어들 수 있어 통째로 */
function parseSharedStrings(xml: string, warnings?: ParseWarning[]): string[] {
  const fast = sharedStringsFast(xml)
  if (fast) return fast
  const strings: string[] = []
  const take = (part: string) => {
    const doc = parseXml(part, warnings, "xl/sharedStrings.xml")
    // <si><t>text</t></si> 또는 <si><r><t>text</t></r>...</si>
    for (const si of getElements(doc.documentElement, "si")) strings.push(collectRichText(si))
  }
  const root = /<([\w.-]+:)?sst\b[^>]*>/.exec(xml)
  if (!root || xml.includes("<![CDATA[") || xml.includes("<!--")) { take(xml); return strings }
  const close = `</${root[1] ?? ""}sst>`
  const end = xml.lastIndexOf(close)
  if (end < 0) { take(xml); return strings }
  const siEnd = /<\/(?:[\w.-]+:)?si>/g
  siEnd.lastIndex = root.index + root[0].length
  let start = siEnd.lastIndex
  for (let m = siEnd.exec(xml); m && m.index < end; m = siEnd.exec(xml)) {
    if (siEnd.lastIndex - start < CHUNK_CHARS) continue
    take(root[0] + xml.slice(start, siEnd.lastIndex) + close)
    start = siEnd.lastIndex
  }
  if (start < end || !strings.length) take(root[0] + xml.slice(start, end) + close)
  return strings
}

// ─── 날짜 서식 판정 ────────────────────────────────────

/**
 * 날짜 서식 셀의 종류: "elapsed" 는 [h]:mm:ss 처럼 24시간을 넘겨 세는 경과 시간(날짜가 아니라 길이).
 * "time:<서식>" 은 날짜 없이 시각만 든 서식(h:mm·h:mm:ss AM/PM·h"시" mm"분" 등): 엑셀 화면처럼 그 서식대로 시각을 낸다.
 * "weekday:<서식>" 은 한국어 요일만 든 서식(aaa "월"·aaaa "월요일")
 */
export type DateKind = "date" | "datetime" | "elapsed" | `time:${string}` | `weekday:${string}`

/** ECMA-376 내장 날짜 numFmtId (14~17: 날짜, 18~22·45·47: 시각 포함, 46: 경과 시간 [h]:mm:ss).
 *  27~36·50~58 은 동아시아 판 내장 서식(로캘마다 모양이 다르다, §18.8.30) — 한국어판 표를 따른다: 32·33 은 시각
 *  (h"시" mm"분"), 나머지는 날짜(31 = yyyy"년" mm"월" dd"일" 등). styles.xml 에 numFmt 정의 없이 번호만 쓰여 종전엔
 *  시리얼 숫자로 나왔다 (인사혁신처 고시 명단 시트의 고시일 "42734" = 2016년 12월 30일, formats xlsx 3건) */
const BUILTIN_DATE_FMT: ReadonlyMap<number, DateKind> = new Map<number, DateKind>([
  [14, "date"], [15, "date"], [16, "date"], [17, "date"],
  // 시각만 든 내장 서식은 그 서식 문자열로(ECMA-376 §18.8.30, 32·33 은 한국어판)
  [18, "time:h:mm AM/PM"], [19, "time:h:mm:ss AM/PM"], [20, "time:h:mm"], [21, "time:h:mm:ss"], [22, "datetime"],
  [45, "time:mm:ss"], [46, "elapsed"], [47, "time:mm:ss.0"],
  ...[27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58].map(id => [id, "date"] as [number, DateKind]),
  [32, `time:h"시" mm"분"`], [33, `time:h"시" mm"분" ss"초"`],
])

/**
 * 커스텀 formatCode의 날짜 패턴 감지.
 * 따옴표 리터럴·[조건/색상]·\이스케이프를 제거한 뒤 y/m/d/h가 있으면 날짜,
 * 그중 h/s가 있으면 시간 포함(datetime)으로 분류. 날짜 아니면 null.
 * [h]·[mm]·[ss] 는 24시간을 넘겨 세는 경과 시간이라 elapsed — 대괄호를 지우기 전에 본다.
 * aaa·aaaa 만 있으면 요일(근무표에서 날짜 칸을 한 번 더 참조해 "월" 로 보인다). 종전엔 날짜로 보지 않아 일련번호 46370 이 나왔다.
 * y·d 없이 h/s 만 있으면 시각만 든 서식이라 "time:<서식>"(종전엔 datetime 이라 "1899-12-31T09:30:00" 처럼 기준일이 붙었다).
 */
export function classifyDateFormat(code: string): DateKind | null {
  if (/\[(?:h+|m+|s+)\]/i.test(code.replace(/"[^"]*"/g, "").replace(/\\./g, ""))) return "elapsed"
  const stripped = code.replace(/"[^"]*"/g, "").replace(/\[[^\]]*\]/g, "").replace(/\\./g, "")
  if (!/[ymdh]/i.test(stripped)) return /a{3}/i.test(stripped) ? `weekday:${code}` : null
  if (!/[hs]/i.test(stripped)) return "date"
  // AM/PM·A/P 의 a·p·m 은 서식 글자가 아니다
  return /[yd]/i.test(stripped.replace(/AM\/PM|A\/P/gi, "")) ? "datetime" : `time:${code}`
}

/**
 * 시각만 든 서식으로 시리얼의 하루 안 시각을 엑셀 화면처럼 쓴다: h·hh(시), m·mm(분), s·ss(초), 초 뒤 .0·.00(초 소수),
 * AM/PM(오전/오후, [$-409] 같은 다른 로캘이면 AM/PM)·A/P, 따옴표 글·역슬래시 글자는 그대로, [색·로캘]·_x·*x 는 뺀다.
 * 구역(;)이 여럿이면 첫 구역. 엑셀처럼 초 단위(초 소수 자리가 있으면 그 자리)로 반올림하고 더 큰 단위는 자른다
 */
function formatTimeOfDay(serial: number, code: string): string {
  // 첫 구역(따옴표 밖 ;)
  let section = ""
  for (let i = 0, quoted = false; i < code.length; i++) {
    const c = code[i]
    if (c === '"') quoted = !quoted
    else if (c === "\\" && !quoted) { section += c + (code[i + 1] ?? ""); i++; continue }
    else if (c === ";" && !quoted) break
    section += c
  }
  // 로캘 표지가 없거나 한국어([$-412])·시스템([$-F400]) 이면 오전/오후, 다른 로캘([$-409] 등)이면 AM/PM
  const loc = /\[\$[^-\]]*-([^\]]*)\]/.exec(section)?.[1]?.toLowerCase()
  const english = loc !== undefined && !/^(?:0*412|f400|f800|x-sys\w*)$/.test(loc)
  type Tok = { t: "h" | "m" | "s" | "frac" | "ampm" | "ap" | "lit"; n: number; v?: string }
  const toks: Tok[] = []
  for (let i = 0; i < section.length;) {
    const c = section[i]
    const run = (ch: string): number => { let k = i; while (k < section.length && section[k].toLowerCase() === ch) k++; return k - i }
    if (c === '"') { const end = section.indexOf('"', i + 1); const e = end < 0 ? section.length : end; toks.push({ t: "lit", n: 0, v: section.slice(i + 1, e) }); i = e + 1 }
    else if (c === "\\") { toks.push({ t: "lit", n: 0, v: section[i + 1] ?? "" }); i += 2 }
    else if (c === "[") { const end = section.indexOf("]", i); i = end < 0 ? section.length : end + 1 }
    else if (c === "_" || c === "*") i += 2
    else if (/^AM\/PM/i.test(section.slice(i, i + 5))) { toks.push({ t: "ampm", n: 0 }); i += 5 }
    else if (/^A\/P/i.test(section.slice(i, i + 3))) { toks.push({ t: "ap", n: 0, v: section[i] }); i += 3 }
    else if (/[hms]/i.test(c)) { const n = run(c.toLowerCase()); toks.push({ t: c.toLowerCase() as "h" | "m" | "s", n }); i += n }
    else if (c === "." && section[i + 1] === "0" && toks.some(x => x.t === "s")) { let k = i + 1; while (section[k] === "0") k++; toks.push({ t: "frac", n: k - i - 1 }); i = k }
    else { toks.push({ t: "lit", n: 0, v: c }); i++ }
  }
  const digits = Math.min(3, toks.find(x => x.t === "frac")?.n ?? 0)
  const unit = 10 ** digits
  const day = 86400 * unit
  let units = Math.round((serial - Math.floor(serial)) * day)
  if (units >= day) units -= day
  const sec = Math.floor(units / unit), sub = units % unit
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60
  const twelve = toks.some(x => x.t === "ampm" || x.t === "ap")
  const pad = (v: number, n: number): string => (n >= 2 ? String(v).padStart(2, "0") : String(v))
  let out = ""
  for (const x of toks) {
    if (x.t === "h") out += pad(twelve ? h % 12 || 12 : h, x.n)
    else if (x.t === "m") out += pad(m, x.n)
    else if (x.t === "s") out += pad(s, x.n)
    else if (x.t === "frac") out += "." + String(sub).padStart(digits, "0").slice(0, x.n).padEnd(x.n, "0")
    else if (x.t === "ampm") out += english ? (h < 12 ? "AM" : "PM") : (h < 12 ? "오전" : "오후")
    else if (x.t === "ap") out += x.v === "a" ? (h < 12 ? "a" : "p") : (h < 12 ? "A" : "P")
    else out += x.v
  }
  return out.trim()
}

/** 내장/커스텀 numFmtId → 날짜 종류 (날짜 아니면 null) */
export function dateKindOfFmt(fmtId: number, customFormats: Map<number, string>): DateKind | null {
  const builtin = BUILTIN_DATE_FMT.get(fmtId)
  if (builtin) return builtin
  const code = customFormats.get(fmtId)
  return code !== undefined ? classifyDateFormat(code) : null
}

/**
 * Excel 날짜 시리얼 → ISO 문자열 (date1904 반영).
 * 1900 체계는 존재하지 않는 1900-02-29(시리얼 60) 이전 구간 보정.
 * 범위 밖(음수·year>9999)이면 null → 호출자가 원시값 유지.
 */
export function dateSerialToIso(serial: number, date1904: boolean, kind: DateKind): string | null {
  if (!isFinite(serial) || serial < 0) return null
  // 시각만 든 서식은 하루 안 시각만 서식대로(9:30·오후 3:05:00·9시 30분). 날짜 체계와 무관하다
  if (kind.startsWith("time:")) return formatTimeOfDay(serial, kind.slice(5))
  // 경과 시간은 날짜가 아니라 길이 — 기준일을 붙이지 않고 24시간을 넘겨 센다(1.5 → 36:00:00, 근무 시간 합계 등)
  if (kind === "elapsed") {
    const total = Math.round(serial * 86400)
    const hh = Math.floor(total / 3600)
    const mm = Math.floor((total % 3600) / 60)
    const ss = total % 60
    return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}`
  }
  if (kind.startsWith("weekday:")) {
    // 엑셀 요일은 시리얼을 7로 나눈 나머지(1 = 일요일)
    const day = "토일월화수목금"[Math.floor(serial + (date1904 ? 1462 : 0)) % 7]
    return kind.slice(8).split(";")[0].replace(/"([^"]*)"|\\(.)|\[[^\]]*\]|[_*].|a{3,4}/gi,
      (m, quoted?: string, escaped?: string) => quoted ?? escaped ?? (/^a/i.test(m) ? day + (m.length > 3 ? "요일" : "") : "")).trim()
  }
  // 1900 체계 시리얼 60 은 엑셀이 있다고 치는 1900-02-29 다(엑셀 화면도 그렇게 보인다). Date 로는 만들 수 없어 글로 짓는다.
  // 종전엔 59 와 같은 1900-02-28 로 나왔다(XLS·XLSX 공통)
  if (!date1904 && serial >= 60) {
    const inDay = Math.round((serial - 60) * 86400000)
    if (inDay < 86400000) return kind === "datetime" ? `1900-02-29T${new Date(inDay).toISOString().slice(11, 19)}` : "1900-02-29"
  }
  let days = serial
  if (date1904) days += 1462
  else if (days < 60) days += 1
  // 기준일 1899-12-30 — epoch(1970-01-01)의 시리얼은 25569
  const ms = Math.round((days - 25569) * 86400000)
  const d = new Date(ms)
  if (isNaN(d.getTime()) || d.getUTCFullYear() > 9999) return null
  const iso = d.toISOString()
  return kind === "datetime" ? iso.slice(0, 19) : iso.slice(0, 10)
}

/**
 * 0 채움 숫자 서식("000-0000-0000"·"000000-0000000"·"00000") → 칸 모양(0 자리와 글자). 0 과 구분 글자(줄표·빈칸·괄호·빗금,
 * 따옴표·역슬래시로 적은 글자)만 든 한 구역 서식만. 엑셀에 01023456789 를 치면 숫자 1023456789 와 이 서식으로 저장돼, 원시값만 읽으면
 * 앞 0 과 줄표가 빠진 번호가 나왔다(전화·주민번호 가리기가 못 찾음). 따옴표·이스케이프 밖 점은 소수점이다(0.000 서식의 1234).
 */
export function digitPattern(code: string, hash = false): string | null {
  if (!code || code.includes(";")) return null
  const literal = (s: string) => s.replace(/0/g, "\u0000").replace(/#/g, "\u0001") // 글자로 적은 0·# 은 자리가 아니다
  let out = ""
  let zeros = 0
  for (let i = 0; i < code.length; i++) {
    const c = code[i]
    if (c === "0" || (hash && c === "#")) { out += c; zeros++ }
    else if (c === "\\" && i + 1 < code.length) out += literal(code[++i])
    else if (c === '"') {
      const end = code.indexOf('"', i + 1)
      if (end < 0) return null
      out += literal(code.slice(i + 1, end))
      i = end
    } else if ("- ()/".includes(c)) out += c
    else return null
  }
  return zeros >= 4 ? out : null
}

/** 정수 값을 0 채움 모양에 채운다. 자리보다 길거나 정수가 아니면 null */
export function fillDigits(raw: string, pattern: string): string | null {
  if (!/^\d+$/.test(raw)) return null
  const slots = (pattern.match(/[0#]/g) ?? []).length
  if (raw.length > slots) return null
  let k = raw.length - slots
  return pattern.replace(/[0#]/g, c => raw[k++] ?? (c === "0" ? "0" : "")).replace(/\u0000/g, "0").replace(/\u0001/g, "#")
}

/**
 * 엑셀 "전화번호" 기본 서식 "[<=9999999]###-####;(0##) ###-####" 처럼 값의 크기로 두 구역을 고르는 서식까지 값 → 칸 글(못 채우면 null).
 * 이 서식은 # 자리가 있다: 숫자가 모자라면 자리를 비우고, 그래서 줄표로 시작하게 되는 짧은 값은 음수로 읽히니 원시값으로 둔다
 */
export type DigitFormat = (raw: string) => string | null
export function digitFormat(code: string): DigitFormat | null {
  const two = /^\[<(=?)(\d+)\]([^;]+);([^;]+)$/.exec(code)
  const low = digitPattern(two ? two[3] : code, !!two), high = two && digitPattern(two[4], true)
  if (!low || (two && !high)) return null
  if (!two || !high) return raw => fillDigits(raw, low)
  const limit = Number(two[2]) + (two[1] ? 1 : 0)
  return raw => {
    const text = fillDigits(raw, Number(raw) < limit ? low : high)?.trim()
    return text && !/^[-/]/.test(text) ? text : null
  }
}

/** styles.xml → cellXfs 인덱스별 날짜 서식 종류 (날짜 아닌 xf는 미포함). digitXfs 를 주면 0 채움 숫자 서식도 채운다 */
function parseStyleDateXfs(xml: string, warnings?: ParseWarning[], digitXfs?: Map<number, DigitFormat>, percentXfs?: Map<number, PercentDigits>): Map<number, DateKind> {
  const doc = parseXml(xml, warnings, "xl/styles.xml")
  const customFormats = new Map<number, string>()
  for (const el of getElements(doc.documentElement, "numFmt")) {
    const id = parseInt(el.getAttribute("numFmtId") ?? "", 10)
    if (isNaN(id)) continue
    customFormats.set(id, el.getAttribute("formatCode") ?? "")
  }
  const dateXfs = new Map<number, DateKind>()
  const cellXfsEls = getElements(doc.documentElement, "cellXfs")
  if (cellXfsEls.length === 0) return dateXfs
  const xfs = getElements(cellXfsEls[0], "xf")
  for (let i = 0; i < xfs.length; i++) {
    const fmtId = parseInt(xfs[i].getAttribute("numFmtId") ?? "", 10)
    if (isNaN(fmtId)) continue
    const kind = dateKindOfFmt(fmtId, customFormats)
    if (kind) dateXfs.set(i, kind)
    const digits = digitXfs && customFormats.has(fmtId) ? digitFormat(customFormats.get(fmtId)!) : null
    if (digits) digitXfs!.set(i, digits)
    const pct = percentXfs ? percentDecimals(fmtId, customFormats) : null
    if (pct) percentXfs!.set(i, pct)
  }
  return dateXfs
}

/**
 * 백분율 서식의 소수 자리: max 까지 반올림하고, min 을 넘는 끝 0 은 뺀다("0.##%" 은 0~2).
 * pre·post 는 숫자 앞뒤에 엑셀이 그대로 찍는 구역 글자(없으면 "" 와 "%"), text 는 자리(0·#·?)가 없는 구역이 보이는 글 전부("-" 등).
 * neg·zero 는 둘째(음수)·셋째(0) 구역이 있을 때 그 구역(null 이면 그 구역은 백분율로 보이지 않아 원래 값을 둔다)
 */
export interface PercentDigits { min: number; max: number; pre?: string; post?: string; text?: string; neg?: PercentDigits | null; zero?: PercentDigits | null }

/** 서식 낱말: lit 이면 화면에 그대로 찍히는 글, 아니면 서식 글자 한 자(자리 0·#·?, 소수점, %, - ( △ 등) */
interface FmtToken { s: string; lit: boolean }

/**
 * 서식 코드 → 구역별 낱말. 따옴표 글·역슬래시 글자는 그 글, [$₩-412] 는 기호, 다른 대괄호([Red]·[<1]·[DBNum1]·[$-412])는 없음,
 * 빈칸 너비 _x 는 빈칸 하나, 채움 *x 는 없음 (ECMA-376 §18.8.31). 따옴표 안 ; 은 구역을 나누지 않는다
 */
function formatSections(code: string): FmtToken[][] {
  const sections: FmtToken[][] = [[]]
  for (const m of code.matchAll(/"([^"]*)"?|\\([\s\S])|\[\$([^\]-]*)[^\]]*\]|\[[^\]]*\]?|_[\s\S]?|\*[\s\S]?|[\s\S]/g)) {
    const t = m[0], lit = m[1] ?? m[2] ?? m[3] ?? (t[0] === "_" ? " " : t[0] === "[" || t[0] === "*" ? "" : null)
    if (t === ";") sections.push([])
    else sections[sections.length - 1].push(lit === null ? { s: t, lit: false } : { s: lit, lit: true })
  }
  return sections
}

/**
 * 서식 한 구역의 백분율 꼴. 날짜 글자가 있거나, 자리(0·#·?)는 있는데 % 가 없으면 null.
 * 자리가 없는 구역은 그 글이 화면 값 전부다(0 구역 "-" 는 "-"). needPercent(첫 구역)면 % 가 있어야 하고, 보일 글이 비면 값을 지우지 않게 null.
 * zero(셋째 구역)는 값이 0 이라 100 을 곱해도 같으니 % 가 없어도 되고, 0 에는 #·? 자리가 아무것도 찍지 않는다(회계 꼴 _(* "-"??_) 은 "-")
 */
function sectionPercent(tokens: FmtToken[], needPercent = false, zero = false): PercentDigits | null {
  if (zero) tokens = tokens.filter(t => t.lit || !/^[#?]$/.test(t.s))
  const chars = tokens.map(t => t.lit ? "" : t.s).join("")
  if (/[yYmMdDhHsS]/.test(chars) || (needPercent && !chars.includes("%"))) return null
  // 엑셀이 그대로 찍는 글자: % 와 $ - + ( ) : / 빈칸 등, △ 같은 일반 글자. 숫자 밖 쉼표는 1000 나누기라 보이지 않는다
  const shown = (ts: FmtToken[]) => ts.map(t => t.lit || t.s !== "," ? t.s : "").join("")
  const isDigit = (t: FmtToken) => !t.lit && /^[0#?]$/.test(t.s)
  const first = tokens.findIndex(isDigit)
  if (first < 0) {
    const text = shown(tokens).trim()
    return text ? { min: 0, max: 0, text } : null
  }
  if (!zero && !chars.includes("%")) return null
  let last = tokens.length - 1
  while (!isDigit(tokens[last])) last--
  const start = first > 0 && !tokens[first - 1].lit && tokens[first - 1].s === "." ? first - 1 : first // ".0%" 의 소수점
  const digits = (/\.([0#?]+)/.exec(chars)?.[1] ?? "").slice(0, 30) // 엑셀 소수 자리 상한 30
  return { min: digits.lastIndexOf("0") + 1, max: digits.length, pre: shown(tokens.slice(0, start)), post: shown(tokens.slice(last + 1)) }
}

/** 백분율 서식의 소수 자리 (내장 9 "0%"·10 "0.00%", 따옴표·역슬래시 밖에 % 가 든 사용자 서식). 아니면 null (ECMA-376 §18.8.30) */
export function percentDecimals(fmtId: number, custom: Map<number, string>): PercentDigits | null {
  if (fmtId === 9) return { min: 0, max: 0 }
  if (fmtId === 10) return { min: 2, max: 2 }
  const code = custom.get(fmtId)
  if (!code) return null
  // 따옴표 글·역슬래시 글자·대괄호([Red]·[DBNum1]·[$-412])·빈칸 너비(_x)·채움(*x)은 서식 글자로 보지 않는다.
  // 대괄호를 두면 [Red] 의 d·[Magenta] 의 M 을 날짜 글자로 봤고, "_%" 는 % 너비 빈칸인데 백분율로 봤다
  const sections = formatSections(code)
  const pos = sectionPercent(sections[0], true)
  if (!pos) return null
  // 조건 구역([<1] 등)은 구역 뜻이 달라 종전처럼 첫 구역 자리 수만 쓴다(구역 글자 없이 "-" 와 "%")
  if (/\[[<>=]/.test(code.replace(/"[^"]*"|\\./g, ""))) return pos.text !== undefined ? { min: 0, max: 0 } : { min: pos.min, max: pos.max }
  if (sections.length < 2) return pos
  // 둘째 구역은 음수, 셋째는 0. 엑셀은 그 구역 서식으로 보인다("0%;-0.0%" 의 -0.1234 는 -12.3%, "0%;-0.0" 은 % 없는 -0.25)
  return { ...pos, neg: sectionPercent(sections[1]), ...(sections.length > 2 ? { zero: sectionPercent(sections[2], false, true) } : {}) }
}

/**
 * 백분율 칸 값: 엑셀 화면처럼 100 을 곱해 % 를 붙인다(0.25 → "25%"). 숫자가 아니면 null.
 * 엑셀은 15자리 십진 값을 반올림한다. 이진 값을 곱해 toFixed 하면 0.285 가 28.499… 라 "28%"(화면 29%)가 됐다: 0.00% 서식의 끝자리 5 는 절반 가까이 틀렸다.
 * 음수·0 은 제 구역(neg·zero)이 있으면 그 구역으로, 그 구역이 null 이면 null(원래 값). 구역 앞뒤 글자는 그대로 붙인다.
 * 음수 구역이 따로 있으면 엑셀은 부호를 찍지 않는다(0.0%;△0.0% 의 -0.056 은 "△5.6%", 회계 꼴은 "(5.6%)"). 음수 구역이 없으면 맨 앞에 "-".
 * 앞뒤 빈칸(_) 등 줄맞춤 빈칸은 걷는다
 */
export function percentText(raw: string, digits: PercentDigits): string | null {
  const n = Number(raw.trim())
  if (!raw.trim() || !Number.isFinite(n)) return null
  const sec = n < 0 && digits.neg !== undefined ? digits.neg : n === 0 && digits.zero !== undefined ? digits.zero : digits
  if (!sec) return null
  if (sec.text !== undefined) return `${n < 0 && sec === digits ? "-" : ""}${sec.text}`
  const { min, max } = sec
  const [mantissa, exp] = Math.abs(n).toExponential(14).split("e")
  const sig = BigInt(mantissa.replace(".", "")), shift = Number(exp) - 14 + 2 + max
  const scaled = shift >= 0 ? sig * 10n ** BigInt(shift) : (sig + 5n * 10n ** BigInt(-shift - 1)) / 10n ** BigInt(-shift)
  const text = scaled.toString().padStart(max + 1, "0"), point = text.length - max
  let end = text.length
  while (end > point + min && text[end - 1] === "0") end--
  const body = `${sec.pre ?? ""}${text.slice(0, point)}${end > point ? "." + text.slice(point, end) : ""}${sec.post ?? "%"}`
  return `${n < 0 && sec === digits ? "-" : ""}${body.trim()}`
}

// ─── 시트 목록 파싱 ─────────────────────────────────────

interface SheetInfo {
  name: string
  sheetId: string
  rId: string
}

const NS_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const NS_REL_STRICT = "http://purl.oclc.org/ooxml/officeDocument/relationships"

function parseWorkbook(xml: string, warnings?: ParseWarning[]): { sheets: SheetInfo[]; date1904: boolean } {
  const doc = parseXml(xml, warnings, "xl/workbook.xml")
  const sheets: SheetInfo[] = []
  const sheetElements = getElements(doc.documentElement, "sheet")
  for (const el of sheetElements) {
    sheets.push({
      name: el.getAttribute("name") ?? `Sheet${sheets.length + 1}`,
      sheetId: el.getAttribute("sheetId") ?? "",
      rId: el.getAttributeNS(NS_REL, "id") ?? el.getAttributeNS(NS_REL_STRICT, "id") ?? el.getAttribute("r:id") ?? "",
    })
  }
  // workbookPr date1904 — 날짜 시리얼 기준 체계
  const prEls = getElements(doc.documentElement, "workbookPr")
  const d1904 = prEls.length > 0 ? prEls[0].getAttribute("date1904") : null
  return { sheets, date1904: d1904 === "1" || d1904 === "true" }
}

/** workbook.xml.rels 파싱 → rId → target 매핑 */
function parseRels(xml: string, warnings?: ParseWarning[]): Map<string, string> {
  const doc = parseXml(xml, warnings, "xl/_rels/workbook.xml.rels")
  const map = new Map<string, string>()
  const rels = getElements(doc.documentElement, "Relationship")
  for (const rel of rels) {
    const id = rel.getAttribute("Id")
    const target = rel.getAttribute("Target")
    if (id && target) map.set(id, target)
  }
  return map
}

// ─── 워크시트 파싱 ──────────────────────────────────────

/** 행 묶음 크기(글자 수) — 시트 XML 을 통째로 DOM 으로 만들면 칸마다 노드가 여럿 남아 5,400만 자 시트(개표 결과 134만 칸)가
 *  RSS 4.4GB 를 먹었다(압축 해제 상한 100MB 시트면 8GB 대). 이만큼 넘은 첫 행 경계에서 잘라 묶음마다 DOM 을 만들고 버린다
 *  (행 폭과 무관하게 묶음 DOM 이 수십 MB 안 — 256K 자로 같은 시트 RSS 4.4GB → 0.7~0.9GB) */
const CHUNK_CHARS = 1 << 18

/**
 * 시트 XML 을 행 묶음 문서 문자열로 자른다 — 묶음마다 루트 여는 태그(네임스페이스 선언)와 sheetData 여는 태그를 다시 씌워
 * 행 안 해석(접두어·엔티티)은 통째 파싱과 같다. 마지막 묶음은 sheetData 뒤(병합 목록)를 담은 문서. sheetData 가 없거나
 * 행 경계 문자열이 글로 끼어들 수 있는 CDATA·주석이 sheetData 안에 있으면 통째로 한 묶음
 */
function* sheetXmlChunks(xml: string): Generator<string> {
  const root = /<([\w.-]+:)?worksheet\b[^>]*>/.exec(xml)
  const sd = /<(([\w.-]+:)?sheetData)\b[^>]*?(\/?)>/.exec(xml)
  if (!root || !sd || sd.index < root.index) { yield xml; return }
  const rootClose = `</${root[1] ?? ""}worksheet>`
  // 병합 목록을 담는 마지막 묶음에는 sheetData 앞 부분도 싣는다 — 스키마(CT_Worksheet) 순서상 mergeCells 는 sheetData 뒤지만
  // 앞에 두는 생성기도 있고, 통째 파싱하던 종전 파서는 위치와 무관하게 읽었다
  const head = xml.slice(root.index + root[0].length, sd.index)
  if (sd[3] === "/") { yield root[0] + head + xml.slice(sd.index + sd[0].length); return }
  const bodyStart = sd.index + sd[0].length
  const sdClose = `</${sd[1]}>`
  const bodyEnd = xml.indexOf(sdClose, bodyStart)
  const cdata = xml.indexOf("<![CDATA[", bodyStart), comment = xml.indexOf("<!--", bodyStart)
  if (bodyEnd < 0 || (cdata >= 0 && cdata < bodyEnd) || (comment >= 0 && comment < bodyEnd)) { yield xml; return }
  const wrap = (body: string) => `${root[0]}${sd[0]}${body}${sdClose}${rootClose}`
  const rowEnd = /<\/(?:[\w.-]+:)?row>/g
  rowEnd.lastIndex = bodyStart
  let start = bodyStart
  for (let m = rowEnd.exec(xml); m && m.index < bodyEnd; m = rowEnd.exec(xml)) {
    if (rowEnd.lastIndex - start < CHUNK_CHARS) continue
    yield wrap(xml.slice(start, rowEnd.lastIndex))
    start = rowEnd.lastIndex
  }
  if (start < bodyEnd) yield wrap(xml.slice(start, bodyEnd))
  yield root[0] + head + xml.slice(bodyEnd + sdClose.length)
}

/** 워크시트 XML → 행별 칸 글(희소, 행 번호 → 열별 글) + 병합. 표로 펼치는 건 sheet-blocks */
function parseWorksheet(
  xml: string,
  sharedStrings: string[],
  dateXfs: Map<number, DateKind>,
  date1904: boolean,
  warnings?: ParseWarning[],
  part?: string,
  digitXfs?: Map<number, DigitFormat>,
  percentXfs?: Map<number, PercentDigits>,
): { rows: Map<number, string[]>; merges: SheetMerge[]; maxCol: number } {
  const rows = new Map<number, string[]>()
  let maxCol = -1
  let prevRow = -1 // 직전 행 번호 — r 부재 행의 순차 유도용 (ECMA-376: r은 optional)
  let doc: Document | undefined // 마지막 묶음 — sheetData 뒤(병합 목록)가 담긴 문서

  // 데이터 행 파싱 (행 묶음마다)
  for (const chunk of sheetXmlChunks(xml)) {
    doc = parseXml(chunk, warnings, part)
    const rowEls = getElements(doc.documentElement, "row")
    for (const rowEl of rowEls) {
      const rAttr = rowEl.getAttribute("r")
      const rowNum = rAttr !== null ? parseInt(rAttr, 10) - 1 : prevRow + 1
      if (rowNum < 0 || rowNum >= MAX_SHEET_ROWS) continue
      if (Number.isFinite(rowNum)) prevRow = rowNum

      const cells = getElements(rowEl, "c")
      let prevCol = -1 // 직전 셀 열 — r 부재 셀의 순차 유도용
      for (const cellEl of cells) {
        const ref = cellEl.getAttribute("r")
        const pos = ref !== null ? parseCellRef(ref) : { col: prevCol + 1, row: rowNum }
        // row도 col처럼 상한 검증 — "A5000000000" 하나로 그리드 폭주 방지
        if (!pos || !Number.isFinite(pos.row) || pos.row < 0 || pos.row >= MAX_SHEET_ROWS || pos.col >= MAX_SHEET_COLS) continue
        prevCol = pos.col

        // 값 추출
        const type = cellEl.getAttribute("t")
        const vElements = getElements(cellEl, "v")
        const fElements = getElements(cellEl, "f")
        let value = ""

        if (vElements.length > 0) {
          const raw = getTextContent(vElements[0])
          if (type === "s") {
            // shared string
            const idx = parseInt(raw, 10)
            value = sharedStrings[idx] ?? ""
          } else if (type === "b") {
            value = raw === "1" ? "TRUE" : "FALSE"
          } else if (type === "str") {
            // 수식 결과 글도 공유 문자열·XLS 와 같은 글이다(종전엔 원문 그대로라 "$10 ~ $20" 이 수식으로 읽혔다)
            value = cellText(raw)
          } else {
            value = raw
            if (type === null || type === "n") {
              // 숫자값 부동소수점 아티팩트 정리 (9895607.8000000007 → 9895607.8). 수식 결과 문자열(t="str")의 "1E5"·"1.50" 은 글자라 그대로
              value = cleanNumericValue(raw)
              // 날짜 서식 셀(s → cellXfs 날짜 판정)은 시리얼 → ISO 문자열
              const sAttr = cellEl.getAttribute("s")
              const kind = sAttr !== null ? dateXfs.get(parseInt(sAttr, 10)) : undefined
              if (kind) {
                const iso = dateSerialToIso(parseFloat(raw), date1904, kind)
                if (iso) value = iso
              } else if (sAttr !== null && percentXfs?.has(parseInt(sAttr, 10))) {
                // 백분율 서식은 화면처럼 (원시 소수 0.25 가 나갔다)
                value = percentText(raw, percentXfs.get(parseInt(sAttr, 10))!) ?? value
              } else if (sAttr !== null && digitXfs?.size) {
                const filled = digitXfs.get(parseInt(sAttr, 10))?.(value)
                if (filled) value = filled
              }
            }
          }
        } else if (type === "inlineStr") {
          // <is><t>text</t></is>
          const isEl = getElements(cellEl, "is")
          if (isEl.length > 0) {
            value = collectRichText(isEl[0])
          }
        }

        // 계산한 적 없는 수식만 수식으로 보인다. t="str" 의 빈 값은 =IF(B3="","",…) 가 낸 빈칸이다(종전엔 빈칸 자리에 수식 글이 나갔다).
        // t 없는 <v></v> 는 값을 저장하지 않는 프로그램이 쓴 꼴이라 수식, t="str" 이어도 <v> 가 아예 없으면 결과가 없어 수식이다.
        // 공유 수식은 둘째 칸부터 <f/> 에 글이 없다("=" 하나만 나갔다)
        const computedEmpty = type === "str" && vElements.length > 0
        const formula = !value && !computedEmpty && fElements.length > 0 ? getTextContent(fElements[0]) : ""
        if (formula.trim()) value = `=${cellText(formula)}`

        // 행은 희소(Map), 행 안도 희소 — 열 끝(XFD)까지 받으니 앞 빈 칸을 채우면 먼 칸 하나가 1만 6천 칸을 깐다
        let row = rows.get(pos.row)
        if (!row) rows.set(pos.row, (row = []))
        row[pos.col] = value

        if (pos.col > maxCol) maxCol = pos.col
      }
    }
  }

  // 병합 셀 파싱
  const merges: SheetMerge[] = []
  const mergeCellElements = doc ? getElements(doc.documentElement, "mergeCell") : []
  for (const el of mergeCellElements) {
    const ref = el.getAttribute("ref")
    if (!ref) continue
    const m = parseMergeRef(ref)
    // 범위 클램프 — 거대 mergeCell 하나로 병합 맵 폭주 방지 (덮인 칸 표시는 sheet-blocks 가 펼칠 범위 안만)
    if (m) {
      merges.push({
        r1: Math.min(m.startRow, MAX_SHEET_ROWS - 1),
        c1: Math.min(m.startCol, MAX_SHEET_COLS - 1),
        r2: Math.min(m.endRow, MAX_SHEET_ROWS - 1),
        c2: Math.min(m.endCol, MAX_SHEET_COLS - 1),
      })
    }
  }

  return { rows, merges, maxCol }
}

// ─── 메인 파서 ─────────────────────────────────────────

export async function parseXlsxDocument(
  buffer: ArrayBuffer,
  options?: ParseOptions,
): Promise<InternalParseResult> {
  // ZIP bomb 사전 검사
  precheckZipSize(buffer, MAX_DECOMPRESS_SIZE)

  const zip = await JSZip.loadAsync(buffer)
  const warnings: ParseWarning[] = []

  // XLSX 구조 검증
  const workbookFile = zip.file("xl/workbook.xml")
  if (!workbookFile) {
    throw new KordocError("유효하지 않은 XLSX 파일: xl/workbook.xml이 없습니다")
  }

  // 1. 공유 문자열 로드
  let sharedStrings: string[] = []
  const ssFile = zip.file("xl/sharedStrings.xml")
  if (ssFile) {
    sharedStrings = parseSharedStrings(await readZipEntry(ssFile, "text"), warnings)
  }

  // 2. 시트 목록 로드
  const { sheets, date1904 } = parseWorkbook(await readZipEntry(workbookFile, "text"), warnings)
  if (sheets.length === 0) {
    throw new KordocError("XLSX 파일에 시트가 없습니다")
  }

  // 2.5 스타일 로드 — 날짜 서식 xf 판정 (실패 시 날짜 변환만 생략)
  let dateXfs = new Map<number, DateKind>()
  const digitXfs = new Map<number, DigitFormat>()
  const percentXfs = new Map<number, PercentDigits>()
  const stylesFile = zip.file("xl/styles.xml")
  if (stylesFile) {
    try {
      dateXfs = parseStyleDateXfs(await readZipEntry(stylesFile, "text"), warnings, digitXfs, options?.xlsxPercent ? percentXfs : undefined)
    } catch {
      // 날짜 판정 실패해도 파싱은 계속 — 대신 날짜 셀이 시리얼 숫자로 노출됨을 경고로 남긴다
      warnings.push({
        code: "PARTIAL_PARSE",
        message: "xl/styles.xml 날짜 서식 판정 실패 — 날짜 셀이 시리얼 숫자로 출력될 수 있습니다",
      })
    }
  }

  // 3. 관계 매핑 (rId → 파일 경로)
  let relsMap = new Map<string, string>()
  const relsFile = zip.file("xl/_rels/workbook.xml.rels")
  if (relsFile) {
    relsMap = parseRels(await readZipEntry(relsFile, "text"), warnings)
  }

  // 4. 페이지 필터
  let pageFilter: Set<number> | null = null
  if (options?.pages) {
    const { parsePageRange } = await import("../page-range.js")
    pageFilter = parsePageRange(options.pages, sheets.length)
  }

  // 5. 각 시트 파싱
  const blocks: IRBlock[] = []
  const memos: MemoNote[] = []
  const processedSheets = Math.min(sheets.length, MAX_SHEETS)
  // 상한을 넘는 시트는 빠진다는 것을 알린다 (101번째 시트부터 글이 경고 없이 빠졌다)
  const capWarning = sheetCapWarning(sheets.length)
  if (capWarning) warnings.push(capWarning)
  const textBudget: SheetTextBudget = { left: MAX_SHEET_TEXT }
  const partReads = sheetPartReads()
  // 읽은 시트 파트 → 처음 읽은 시트 이름. 시트 여럿이 같은 파트를 가리키면(관계 Target 이 같다) 같은 표를 시트 수만큼 다시 만들었다(658KB 별칭 30개 31초·1.9GB)
  const readParts = new Map<string, string>()
  for (let i = 0; i < processedSheets; i++) {
    if (pageFilter && !pageFilter.has(i + 1)) continue

    const sheet = sheets[i]
    options?.onProgress?.(i + 1, processedSheets)

    // 시트 파일 경로 결정
    let sheetPath = relsMap.get(sheet.rId)
    if (sheetPath) {
      // 상대 경로 → 절대 경로
      if (!sheetPath.startsWith("xl/") && !sheetPath.startsWith("/")) {
        sheetPath = `xl/${sheetPath}`
      } else if (sheetPath.startsWith("/")) {
        sheetPath = sheetPath.slice(1)
      }
    } else {
      sheetPath = `xl/worksheets/sheet${i + 1}.xml`
    }

    const sheetFile = zip.file(sheetPath)
    if (!sheetFile) {
      warnings.push({
        page: i + 1,
        message: `시트 "${sheet.name}" 파일을 찾을 수 없습니다: ${sheetPath}`,
        code: "PARTIAL_PARSE",
      })
      continue
    }
    const first = readParts.get(sheetPath)
    if (first !== undefined) {
      warnings.push({
        page: i + 1,
        message: `시트 "${sheet.name}" 는 앞 시트 "${first}" 와 같은 파일(${sheetPath})을 가리켜 다시 읽지 않았습니다`,
        code: "PARTIAL_PARSE",
      })
      continue
    }
    readParts.set(sheetPath, sheet.name)

    try {
      const sheetXml = await readZipEntry(sheetFile, "text")
      const { rows, merges, maxCol } = parseWorksheet(sheetXml, sharedStrings, dateXfs, date1904, warnings, sheetPath, digitXfs, percentXfs)
      await applySheetLinks(zip, sheetPath, sheetXml, rows)  // 칸 하이퍼링크 → "[글](주소)"
      const sheetBlocks = sheetToBlocks(sheet.name, rows, maxCol, merges, i, warnings, options?.keepTrailingEmptyCols, textBudget)
      for (const b of sheetBlocks) blocks.push(b) // 표 칸 예산에 걸린 시트는 칸 글 문단 수십만 개라 펼침 인자로 넘기지 않는다
      // charts 옵션을 켰을 때만. 원본 표 구조 모드(layoutTables "keep")는 내지 않는다 — 표 서수가 시트 표와 어긋난다
      const repeats = partReads.repeats, cut = textBudget.shapeCut ?? 0
      if (options?.charts && options.layoutTables !== "keep") {
        // 차트 표도 시트 표와 같은 통합 문서 표 칸 예산에 든다
        const cells = textBudget.cells ??= newTableCellBudget(), refused = cells.refused
        for (const b of await sheetChartBlocks(zip, sheetPath, i + 1, partReads, warnings, cells)) blocks.push(b)
        if (cells.refused > refused) {
          warnings.push({ page: i + 1, message: `시트 "${sheet.name}": 차트 ${cells.refused - refused}개는 표 격자가 글 있는 칸의 ${SPARSE_GRID_RATIO}배를 넘거나 통합 문서 표 칸 예산(${MAX_TABLE_CELLS})을 넘어 표 대신 글을 문단으로 냈습니다`, code: "TRUNCATED_TABLE" })
        }
      }
      // 도형·글상자 글: 시트 표 뒤 문단으로(칸 밖에 띄운 글도 문서 내용이다). 시트 표와 같은 글자 예산에 든다
      for (const text of await sheetShapeTexts(zip, sheetPath, partReads, textBudget)) blocks.push({ type: "paragraph", text, pageNumber: i + 1 })
      // 칸 메모 — 본문 표에는 섞지 않고 결과 memos 로(HWP·HWPX 메모와 같다)
      for (const m of await sheetComments(zip, sheetPath, rows, partReads)) memos.push(m) // 칸 메모 수십만 개도 펼침 인자 스택 넘침 없이
      if (partReads.repeats > repeats) {
        warnings.push({
          page: i + 1,
          message: `시트 "${sheet.name}": 관계 ${partReads.repeats - repeats}개가 앞에서 읽은 도형·메모·차트 파트를 다시 가리켜 다시 읽지 않았습니다`,
          code: "PARTIAL_PARSE",
        })
      }
      if ((textBudget.shapeCut ?? 0) > cut) {
        warnings.push({
          page: i + 1,
          message: `시트 "${sheet.name}": 통합 문서 표 글자 예산(${MAX_SHEET_TEXT.toLocaleString("en-US")}자)을 넘어 도형 글 ${(textBudget.shapeCut ?? 0) - cut}개를 뺐습니다`,
          code: "PARTIAL_PARSE",
        })
      }
    } catch (err) {
      warnings.push({
        page: i + 1,
        message: `시트 "${sheet.name}" 파싱 실패: ${err instanceof Error ? err.message : "알 수 없는 오류"}`,
        code: "PARTIAL_PARSE",
      })
    }
  }

  // 6. 메타데이터 추출
  const metadata: DocumentMetadata = {
    pageCount: processedSheets,
  }
  const coreFile = zip.file("docProps/core.xml")
  if (coreFile) {
    try {
      const coreXml = await readZipEntry(coreFile, "text")
      const doc = parseXml(coreXml, warnings, "docProps/core.xml")
      const getFirst = (tag: string) => {
        const els = doc.getElementsByTagName(tag)
        return els.length > 0 ? (els[0].textContent ?? "").trim() : undefined
      }
      metadata.title = getFirst("dc:title") || getFirst("dcterms:title")
      metadata.author = getFirst("dc:creator")
      metadata.description = getFirst("dc:description")
      const created = getFirst("dcterms:created")
      if (created) metadata.createdAt = created
      const modified = getFirst("dcterms:modified")
      if (modified) metadata.modifiedAt = modified
    } catch { /* 메타데이터 실패는 무시 */ }
  }

  const markdown = blocksToMarkdown(blocks, { tableFormat: options?.tableFormat })
  const located = memos.length ? locateMemoBlocks(blocks, memos, warnings) : []

  return { markdown, blocks, metadata, warnings: warnings.length > 0 ? warnings : undefined, ...(located.length ? { memos: located } : {}) }
}
