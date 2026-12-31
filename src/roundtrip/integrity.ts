/**
 * HWPX 패치 결과 무결성 검사 — 재파싱 검증(patcher 7단계)은 같은 파서로 양쪽을 읽어 파서가 못 보는 손상(관대한
 * XML 복구, 건드리지 말아야 할 엔트리의 바이트 변화)을 놓친다. 패처가 약속하는 것을 바이트·구조로 직접 확인한다.
 *  1. 엔트리 목록이 같고, 교체하지 않은 엔트리는 압축 바이트까지 원본 그대로
 *  2. 교체한 XML 은 엄격 파싱에서 오류가 없다 (원본부터 오류가 있던 엔트리는 제외 — 관대한 파서 전제의 실문서)
 *  3. 태그를 건드리지 않은 글 편집만 있는 섹션은 줄 레이아웃 캐시(linesegarray)를 뺀 태그 순서·속성이 원본 그대로
 *  4. 변경 추적 표지의 짝이 원본과 같다 (짝이 깨지면 뒤 본문이 모두 지운 글로 읽힌다)
 */

import { DOMParser } from "../xml/dom.js"
import { inflateRawSync } from "zlib"
import { readZipEntries } from "./zip-patch.js"
import type { SpliceEdit } from "./source-map.js"
import { unpairedMarks } from "./track-marks.js"

/** 줄 레이아웃 캐시 — 글이 바뀐 섹션은 패처가 통째로 비운다 */
const LINESEG_RE = /<(\w+:)?linesegarray\b[^>]*?(?:\/>|>[\s\S]*?<\/\1linesegarray>)/g
const TAG_RE = /<[^>]+>/g

const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0

/** 줄 레이아웃 캐시를 뺀 두 XML 의 태그가 차례대로 같은가. 태그 목록을 배열로 모아 이어 붙여 견주던 것과 같은 판정이다
 *  (태그는 '>' 에서 끝나 이어 붙인 글의 '>' 자리가 목록을 정한다). 1만 5천 줄 명부의 33MB 구역은 태그 300만 개라
 *  배열 둘과 이어 붙인 글 둘이 수백 MB 였다 */
function sameTags(a: string, b: string): boolean {
  const x = a.replace(LINESEG_RE, ""), y = b.replace(LINESEG_RE, "")
  const ra = new RegExp(TAG_RE.source, "g"), rb = new RegExp(TAG_RE.source, "g")
  for (;;) {
    const ma = ra.exec(x), mb = rb.exec(y)
    if (!ma || !mb) return !ma && !mb
    if (ma[0] !== mb[0]) return false
  }
}

/** 엄격 XML 파싱 — 경고 말고 오류·치명 오류가 하나라도 있으면 그 메시지 (치명 오류는 파서가 알린 뒤 던진다) */
function xmlError(xml: string): string | null {
  let error: string | null = null
  try {
    new DOMParser({ onError: (level, msg) => { if (level !== "warning" && !error) error = String(msg) } }).parseFromString(xml, "text/xml")
  } catch (e) {
    error ??= e instanceof Error ? e.message : String(e)
  }
  return error
}

/** 태그를 건드리지 않은 splice — 바꾸는 원문 구간과 넣는 글 모두 '<' 가 없다 (hp:t 안 글만 고침) */
const textOnly = (xml: string, s: SpliceEdit): boolean => !s.replacement.includes("<") && !xml.slice(s.start, s.end).includes("<")

/**
 * @param sections 교체한 섹션 — 원본 XML 과 그 섹션에 건 편집 splice (linesegarray 제거 splice 는 빼고)
 * @returns 발견한 문제 (없으면 빈 배열)
 */
export function checkPatchIntegrity(
  original: Uint8Array,
  patched: Uint8Array,
  replacements: Map<string, Uint8Array>,
  sections: Array<{ name: string; xml: string; splices: SpliceEdit[] }>,
  /** 교체하며 이름을 바꾼 엔트리 (그림 교체로 확장자가 바뀜) */
  renames?: Map<string, string>,
  /** 뺀 엔트리 (지운 행의 그림) */
  removals?: ReadonlySet<string>,
): string[] {
  const issues: string[] = []
  const a = readZipEntries(original), b = readZipEntries(patched)
  for (const name of removals ?? []) a.delete(name)
  const names = (m: Map<string, unknown>, ren?: Map<string, string>): string => [...m.keys()].map(n => ren?.get(n) ?? n).join("\n")
  if (names(a, renames) !== names(b)) issues.push("ZIP 엔트리 목록·순서가 원본과 다름")
  for (const [name, entry] of a) {
    if (replacements.has(name)) continue
    const out = b.get(name)
    if (!out || out.method !== entry.method || !sameBytes(out.compData, entry.compData)) issues.push(`교체하지 않은 엔트리의 바이트가 바뀜: ${name}`)
  }
  const decoder = new TextDecoder()
  const originalText = (name: string): string | null => {
    const e = a.get(name)
    if (!e) return null
    try { return decoder.decode(e.method === 8 ? inflateRawSync(e.compData, { maxOutputLength: 256 * 1024 * 1024 }) : e.compData) } catch { return null }
  }
  // 글만 고친 섹션: 줄 레이아웃 캐시를 뺀 태그가 원본과 같은가 (이름 → 같음)
  const textEdits = new Map<string, { xml: string; splices: SpliceEdit[]; text: string; tags: boolean }>()
  for (const { name, xml, splices } of sections) {
    if (!splices.every(s => textOnly(xml, s))) continue
    const data = replacements.get(name)
    if (!data) continue
    const text = decoder.decode(data)
    textEdits.set(name, { xml, splices, text, tags: sameTags(xml, text) })
  }
  for (const [name, data] of replacements) {
    if (!/\.xml$/i.test(name)) continue
    // 태그가 그대로이고 고친 글이 올바른 글자 데이터면 엄격 파싱을 건너뛴다: 원본이 올바르면 결과도 올바르다
    // (원본이 틀렸으면 아래 판정도 문제로 보지 않는다). 33MB 구역을 DOM 으로 다시 지어 패치 RSS 가 340MB 더 올랐다
    const edit = textEdits.get(name)
    if (edit?.tags && editsKeepWellFormed(edit.xml, edit.text, edit.splices)) continue
    const err = xmlError(edit?.text ?? decoder.decode(data))
    const before = originalText(name)
    if (err && before !== null && !xmlError(before)) issues.push(`교체한 XML 이 올바르지 않음: ${name} — ${err.split("\n")[0]}`)
  }
  for (const { name, xml } of sections) {
    const data = replacements.get(name)
    if (data && (xml.includes("deleteBegin") || xml.includes("insertBegin")) && unpairedMarks(xml) !== unpairedMarks(decoder.decode(data))) issues.push(`변경 추적 표지의 짝이 깨짐: ${name}`)
    const edit = textEdits.get(name)
    if (edit && !edit.tags) issues.push(`글만 고친 섹션의 태그·속성이 바뀜: ${name}`)
  }
  return issues
}

/** 원문 XML 의 글자 데이터 토막(태그·주석·CDATA·처리 지시 밖)을 앞에서부터 */
const TOKEN_RE = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!(?:"[^"]*"|'[^']*'|[^>"'])*>|<(?:"[^"]*"|'[^']*'|[^>"'])*>|([^<]+)/g
/** 올바른 글자 데이터: '<' 없음, '&' 는 미리 정해진 엔티티·문자 참조로만 */
const CHAR_DATA_RE = /^(?:[^<&]|&(?:lt|gt|amp|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);)*$/
/** XML 1.0 에서 쓸 수 없는 글자 (짝 없는 대리 쌍 포함) */
const BAD_CHAR_RE = /[^\t\n\r -퟿-�\uD800-\uDFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
const okCodePoint = (c: number): boolean => c === 0x9 || c === 0xa || c === 0xd || (c >= 0x20 && c <= 0xd7ff) || (c >= 0xe000 && c <= 0xfffd) || (c >= 0x10000 && c <= 0x10ffff)

/**
 * 글 편집 splice 가 모두 원문의 글자 데이터 토막 하나 안에 있고, 고친 토막이 올바른 글자 데이터인가.
 * 태그가 원본과 같은(sameTags) 결과에서 이것이 참이면, 원본이 올바른 XML 일 때 결과도 올바르다. 모르겠으면 false (엄격 파싱으로)
 */
function editsKeepWellFormed(xml: string, patched: string, splices: SpliceEdit[]): boolean {
  // "]]>" 는 글자 데이터에 올 수 없다: 줄 레이아웃 캐시를 지운 자리에서 앞뒤 글이 붙어 생길 수도 있어 결과 전체에서 본다
  if (patched.includes("]]>")) return false
  const sorted = [...splices].sort((p, q) => p.start - q.start || p.end - q.end)
  const re = new RegExp(TOKEN_RE.source, "g")
  let tok: RegExpExecArray | null = null
  let i = 0
  while (i < sorted.length) {
    const s = sorted[i]
    while (!tok || tok.index + tok[0].length <= s.start) {
      tok = re.exec(xml)
      if (!tok) return false
    }
    // 글자 데이터 토막 안이어야 한다 (토막 끝자리에 넣기만 하는 splice 는 다음 토막으로 보아 엄격 파싱으로 넘긴다)
    const from = tok.index, to = tok.index + tok[0].length
    if (tok[1] === undefined || s.start < from || s.end > to) return false
    let text = ""
    let cursor = from
    for (; i < sorted.length && sorted[i].start >= from && sorted[i].end <= to && sorted[i].start <= to; i++) {
      const e = sorted[i]
      if (e.start < cursor) return false
      text += xml.slice(cursor, e.start) + e.replacement
      cursor = e.end
    }
    text += xml.slice(cursor, to)
    if (!CHAR_DATA_RE.test(text) || BAD_CHAR_RE.test(text)) return false
    for (const m of text.matchAll(/&#(x?)([0-9a-fA-F]+);/g)) if (!okCodePoint(parseInt(m[2], m[1] ? 16 : 10))) return false
  }
  return true
}
