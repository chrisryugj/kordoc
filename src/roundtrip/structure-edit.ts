/**
 * HWPX 패치 구조 편집 — 문단 추가·삭제와 항목 부호에 맞춘 서식 갈아입히기.
 *
 * 견본 문서를 그대로 두고 내용만 새로 쓰는 편집("이 서식대로 새 문서")은 문단 수가 원본과 달라진다. 추가 문단은
 * 같은 항목 부호(□·○·-·※·1.·가. …)를 단 원본 문단을 복제해 글만 바꾼다: 문단 모양·글자 모양·run 구성이 견본 그대로라
 * 새 줄이 옆 줄과 같은 들여쓰기·글꼴·굵기로 나온다. 같은 부호 문단이 없으면 바로 앞(없으면 뒤) 본문 문단을 복제한다.
 * 삭제는 개체(표·그림·구역 정의·컨트롤)가 없는 최상위 문단만 통째로 지우고, 개체가 있으면 글만 비운다.
 */

import { scanSectionXml, findElementEnd, applySplices, buildParagraphSplices, markerRunSplices, paraTText, type ScanParagraph, type ScanTable, type SectionScan, type SpliceEdit } from "./source-map.js"
import { minimalTextSplices, styledInline, styleParagraphRuns, alignToRaw, flagsPerChar, EMPH_SCRIPT, EMPH_BOLD, EMPH_ITALIC, EMPH_STRIKE, EMPH_UNDERLINE, type InsertStyle, textCharPrs } from "./inline-edit.js"
import { isColorEmphasis, isRealStrikeShape } from "../hwpx/styles.js"
import { summarize, isQuoted, unquoteLine, type MdUnit } from "./markdown-units.js"
import { markBreaks } from "../table/break-marks.js"
import type { DiffResult, IRBlock, PatchSkip, PatchSkipCode } from "../types.js"
import type { SkipWhy } from "./skip-why.js"
import { alignLines, type CellPlan } from "./cell-plan.js"
import { headClass, markPrinted, type CellHeads } from "./cell-heads.js"
import { paraLines, paraPrefix, putBreaks } from "./line-break-edit.js"
import { nameTable } from "../shared/name-table.js"
import { isTracked, unpairedMarks, withoutTracked } from "./track-marks.js"

const LINESEG_RE = /<(\w+:)?linesegarray\b[^>]*?(?:\/>|>[\s\S]*?<\/\1linesegarray>)/g

/** 문단을 지우면 함께 사라지는 개체·조판 정의 — 이것이 든 문단은 통째로 지우지 않는다 */
const OBJECT_RE = /<(?:\w+:)?(?:secPr|ctrl|tbl|pic|container|rect|ellipse|arc|polygon|curve|line|connectLine|textart|ole|equation|chart|video|drawText|switch)\b/

/** 같은 부류로 보는 항목 부호 — 원문자·이응·동그라미는 한 부류, 줄표 계열도 한 부류 */
const SYMBOL_FAMILY: Record<string, string> = nameTable({
  "○": "○", "ㅇ": "○", "◦": "○", "❍": "○", "o": "○", "●": "●",
  "-": "-", "–": "-", "―": "-", "—": "-", "－": "-",
  "·": "ㆍ", "ㆍ": "ㆍ", "∙": "ㆍ", "•": "ㆍ",
  "□": "□", "■": "■", "◇": "◇", "◆": "◆", "▣": "▣", "※": "※", "*": "*",
  "▶": "▶", "▷": "▷", "►": "▶", "▸": "▸", "▪": "▪", "✓": "✓", "⇒": "⇒", "↳": "↳",
})

/**
 * 문단 평문의 항목 부호 부류: "○", "N.", "K)", "①" … 부호가 없으면 "". 헤딩이면 "h2:" 처럼 수준을 앞에 붙인다.
 * 기호 부호는 뒤에 공백이 있어야 부호로 본다(가림 처리된 "*****" 같은 글은 부호가 아니다).
 */
export function markerClass(plain: string, headingLevel?: number): string {
  const t = plain.replace(/^\s+/, "")
  let cls = ""
  const sym = SYMBOL_FAMILY[t[0]]
  if (sym && (t.length === 1 || /\s/.test(t[1]))) cls = sym
  else if (/^붙\s*임(?:\s|$)/.test(t)) cls = "붙임"
  else if (/^[❶-❿]/.test(t)) cls = "❶"
  else if (/^[①-⑳]/.test(t)) cls = "①"
  else if (/^[㉮-㉻]/.test(t)) cls = "㉮"
  else if (/^[Ⅰ-Ⅻ][.\s]/.test(t)) cls = "Ⅰ."
  else {
    const m = /^(\(?)(\d{1,2}|[가나다라마바사아자차카타파하])([.)])(?=\s|$)/.exec(t)
    if (m) cls = `${m[1]}${/\d/.test(m[2]) ? "N" : "K"}${m[3]}`
  }
  return headingLevel ? `h${headingLevel}:${cls}` : cls
}

/** 섹션 루트 바로 아래(최상위) 문단 범위 — 문서 순서 */
export function topLevelParagraphs(xml: string): Array<{ start: number; end: number }> {
  const root = /<(?:\w+:)?sec\b[^>]*>/.exec(xml)
  if (!root) return []
  const out: Array<{ start: number; end: number }> = []
  let pos = root.index + root[0].length
  const pRe = /<(?:\w+:)?p(?=[\s>/])/y
  for (;;) {
    const lt = xml.indexOf("<", pos)
    if (lt < 0 || xml.startsWith("</", lt)) break
    const end = findElementEnd(xml, lt)
    if (end < 0) break
    pRe.lastIndex = lt
    if (pRe.test(xml)) out.push({ start: lt, end })
    pos = end
  }
  return out
}

/** pos 를 품은 최상위 문단 */
export function containingTopParagraph(tops: Array<{ start: number; end: number }>, pos: number): { start: number; end: number } | undefined {
  let lo = 0, hi = tops.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (tops[mid].end <= pos) lo = mid + 1
    else if (tops[mid].start > pos) hi = mid - 1
    else return tops[mid]
  }
  return undefined
}

/** 통째로 지워도 되는 문단 — 개체·구역 정의가 없고 쪽·단 나눔으로 시작하지 않으며, 다른 문단까지 이어지는 변경 추적 구간이 없다 */
export function isRemovableParagraph(fragment: string): boolean {
  const open = fragment.slice(0, fragment.indexOf(">") + 1)
  if (/\b(?:pageBreak|columnBreak)="1"/.test(open)) return false
  return !OBJECT_RE.test(fragment.slice(open.length)) && !unpairedMarks(fragment)
}

/** 갈아입힌 복제본에 원래 문단의 쪽·단 나눔을 옮긴다 — 새 쪽을 여는 문단의 부호만 바꿨는데 쪽 나눔이 사라지지 않게 */
export function keepBreaks(clone: string, targetOpen: string): string {
  let out = clone
  for (const attr of ["pageBreak", "columnBreak"]) {
    if (!new RegExp(`\\b${attr}="1"`).test(targetOpen)) continue
    out = new RegExp(`^<[^>]*?\\b${attr}=`).test(out)
      ? out.replace(new RegExp(`^(<[^>]*?)\\b${attr}="0"`), `$1${attr}="1"`)
      : out.replace(/^<([\w:]+)/, `<$1 ${attr}="1"`)
  }
  return out
}

/** 서식을 빌려 줄 원본 문단 */
export interface Donor {
  cls: string
  /** 원본 유닛 순번 — 가까운 견본을 고르는 기준 */
  unitIdx: number
  sectionIndex: number
  para: ScanParagraph
  /** 원본 문단의 IR 평문과 서식 조각 (글 치환 좌표) */
  plain: string
  segs: string[]
  /** 조각마다 강조 표지 안인지 (parseEmphasis marks) */
  marks?: boolean[]
  /** 조각마다 서식 비트 (styledInline flags): 마크다운에 보이던 비트가 새 글 서식을 정한다 */
  flags?: number[]
}

/** 새 글 서식: 조각마다 서식 비트와 header 글자 모양 책 (char-pr.ts). missed 는 맞는 글자 모양을 못 구한 조각 수 */
export interface CloneStyle {
  flags: number[]
  book: Pick<InsertStyle, "flagsOf" | "variant">
  /** 견본 문단에 있던 글자 모양 (styleParagraphRuns own) */
  own?: string[]
  missed?: number
}

/** 조각 강조 여부를 이어진 같은 값끼리 접은 꼴. 첨자로만 갈린 조각은 강조 배치가 같다 */
function markPattern(segs: string[], marks: boolean[]): string {
  let out = ""
  segs.forEach((s, i) => { const c = marks[i] ? "1" : "0"; if (s && !out.endsWith(c)) out += c })
  return out
}

/**
 * 견본 복제의 강조 글자 모양 — marked 는 파서가 마크다운 표지로 내는 굵게·기울임·밑줄·취소선, emphasis 는 거기에 색·음영
 * (isColorEmphasis, 견본 모드와 같은 기준)을 더한 것. plain 은 강조 글자 모양 → 강조만 뺀 짝: 나머지 속성(크기·글꼴·장평·
 * 자간 …)이 같은 강조 아닌 글자 모양, header 에 없으면 문서 본문에서 같은 크기로 글이 가장 많은 강조 아닌 글자 모양
 */
export interface CharStyles {
  marked: ReadonlySet<string>
  emphasis: ReadonlySet<string>
  plain: ReadonlyMap<string, string>
}

export function charStyles(headerXml: string, sectionXmls: string[]): CharStyles {
  const marked = new Set<string>(), emphasis = new Set<string>()
  const keyOf = new Map<string, string>(), heightOf = new Map<string, string>(), byKey = new Map<string, string>()
  const opens = [...headerXml.matchAll(/<hh:charPr\b[^>]{0,4096}>/g)]
  for (const [i, m] of opens.entries()) {
    const id = /\bid="(\d{1,10})"/.exec(m[0])?.[1]
    if (!id) continue
    // 닫는 태그가 빠졌으면 다음 정의 앞까지다: 뒤 정의를 모두 품은 글을 정의마다 만들어 4,000개(수 KB HWPX)에서 메모리 3GB 를 넘겼다
    const part = headerXml.slice(m.index, opens[i + 1]?.index), close = part.indexOf("</hh:charPr>")
    const body = m[0].endsWith("/>") ? m[0] : close < 0 ? part : part.slice(0, close)
    const strike = /<hh:strikeout\b[^>]{0,512}\bshape="(\w{1,20})"/.exec(body)?.[1]
    if (/<hh:(?:bold|italic)\b|\s(?:bold|italic)="(?:1|true)"/.test(body) || /<hh:underline\b[^>]{0,512}\btype="BOTTOM"/.test(body)
      || (strike !== undefined && isRealStrikeShape(strike))) marked.add(id)
    if (marked.has(id) || isColorEmphasis(m[0])) emphasis.add(id)
    // 짝 열쇠 — id 와 강조 속성(굵게·기울임·밑줄·취소선·글자색·음영)을 걷은 정의
    const key = body.replace(/\sid="\d{1,10}"/, "").replace(/\s(?:bold|italic|textColor|shadeColor)="[^"]{0,64}"/g, "")
      .replace(/<hh:(?:bold|italic|underline|strikeout)\b[^>]{0,512}>/g, "")
    keyOf.set(id, key)
    heightOf.set(id, /\bheight="(\d{1,10})"/.exec(m[0])?.[1] ?? "")
    if (!emphasis.has(id) && !byKey.has(key)) byKey.set(key, id)
  }
  // 문서 본문 기본 run — 같은 크기 강조 아닌 글자 모양 중 글이 가장 많은 것
  const used = new Map<string, number>()
  for (const xml of sectionXmls) {
    for (const m of xml.matchAll(/<(?:\w+:)?run\b[^>]{0,512}?\bcharPrIDRef="(\d{1,10})"[^>]{0,512}>\s*<(?:\w+:)?t>([^<]{1,4096})/g)) {
      if (!emphasis.has(m[1])) used.set(m[1], (used.get(m[1]) ?? 0) + m[2].length)
    }
  }
  const common = new Map<string, string>()
  for (const [id, n] of used) {
    const h = heightOf.get(id) ?? "", cur = common.get(h)
    if (cur === undefined || n > used.get(cur)!) common.set(h, id)
  }
  const plain = new Map<string, string>()
  for (const id of emphasis) {
    const p = byKey.get(keyOf.get(id)!) ?? common.get(heightOf.get(id)!)
    if (p) plain.set(id, p)
  }
  return { marked, emphasis, plain }
}

/**
 * 같은 부류에서 유닛 거리로 가장 가까운 견본 (같으면 앞 문단). near 는 자리 — 추가는 앞 유닛 순번 + 0.5,
 * 갈아입히기는 자기 순번(자기는 뺀다). 같은 부호라도 절마다 문단 모양이 달라(추진근거 ○ 과 개요 ○) 바로 옆 줄을 따른다
 */
export function pickDonor(donors: Donor[], cls: string, near: number, exclude?: number): Donor | undefined {
  let best: Donor | undefined
  for (const d of donors) {
    if (d.cls !== cls || d.unitIdx === exclude) continue
    if (!best || Math.abs(d.unitIdx - near) < Math.abs(best.unitIdx - near)) best = d
  }
  return best
}

/**
 * 견본 문단 XML 을 복제해 글만 새 글로 바꾼 문단 XML. 줄 배치 캐시는 지워(새 글은 다시 조판) 한컴이 변조 경고 없이 열고,
 * 쪽·단 나눔은 끈다(견본이 쪽 첫 문단이어도 복제본이 쪽을 넘기지 않게). 글을 넣을 자리가 없으면 null.
 *
 * 새 글의 강조 표지가 견본과 다르게 놓이면(newMarks·chars) 견본 강조 run 의 글자 모양을 강조 뺀 짝으로 바꿔 놓고 글을 넣은 뒤,
 * 새 글의 강조 조각만 견본 강조 글자 모양으로 감싼다 — 평문 "○ 서버 없음" 을 "○ **(현황)**" 견본으로 복제하면 새 글이
 * 굵은 소제목 run 에 들어 본문 전체가 굵게(통째로 굵은 파랑인 "- 안내" 견본이면 굵은 파랑) 나왔다
 */
export function cloneParagraphXml(
  xml: string, donor: Donor, newPlain: string, newSegs: string[], newMarks?: boolean[], chars?: CharStyles, style?: CloneStyle,
): string | null {
  const end = findElementEnd(xml, donor.para.start)
  if (end < 0) return null
  let frag = xml.slice(donor.para.start, end)
  if (!isRemovableParagraph(frag.replace(/\b(?:pageBreak|columnBreak)="1"/, ""))) return null
  frag = withoutTracked(frag)
  const restyle = !!chars && !!newMarks && !!donor.marks
    && markPattern(donor.segs, donor.marks) !== markPattern(newSegs, newMarks)
  let markedCharPr = ""
  if (restyle) {
    let best = 0
    for (const m of frag.matchAll(/<(?:\w+:)?run\b[^>]{0,512}?\bcharPrIDRef="(\d{1,10})"[^>]{0,512}>/g)) {
      if (m[0].endsWith("/>") || !chars.marked.has(m[1])) continue
      const n = frag.slice(m.index! + m[0].length, findElementEnd(frag, m.index!)).replace(/<[^>]*>/g, "").replace(/\s/g, "").length
      if (n > best) { best = n; markedCharPr = m[1] }
    }
    frag = frag.replace(/(<(?:\w+:)?run\b[^>]{0,512}?\bcharPrIDRef=")(\d{1,10})"/g, (m, open: string, id: string) =>
      chars.plain.has(id) ? `${open}${chars.plain.get(id)}"` : m)
  }
  const para = scanSectionXml(frag, donor.sectionIndex).bodyParagraphs[0]
  if (!para || para.start !== 0) return null
  const splices: SpliceEdit[] | null = minimalTextSplices(para, frag, donor.plain, newPlain, donor.segs, newSegs)
    ?? markerRunSplices(para, frag, newPlain) ?? buildParagraphSplices(para, newPlain, frag)
  if (splices === null) return null
  const out = applySplices(frag, splices).replace(LINESEG_RE, "")
    .replace(/^(<[^>]*?)\bpageBreak="1"/, "$1pageBreak=\"0\"").replace(/^(<[^>]*?)\bcolumnBreak="1"/, "$1columnBreak=\"0\"")
  const marked = !restyle || !markedCharPr || !newMarks.some(Boolean) ? out
    : markedRuns(out, donor.sectionIndex, newPlain, newSegs, newMarks, markedCharPr) ?? out
  if (!style) return marked
  // 첨자·밑줄 등은 조각 비트대로 글자 모양을 고른다. 견본 마크다운에 보이던 비트와 첨자는 새 글 표지를 따르고, 그 밖 비트(통째 굵은
  // 제목 등)는 견본 run 그대로
  const p2 = scanSectionXml(marked, donor.sectionIndex).bodyParagraphs[0]
  const known = EMPH_SCRIPT | (donor.flags ?? []).reduce((a, b) => a | b, 0)
  const styled = p2 && p2.start === 0 ? styleParagraphRuns(marked, p2, newPlain, newSegs, style.flags, known, style.book, style.own) : null
  if (!styled) {
    if (style.flags.some(Boolean)) style.missed = (style.missed ?? 0) + 1
    return marked
  }
  style.missed = (style.missed ?? 0) + styled.missed
  return styled.xml
}

/**
 * 복제본에서 강조 조각(marks)의 글을 따로 run(charPr)으로 가른다. 조각 앞뒤 빈칸은 둘레 run 에 남긴다.
 * 조각이 run 하나 안에 들지 않거나 글 좌표를 못 맞추면 null (강조 없이 둔다)
 */
function markedRuns(clone: string, sectionIndex: number, plain: string, segs: string[], marks: boolean[], charPr: string): string | null {
  const para = scanSectionXml(clone, sectionIndex).bodyParagraphs[0]
  const raw = para ? paraTText(para, clone) : null
  const pos = raw !== null ? alignToRaw(raw, plain) : null
  if (!para || !pos) return null
  const ts = para.tRanges.filter(t => !t.selfClosing)
  const P = para.runPrefix ? `${para.runPrefix}:` : ""
  /** t-도메인 위치 → 원문 위치와 그 hp:t 가 든 run 의 여는 태그 자리 (끝 위치는 hp:t 끝이어도 된다) */
  const locate = (r: number, isEnd: boolean): { at: number; run: number } | null => {
    let off = 0
    for (const t of ts) {
      const len = t.contentEnd - t.contentStart
      if (r < off + len || (isEnd && r === off + len)) return { at: t.contentStart + r - off, run: clone.lastIndexOf(`<${P}run`, t.contentStart) }
      off += len
    }
    return null
  }
  const splices: SpliceEdit[] = []
  for (let k = 0, a = 0; k < segs.length; a += segs[k].length, k++) {
    const lead = /^\s*/.exec(segs[k])![0].length, len = segs[k].trim().length
    if (!marks[k] || !len) continue
    const s = locate(pos[a + lead], false), e = locate(pos[a + lead + len - 1] + 1, true)
    if (!s || !e || s.run < 0 || s.run !== e.run) return null
    const runOpen = clone.slice(s.run, clone.indexOf(">", s.run) + 1)
    splices.push({ start: s.at, end: s.at, replacement: `</${P}t></${P}run>${runOpen.replace(/\bcharPrIDRef="\d{1,10}"/, `charPrIDRef="${charPr}"`)}<${P}t>` })
    splices.push({ start: e.at, end: e.at, replacement: `</${P}t></${P}run>${runOpen}<${P}t>` })
  }
  // 가른 자리가 hp:t 처음·끝이면 빈 run 이 남는다 — 지운다
  return applySplices(clone, splices).replace(/<(\w+:)?run\b[^>]{0,512}><\1t><\/\1t><\/\1run>/g, "")
}

// ─── 패치 적용 ───────────────────────────────────────

interface UnitLike { raw: string; kind: MdUnit["kind"]; blockIdx: number; fragment?: boolean; role?: "caption" }

/** 패처가 넘기는 원본·편집 좌표 (patcher.ts PatchCtx 와 같은 자료) */
export interface StructureEnv {
  origUnits: UnitLike[]
  origBlocks: IRBlock[]
  paraMap: Map<number, { para?: ScanParagraph; prefixStripped?: boolean; noteMarks?: string[]; pageText?: "header" | "footer"; box?: ScanTable }>
  scans: SectionScan[]
  scanTables: ScanTable[]
  obTableOrdinals: Map<number, number>
  sectionSplices: SpliceEdit[][]
  skipped: PatchSkip[]
  /** 원본 유닛의 인라인 글 — 강조 표지는 남기고 헤딩 접두·링크만 벗긴 것 */
  inlineOf: (oi: number) => string
  /** 새 표 문단 XML (문단→표 변환과 같은 빌더) — 못 만들면 사유 */
  tableXml: (edited: MdUnit, outerParaPrId: number) => string | SkipWhy
  /** 편집본에 남은(짝지은) 원본 유닛 */
  keptUnits: Set<number>
  /** 견본 복제의 강조 글자 모양 (header 를 못 읽으면 없음 — 견본 run 그대로) */
  chars?: CharStyles
  /** header 글자 모양 책: 새 글의 첨자·강조 조각을 그 비트의 글자 모양으로 (patcher PatchCtx.charBook) */
  book?: CloneStyle["book"]
}

/** 개체를 담은 문단의 글 바로 뒤(개체 블록 앞)에 넣은 새 문단이 그 개체 뒤에 들어갔을 때의 부분 적용 사유 (HWPX·HWP 공용) */
export const newParaAfterObject = (what: "표" | "그림" | "글상자"): string =>
  `블록 추가: ${what === "표" ? "표를" : `${what}${what === "그림" ? "을" : "를"}`} 띄운 문단의 글 뒤에 넣은 문단은 그 문단의 ${what} 뒤에 들어갑니다 (${what === "그림" ? "그림은" : `${what}는`} 앞 문단에 붙은 개체라 그 앞에 넣을 수 없음)`

/** 앞뒤 원본 블록의 자리를 모두 몰라 더 앞 문단 뒤에 넣은 새 문단 */
export const NEW_PARA_EARLY = "블록 추가: 앞 블록(링크 글·그림 등)의 원문 자리를 몰라 새 문단이 그보다 앞에 들어갔습니다"

/** 본뜰 제목 문단이 없어 가까운 본문 문단 모양으로 넣은 새 제목 */
export const NEW_HEADING_PLAIN = "블록 추가: 원본에 본뜰 제목 문단이 없어 새 제목을 본문 모양으로 넣음"

/** 본뜰 인용 문단이 없어 가까운 본문 문단 모양으로 넣은 새 인용 */
export const NEW_QUOTE_PLAIN = "블록 추가: 원본에 본뜰 인용 문단이 없어 새 인용을 본문 모양으로 넣음"

/** 강제 줄바꿈으로 여러 블록이 된 한 문단의 줄 사이에 넣은 새 문단 */
export const NEW_PARA_IN_LINES = "블록 추가: 한 문단의 줄 사이에 넣은 문단은 그 문단 뒤에 들어갑니다"

/**
 * 새 문단 자리 알림을 거둔다: 패치본을 다시 읽은 글이 편집본과 똑같으면 자리가 맞다. 파서가 뒤로 미뤄 내는 떠 있는 그림은 같은 문단에 있어도 새
 * 문단 뒤에 나온다(hwpctl_Action_Table)
 */
export function dropPlacementNotes(skipped: PatchSkip[], diff: DiffResult): void {
  if (diff.stats.added || diff.stats.removed || diff.stats.modified) return
  skipped.splice(0, skipped.length, ...skipped.filter(s => !PLACEMENT_NOTES.has(s.reason)))
}

/** 패치본을 다시 읽어 보니 새 문단의 자리가 편집본과 다르다 */
export const NEW_PARA_MOVED = "블록 추가: 새 문단이 편집본과 다른 자리에 들어갔습니다 (앞뒤 블록이 다른 문단에 붙은 개체이거나 원문 자리를 모름)"

const PLACEMENT_NOTES = new Set([NEW_PARA_IN_LINES, NEW_PARA_EARLY, ...(["표", "그림", "글상자"] as const).map(newParaAfterObject)])

/**
 * 미리 알리지 못한 자리 밀림을 다시 읽은 차례로 찾아 알린다: 편집본에서 새 문단 앞(뒤)에 있던 원본 유닛이 패치본에서는 뒤(앞)에 있다. 파서가
 * 문서 끝으로 미뤄 내는 떠 있는 그림 뒤, 자리를 모르는 글과 표가 한 문단인 글 뒤처럼 원문 자리만으로는 알 수 없는 것이 남는다 (코퍼스 HWPX
 * 350건 중 조용한 밀림 10건, 65차 리뷰). got 은 패치본, want 는 편집본 유닛, added 는 넣었다고 센 편집본 유닛 번호
 */
export function noteMovedParas(skipped: PatchSkip[], got: MdUnit[], want: MdUnit[], added: number[]): void {
  if (added.length === 0) return
  const slots = (units: MdUnit[]): { key: string[]; at: Map<string, number[]> } => {
    const key = units.map(u => u.raw.replace(/[\s*#\\]/g, "")), at = new Map<string, number[]>()
    key.forEach((k, i) => { const l = at.get(k); if (l) l.push(i); else at.set(k, [i]) })
    return { key, at }
  }
  const g = slots(got), w = slots(want), seen = new Map<string, number>()
  // 편집본 유닛 → 패치본 자리. 같은 글이 여럿이면 개수가 같을 때만 나온 차례로
  const pos = w.key.map(k => {
    const n = seen.get(k) ?? 0, l = g.at.get(k)
    seen.set(k, n + 1)
    return k && l?.length === w.at.get(k)!.length ? l[n] : undefined
  })
  const isNew = new Set(added), max: number[] = [], min: number[] = []
  for (let i = 0, m = -1; i < pos.length; i++) { max.push(m); if (!isNew.has(i)) m = Math.max(m, pos[i] ?? -1) }
  for (let i = pos.length - 1, m = Infinity; i >= 0; i--) { min[i] = m; if (!isNew.has(i)) m = Math.min(m, pos[i] ?? Infinity) }
  for (const i of added) {
    const p = pos[i], after = summarize(want[i].raw)
    if (p === undefined || max[i] < p && min[i] > p || skipped.some(s => s.after === after && PLACEMENT_NOTES.has(s.reason))) continue
    skipped.push({ reasonCode: "NEW_PARA_PLACEMENT", reason: NEW_PARA_MOVED, after, partial: true })
  }
}

const EMPH_MARKS = EMPH_BOLD | EMPH_ITALIC | EMPH_STRIKE | EMPH_UNDERLINE

/** 새 글의 첨자·강조 조각에 맞는 글자 모양을 못 구했을 때 (견본 글자 모양 그대로 둔다) */
export const SCRIPT_STYLE_NOTE = "새 글의 첨자·강조 서식을 글자 모양으로 만들지 못함: 글만 적용, 견본 글자 모양 유지"

/** 인라인 글 → 평문·서식 조각(강조·첨자 표지를 걷는다: 원문 글에 태그가 없다)·조각마다 강조 여부와 서식 비트 */
function inlineStyled(text: string): { plain: string; segs: string[]; marks: boolean[]; flags: number[] } {
  const st = styledInline(text)
  return { ...st, marks: st.flags.map(f => (f & EMPH_MARKS) !== 0) }
}

/** 편집 유닛(인용문이면 그 한 줄) → 평문·서식 조각과 그 부류(제목 수준·인용 표지·항목 부호) */
function editedInline(raw: string, quote: boolean): { plain: string; segs: string[]; marks: boolean[]; flags: number[]; cls: string } {
  let text = markBreaks(raw).split("\n").map(unquoteLine).filter(Boolean).join(" ")
  const hm = /^(#{1,6})\s+/.exec(text)
  if (hm) text = text.slice(hm[0].length)
  const st = inlineStyled(text)
  return { ...st, cls: styleClass(st.plain, hm?.[1].length, quote) }
}

/** 견본을 고르는 부류: 항목 부호 부류(markerClass) 앞에 인용은 "q:", 제목은 "h2:" */
const styleClass = (plain: string, level: number | undefined, quote: boolean | undefined): string => `${quote && !level ? "q:" : ""}${markerClass(plain, level)}`
/** 부류의 머리: "h2:"·"q:", 보통 글은 "" */
const classHead = (cls: string): string => /^(?:h\d|q):/.exec(cls)?.[0] ?? ""

/**
 * 구조 편집기 — 패치 루프가 쌍마다 부른다. restyle 은 부호가 바뀐 수정, remove 는 삭제, insert 는 추가(바로 앞 원본 유닛 뒤에).
 * 셋 다 적용 건수를 돌려주고, 못 하면 사유를 skipped 에 남긴다
 */
export function createStructureEditor(env: StructureEnv) {
  const tops = env.scans.map(s => topLevelParagraphs(s.xml))
  const removed = env.scans.map(() => [] as Array<{ start: number; end: number }>)

  const loc = (oi: number): { sectionIndex: number; pos: number } | undefined => {
    const u = env.origUnits[oi]
    const block = env.origBlocks[u.blockIdx]
    if (!block) return undefined
    if (block.type === "table") {
      const ord = env.obTableOrdinals.get(u.blockIdx)
      const t = ord !== undefined && env.obTableOrdinals.size === env.scanTables.length ? env.scanTables[ord] : undefined
      return t ? { sectionIndex: t.sectionIndex, pos: t.start } : undefined
    }
    const m = env.paraMap.get(u.blockIdx), at = m?.para ?? m?.box
    return at ? { sectionIndex: at.sectionIndex, pos: at.start } : undefined
  }
  const topOf = (oi: number): { sectionIndex: number; start: number; end: number } | undefined => {
    const l = loc(oi)
    const top = l && containingTopParagraph(tops[l.sectionIndex], l.pos)
    return top && { sectionIndex: l.sectionIndex, ...top }
  }
  const isRemoved = (sectionIndex: number, pos: number): boolean => removed[sectionIndex].some(r => pos >= r.start && pos < r.end)
  const touched = (sectionIndex: number, start: number, end: number): boolean =>
    env.sectionSplices[sectionIndex].some(s => s.start < end && s.end > start && !(s.start === s.end && (s.start === start || s.start === end)))

  /**
   * 최상위 문단마다 그 문단이 낸 마지막 원본 유닛(편집본에 남은 것)과 그 종류. 파서는 개체를 담은 문단의 글 뒤에 그 표·그림·글상자 블록을
   * 내는데 새 문단은 최상위 문단 뒤에만 들어가므로, 글 바로 뒤에 넣은 문단은 개체 뒤에 온다. 그림 블록은 원본 자리를 몰라 바로 앞 유닛의
   * 문단에 든 그림 수만큼만 그 문단 것으로 센다
   */
  let lastUnits: Map<string, { oi: number; what: "표" | "그림" | "글상자" }> | undefined
  const lastUnitOf = (sectionIndex: number, start: number): { oi: number; what: "표" | "그림" | "글상자" } | undefined => {
    if (!lastUnits) {
      const map = (lastUnits = new Map())
      let cur = "", pics = 0
      env.origUnits.forEach((u, oi) => {
        if (u.kind === "image") {
          if (pics > 0) { pics--; if (env.keptUnits.has(oi)) map.set(cur, { oi, what: "그림" }) }
          return
        }
        const top = topOf(oi)
        const key = top ? `${top.sectionIndex}:${top.start}` : ""
        if (key && key !== cur) pics = (env.scans[top!.sectionIndex].xml.slice(top!.start, top!.end).replace(/<(\w+:)?tbl\b[\s\S]*<\/\1tbl>/g, "").match(/<(?:\w+:)?pic\b/g)?.length ?? 0)
        else if (!key) pics = 0
        cur = key
        if (key && env.keptUnits.has(oi)) map.set(key, { oi, what: env.origBlocks[u.blockIdx]?.type === "table" ? "표" : "글상자" })
      })
    }
    return lastUnits.get(`${sectionIndex}:${start}`)
  }

  // 서식을 빌려 줄 원본 문단: 홑문단(분절·각주·자동번호·강제 줄바꿈 없음)이고 그대로 복제해도 되는 최상위 본문 문단
  const donors: Donor[] = []
  env.origUnits.forEach((u, oi) => {
    if (u.kind !== "text" || u.fragment || u.role) return
    const block = env.origBlocks[u.blockIdx]
    if (!block || (block.type !== "paragraph" && block.type !== "heading") || block.footnoteText || block.text?.includes("\n")) return
    const m = env.paraMap.get(u.blockIdx)
    if (!m?.para || m.para.kind !== "body" || m.prefixStripped || m.noteMarks?.length) return
    const top = topOf(oi)
    const xml = env.scans[m.para.sectionIndex].xml
    if (!top || top.start !== m.para.start || !isRemovableParagraph(xml.slice(top.start, top.end).replace(/\b(?:pageBreak|columnBreak)="1"/, ""))) return
    const { plain, segs, marks, flags } = inlineStyled(env.inlineOf(oi))
    if (!plain.trim()) return
    donors.push({ cls: styleClass(plain, block.type === "heading" ? block.level : undefined, block.quote), unitIdx: oi, sectionIndex: m.para.sectionIndex, para: m.para, plain, segs, marks, flags })
  })
  const donorOf = new Map(donors.map(d => [d.unitIdx, d]))

  /** 같은 수준의 제목·인용 견본. 항목 부호가 다른 것까지 */
  const headDonor = (cls: string, near: number): Donor | undefined => {
    const head = classHead(cls), same = head ? donors.filter(d => classHead(d.cls) === head) : []
    return same.sort((a, b) => Math.abs(a.unitIdx - near) - Math.abs(b.unitIdx - near))[0]
  }
  /** 부류가 같은 견본 → 같은 수준의 제목·인용 견본 → 부호만 같은 견본 → 가까운 앞·뒤 견본(제목·인용 모양은 다른 견본이 없을 때만) */
  const chooseDonor = (cls: string, near: number): Donor | undefined => {
    const same = pickDonor(donors, cls, near) ?? headDonor(cls, near) ?? pickDonor(donors, cls.slice(classHead(cls).length), near)
    if (same) return same
    const plain = donors.filter(d => !classHead(d.cls))
    let before: Donor | undefined
    for (const d of plain.length ? plain : donors) { if (d.unitIdx < near) before = d; else return before ?? d }
    return before
  }

  const skip = (reasonCode: PatchSkipCode, reason: string, before?: string, after?: string): number => {
    env.skipped.push({ reasonCode, reason, ...(before !== undefined ? { before: summarize(before) } : {}), ...(after !== undefined ? { after: summarize(after) } : {}) })
    return 0
  }

  const styleOf = (flags: number[]): CloneStyle | undefined => (env.book ? { flags, book: env.book } : undefined)
  const noteMissed = (style: CloneStyle | undefined, raw: string): void => {
    if (style?.missed) env.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: SCRIPT_STYLE_NOTE, after: summarize(raw), partial: true })
  }

  const firstEdit = env.scans.map(() => Infinity)
  const mark = (sectionIndex: number, pos: number): void => { firstEdit[sectionIndex] = Math.min(firstEdit[sectionIndex], pos) }

  return {
    /**
     * 구조 편집 뒤 최상위 문단의 줄 배치 캐시 제거 splice — 문단이 늘거나 줄면 뒤 문단 캐시의 세로 위치(vertpos)가 낡는다.
     * 캐시를 믿고 그리는 뷰어(kordoc render)가 낡은 자리에 그려 붙임 줄이 다음 쪽 한가운데로 밀렸다(견본 재작성 실측).
     * 첫 구조 편집 앞 문단과 글을 고친 문단(패처가 따로 지운다)은 건드리지 않는다
     */
    staleCacheSplices(sectionIndex: number): SpliceEdit[] {
      const from = firstEdit[sectionIndex]
      if (from === Infinity) return []
      const xml = env.scans[sectionIndex].xml
      const out: SpliceEdit[] = []
      for (const top of tops[sectionIndex]) {
        if (top.start < from || touched(sectionIndex, top.start, top.end)) continue
        // 칸 안 문단 캐시는 칸 기준 좌표라 그대로 맞다 — 최상위 문단 자기 캐시만
        const c = ownCacheSplice(xml, top.start, top.end)
        if (c) out.push(c)
      }
      return out
    },

    /** 부호가 바뀐 글 수정 — 새 부호를 단 견본 문단을 복제해 그 자리를 갈아 끼운다. 해당 없으면 null(일반 수정으로) */
    restyle(oi: number, edited: MdUnit): number | null {
      const own = donorOf.get(oi)
      if (!own || edited.kind !== "text") return null
      const ed = editedInline(edited.raw, isQuoted(edited))
      if (ed.cls === own.cls) return null
      // 제목 수준·인용 표지를 바꿨으면 항목 부호가 다른 제목·인용도 견본으로 쓴다. 표지가 그대로면 제 문단 모양이 이미 그것이다
      const donor = pickDonor(donors, ed.cls, oi, oi) ?? (classHead(ed.cls) !== classHead(own.cls) ? headDonor(ed.cls, oi) : undefined)
      if (!donor) return null
      const top = topOf(oi)!
      if (touched(top.sectionIndex, top.start, top.end) || isTracked(env.scans[top.sectionIndex].xml.slice(top.start, top.end))) return null
      const style = styleOf(ed.flags)
      const clone = cloneParagraphXml(env.scans[donor.sectionIndex].xml, donor, ed.plain, ed.segs, ed.marks, env.chars, style)
      if (clone === null) return null
      noteMissed(style, edited.raw)
      const xml = env.scans[top.sectionIndex].xml
      env.sectionSplices[top.sectionIndex].push({ start: top.start, end: top.end, replacement: keepBreaks(putBreaks(clone, donor.para), xml.slice(top.start, xml.indexOf(">", top.start) + 1)) })
      removed[top.sectionIndex].push(top)
      mark(top.sectionIndex, top.start)
      return 1
    },

    remove(oi: number): number {
      const u = env.origUnits[oi]
      if (u.kind === "image" || u.kind === "separator") return skip("BLOCK_REMOVE_UNSUPPORTED", "이미지/구분선 삭제는 미지원 — 원본 유지", u.raw)
      if (u.fragment || u.role) return skip("BLOCK_REMOVE_UNSUPPORTED", "문단 일부(강제 줄바꿈 조각·표 캡션) 삭제는 미지원 — 원본 유지", u.raw)
      const top = topOf(oi)
      if (!top) return skip("BLOCK_REMOVE_UNSUPPORTED", "삭제할 문단 위치를 찾지 못함 (머리말·글상자·표 안 영역) — 원본 유지", u.raw)
      if (isRemoved(top.sectionIndex, top.start)) return 0
      const xml = env.scans[top.sectionIndex].xml
      const block = env.origBlocks[u.blockIdx]
      let rest = xml.slice(top.start, top.end)
      const box = env.paraMap.get(u.blockIdx)?.box
      if (block?.type === "table" || box) {
        // 표 하나만 담은 호스트 문단만 지운다 (글·다른 개체가 함께 있으면 원본 유지). 요약 상자도 한 칸 표다
        const pos = box ? box.start : loc(oi)!.pos
        const tEnd = findElementEnd(xml, pos)
        rest = xml.slice(top.start, pos) + xml.slice(tEnd, top.end)
        if (/<(?:\w+:)?t>[^<]*\S/.test(rest)) return skip("BLOCK_REMOVE_UNSUPPORTED", "표 삭제 미지원 — 표와 같은 문단에 글이 있음", u.raw)
      } else {
        const para = env.paraMap.get(u.blockIdx)?.para
        if (!para || para.kind !== "body" || para.start !== top.start) return skip("BLOCK_REMOVE_UNSUPPORTED", "본문 밖(표 칸·글상자) 문단 삭제는 미지원 — 원본 유지", u.raw)
      }
      if (!isRemovableParagraph(rest) || touched(top.sectionIndex, top.start, top.end)) {
        // 구역 정의·개체·쪽 나눔을 품은 문단은 지우면 조판이 무너진다 — 글만 비운다
        const para = block?.type !== "table" ? env.paraMap.get(u.blockIdx)?.para : undefined
        const splices = para && !touched(top.sectionIndex, top.start, top.end) ? buildParagraphSplices(para, "", xml) : null
        if (!splices) return skip("BLOCK_REMOVE_UNSUPPORTED", "개체·구역 정의가 든 문단이라 삭제 미지원 — 원본 유지", u.raw)
        env.sectionSplices[top.sectionIndex].push(...splices)
        env.skipped.push({ reasonCode: "OBJECT_PARA_TEXT_ONLY", reason: "개체·구역 정의·쪽 나눔이 든 문단 — 문단은 두고 글만 비움", before: summarize(u.raw), partial: true })
        return 1
      }
      env.sectionSplices[top.sectionIndex].push({ start: top.start, end: top.end, replacement: "" })
      removed[top.sectionIndex].push(top)
      mark(top.sectionIndex, top.start)
      return 1
    },

    insert(edited: MdUnit, lastOi: number | null): number {
      if (edited.kind === "image" || edited.kind === "separator") return skip("BLOCK_ADD_UNSUPPORTED", "이미지/구분선 추가는 미지원", undefined, edited.raw)
      if (edited.kind === "html-table") return skip("BLOCK_ADD_UNSUPPORTED", "병합표(HTML) 추가는 미지원 — GFM 표(| 헤더 | … |)로 쓰거나 원본 표를 고쳐 쓰세요", undefined, edited.raw)
      if (edited.code) return skip("BLOCK_ADD_UNSUPPORTED", "코드 블록 추가는 미지원", undefined, edited.raw)
      // 자리: 바로 앞 원본 유닛(위치를 아는 것)이 든 최상위 문단 뒤. 앞이 없으면 첫 원본 문단 앞(구역 정의 문단이면 불가)
      let at: { sectionIndex: number; pos: number; near: number } | undefined
      let past: ReturnType<typeof lastUnitOf>, early = false
      for (let k = lastOi ?? -1; k >= 0 && !at; k--) {
        const top = topOf(k)
        if (!top) continue
        at = { sectionIndex: top.sectionIndex, pos: top.end, near: k + 0.5 }
        past = lastUnitOf(top.sectionIndex, top.start)
        if (k === lastOi || past && past.oi >= lastOi!) break
        // 바로 앞 유닛이 자리를 모르는 문단(링크·덧말 글 등)이면 더 앞 문단 뒤는 그 문단보다 앞이다. 다음 유닛이 든 문단 앞(문서 끝이면 마지막
        // 문단 뒤)이 제자리다. 그것도 모르면 더 앞에 두고 알린다
        const next = lastOi! + 1 < env.origUnits.length ? topOf(lastOi! + 1) : undefined
        const tail = tops[tops.length - 1], end = tail[tail.length - 1]
        past = undefined
        if (next && (next.sectionIndex > top.sectionIndex || next.sectionIndex === top.sectionIndex && next.start > top.start)) {
          // 다음 유닛이 든 문단이 제 구역의 첫 문단이면 앞 구역 끝에: 그 앞에 넣으면 구역 정의(secPr)가 둘째 문단으로 밀린다
          const prev = next.sectionIndex > top.sectionIndex && next.start === tops[next.sectionIndex][0].start ? tops[next.sectionIndex - 1].at(-1) : undefined
          at = prev ? { sectionIndex: next.sectionIndex - 1, pos: prev.end, near: lastOi! + 0.5 } : { sectionIndex: next.sectionIndex, pos: next.start, near: lastOi! + 0.5 }
        }
        else if (lastOi! + 1 === env.origUnits.length && end && !env.paraMap.get(env.origUnits[lastOi!].blockIdx)?.pageText) at = { sectionIndex: tops.length - 1, pos: end.end, near: lastOi! + 0.5 }
        else early = true
      }
      if (!at) {
        for (let k = 0; k < env.origUnits.length && !at; k++) {
          const top = topOf(k)
          if (!top) continue
          if (OBJECT_RE.test(env.scans[top.sectionIndex].xml.slice(top.start, top.end))) return skip("BLOCK_ADD_UNSUPPORTED", "문서 맨 앞(구역 정의 문단 앞) 추가는 미지원 — 첫 블록 뒤에 쓰세요", undefined, edited.raw)
          at = { sectionIndex: top.sectionIndex, pos: top.start, near: k - 0.5 }
        }
      }
      if (!at) return skip("BLOCK_ADD_UNSUPPORTED", "추가할 자리를 찾지 못함", undefined, edited.raw)
      const xml = env.scans[at.sectionIndex].xml
      if (env.scans[at.sectionIndex].inDeleted?.(at.pos)) return skip("BLOCK_ADD_UNSUPPORTED", "변경 추적으로 지운 구간 안이라 추가 미지원", undefined, edited.raw)
      let fragment: string | null
      if (edited.kind === "gfm-table") {
        const near = chooseDonor("", at.near)
        const prId = near ? Number(/paraPrIDRef="(\d+)"/.exec(xml.slice(near.para.start, near.para.start + 400))?.[1] ?? 0) : 0
        const built = env.tableXml(edited, prId)
        if (typeof built !== "string") return skip(built.reasonCode, built.reason, undefined, edited.raw)
        fragment = built
      } else {
        // 본문 인용문은 줄마다 문단이다
        const quote = isQuoted(edited), news = (quote ? edited.lines : [edited.raw]).map(l => editedInline(l, quote)).filter(ed => ed.plain.trim())
        if (!news.length) return 0
        fragment = ""
        let plainQuote = false
        for (const ed of news) {
          const donor = chooseDonor(ed.cls, at.near)
          if (!donor) return skip("BLOCK_ADD_UNSUPPORTED", "서식을 빌릴 본문 문단이 없어 추가 미지원", undefined, edited.raw)
          const style = styleOf(ed.flags)
          const clone = cloneParagraphXml(env.scans[donor.sectionIndex].xml, donor, ed.plain, ed.segs, ed.marks, env.chars, style)
          if (clone === null) return skip("BLOCK_ADD_UNSUPPORTED", "견본 문단 복제 실패: 추가 미지원", undefined, edited.raw)
          fragment += putBreaks(clone, donor.para)
          if (ed.cls.startsWith("h") && !donor.cls.startsWith("h")) env.skipped.push({ reasonCode: "NEW_HEADING_PLAIN", reason: NEW_HEADING_PLAIN, after: summarize(edited.raw), partial: true })
          if (ed.cls.startsWith("q") && !donor.cls.startsWith("q")) plainQuote = true
          noteMissed(style, edited.raw)
        }
        if (plainQuote) env.skipped.push({ reasonCode: "STYLE_NOT_APPLIED", reason: NEW_QUOTE_PLAIN, after: summarize(edited.raw), partial: true })
      }
      env.sectionSplices[at.sectionIndex].push({ start: at.pos, end: at.pos, replacement: fragment })
      mark(at.sectionIndex, at.pos)
      if (early) env.skipped.push({ reasonCode: "NEW_PARA_PLACEMENT", reason: NEW_PARA_EARLY, after: summarize(edited.raw), partial: true })
      if (past && past.oi > lastOi!) {
        const split = past.what === "글상자" && env.origUnits[past.oi].blockIdx === env.origUnits[lastOi!].blockIdx
        env.skipped.push({ reasonCode: "NEW_PARA_PLACEMENT", reason: split ? NEW_PARA_IN_LINES : newParaAfterObject(past.what), after: summarize(edited.raw), partial: true })
      }
      return 1
    },
  }
}

/**
 * 정렬 갭(짝 없는 삭제·추가 묶음) 안의 같은 꼴 표끼리 순서대로 짝지어 수정으로 돌린다 — 견본 표를 내용만 갈아 쓴 편집은
 * 글이 거의 안 겹쳐 삭제+추가로 갈리는데, 그러면 견본 표 서식이 사라지고 새 표가 생긴다
 */
export function pairTablesInGaps(pairs: Array<[number | null, number | null]>, a: Array<{ kind: string }>, b: Array<{ kind: string }>): Array<[number | null, number | null]> {
  const isTable = (k: string): boolean => k === "gfm-table" || k === "html-table"
  const out: Array<[number | null, number | null]> = []
  let gap: Array<[number | null, number | null]> = []
  const flush = (): void => {
    const A = gap.filter(p => p[0] !== null).map(p => p[0]!)
    const B = gap.filter(p => p[1] !== null).map(p => p[1]!)
    gap = []
    const matches: Array<[number, number]> = []
    let bj = 0
    for (const ai of A) {
      if (!isTable(a[ai].kind)) continue
      let k = bj
      while (k < B.length && b[B[k]].kind !== a[ai].kind) k++
      if (k < B.length) { matches.push([ai, B[k]]); bj = k + 1 }
    }
    let ia = 0, ib = 0
    for (const [ma, mb] of matches) {
      while (A[ia] !== ma) out.push([A[ia++], null])
      while (B[ib] !== mb) out.push([null, B[ib++]])
      out.push([A[ia++], B[ib++]])
    }
    while (ia < A.length) out.push([A[ia++], null])
    while (ib < B.length) out.push([null, B[ib++]])
  }
  for (const p of pairs) {
    if (p[0] !== null && p[1] !== null) { flush(); out.push(p) } else gap.push(p)
  }
  flush()
  return out
}

/** 문단 자기 줄 배치 캐시(닫는 태그 바로 앞) 제거 splice — 안쪽 표·글상자 문단 캐시는 둔다 */
function ownCacheSplice(xml: string, start: number, end: number): SpliceEdit | null {
  const head = xml.slice(start, xml.lastIndexOf("</", end - 1)).trimEnd()
  const close = /<\/(\w+:)?linesegarray>$/.exec(head)
  const open = close ? head.lastIndexOf(`<${close[1] ?? ""}linesegarray`) : -1
  return open >= 0 ? { start: start + open, end: start + head.length, replacement: "" } : null
}

/** 줄 짝에서 "이 문단은 그대로" */
const HOLD = -1
/** 문단에 쓸 글(강제 줄바꿈은 "\n")과 그 서식 조각 */
interface ParaText { text: string; styled?: { segs: string[]; flags: number[] } }

/** 칸 줄 계획을 문단 짝으로 모은다. 문단 안 줄이 바뀐 문단은 그 문단 글 전체를 texts 끝에 더해 가리키고, 글이 다 빠진 문단은 [번호, null] */
function planPairs(plan: CellPlan, paras: string[][], texts: ParaText[], norm: (t: string) => string): Array<[number | null, number | null]> {
  const old = paras.flat()
  const pairs: Array<[number | null, number | null]> = []
  for (const s of plan.steps) {
    if (s.kind === "add" && s.owner === undefined) { pairs.push([null, s.to]); continue }
    if (pairs.some(([o]) => o === s.owner)) continue
    const k = s.owner!, own = plan.steps.filter(x => x.owner === k)
    /** 이 문단의 새 줄: 새 줄 번호, 그대로 두는 줄은 옛 글 */
    const lines = own.flatMap((x): Array<string | number> => {
      if (x.kind === "add") return [x.to]
      if (x.line === undefined || x.kind === "text" && x.to === null) return []
      return x.kind === "text" && norm(texts[x.to!].text) !== norm(old[x.line]) ? [x.to!] : [norm(old[x.line])]
    })
    const was = paras[k].map(norm)
    if (lines.length === was.length && lines.every((l, i) => l === was[i])) pairs.push([k, HOLD])
    else if (!lines.length) pairs.push([k, null])
    else {
      const parts = lines.map((l): Required<ParaText> => {
        const t = typeof l === "number" ? texts[l] : { text: l }
        return { text: t.text, styled: t.styled ?? { segs: [t.text], flags: [0] } }
      })
      const join = <T>(pick: (p: Required<ParaText>) => T[], sep: T) => parts.flatMap((p, i) => (i ? [sep, ...pick(p)] : pick(p)))
      texts.push({ text: parts.map(p => p.text).join("\n"), styled: { segs: join(p => p.styled.segs, "\n"), flags: join(p => p.styled.flags, 0) } })
      pairs.push([k, texts.length - 1])
    }
  }
  return pairs
}

/** 본뜰 글 문단이 없는 칸(그림뿐이거나 글 문단에 책갈피 등이 든 칸)의 견본: p 의 문단 모양·스타일과 첫 글자 모양을 딴 글 문단 하나 */
function textParagraphLike(xml: string, p: ScanParagraph): { xml: string; donor: Donor } | null {
  const frag = xml.slice(p.start, Math.max(p.start, findElementEnd(xml, p.start)))
  const open = /^<((?:\w+:)?)p\b[^>]*[^/]>/.exec(frag), charPr = /<(?:\w+:)?run\b[^>]*?\bcharPrIDRef="(\d+)"/.exec(frag)
  if (!open || !charPr) return null
  const [tag, ns] = open, made = `${tag}<${ns}run charPrIDRef="${charPr[1]}"><${ns}t>글</${ns}t></${ns}run></${ns}p>`
  const para = scanSectionXml(made, p.sectionIndex).bodyParagraphs[0]
  return para ? { xml: made, donor: { cls: "", unitIdx: 0, sectionIndex: p.sectionIndex, para, plain: "글", segs: ["글"], flags: [0] } } : null
}

/**
 * 빈 문단에 글을 넣는 splice(fill)를 마크다운 서식대로: 글을 넣은 문단에서 조각마다 글자 모양 run 으로 갈라 문단째 바꾼다. 서식이 없으면
 * fill 그대로. 개체가 든 문단이거나 글 좌표를 못 맞추면 평문으로 넣고 missed (호출자가 부분 적용으로 알린다)
 */
export function styledFill(
  p: ScanParagraph, xml: string, fill: SpliceEdit[], st: { plain: string; segs: string[]; flags: number[] }, book: CloneStyle["book"] | undefined,
): { splices: SpliceEdit[]; missed: boolean } {
  if (!st.flags.some(Boolean)) return { splices: fill, missed: false }
  const end = findElementEnd(xml, p.start), frag = xml.slice(p.start, Math.max(p.start, end))
  if (book && frag && isRemovableParagraph(frag.replace(/\b(?:pageBreak|columnBreak)="1"/, ""))) {
    const made = applySplices(frag, fill.map(s => ({ ...s, start: s.start - p.start, end: s.end - p.start })))
    const para = scanSectionXml(made, p.sectionIndex, true).bodyParagraphs[0]
    const styled = para?.start === 0 ? styleParagraphRuns(made, para, st.plain, st.segs, st.flags, EMPH_SCRIPT, book) : null
    if (styled) return { splices: [{ start: p.start, end, replacement: styled.xml }], missed: styled.missed > 0 }
  }
  return { splices: fill, missed: true }
}

/**
 * 표 칸 안 줄 수가 바뀐 편집 — 칸 문단과 새 줄을 정렬(LCS)해 짝은 글만 고치고, 남는 원본 문단은 지우고(칸에 하나는 남김),
 * 새 줄은 같은 칸 안 같은 부호 문단을 복제해 넣는다. 본문이 통째로 틀 표 칸에 든 문서(보도자료·소식지·서식, 코퍼스 17%)의
 * 서식 베끼기에서 줄 번호 대응이 한 줄 끼우면 뒤 줄을 전부 한 문단씩 밀어 서식이 어긋나고 넘친 줄이 끝 문단에 합쳐지던 것.
 * 칸 문단 하나라도 복제·삭제가 안 되면 null (호출자가 종전 대응으로)
 */
export function restructureCellLines(
  cellParas: ScanParagraph[], newLines: string[], scans: SectionScan[], sectionSplices: SpliceEdit[][],
  norm: (t: string) => string,
  /**
   * 새 줄마다 서식 조각(평문이 그 줄과 같을 때만)과 header 글자 모양 책. 첨자·강조 조각을 그 비트의 글자 모양으로.
   * shown 은 칸 문단마다 마크다운에 보이던 서식 비트: 굵은 머리("**제목** 설명")를 본뜬 평문 줄이 굵어지지 않게 새 글에서 뺀다.
   * missed 는 못 옮긴 서식이 있는지 (여기서 채운다)
   */
  styles?: { lines: Array<{ segs: string[]; flags: number[] } | undefined>; shown?: ReadonlyMap<ScanParagraph, number>; book: CloneStyle["book"]; missed?: boolean },
  /** 그림·강제 줄바꿈이 든 칸의 줄 계획 (owner 는 글상자 문단을 뺀 칸 문단 번호). newLines 는 계획의 새 줄 */
  plan?: CellPlan,
  /** 문단 모양이 찍는 머리 기호(cell-heads): 글 있는 문단마다, 새 줄마다. 기호를 쓴 새 줄은 같은 기호를 찍는 문단을 본뜬다 */
  heads?: CellHeads,
): number | null {
  if (heads && heads.news.length !== newLines.length) return null
  const texts: ParaText[] = newLines.map((text, i) => ({ text, styled: styles?.lines[i] }))
  const lineStyle = (k: number, donor?: Donor): { segs: string[]; style: CloneStyle } | undefined => {
    const st = texts[k].styled
    return st && styles ? { segs: st.segs, style: { flags: st.flags, book: styles.book, own: donor && textCharPrs(donor.para, from) } } : undefined
  }
  // 칸 안 글상자 문단은 칸 문단이 아니다 (그 뒤에 넣으면 글상자 안으로, 지우면 글상자가 빈다). 글상자 글도 칸 줄로 나오므로 짝은 같이 맞댄다
  const boxed = plan ? [] : cellParas.filter(p => p.inTextbox && norm(p.text) !== ""), all = cellParas
  cellParas = cellParas.filter(p => !p.inTextbox)
  if (cellParas.length === 0) return null
  const sectionIndex = cellParas[0].sectionIndex
  const xml = scans[sectionIndex].xml
  const nonEmpty = all.filter(p => (!p.inTextbox || boxed.includes(p)) && norm(p.text) !== "")
  /** 글상자 문단이면 그 글상자가 놓인 칸 문단 */
  const hostOf = (p: ScanParagraph): ScanParagraph => (boxed.includes(p) ? cellParas.filter(c => c.start < p.start).pop() ?? cellParas[0] : p)
  const headOf = (p: ScanParagraph): string => headClass(heads?.olds[nonEmpty.indexOf(p)] ?? "")
  const linesOf = cellParas.map(p => (plan ? paraLines(p, xml) : [p.text]))
  const olds = plan ? cellParas : nonEmpty.length ? nonEmpty : [cellParas[0]]
  const range = (p: ScanParagraph): { start: number; end: number } => ({ start: p.start, end: findElementEnd(xml, p.start) })
  if (olds.some(p => range(p).end < 0)) return null
  const donors: Donor[] = olds.flatMap((p, i) => {
    if (boxed.includes(p)) return []
    const r = range(p)
    if (!isRemovableParagraph(xml.slice(r.start, r.end).replace(/\b(?:pageBreak|columnBreak)="1"/, ""))) return []
    const plain = norm(p.text)
    if (plan && (!plain || linesOf[i].length > 1)) return []  // 새 문단은 한 줄짜리 글 문단을 본뜬다
    return [{ cls: headOf(p) || markerClass(plain), unitIdx: i, sectionIndex, para: p, plain, segs: [plain], flags: [styles?.shown?.get(p) ?? 0] }]
  })
  /** 견본 문단이 든 XML */
  let from = xml
  if (donors.length === 0) {
    // 그림·책갈피·누름틀이 든 문단뿐이다: 그 모양의 글 문단을 만들어 본뜬다
    const like = nonEmpty.find(p => !boxed.includes(p)) ?? olds.find((_, i) => plan?.objects[i]) ?? olds[0], made = textParagraphLike(xml, like)
    if (!made) return null
    donors.push({ ...made.donor, cls: headOf(like) })
    from = made.xml
  }

  // 빈 칸: 첫 줄은 그 빈 문단에, 나머지는 복제해 뒤로 (정렬에 맡기면 빈 문단이 줄 사이에 남는다)
  const pairs: Array<[number | null, number | null]> = plan
    ? planPairs(plan, linesOf, texts, norm)
    : heads
    ? heads.pairs
    : nonEmpty.length
    ? alignLines(olds.map(p => norm(p.text)), newLines.map(norm))
    : newLines.map((_, k) => (k === 0 ? [0, 0] : [null, k]) as [number | null, number | null])
  const out: SpliceEdit[] = []
  let first = Infinity, remaining = cellParas.length, lastOld: number | null = null
  for (const [oi, ei] of pairs) {
    if (oi !== null && ei === HOLD) {  // 그림과 빈 문단은 그대로
      lastOld = oi
    } else if (oi !== null && ei !== null) {
      lastOld = oi
      const p = olds[oi], line = texts[ei].text
      if (!plan && norm(p.text) === norm(line)) continue
      const cls = headClass(heads?.news[ei] ?? "") || markerClass(line)
      const r = range(p)
      // 칸 문단의 강제 줄바꿈 줄 수가 바뀌면 뒤 문단의 캐시가 낡는다
      const was = plan ? linesOf[oi].map(norm).join("\n") : norm(p.text)
      if (was.split("\n").length !== line.split("\n").length) first = Math.min(first, r.start)
      // 갈아입히기는 통째로 바꿔도 되는 문단만 (그림·각주·누름틀이 든 문단은 글만 고친다)
      const donor = !boxed.includes(p) && !(was + line).includes("\n") && cls !== (headOf(p) || markerClass(was)) && !isTracked(xml.slice(r.start, r.end)) && isRemovableParagraph(xml.slice(r.start, r.end).replace(/\b(?:pageBreak|columnBreak)="1"/, ""))
        ? pickDonor(donors, cls, oi, oi) : undefined
      if (heads && !donor && headClass(heads.news[ei]) !== headOf(p)) return null
      const ls = lineStyle(ei, donor)
      const clone = donor ? cloneParagraphXml(from, donor, line, ls?.segs ?? [line], undefined, undefined, ls?.style) : null
      if (clone !== null) {
        if (ls?.style.missed) styles!.missed = true
        out.push({ start: r.start, end: r.end, replacement: keepBreaks(clone, xml.slice(r.start, xml.indexOf(">", r.start) + 1)) })
        first = Math.min(first, r.start)
        continue
      }
      const ins: InsertStyle | undefined = ls && styles
        ? { flags: flagsPerChar(ls.segs, ls.style.flags), known: EMPH_SCRIPT | (styles.shown?.get(p) ?? 0), flagsOf: id => styles.book.flagsOf(id), variant: (id, f) => styles.book.variant(id, f) }
        : undefined
      let sp = minimalTextSplices(p, xml, was, line, undefined, undefined, ins) ?? buildParagraphSplices(p, line, xml)
      if (sp === null) return null
      if (!was && ls && styles) {
        const filled = styledFill(p, xml, sp, { plain: line, segs: ls.segs, flags: ls.style.flags }, styles.book)
        sp = filled.splices
        if (filled.missed) styles.missed = true
      } else if (ins?.missed) styles!.missed = true
      // 태그를 만든 쪽은 줄바꿈 글자를 넣지 않으므로 남은 "\n" 은 글의 줄
      const br = `<${paraPrefix(p)}lineBreak/>`
      out.push(...sp.map(s => ({ ...s, replacement: s.replacement.replace(/\n/g, br) })))
    } else if (oi !== null) {
      lastOld = oi
      const p = olds[oi], r = range(p)
      if (remaining > 1 && !boxed.includes(p) && isRemovableParagraph(xml.slice(r.start, r.end))) {
        out.push({ start: r.start, end: r.end, replacement: "" })
        remaining--
        first = Math.min(first, r.start)
      } else {
        const sp = buildParagraphSplices(p, "", xml)
        if (sp === null) return null
        out.push(...sp)
      }
    } else if (ei !== null) {
      const line = texts[ei].text
      const near = lastOld === null ? -0.5 : lastOld + 0.5
      const head = headClass(heads?.news[ei] ?? "")
      const donor = pickDonor(donors, head || markerClass(line), near) ?? pickDonor(donors, "", near) ?? pickDonor(donors, donors[0].cls, near)
      const ls = lineStyle(ei, donor)
      const clone = donor && cloneParagraphXml(from, donor, line, ls?.segs ?? [line], undefined, undefined, ls?.style)
      if (!clone || head && donor.cls !== head) return null
      if (heads && !head && donor.cls.startsWith("^")) markPrinted(heads)
      if (ls?.style.missed) styles!.missed = true
      // 글상자 글은 그 글상자가 놓인 문단의 글 다음에 나온다. 그 사이에는 새 문단을 넣을 수 없다
      const before = lastOld === null ? undefined : hostOf(olds[lastOld]), next = olds[(lastOld ?? -1) + 1]
      if (before && next && hostOf(next) === before) return null
      const at = before ? range(before).end : hostOf(olds[0]).start
      if (scans[sectionIndex].inDeleted?.(at)) return null
      out.push({ start: at, end: at, replacement: clone })
      first = Math.min(first, at)
    }
  }
  // 칸 안 뒤 문단의 캐시는 칸 기준 세로 위치라 줄이 늘고 줄면 낡는다
  if (first !== Infinity) {
    for (const p of cellParas) {
      const r = range(p)
      if (r.start < first || out.some(s => s.start < r.end && s.end > r.start)) continue
      const c = ownCacheSplice(xml, r.start, r.end)
      if (c) out.push(c)
    }
  }
  sectionSplices[sectionIndex].push(...out)
  return 1
}
