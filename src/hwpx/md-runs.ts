/**
 * 마크다운 파싱 + hwpx run/문단 XML 생성 (generator.ts에서 분리).
 * 블록 분해(parseMarkdownToBlocks), 인라인 span, run/문단 조립, PrvText.
 */

import MarkdownIt from "markdown-it"
import {
  CHAR_NORMAL, CHAR_BOLD, CHAR_ITALIC, CHAR_BOLD_ITALIC, CHAR_CODE,
  PARA_NORMAL, PARA_CODE,
  escapeXml, escapeTextXml,
} from "./gen-ids.js"
import { sanitizeHref, BARE_URL, gfmUrlEnd, isGfmUrl, unescapeLinkLabel } from "../utils.js"
import { generateEquationXml, latexLikeToEqEdit } from "./equation-generate.js"
import { splitGfmRow, splitHtmlCaption } from "../roundtrip/markdown-units.js"
import { CELL_BR } from "../table/md-escape.js"
import { inlineMatches, isMaskStars, stripInline } from "./md-emphasis.js"
import { plainScripts } from "../script-tags.js"
import { leadsWithDate } from "../shared/numbering.js"
import { CODE_SPAN_SRC, imageRefUrl, MD_IMAGE_REF_RE, replaceImageRefs } from "../shared/image-ref.js"
import { FENCE_RE, frontMatterEnd, isParenNote, taskItemText } from "../shared/md-marks.js"
import { charPrBook } from "../roundtrip/char-pr.js"
import { EMPH_BOLD, EMPH_ITALIC, EMPH_SCRIPT, EMPH_STRIKE, EMPH_SUP, EMPH_SUB, EMPH_UNDERLINE } from "../roundtrip/inline-edit.js"

// ─── 문자 참조 (#481) ──

/** 문자 참조 꼴. 이름이 맞는지는 markdown-it 이 가려 "R&D;" 는 글로 남는다 */
export const CHAR_REF_RE = /&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/gi
/** renderHtml 과 같은 엔진: 푸는 참조와 맨 주소의 끝이 같다 */
const mdIt = new MarkdownIt()

/** 표지가 아니라 글자임을 알리는 표시. 원문 글자 "<br>"(\<br>·&lt;br&gt;)가 줄바꿈 태그와 구별된다. 글을 내기 전에 지운다 */
export const LITERAL_MARK = "\uFDD5"

/** 문자 참조 → 글자, renderHtml 과 같은 범위로 한 번만. 줄바꿈 글자(&#10;)는 화면에서처럼 빈칸이다. mark 는 푼 글자의 앞뒤에 두는 표시 */
export function decodeCharRefs(text: string, mark = ""): string {
  return text.replace(CHAR_REF_RE, ref => {
    const c = mdIt.parseInline(ref, {})[0].children![0].content
    return c === ref ? ref : mark + c.replace(/[\r\n]/, " ") + mark
  })
}

/** 문자 참조가 든 맨 주소는 renderHtml 이 끊는 곳까지다: "https://a.kr&nbsp;참고" 의 참조는 주소 밖이라 풀고, 주소 안에서 시작한 것은 끝에 있어도 글자다 */
export function bareUrlEnd(url: string): number {
  return url.search(CHAR_REF_RE) < 0 ? url.length : mdIt.linkify.matchAtStart(url)?.lastIndex ?? url.length
}

// ─── 인라인 문서 컨텍스트 — 하이퍼링크·각주 (v4.5.0) ──
//
// markdownToHwpx가 문서 시작에 beginInlineDoc으로 열고 끝에 endInlineDoc으로 닫는다.
// 컨텍스트가 없으면(직접 호출 경로) 종전 동작 그대로 — 링크는 anchor 텍스트로,
// [^id]는 리터럴로 남는다. 카운터는 문서마다 리셋돼 출력이 결정적이다.

/** HYPERLINK 필드 공통 fieldid — 실측 저장본 공통값 (nrich·seoul2) */
const HYPERLINK_FIELDID = 627600491
const FIELD_ID_BASE = 1_800_000_000
const FOOTNOTE_INST_BASE = 1_850_000_000
/** 인라인 수식 equation id — 블록 수식(2_000_000_001 + 블록 순번)과 겹치지 않는 대역 */
const INLINE_EQ_ID_BASE = 1_900_000_000

interface InlineDocCtx {
  footnotes: Map<string, string>
  fieldSeq: number
  noteSeq: number
  /** 각주 본문 렌더 중 — 중첩 각주 마커는 리터럴 유지 (자기참조 재귀 차단) */
  inNote: boolean
  /** 인라인 `$…$` → treatAsChar 수식 (opt-in, #150) — 꺼지면 종전처럼 글자 */
  inlineMath: boolean
  mathSeq: number
  /** 첨자 <sup>·<sub>, 취소선 ~~, 밑줄 <u> 를 그 글자 모양의 run 으로 (generateRuns 가 kordocMarks 표시를 달고 조립 끝에 resolveMarkedRuns 가 글자 모양으로 바꾼다) */
  scripts: boolean
  /** 글 속 그림 참조 → <hp:pic> (바이트를 받은 그림만, 아니면 null 로 대체 글). maxW = withPicWidth 로 좁힌 폭 */
  pic?: (url: string, maxW?: number) => string | null
  picW?: number
}

let inlineDoc: InlineDocCtx | null = null

/** 글 속 그림 방출 창구를 연다 (generator 가 ImageRegistry 를 만든 뒤) */
export function setInlinePics(pic: InlineDocCtx["pic"]): void {
  if (inlineDoc) inlineDoc.pic = pic
}

/** fn 안에서 만드는 글 속 그림의 폭 상한 (표 칸 안쪽 폭) */
export function withPicWidth<T>(w: number, fn: () => T): T {
  const d = inlineDoc
  if (!d) return fn()
  const prev = d.picW
  d.picW = w
  try { return fn() } finally { d.picW = prev }
}

/** 문서 단위 인라인 채널 시작 — 각주 정의 주입 + 필드/각주/수식 카운터 리셋 */
export function beginInlineDoc(footnotes: Map<string, string>, inlineMath = false, scripts = false): void {
  inlineDoc = { footnotes, fieldSeq: 0, noteSeq: 0, inNote: false, inlineMath, mathSeq: 0, scripts }
}

export function endInlineDoc(): void {
  inlineDoc = null
}

/**
 * 각주 표시 `[^id]` 를 개체로 만들지 않고 글자로 둔 채 fn 을 돈다: 머리말·꼬리말은 각주를 담을 수 없다
 * (쪽마다 되풀이되는 영역이라 각주 개체가 머리말 안에 들어가 번호가 엉켰다)
 */
export function literalNotes<T>(fn: () => T): T {
  const d = inlineDoc
  if (!d || d.inNote) return fn()
  d.inNote = true
  try {
    return fn()
  } finally {
    d.inNote = false
  }
}

/**
 * 각주 정의 수집 — `[^id]: 본문` 줄을 걷어내고 map으로 반환.
 * 본문 마커 `[^id]`는 parseInlineMarkdown이 footNote 개체로 방출한다.
 * 코드 블록(``` · ~~~) 안 줄은 코드 글이라 걷지 않는다: 펜스 판정은 parseMarkdownToBlocks 와 같다
 */
export function extractFootnoteDefs(md: string): { md: string; defs: Map<string, string> } {
  const defs = new Map<string, string>()
  let fence: string | null = null
  let inline = 0
  const out = md.replace(/\r\n?/g, "\n").split("\n").filter(line => {
    if (fence !== null) {
      if (line.replace(/^ {0,3}/, "").startsWith(fence)) fence = null
      return true
    }
    const open = FENCE_RE.exec(line)
    if (open) { fence = open[1]; return true }
    const m = /^\[\^([^\]\s]+)\]:\s?(.*)$/.exec(line)
    if (!m) return true
    defs.set(m[1], m[2].trim())
    return false
  }).map((line, i) => {
    if (i === 0) fence = null
    if (fence !== null) {
      if (line.replace(/^ {0,3}/, "").startsWith(fence)) fence = null
      return line
    }
    const open = FENCE_RE.exec(line)
    if (open) { fence = open[1]; return line }
    return inlineNoteRefs(line, defs, () => `kordoc-note-${++inline}`)
  }).join("\n")
  return { md: defs.size > 0 ? out : md, defs }
}

/**
 * kordoc 파서가 마크다운에 내는 각주 표기: 본문 참조 부호는 글 사이에("양성전략회의1), …"), 주석 글은 문단 끝 " (주: 1) 주석 글)",
 * 한 문단의 주석 여럿은 "; " 로 잇는다(section-walker addNote·table/builder). 이 꼴을 다시 각주 개체로 만든다: 글에 남으면 참조 부호와
 * "(주: …)" 가 본문 글자가 됐다. 부호는 "숫자)" 꼴만, 본문에서 부호 자리를 모두 찾았을 때만 바꾼다(표 줄·HTML 줄은 그대로)
 */
function inlineNoteRefs(line: string, defs: Map<string, string>, nextId: () => string): string {
  if (!line.endsWith(")") || /^\s*[|<]/.test(line)) return line
  const at = line.lastIndexOf(" (주: ")
  if (at <= 0) return line
  const notes = line.slice(at + 5, -1).split(/; (?=\d{1,3}\) )/).map(s => /^(\d{1,3}\))\s+(\S[\s\S]*)$/.exec(s))
  if (!notes.length || notes.some(n => !n)) return line
  let host = line.slice(0, at)
  const found: Array<{ pos: number; len: number }> = []
  let from = 0
  for (const n of notes) {
    let pos = host.indexOf(n![1], from)
    // 참조 부호는 앞 글자에 붙어 있다. 앞이 숫자·공백·여는 괄호면 "(1)"·"11)" 같은 본문 글이다
    while (pos >= 0 && (pos === 0 || /[\d\s(（]/.test(host[pos - 1]))) pos = host.indexOf(n![1], pos + 1)
    if (pos < 0) return line
    found.push({ pos, len: n![1].length })
    from = pos + n![1].length
  }
  for (let k = found.length - 1; k >= 0; k--) {
    const id = nextId()
    defs.set(id, notes[k]![2].trim())
    host = host.slice(0, found[k].pos) + `[^${id}]` + host.slice(found[k].pos + found[k].len)
  }
  return host
}


/** Preview/PrvText.txt — 문서 앞부분 텍스트 스냅샷 (최대 1KB) */
export function buildPrvText(blocks: MdBlock[]): string {
  const lines: string[] = []
  let bytes = 0
  for (const b of blocks) {
    let text = b.text || (b.rows ? b.rows.map(r => r.join(" ")).join("\n") : "")
    if (b.type === "code_block" && (b.lang || "").toLowerCase() === "chart") text = "[차트]" // DSL 원문 노출 방지
    else if (b.type === "html_table") text = decodeCharRefs(text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim())
    // 문단·칸의 <br> 은 줄바꿈이다. 미리보기 글에 태그 글자로 넣지 않는다 (#250). 강조·이스케이프 표지와 그림도 걷는다(앞 1KB 만 쓰므로 그만큼만 읽는다)
    else if (b.type !== "code_block") text = inlinePlain(replaceImageRefs(text.slice(0, 4096), () => "").split(/(`[^`]*`)/).map((seg, i) => (i % 2 ? seg : seg.replace(CELL_BR, "\n"))).join(""))
    if (!text.trim()) continue
    lines.push(text)
    bytes += text.length * 3
    if (bytes > 1024) break
  }
  return lines.join("\n").slice(0, 1024)
}



export type CellAlign = "center" | "right" | undefined

export interface MdBlock {
  type: "paragraph" | "heading" | "table" | "html_table" | "code_block" | "equation" | "hr" | "blockquote" | "list_item"
  text?: string
  level?: number
  rows?: string[][]
  /** 표의 열 정렬: 구분 줄에 ":-:"·"--:" 를 적은 열만. 적은 열이 없으면 두지 않는다 */
  aligns?: CellAlign[]
  lang?: string
  ordered?: boolean
  indent?: number
  /** 리스트 원본 마커 ("2." "3)" "-" "*" 등) — 왕복 시 번호 재시작·기호 변형 방지 */
  marker?: string
  /** 붙임 블록(붙임 머리부터 빈 줄까지)의 줄. 들여 쓰지 않은 둘째 줄 "2. …" 도 본문 항목이 아니라 붙임 줄이다 */
  bunim?: boolean
}

/**
 * 붙임 머리 — 실측 표기는 "붙임", "붙 임"(글자 사이 띄움), "붙임  :" 세 꼴이다.
 * 편람은 붙임 뒤 쌍점을 쓰지 않지만(gongmun-lint BUNIM_COLON) 실물에 존재하므로
 * 검출은 받아들이고 교정은 표기법 검수에 맡긴다. 전각 쌍점 "붙임：" 도 같다(생성은 둘 다 벗긴다).
 */
const BUNIM_HEAD = /^붙\s*임(?:\s|[:：]|$)/

/** 이스케이프(\$$) 아닌 "$$" 위치 탐색 — 백슬래시 홀수 개 선행이면 이스케이프로 본다 */
function findMathDelim(s: string, from: number): number {
  let i = s.indexOf("$$", from)
  while (i > 0) {
    let backslashes = 0
    for (let j = i - 1; j >= 0 && s[j] === "\\"; j--) backslashes++
    if (backslashes % 2 === 0) break
    i = s.indexOf("$$", i + 1)
  }
  return i
}

/**
 * HTML 표 닫힘 판정표: pre[k] = 0~k-1 줄의 (<table 여는 수 빼기 </table> 닫는 수) 누적, sufMin[k] = pre[k..n] 최솟값.
 * i 줄에서 연 표가 닫히는 줄이 있다 ⇔ sufMin[i+1] <= pre[i] (아래 줄 단위 세기와 같은 판정을 한 번에)
 */
interface TableDepthIndex { pre: Int32Array; sufMin: Int32Array }

function tableDepthIndex(lines: string[]): TableDepthIndex {
  const n = lines.length
  const pre = new Int32Array(n + 1)
  for (let k = 0; k < n; k++) {
    const l = lines[k]
    pre[k + 1] = pre[k] + (l.match(/<table[\s>]/gi) ?? []).length - (l.match(/<\/table>/gi) ?? []).length
  }
  const sufMin = new Int32Array(n + 1)
  sufMin[n] = pre[n]
  for (let k = n - 1; k >= 0; k--) sufMin[k] = Math.min(pre[k], sufMin[k + 1])
  return { pre, sufMin }
}

/** 구분 줄 칸 → 열 정렬. ":--" 는 적지 않은 것과 같이 기본(양쪽) 정렬로 둔다 */
function columnAligns(sepCells: string[]): CellAlign[] | undefined {
  const aligns = sepCells.map((c): CellAlign => /-:\s*$/.test(c) ? (/^\s*:/.test(c) ? "center" : "right") : undefined)
  return aligns.some(Boolean) ? aligns : undefined
}

/** <caption> 안 HTML → 표 앞 문단 글 (줄바꿈 <br> 은 빈칸, 태그를 걷는다). 문자 참조는 문단이 푼다 */
function captionText(inner: string): string {
  return inner.replace(/<br\s*\/?>/gi, " ").replace(/<[^<>]*>/g, "").replace(/\s+/g, " ").trim()
}

/** 바로 아래 "---" 가 있어도 제목이 아닌 줄: 정렬 지시·그림·참고(※)·항목 부호로 시작하거나 문장("…다.", "끝.")·날짜("2026. 12. 14.")로 끝나는 줄 */
const NOT_TITLE_RE = /^(?:<(?:center|right)>|!\[[^\]]*\]\(|[※＊□■○●◎◦ㅇ▪▸⇒☞])|[가-힣\d)\]][.。]$|\d\.\s*\([월화수목금토일]\)$/

/** 바깥 | 를 쓰지 않은 표의 구분 줄: "--- | :-:". | 가 하나는 있어야 해 구분선·제목 밑줄과 겹치지 않는다 */
const LOOSE_SEP_RE = /^ {0,3}:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)+\|?[ \t]*$/
const looseCells = (line: string): string[] => splitGfmRow(`|${line.trim()}`).map(c => c.replace(/\\\|/g, "|"))

/** 바깥 | 를 쓰지 않은 표(GFM: "이름 | 값⏎--- | ---")를 i 줄부터 읽는다. 머리 줄과 구분 줄의 칸 수가 같아야 표다. 표가 아니면 null */
function looseTable(lines: string[], i: number): { rows: string[][]; aligns?: CellAlign[]; end: number } | null {
  if (i + 1 >= lines.length || !LOOSE_SEP_RE.test(lines[i + 1])) return null
  const head = looseCells(lines[i]), sep = looseCells(lines[i + 1])
  if (head.length < 2 || head.length !== sep.length) return null
  const rows = [head]
  let end = i + 2
  // | 가 없는 줄부터는 표 밖이다(GFM 은 빈 줄까지 한 칸 행으로 본다): 표 바로 아래 붙여 쓴 문단이 칸에 들어가지 않게.
  // 끝 칸이 빈 줄("주소 | ")은 칸이 하나로 세어져도 표의 줄이다
  for (; end < lines.length && /(?<!\\)\|/.test(lines[end]) && !/^\s*(?:#{1,6}\s|>|`{3}|~{3})/.test(lines[end]); end++) {
    const row = lines[end].trimStart().startsWith("|") ? splitGfmRow(lines[end]).map(c => c.replace(/\\\|/g, "|")) : looseCells(lines[end])
    if (row.length > 0) rows.push(row)
  }
  return { rows, aligns: columnAligns(sep), end }
}

/** 네 칸 넘게(또는 탭으로) 들여 쓴 코드 블록 여는 줄 */
const DEEP_FENCE_RE = /^( {4,}|[ \t]*\t[ \t]*)(`{3,}|~{3,})([^`]*)$/
/** 인용 표지: 겹친 것까지 한 번에. ">= 90점" 은 부등호다 */
const QUOTE_MARK_RE = /^(?:\s*>(?!=))+/

export function parseMarkdownToBlocks(md: string): MdBlock[] {
  // CRLF/CR(Windows·구 Mac 작성 .md) → LF 정규화 — \r 잔류 시 fence/heading/list 정규식이
  // 줄 끝에서 매치 실패해 전멸한다 (chart-3: ```chart 원문이 본문으로 인쇄되는 광역 결함)
  const lines = md.replace(/\r\n?/g, "\n").split("\n")
  const blocks: MdBlock[] = []
  let i = frontMatterEnd(lines)
  // 리스트 들여쓰기 스택 — depth별 물리 들여쓰기(칸 수)를 보관. 리스트 run이 끊기면 초기화 (v4.0.5)
  const listStack: number[] = []
  // 붙임 블록 안인지 — 붙임 머리부터 빈 줄까지 (리스트 재해석 중지 구간)
  let inBunim = false
  // HTML 표 닫힘 판정표: 처음 <table 줄을 만날 때 한 번 만든다
  let tableDepth: TableDepthIndex | null = null
  // 여기서부터 끝까지 닫는 줄이 없는 코드 블록 표지: 줄마다 다시 훑지 않는다
  const unclosed = new Set<string>()

  while (i < lines.length) {
    const line = lines[i]

    // 빈 줄 스킵
    if (!line.trim()) { inBunim = false; i++; continue }

    // Display math block: $$ ... $$ — 같은 줄 닫힘/멀티라인/닫는 $$ 뒤 잔여 텍스트를
    // 모두 처리하고, 미종결이면 아래 일반 파이프라인으로 폴백한다 (문서 통삼킴 방지,
    // 리뷰 #39 ·1/·6). 이스케이프된 \$$ 는 여닫이로 세지 않는다 (escapeGfm 접점).
    const mathOpen = /^\s*\$\$/.exec(line)
    if (mathOpen) {
      const afterOpen = line.slice(mathOpen[0].length)
      const closeSame = findMathDelim(afterOpen, 0)
      if (closeSame >= 0) {
        const inner = afterOpen.slice(0, closeSame).trim()
        const trailing = afterOpen.slice(closeSame + 2).trim()
        if (inner) blocks.push({ type: "equation", text: inner })
        if (trailing) blocks.push({ type: "paragraph", text: trailing })
        i++
        continue
      }
      // 멀티라인 수집 — 빈 줄/코드펜스를 만나면 미종결로 판정 (거리 무제한 삼킴 방지)
      const mathLines: string[] = []
      if (afterOpen.trim()) mathLines.push(afterOpen)
      let closed = false
      let trailing = ""
      let j = i + 1
      for (; j < lines.length; j++) {
        const l = lines[j]
        if (!l.trim() || FENCE_RE.test(l.trimStart())) break
        const end = findMathDelim(l, 0)
        if (end >= 0) {
          const before = l.slice(0, end)
          if (before.trim()) mathLines.push(before)
          trailing = l.slice(end + 2).trim()
          closed = true
          j++
          break
        }
        mathLines.push(l)
      }
      if (closed) {
        const text = mathLines.join("\n").trim()
        if (text) blocks.push({ type: "equation", text })
        if (trailing) blocks.push({ type: "paragraph", text: trailing })
        i = j
        continue
      }
      // 미종결 — 수식 아님. 이 줄부터 일반 블록으로 처리 (통과)
    }

    // 코드블록
    const fenceMatch = FENCE_RE.exec(line)
    // 목록 항목 아래로 더 들여 쓴 블록("- 항목" 다음 4칸): 닫는 표지가 있을 때만. 종전엔 표지와 코드가 문단 글로 찍혔다
    const deep = fenceMatch ? null : DEEP_FENCE_RE.exec(line)
    if (deep && !unclosed.has(deep[2])) {
      let end = i + 1
      while (end < lines.length && !lines[end].trimStart().startsWith(deep[2])) end++
      if (end < lines.length) {
        const indent = new RegExp(`^[ \\t]{0,${deep[1].length}}`)
        blocks.push({ type: "code_block", text: lines.slice(i + 1, end).map(l => l.replace(indent, "")).join("\n"), lang: deep[3].trim() })
        i = end + 1
        continue
      }
      unclosed.add(deep[2])
    }
    if (fenceMatch) {
      const fence = fenceMatch[1]
      const lang = fenceMatch[2].trim()
      const codeLines: string[] = []
      i++
      // 여는·닫는 펜스 모두 ≤3칸 들여쓰기 허용 (CommonMark — 리스트 하위 차트 관행)
      while (i < lines.length && !lines[i].replace(/^ {0,3}/, "").startsWith(fence)) {
        codeLines.push(lines[i])
        i++
      }
      if (i < lines.length) i++ // 닫는 fence
      blocks.push({ type: "code_block", text: codeLines.join("\n"), lang })
      continue
    }

    // 수평선
    if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line.trim())) {
      blocks.push({ type: "hr" })
      i++; continue
    }

    // 헤딩. 뒤에 빈칸을 두고 닫은 "#" 묶음("## 제목 ##")은 표지다(CommonMark 4.2). 글자면 "\#" 로 쓴다
    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/)
    if (headingMatch) {
      blocks.push({ type: "heading", text: headingMatch[2].trim().replace(/(?<![ \t])[ \t]+#+$/, ""), level: headingMatch[1].length })
      i++; continue
    }

    // HTML 표 (병합·중첩 — kordoc parse가 병합/중첩표를 내보내는 형식)
    // 짝이 안 맞으면(닫는 </table> 부재) 수식 블록 관례처럼 일반 파이프라인으로
    // 폴백 — 문서 잔여 전체가 EOF까지 통째로 삼켜지는 것 방지
    // 닫힐 줄이 없는 <table 줄은 판정표로 바로 넘긴다: 줄마다 문서 끝까지 다시 세면 닫히지 않은 줄 2만 개에 9초였다
    const htmlTableStart = /^<table[\s>]/i.test(line.trimStart())
    if (htmlTableStart) tableDepth ??= tableDepthIndex(lines)
    if (htmlTableStart && tableDepth!.sufMin[i + 1] <= tableDepth!.pre[i]) {
      const htmlLines: string[] = []
      let depth = 0
      let closed = false
      let j = i
      while (j < lines.length) {
        const l = lines[j]
        htmlLines.push(l)
        depth += (l.match(/<table[\s>]/gi) ?? []).length
        depth -= (l.match(/<\/table>/gi) ?? []).length
        j++
        if (depth <= 0) { closed = true; break }
      }
      if (closed) {
        // 표 제목 <caption> 은 표 앞 문단으로: 표 생성은 칸만 읽어 제목 글이 빠졌다
        const { caption, html } = splitHtmlCaption(htmlLines.join("\n"))
        if (captionText(caption)) blocks.push({ type: "paragraph", text: captionText(caption) })
        blocks.push({ type: "html_table", text: html })
        i = j
        continue
      }
      // 미종결 — HTML 표 아님. 이 줄부터 일반 블록으로 처리 (통과)
    }

    // 테이블
    if (line.trimStart().startsWith("|")) {
      const tableRows: string[][] = []
      let sepSeen = false
      let aligns: CellAlign[] | undefined
      while (i < lines.length && lines[i].trimStart().startsWith("|")) {
        const row = lines[i]
        // 구분행 판정 — GFM처럼 헤더 직후(2행째) 1회만 인정. 각 구분 셀은 `:?-+:?` 꼴
        // (- 최소 1개 — `:-:` 정렬 표기 허용). 전부 빈 데이터 행 `|  |  |` 오인 방지는
        // 유지되고(- 필수), 본문 위치의 `| - | - |`('해당없음' 표기)는 데이터 행으로 보존
        if (tableRows.length === 1 && !sepSeen) {
          const sepCells = row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|")
          if (sepCells.every(c => /^\s*:?-+:?\s*$/.test(c))) { sepSeen = true; aligns = columnAligns(sepCells); i++; continue }
        }
        const cells = splitGfmRow(row).map(c => c.replace(/\\\|/g, "|"))
        if (cells.length > 0) tableRows.push(cells)
        i++
      }
      if (tableRows.length > 0) blocks.push({ type: "table", rows: tableRows, ...(aligns ? { aligns } : {}) })
      continue
    }

    // 인용문 — 공백줄 없는 연속 > 라인은 한 블록으로 조인(개행 결합 — 줄 경계 보존),
    // 빈 > 줄에서만 분리. 개조식 프리셋에서 줄마다 ※ 참고로 쪼개지는 것 방지 (v4.0.5).
    // 렌더가 분기: 실측 프리셋은 ※ 1문단(공백 결합), 기본은 줄별 문단(종전 시각 유지)
    // 표지 뒤 빈칸은 없어도 되고(">인용"), 들여 쓴 줄과 겹친 표지("> > 글"·">> 글")도 인용이다(CommonMark). 종전엔 표지가 글자로 찍혔다.
    // 글자 "\>" 는 이스케이프라 걸리지 않는다. 겹 인용은 단을 따로 그리지 않고 한 인용으로 둔다
    if (QUOTE_MARK_RE.test(line)) {
      const quoteLines: string[] = []
      while (i < lines.length && QUOTE_MARK_RE.test(lines[i])) {
        quoteLines.push(lines[i].replace(QUOTE_MARK_RE, "").replace(/^ /, ""))
        i++
      }
      let joined: string[] = []
      for (let q = 0; q < quoteLines.length; q++) {
        const ql = quoteLines[q].trim(), code = /^(`{3,}|~{3,})([^`]*)$/.exec(ql)
        const end = code ? quoteLines.findIndex((l, k) => k > q && l.trimStart().startsWith(code[1])) : -1
        if (ql && end < 0) { joined.push(ql); continue }
        if (joined.length) blocks.push({ type: "blockquote", text: joined.join("\n") })
        joined = []
        if (end > 0) { // 인용 안의 코드 블록
          blocks.push({ type: "code_block", text: quoteLines.slice(q + 1, end).join("\n"), lang: code![2].trim() })
          q = end
        }
      }
      if (joined.length) blocks.push({ type: "blockquote", text: joined.join("\n") })
      continue
    }

    // ── 붙임 블록 (v4.10) ──────────────────────────────────────────────
    // 실측(코퍼스 343건): 붙임은 본문과 한 줄 띄우고(95%), 여러 건이면 '1. 2. 3.' 번호를
    // 그대로 쓴다 — 항목부호(ㆍ·○)로 치환된 사례는 0건이다. 아래 리스트 판정에 걸리면
    // 들여쓴 '2. …' 줄이 depth 리스트로 잡혀 번호가 부호로 바뀌며 사라지므로(실측 결함:
    // "2. 건축물대장…" → "ㆍ 건축물대장…"), 붙임 줄부터 빈 줄까지는 리스트 재해석을 멈춘다.
    if (BUNIM_HEAD.test(line.trim())) inBunim = true
    if (inBunim) {
      // 붙임 머리 앞은 빈 문단 한 줄 — 실측 관행(간격은 문단 속성이 아니라 빈 줄로 만든다)
      if (BUNIM_HEAD.test(line.trim())) {
        const prevBlock = blocks[blocks.length - 1]
        if (blocks.length && !(prevBlock.type === "paragraph" && !prevBlock.text)) {
          blocks.push({ type: "paragraph", text: "" })
        }
      }
      // 둘째 항목부터의 선행 공백은 지우지 않는다 — 실측 123건 중 122건(99%)이 '2.' 앞에
      // 공백을 넣어 '붙임  1.'의 번호와 세로로 맞춘다(대개 6칸: '붙임'2자+2타 ≈ 2.94em,
      // 공백 6칸 3.0em). paraPr 내어쓰기로 맞춘 사례는 사실상 없다. 후행 공백만 정리한다.
      blocks.push({ type: "paragraph", text: line.replace(/\s+$/, ""), bunim: true })
      listStack.length = 0
      i++; continue
    }

    // 리스트 — 선두 탭은 2칸 상당으로 확장(이 코드베이스 그리드가 2칸 — CommonMark 4칸과 다름).
    // depth는 절대 그리드(÷2)가 아니라 들여쓰기 스택으로 산출: 물리 들여쓰기 증가=한 단계
    // down, 감소=매칭 조상 레벨로 복귀. 4칸 한 단계가 depth 2로 튀거나 탭 자식이
    // 형제로 붕괴하는 것 방지, 2칸 그리드 입력의 depth는 종전과 동일 (v4.0.5)
    const listLine = line.replace(/^[\t ]+/, ws => ws.replace(/\t/g, "  "))
    const listHead = listLine.match(/^(\s*)([-*+]|\d+[.)]) (.+)$/)
    // 연도로 시작하는 줄("2026. 10. 20."·"2026. ○. ○."·"2026. 하반기 채용")은 2026 번 목록이 아니라 문단이다. 목록으로 읽으면 연도가
    // 부호로 빠지고, 아웃라인이 "10." 을 다시 부호로 먹어 글이 "20." 만 남았다(제목 아래 작성일 줄). 월·일 줄("12. 31.(목)까지")도 같다
    const dateLine = !!listHead && (/^(?:19|20)\d{2}\.$/.test(listHead[2]) || leadsWithDate(`${listHead[2]} ${listHead[3]}`))
    const listMatch = dateLine ? null : listHead
    if (listMatch) {
      // 리스트 run이 끊겼으면(직전 블록이 리스트 아님) 스택 초기화 — 빈 줄은 run 유지
      if (blocks.length === 0 || blocks[blocks.length - 1].type !== "list_item") listStack.length = 0
      const phys = listMatch[1].length
      let indent: number
      if (listStack.length === 0) {
        // run 첫 항목 — 기존 2칸 그리드로 시드 (들여쓰고 시작하는 입력의 depth 종전 유지)
        indent = Math.floor(phys / 2)
        for (let d = 0; d < indent; d++) listStack.push(d * 2)
        listStack.push(phys)
      } else {
        while (listStack.length > 1 && phys < listStack[listStack.length - 1]) listStack.pop()
        if (phys > listStack[listStack.length - 1]) listStack.push(phys)
        indent = listStack.length - 1
      }
      const ordered = /\d/.test(listMatch[2])
      blocks.push({ type: "list_item", text: taskItemText(listMatch[3].trim()), ordered, indent, marker: listMatch[2] })
      i++; continue
    }

    const loose = looseTable(lines, i)
    if (loose) {
      blocks.push({ type: "table", rows: loose.rows, ...(loose.aligns ? { aligns: loose.aligns } : {}) })
      i = loose.end; continue
    }

    // setext 제목: 글 줄 바로 다음 줄이 "===" 이면 1단계, "---" 이면 2단계 제목(CommonMark). 종전엔 "제목\n===" 를 문단 두 개로,
    // "제목\n---" 를 문단과 가로줄로 읽었다. "---" 는 구분선으로도 쓰이므로 제목일 수 없는 줄 아래면 가로줄로 둔다: 장 제목으로 읽으면
    // 보고서에 "Ⅰ" 장 띠, 기안문에 "1." 이 새로 생긴다
    const setext = i + 1 < lines.length ? /^ {0,3}(=+|-{2,})[ \t]*$/.exec(lines[i + 1]) : null
    const rule = !!setext && setext[1].startsWith("---") && (NOT_TITLE_RE.test(line.trim()) || (i > 0 && !!lines[i - 1].trim() && blocks[blocks.length - 1]?.type === "paragraph"))
    if (setext && !rule) {
      blocks.push({ type: "heading", text: line.trim(), level: setext[1][0] === "=" ? 1 : 2 })
      i += 2; continue
    }

    // 일반 단락
    blocks.push({ type: "paragraph", text: line.trim() })
    i++
  }

  return blocks
}

// ─── 인라인 마크다운 → 멀티 run ─────────────────────

interface InlineSpan {
  text: string
  bold: boolean
  italic: boolean
  code: boolean
  /** 하이퍼링크 대상 (살균 후) — 연속 동일 href span이 한 필드 extent */
  href?: string
  /** 각주 본문 — 이 위치에 footNote 개체 방출 (text는 빈 문자열) */
  note?: string
  /** 인라인 수식 — text 는 `$` 를 벗긴 LaTeX 원문, 이 위치에 equation 개체 방출 */
  math?: boolean
  /** 그림 개체: 이 위치에 <hp:pic> 방출 (text 는 빈 문자열) */
  pic?: string
  /** 첨자 글 (parseInlineMarkdown scripts 옵션) */
  script?: "sup" | "sub"
  /** 취소선·밑줄 서식 비트 EMPH_STRIKE·EMPH_UNDERLINE 의 합 (같은 옵션) */
  lines?: number
}

/**
 * generateRuns 가 첨자·취소선·밑줄 run 의 hp:t 에 다는 임시 속성(값은 서식 비트의 합): 조립 끝에 resolveMarkedRuns 가 글자 모양으로 바꾸고
 * 지운다. run 여는 태그는 그대로 두어 첫 run 에 구역 정의·쪽 번호 제어를 넣는 정규식(<hp:run charPrIDRef="N">)이 이 run 도 찾는다
 */
const RUN_MARKS_ATTR = "kordocMarks"

/**
 * 서식 표시 run → 그 run 글자 모양에 첨자·취소선·밑줄만 더한 글자 모양 (header 에 없으면 charProperties 끝에 덧붙인다, 패치와 같은 char-pr 책).
 * 생성기가 첨자를 "10^4" 글로 펴던 것: 서식 채우기(fillForm "hwpx")가 칸 이름표 "성명<sup>1)</sup>" 를 "성명^(1))" 로 썼다.
 * 취소선과 밑줄도 글만 남겨, 지운 글이 살아 있는 글로 보였다
 */
export function resolveMarkedRuns(headerXml: string, sectionXml: string): { headerXml: string; sectionXml: string } {
  if (!sectionXml.includes(` ${RUN_MARKS_ATTR}="`)) return { headerXml, sectionXml }
  const book = charPrBook(headerXml)
  const re = new RegExp(`<hp:run charPrIDRef="(\\d+)">((?:(?!</?hp:run\\b)[\\s\\S])*?)<hp:t ${RUN_MARKS_ATTR}="(\\d+)">`, "g")
  const out = sectionXml.replace(re, (_, id: string, mid: string, marks: string) => {
    const f = book.flagsOf(id), bits = Number(marks)
    const v = f === undefined ? undefined : book.variant(id, (bits & EMPH_SCRIPT ? f & ~EMPH_SCRIPT : f) | bits)
    return `<hp:run charPrIDRef="${v ?? id}">${mid}<hp:t>`
  }).replace(new RegExp(`<hp:t ${RUN_MARKS_ATTR}="\\d+">`, "g"), "<hp:t>") // 못 찾은 표시는 지운다(서식 없이 글만)
  return { headerXml: book.apply(headerXml), sectionXml: out }
}

/** 첨자·취소선·밑줄 여닫이 센티널 (parseInlineMarkdown scripts). U+FDD4·U+FDD5 는 다른 표시가 쓴다 */
const FORMAT_MARK = {
  sup: { open: "\uFDD0", close: "\uFDD1", bit: EMPH_SUP, tags: ["<sup>", "</sup>"] },
  sub: { open: "\uFDD2", close: "\uFDD3", bit: EMPH_SUB, tags: ["<sub>", "</sub>"] },
  strike: { open: "\uFDD6", close: "\uFDD7", bit: EMPH_STRIKE, tags: ["~~", "~~"] },
  u: { open: "\uFDD8", close: "\uFDD9", bit: EMPH_UNDERLINE, tags: ["<u>", "</u>"] },
  // HTML 표 칸의 <b>·<i>. 마크다운 글의 굵게·기울임은 표시 없이 span 이 나른다
  b: { open: "\uFDDC", close: "\uFDDD", bit: EMPH_BOLD, tags: ["**", "**"] },
  i: { open: "\uFDDE", close: "\uFDDF", bit: EMPH_ITALIC, tags: ["*", "*"] },
} as const
const FORMAT_MARK_RE = /[\uFDD0-\uFDD3\uFDD6-\uFDD9\uFDDC-\uFDDF]/
const FORMAT_MARKS_RE = new RegExp(FORMAT_MARK_RE.source, "g")
/** 센티널 → 켤 비트(+)·끌 비트(-) */
const MARK_BIT = new Map(Object.values(FORMAT_MARK).flatMap(m => [[m.open, m.bit], [m.close, -m.bit]] as Array<[string, number]>))
const MARK_TAG = new Map(Object.values(FORMAT_MARK).flatMap(m => [[m.open, m.tags[0]], [m.close, m.tags[1]]] as Array<[string, string]>))

/** 서식 센티널 → 원고의 표지 글 */
export const formatMarksToTags = (text: string): string => text.replace(FORMAT_MARKS_RE, c => MARK_TAG.get(c)!)
export const stripFormatMarks = (text: string): string => text.replace(FORMAT_MARKS_RE, "")

/** span 글의 서식 센티널로 span 을 가르고 서식 비트를 단다. 코드·수식 span 은 표지 글로 되돌린다 */
function splitMarkedSpans(spans: InlineSpan[]): InlineSpan[] {
  let cur = 0
  const marks = (): Partial<InlineSpan> => ({
    ...(cur & EMPH_SCRIPT ? { script: cur & EMPH_SUP ? "sup" : "sub" } : {}), ...(cur & ~EMPH_SCRIPT ? { lines: cur & ~EMPH_SCRIPT } : {}),
  })
  const out: InlineSpan[] = []
  for (const span of spans) {
    if (span.code || span.math) {
      out.push({ ...span, text: formatMarksToTags(span.text) })
      continue
    }
    if (!FORMAT_MARK_RE.test(span.text)) { out.push(cur ? { ...span, ...marks() } : span); continue }
    let buf = ""
    const flush = (): void => {
      if (buf) out.push({ ...span, text: buf, ...marks() })
      buf = ""
    }
    for (const c of span.text) {
      const bit = MARK_BIT.get(c)
      if (bit === undefined) { buf += c; continue }
      flush()
      cur = bit > 0 ? cur | bit : cur & ~-bit
    }
    flush()
  }
  return out
}

// 인라인 수식 `$…$` (Pandoc tex_math_dollars 규칙) — 여는 $ 뒤·닫는 $ 앞은 공백 아님, 닫는 $ 뒤는 숫자 아님,
// $$ 는 어느 쪽에도 붙지 않는다. 이스케이프 \$ 는 이미 센티널로 가려져 여닫이가 못 된다. 인라인 코드·링크 대상 `](…)` 이
// 먼저 서면 그대로 둔다(URL 안 $a$ 보호 — 앵커 글의 수식은 `]` 앞이라 그대로 잡힌다).
//
// 링크 대상 `(…)` 은 괄호 한 겹까지 짝을 맞춘다(CommonMark 처럼 "A_(B)" 가 대상 안에 든다). 종전 `\([^)]*\)` 는 닫는 ) 가 없는
// 자리마다 줄 끝까지 다시 훑어 "[a](" 4만 번에 6.7초였다: 이 꼴은 ( 를 만나면 멈춰 선형이다. 앵커 글 `[…]` 도 [ 를 품지 않는다
// ("[^" 4만 번에 4.3초). 각주 이름도 같다
export const LINK_DEST = String.raw`[^()]*(?:\([^()]*\)[^()]*)*`
const LINK_RE = new RegExp(String.raw`\[\^([^[\]\s]+)\]|\[([^[\]]*)\]\((${LINK_DEST})\)`, "g")
/** 코드 구간을 먼저 잡는다: 코드 속 "[글](주소)"·"[^1]" 는 글자다 */
/** 백틱 여러 개로 감싼 코드의 글. 양 끝의 빈칸 하나씩은 표지다 */
const unwrapCode = (m: string): string => { const n = m.search(/[^`]/); return m.slice(n, -n).replace(/^ (.*\S.*) $/s, "$1") }
const CODE_OR_DEST_RE = new RegExp(CODE_SPAN_SRC + "|\\]\\(" + LINK_DEST + "\\)", "g")
const CODE_OR_LINK_RE = new RegExp(CODE_SPAN_SRC + "|" + LINK_RE.source, "g")
const PLAIN_LINK_RE = new RegExp(CODE_SPAN_SRC + "|" + String.raw`\[([^[\]]*)\]\((${LINK_DEST})\)`, "g")
/** 그림 참조 `![alt](대상)` 정규식 본문: 잡기 묶음 1 = alt */
export const MD_IMAGE_SRC = String.raw`!\[([^[\]]*)\]\(${LINK_DEST}\)`
/** 이메일 자동 링크 `<a@b.kr>` 의 주소(CommonMark 6.5). "mailto:" 를 적은 것도 받는다. 밑줄은 이스케이프 센티널로 가려져 있을 수 있다 */
const EMAIL_AUTOLINK = String.raw`(?:mailto:)?(?:[\w.!#$%&'*+/=?^{|}~-]|\x00\d+\x00)+@[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\.[a-z\d](?:[a-z\d-]*[a-z\d])?)*`
const BARE_URL_IN_MARKDOWN = new RegExp("`[^`]+`|\\]\\(" + LINK_DEST + "\\)|<(https?:\\/\\/[^\\s<>\\x00]*|" + EMAIL_AUTOLINK + ")>|(" + BARE_URL + ")", "gi")
const STARS_IN_MARKDOWN = new RegExp("`[^`]+`|\\]\\(" + LINK_DEST + "\\)|(\\*{3,})", "g")
const INLINE_MATH_REGEX = new RegExp("`[^`]+`|\\]\\(" + LINK_DEST + String.raw`\)|(?<!\$)\$(?![\s$])([^$\n]*?[^\s$])\$(?![\d$])`, "g")
/** 수식·그림·링크(코드 구간도) 센티널 \x00mN\x00·\x00pN\x00·\x00lN\x00 — 앞 이스케이프 센티널(\x00N\x00)의 닫는 \x00 에 'mN' 글이 이어진 꼴은 제외 */
const MATH_SENTINEL = /(?<!\x00[mpl]?\d+)\x00m(\d+)\x00/
const PIC_SENTINEL = /(?<!\x00[mpl]?\d+)\x00p(\d+)\x00/
const LINK_SENTINEL = /(?<!\x00[mpl]?\d+)\x00l(\d+)\x00/

/** 첨자 태그 한 쌍. 안쪽 글에 꺾쇠가 있어도 된다("<sup><시행령 제2조></sup>") */
const SCRIPT_TAG = /(?<!\\)<(sup|sub)>([^<]*(?:<(?!\/?su[pb]>)[^<]*)*)<\/\1>/g
/** 취소선 한 쌍. GFM 처럼 물결 셋 이상이나 안쪽이 빈칸인 쪽은 표지가 아니다(LaTeX 의 "& ~~~ x") */
const STRIKE_RE = /(?<!~)~~(?=[^\s~])((?:[^~]|~(?!~))*[^\s~])~~(?!~)/g
/** 밑줄 태그 한 쌍. 안쪽에 꺾쇠 글("<u><신  설></u>")이나 첨자 태그가 있어도 짝을 찾는다 */
const UNDERLINE_TAG = /<u>([^<]*(?:<(?!\/?u>)[^<]*)*)<\/u>/g
/** HTML 표 안의 밑줄 한 쌍: 칸을 넘지 않는 것만 */
const HTML_UNDERLINE_TAG = /(?<!\\)<u>([^<]*(?:<(?!\/?(?:u|table|tr|t[dh])\b)[^<]*)*)<\/u>/gi

/** foldHtmlTags 가 한 이름으로 적은 칸 글의 굵게·기울임·취소선 한 쌍 */
const cellTag = (name: string): RegExp => new RegExp(`<${name}>([^<]*(?:<(?!/?(?:${name}|table|tr|t[dh])\\b)[^<]*)*)</${name}>`, "g")
const HTML_CELL_TAG = { b: cellTag("b"), i: cellTag("i"), s: cellTag("s") }

/** 숫자 첨자는 평문에서도 자릿값을 유지한다. 단순 꾸밈은 기존처럼 글만 남긴다. reveal 은 가려 둔 글을 되살린다(센티널 번호는 숫자가 아니다) */
export function flattenScripts(text: string, reveal = (s: string): string => s): string {
  if (!text.includes("<su")) return text
  return text.replace(SCRIPT_TAG, (tag, _kind, body: string) =>
    /\p{N}/u.test(reveal(body)) ? plainScripts(tag) : body)
}

/**
 * HTML 표 원문의 첨자·밑줄 태그를 센티널로: 칸 글은 마크다운이 아니라 글자 그대로라, 센티널로 날라 htmlCellRuns 가 그 글자 모양의 run 으로
 * 만든다. <br> 을 넘는 서식은 줄마다 닫고 다시 연다. 다른 칸으로 넘어간 첨자는 칸마다 짝이 없어 태그 글로 돌아가고, 짝 없는 밑줄 태그는 걷는다
 */
export function markHtmlFormats(html: string): string {
  const perLine = ({ open, close }: { open: string; close: string }, body: string): string =>
    open + body.replace(/<br\s*\/?>/gi, `${close}$&${open}`) + close
  return html.replace(SCRIPT_TAG, (_, kind: "sup" | "sub", body: string) => perLine(FORMAT_MARK[kind], body))
    .replace(HTML_UNDERLINE_TAG, (_, body: string) => perLine(FORMAT_MARK.u, body))
    .replace(/(?<!\\)<\/?u>/g, "")
    .replace(HTML_CELL_TAG.b, (_, body: string) => perLine(FORMAT_MARK.b, body))
    .replace(HTML_CELL_TAG.i, (_, body: string) => perLine(FORMAT_MARK.i, body))
    .replace(HTML_CELL_TAG.s, (_, body: string) => perLine(FORMAT_MARK.strike, body))
}

export function parseInlineMarkdown(text: string, opts?: { scripts?: boolean; pics?: boolean; markLiterals?: boolean }): InlineSpan[] {
  // 마크다운 백슬래시 이스케이프(\* \~ \| \< \$ 등 — kordoc 파서 escapeGfm·escapeLiteralDollar 출력 포함)를
  // 센티널로 마스킹 — 강조/링크 정규식이 이스케이프된 문자를 델리미터로 오인해
  // 소비하는 것을 차단. span 조립 후 리터럴로 복원한다.
  const literals: string[] = []
  text = text.replace(/\x00/g, "").replace(/\\([\\`*_{}[\]()#+\-.!|<>~$=&])/g, (_, c: string) => {
    literals.push(c)
    return `\x00${literals.length - 1}\x00`  // 인덱스 내장 — 전처리가 일부 구간을 버려도 정렬 유지
  })
  // 맨 http(s) 주소(GFM 자동 링크)도 글자로 — escapeGfm 이 이스케이프하지 않고 내는 "https://a.kr/_x_/" 를 강조로 읽지 않는다.
  // 자동 링크 <주소>(QR 값 등)는 [주소](주소) 링크로 — 꺾쇠가 글에 남지 않는다. 인라인 코드·링크 대상 `](…)` 은 그대로
  const literal = (s: string): string => `\x00${literals.push(s) - 1}\x00`
  // 이메일 자동 링크 <a@b.kr> 도 같다: 종전엔 꺾쇠째 글자로 찍히고 링크가 없었다
  const mailLink = (auto: string): string => {
    const mail = auto.replace(/\x00(\d+)\x00/g, (_, k: string) => literals[+k])
    return `[${literal(mail)}](${literal(/^mailto:/i.test(mail) ? mail : `mailto:${mail}`)})`
  }
  text = text.replace(BARE_URL_IN_MARKDOWN, (m: string, auto: string | undefined, url: string | undefined, at: number, s: string) => {
    if (auto && /^https?:/i.test(auto)) return `[${literal(auto)}](${literal(auto)})`
    if (auto) return mailLink(auto)
    if (!url || !isGfmUrl(url, s, at + url.length)) return m
    // GFM 이 링크 밖으로 빼는 끝 문자는 돌려준다: "**문의: www.ntis.go.kr**" 의 닫는 ** 까지 주소로 가려 두 표지가 글자로 찍혔다
    const end = bareUrlEnd(url)
    const n = Math.min(gfmUrlEnd(url), end)
    return literal(url.slice(0, n)) + url.slice(n).replace(CHAR_REF_RE, (ref, i: number) => n + i < end ? literal(ref) : ref)
  })
  // 가린 번호의 별("010-****-1234")은 강조 표지가 아니라 글자다
  let masked = false
  text = text.replace(STARS_IN_MARKDOWN, (m: string, stars: string | undefined, at: number, s: string) => {
    if (!stars || !isMaskStars(s, at, at + m.length)) return m
    masked = true
    literals.push(m)
    return `\x00${literals.length - 1}\x00`
  })
  // 인라인 수식(opt-in) — 강조·링크 정규식보다 먼저 센티널로 떼어 낸다(수식 안 _·*·[ 보호). 강조 플래그는 span 분할로 물려받는다
  const maths: string[] = []
  if (inlineDoc?.inlineMath) {
    text = text.replace(INLINE_MATH_REGEX, (m, src?: string) => {
      if (src === undefined) return m
      maths.push(src)
      return `\x00m${maths.length - 1}\x00`
    })
  }
  // 그림·취소선·밑줄·첨자 전처리가 코드 예문까지 바꾸지 않도록 코드 구간을 잠시 가린다.
  const codes: string[] = []
  text = text.replace(CODE_OR_DEST_RE, raw => raw[0] === "]" ? raw : "`\x00c" + (codes.push(raw) - 1) + "\x00`")
  // 전처리: 이미지 → alt 텍스트 (블록 단위 이미지는 gen-section이 pic으로 방출). run 을 만드는 쪽(pics)은 바이트를 받은 그림을
  // 글자 자리의 개체로: 종전엔 "- ![현장](a.png)" 의 사진이 말없이 글 "현장" 이 됐다
  const pics: string[] = []
  text = text.replace(MD_IMAGE_REF_RE, (_, alt: string, dest: string) => {
    const url = imageRefUrl(dest.replace(/\x00(\d+)\x00/g, (_m, k: string) => literals[+k] ?? ""))
    const xml = opts?.pics ? inlineDoc?.pic?.(url, inlineDoc.picW) : null
    return xml ? `\x00p${pics.push(xml) - 1}\x00` : alt
  })
  // 취소선·밑줄·첨자: run 을 만드는 쪽(scripts)은 센티널로 두었다가 span 을 가르고, 글만 쓰는 쪽은 표지를 걷고 첨자를 "10^4" 꼴로 편다
  const scripts = !!opts?.scripts && /~~|<(?:u|su[pb])>/.test(text)
  const wrap = (kind: keyof typeof FORMAT_MARK, body: string): string => scripts ? FORMAT_MARK[kind].open + body + FORMAT_MARK[kind].close : body
  text = text.replace(STRIKE_RE, (_, body: string) => wrap("strike", body)).replace(UNDERLINE_TAG, (_, body: string) => wrap("u", body))
  text = scripts ? text.replace(SCRIPT_TAG, (_, kind: "sup" | "sub", body: string) => wrap(kind, body)) : flattenScripts(text, s => s.replace(/\x00(c?)(\d+)\x00/g, (_, c, i) => (c ? codes : literals)[+i]))
  if (codes.length) text = text.replace(/`\x00c(\d+)\x00`/g, (_, i) => codes[+i])
  if (!masked) text = rewrapStrippedBold(text)

  let spans: InlineSpan[]
  if (inlineDoc) {
    // 링크·각주 채널 (v4.5.0): [text](url)은 href span 그룹으로, [^id]는 note span으로.
    // 센티널 \x00lN\x00 로 떼어 두고 문단 전체의 강조를 읽은 뒤 되꽂는다(수식·그림과 같다). 링크마다 글을 갈라 강조를 따로 읽던 때는
    // "**[공고문](주소)**" 의 두 ** 가 짝을 못 찾아 글자로 찍혔다. 되꽂을 때 바깥 강조를 물려준다.
    // 코드 구간도 함께 떼어 둔다: 코드 속 별이 바깥 강조와 짝을 이루면 백틱 짝이 문단 끝까지 어긋났다("**가 `a**b` 나**")
    const links: InlineSpan[][] = []
    const masked = text.replace(CODE_OR_LINK_RE, (m: string, id: string | undefined, label: string, dest: string) => {
      if (m[0] === "`") {
        const code = m[1] === "`" ? unwrapCode(m) : m.slice(1, -1)
        return `\x00l${links.push([{ text: code, bold: false, italic: false, code: true }]) - 1}\x00`
      }
      if (id !== undefined) {
        const def = inlineDoc!.inNote ? undefined : inlineDoc!.footnotes.get(id)
        if (def === undefined) return m // 정의 없는 마커: 글자 그대로
        return `\x00l${links.push([{ text: "", bold: false, italic: false, code: false, note: def }]) - 1}\x00`
      }
      const anchor = label ? unescapeLinkLabel(label) : imageRefUrl(formatMarksToTags(dest)) // 파서가 낸 라벨의 &#91;·&#93; 는 [·] 로 (escapeLinkLabel)
      // 대상 안 이스케이프(\( \_ …)는 센티널로 가려져 있다: 글자로 되살린 뒤 주소로 (센티널째 살균하면 "A_0B1" 이 됐다)
      // 주소 뒤 제목(` "설명"`)과 꺾쇠(<주소>)는 주소가 아니다: 그림 참조와 같은 규칙으로 먼저 뗀다
      const url = decodeCharRefs(imageRefUrl(formatMarksToTags(dest))).replace(/\x00(\d+)\x00/g, (_, k: string) => literals[+k] ?? "").trim()
      if (label && isParenNote(url)) return m
      const href = sanitizeHref(url) ?? undefined
      const sub = emphasisSpans(anchor)
      if (href) for (const s of sub) s.href = href
      return `\x00l${links.push(sub) - 1}\x00`
    })
    spans = emphasisSpans(masked.replace(/`/g, literal)) // 짝 없는 백틱은 글자다
    if (links.length > 0) {
      spans = spans.flatMap(span => !LINK_SENTINEL.test(span.text) ? [span] : span.text.split(LINK_SENTINEL).flatMap((part, k): InlineSpan[] =>
        k % 2 ? links[+part].map(s => ({ ...s, bold: s.bold || (span.bold && !s.code), italic: s.italic || (span.italic && !s.code) })) : part ? [{ ...span, text: part }] : []))
    }
    if (spans.length === 0) spans.push({ text, bold: false, italic: false, code: false })
  } else {
    // 종전 경로 — 링크는 텍스트만 추출
    text = text.replace(PLAIN_LINK_RE, (m, t, u) => t === undefined ? (m[1] !== "`" || unwrapCode(m).includes("`") ? m : `\`${unwrapCode(m)}\``) : !t ? u : isParenNote(u) ? m : unescapeLinkLabel(t))
    spans = emphasisSpans(text)
    if (spans.length === 0) spans.push({ text, bold: false, italic: false, code: false })
  }
  if (maths.length > 0) {
    spans = spans.flatMap(span => !MATH_SENTINEL.test(span.text) ? [span] : span.text.split(MATH_SENTINEL).flatMap((part, k): InlineSpan[] =>
      k % 2 ? [{ ...span, text: maths[+part], math: true }] : part ? [{ ...span, text: part }] : []))
  }
  if (pics.length > 0) {
    spans = spans.flatMap(span => !PIC_SENTINEL.test(span.text) ? [span] : span.text.split(PIC_SENTINEL).flatMap((part, k): InlineSpan[] =>
      k % 2 ? [{ ...span, text: "", pic: pics[+part] }] : part ? [{ ...span, text: part }] : []))
  }
  // 센티널 → 리터럴 복원. 인라인 코드·수식 안은 CommonMark처럼 이스케이프 처리가
  // 없으므로 백슬래시까지 원문 그대로 되살린다. 문자 참조도 표지를 다 읽은 여기서 푼다: 푼 글자("&#42;" 의 *)는 표지가 아니다
  const mark = opts?.markLiterals ? LITERAL_MARK : ""
  for (const span of spans) {
    const raw = span.code || span.math
    if (!raw) span.text = decodeCharRefs(span.text, mark)
    span.text = span.text.replace(/\x00(\d+)\x00/g, (_, i) => {
      const c = literals[+i] ?? ""
      return raw ? "\\" + c : mark + c + mark
    })
  }
  return scripts ? splitMarkedSpans(spans) : spans
}

// 패턴: `code`, ***bolditalic***, **bold**, *italic*, __bold__, _italic_
// **/***/* 는 안쪽에 더 짧은 별 run 을 허용 — **굵게 *기울임*** 같은 중첩 강조가
// 매칭에서 통째로 탈락해 별 하나짜리 두 개로 오인되던 것을 방지 (#61). 중첩 내용은
// emphasisSpans 재귀로 분해해 겉 강조 플래그를 OR 한다.
// 언더스코어 강조는 GFM처럼 단어 내부 비활성 (post_id·__init__ 오염 방지, v4.0.5):
// 여는 _ 는 앞이 공백/구두점/문두 + 뒤가 비공백, 닫는 _ 는 앞이 비공백 + 뒤가
// 공백/구두점/문미일 때만. (?<!_)/(?!_)는 _ run을 원자로 취급(_init_ 부분매칭 방지),
// \x00 은 이스케이프 센티널(마스킹된 구두점)이라 경계로 인정.
// 별 강조도 CommonMark 처럼 여는 별 뒤·닫는 별 앞이 비공백일 때만 — 한 줄의 각주 표시 "4대* 도입, 단가** 적용"이
// 기울임 짝으로 묶여 별이 지워지고 사이 글이 기울었다.
// 짝 찾기(종전 정규식과 같은 규칙, 한 번 훑기)는 md-emphasis.ts

/**
 * 줄 전체 굵게의 바깥 ** 가 벗겨진 원고("전담기관**(비영리법인) **지정 등", "전문가****, 공동위원장 위촉")는 짝 없는 ** 가
 * 글자로 찍혔다. 짝을 못 찾은 ** 가 남고, 문단을 ** 로 감싸면 모든 ** 가 짝을 이룰 때만 감싼다(굵게 바깥·보통 안쪽).
 * 각주 표시 "단가** 적용" 처럼 감싸도 짝이 안 맞는 꼴과 링크·각주가 든 문단은 그대로
 */
function rewrapStrippedBold(text: string): string {
  if (!text.includes("**") || text.search(LINK_RE) >= 0 || /^[\s*]|[\s*]$/.test(text)) return text
  // 별은 ** 와 맞붙은 **** 만. 각주 표시 * 나 기울임이 섞이면 감싼 뒤 짝이 엉뚱하게 맺힌다
  if (!(text.match(/\*+/g) ?? []).every((r) => r.length === 2 || r.length === 4)) return text
  if (!stripInline(text).includes("**")) return text
  const wrapped = `**${text}**`
  return stripInline(wrapped).includes("**") ? text : wrapped
}

/**
 * 강조(`code` ** * __ _) 토크나이즈 — 마스킹된 세그먼트 텍스트 전용.
 * 강조 중첩은 한 단계씩 재귀로 벗긴다 — depth 는 병리적 입력 폭주 방지용 상한.
 */
function emphasisSpans(text: string, depth = 0): InlineSpan[] {
  const spans: InlineSpan[] = []
  let lastIdx = 0

  for (const [idx, end] of inlineMatches(text)) {
    if (idx > lastIdx) {
      spans.push({ text: text.slice(lastIdx, idx), bold: false, italic: false, code: false })
    }
    const raw = text.slice(idx, end)
    if (raw.startsWith("`")) {
      spans.push({ text: raw.slice(1, -1), bold: false, italic: false, code: true })
    } else {
      // 표지 길이는 여는 쪽과 닫는 쪽이 같은 만큼: "***가** 나*" 에서 잡힌 "***가**" 는 ** 짝이고 셋째 별은 안쪽 글이다
      // (종전엔 여는 쪽 별 셋만 보고 양끝을 세 글자씩 잘라 안쪽 글이 한 글자 빠졌다)
      let n = 1
      while (n < 3 && raw[n] === raw[0] && raw[raw.length - 1 - n] === raw[0]) n++
      const inner = raw.slice(n, -n), bold = n > 1, italic = n !== 2
      if (depth < 3 && /[`*_]/.test(inner)) {
        for (const child of emphasisSpans(inner, depth + 1)) {
          spans.push(child.code ? child : { ...child, bold: child.bold || bold, italic: child.italic || italic })
        }
      } else {
        spans.push({ text: inner, bold, italic, code: false })
      }
    }
    lastIdx = idx + raw.length
  }
  if (lastIdx < text.length) {
    spans.push({ text: text.slice(lastIdx), bold: false, italic: false, code: false })
  }
  return spans
}

function spanToCharPrId(span: InlineSpan): number {
  if (span.code) return CHAR_CODE
  if (span.bold && span.italic) return CHAR_BOLD_ITALIC
  if (span.bold) return CHAR_BOLD
  if (span.italic) return CHAR_ITALIC
  return CHAR_NORMAL
}


/** HYPERLINK fieldBegin ctrl — 실측 저장본(seoul2 36266445) 6-param 형상 미러 */
export function hyperlinkBeginXml(fid: number, href: string): string {
  // Command의 ':'는 '\:' 이스케이프 (실측: "http\://www.nrich.go.kr;1;0;0;")
  const cmd = escapeXml(href.replace(/:/g, "\\:"))
  const path = escapeXml(href)
  return `<hp:ctrl><hp:fieldBegin id="${fid}" type="HYPERLINK" name="" editable="0" dirty="0" zorder="-1" fieldid="${HYPERLINK_FIELDID}">` +
    `<hp:parameters cnt="6" name=""><hp:integerParam name="Prop">0</hp:integerParam>` +
    `<hp:stringParam name="Command">${cmd};1;0;0</hp:stringParam>` +
    `<hp:stringParam name="Path">${path}</hp:stringParam>` +
    `<hp:stringParam name="Category">HWPHYPERLINK_TYPE_URL</hp:stringParam>` +
    `<hp:stringParam name="TargetType">HWPHYPERLINK_TARGET_BOOKMARK</hp:stringParam>` +
    `<hp:stringParam name="DocOpenType">HWPHYPERLINK_JUMP_CURRENTTAB</hp:stringParam>` +
    `</hp:parameters></hp:fieldBegin></hp:ctrl>`
}

export const hyperlinkEndXml = (fid: number): string => `<hp:ctrl><hp:fieldEnd beginIDRef="${fid}" fieldid="${HYPERLINK_FIELDID}"/></hp:ctrl>`

/** footNote ctrl — rhwp render_note_sublist 형상 (suffixChar 41=')' 상시 방출 계약). subList 첫 문단 머리엔 한컴 실파일처럼
 *  autoNum(numType=FOOTNOTE) 제어 + 공백 — 이게 없으면 한컴이 쪽 아래 각주 본문 앞 번호("1)")를 그리지 않는다(제보). 번호 모양은
 *  secPr footNotePr(gen-section: DIGIT, ")")와 같게 */
function footnoteXml(note: string, mapCharId?: (id: number) => number): string {
  const d = inlineDoc!
  const n = ++d.noteSeq
  d.inNote = true
  let body: string
  try {
    body = generateRuns(note, CHAR_NORMAL, mapCharId)
  } finally {
    d.inNote = false
  }
  return `<hp:ctrl><hp:footNote number="${n}" suffixChar="41" instId="${FOOTNOTE_INST_BASE + n}">` +
    `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">` +
    `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="${mapCharId ? mapCharId(CHAR_NORMAL) : CHAR_NORMAL}"><hp:ctrl><hp:autoNum num="${n}" numType="FOOTNOTE">` +
    `<hp:autoNumFormat type="DIGIT" userChar="" prefixChar="" suffixChar=")" supscript="0"/></hp:autoNum></hp:ctrl><hp:t> </hp:t></hp:run>${body}</hp:p>` +
    `</hp:subList></hp:footNote></hp:ctrl>`
}

/** 글자만 담는 자리(제목 표·띠·목차)와 폭 계산에 쓰는 글: 강조·링크·이스케이프 표지를 걷고 그림은 대체 글로 */
export function inlinePlain(text: string): string {
  // 인라인 수식(opt-in) span 은 글자로 나가므로 $…$ 로 되감싼다. 꺼졌을 때와 같은 글
  return parseInlineMarkdown(text).map((s) => (s.math ? `$${s.text}$` : s.text)).join("")
}

/** 요약·참고 상자의 문단: 강조·링크·각주·첨자는 본문처럼 넣고 그림만 대체 글로 */
export function boxPara(text: string, paraPrId: number, charPrId: number, mapCharId: (id: number) => number): string {
  return `<hp:p paraPrIDRef="${paraPrId}" styleIDRef="0">${generateRuns(replaceImageRefs(text, alt => alt), charPrId, mapCharId)}</hp:p>`
}

export function generateRuns(text: string, defaultCharPr: number = CHAR_NORMAL, mapCharId?: (id: number) => number): string {
  const spans = parseInlineMarkdown(text, { scripts: inlineDoc?.scripts, pics: true, markLiterals: true })
  const mapped = (id: number) => (mapCharId ? mapCharId(id) : id)
  const out: string[] = []
  // 연속 동일 href span 묶음을 fieldBegin/fieldEnd ctrl-run으로 감싼다 (extent = anchor)
  let openHref: string | null = null
  let openFid = 0
  const closeField = () => {
    if (openHref === null) return
    out.push(`<hp:run charPrIDRef="${mapped(defaultCharPr)}">${hyperlinkEndXml(openFid)}</hp:run>`)
    openHref = null
  }
  for (const span of spans) {
    if (span.note !== undefined && inlineDoc) {
      closeField()
      out.push(`<hp:run charPrIDRef="${mapped(defaultCharPr)}">${footnoteXml(span.note, mapCharId)}</hp:run>`)
      continue
    }
    const href = inlineDoc ? (span.href ?? null) : null
    if (href !== openHref) {
      closeField()
      if (href !== null) {
        openFid = FIELD_ID_BASE + ++inlineDoc!.fieldSeq
        openHref = href
        out.push(`<hp:run charPrIDRef="${mapped(defaultCharPr)}">${hyperlinkBeginXml(openFid, href)}</hp:run>`)
      }
    }
    const charId = span.code || span.bold || span.italic ? spanToCharPrId(span) : defaultCharPr
    if (span.pic) {
      out.push(`<hp:run charPrIDRef="${mapped(charId)}">${span.pic}</hp:run>`)
      continue
    }
    if (span.math) {
      // 블록 수식과 같은 개체(treatAsChar) — 글 흐름 안 글자처럼 놓인다
      out.push(`<hp:run charPrIDRef="${mapped(charId)}">${generateEquationXml(latexLikeToEqEdit(span.text), 0, INLINE_EQ_ID_BASE + ++inlineDoc!.mathSeq)}</hp:run>`)
      continue
    }
    // 문단 안 <br> 은 한 문단 안 줄바꿈(hp:lineBreak)이다. 종전엔 "&lt;br&gt;" 글자로 들어갔다 (#250). 표 칸은 gen-table 이 먼저 문단으로 가른다
    const body = (span.code ? escapeTextXml(span.text) : escapeTextXml(span.text).replace(/&lt;br\s*\/?&gt;/gi, "<hp:lineBreak/>")).replaceAll(LITERAL_MARK, "")
    // 첨자·취소선·밑줄 run 은 표시만 단다. 글자 모양은 header 가 다 모인 뒤 resolveMarkedRuns 가 만든다
    const marks = (span.lines ?? 0) | (span.script === "sup" ? EMPH_SUP : span.script === "sub" ? EMPH_SUB : 0)
    out.push(`<hp:run charPrIDRef="${mapped(charId)}"><hp:t${marks ? ` ${RUN_MARKS_ATTR}="${marks}"` : ""}>${body}</hp:t></hp:run>`)
  }
  closeField()
  return out.join("")
}

export function generateParagraph(text: string, paraPrId: number = PARA_NORMAL, charPrId: number = CHAR_NORMAL, mapCharId?: (id: number) => number, styleId: number = 0): string {
  if (paraPrId === PARA_CODE) {
    // 코드블록은 인라인 파싱 안 함
    return `<hp:p paraPrIDRef="${paraPrId}" styleIDRef="0"><hp:run charPrIDRef="${CHAR_CODE}"><hp:t>${escapeXml(text)}</hp:t></hp:run></hp:p>`
  }
  const runs = generateRuns(text, charPrId, mapCharId)
  return `<hp:p paraPrIDRef="${paraPrId}" styleIDRef="${styleId}">${runs}</hp:p>`
}
