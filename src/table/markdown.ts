/** IRBlock[] → Markdown 변환과 표 → GFM·HTML 표. builder.ts 에서 나눔 */

import type { IRBlock, IRCell, IRSpan, IRTable } from "../types.js"
import { sanitizeHref, escapeHtml, escapeLinkLabel } from "../utils.js"
import { softWrappedText } from "./soft-wraps.js"
import { escapeItemHead, gfmCellMarkdown, escapeGfm, escapeBlockStart, sanitizePua, sanitizeText, sanitizeBlockText } from "./md-escape.js"

/**
 * 강조 조각의 글 정리: PUA 치환(강조 없는 문단과 같은 계약), 문단 앞뒤 빈칸 지우기. 종전엔 앞 빈칸을 그대로 내서 빈칸 네 칸 이상 들여 쓴 문단이
 * 마크다운에서 코드 블록이 되고 강조 표지가 글자로 보였다(결재문서 "      **2. 서명부 1부.**"). 미기입 누름틀 안내문은 인쇄되지 않는 글이라
 * 뺀다(IR 글에는 남는다). 링크에 맞닿은 기호의 밑줄("(주소)" 를 통째로 그은 링크의 괄호)은 링크 모양의 일부라 뺀다
 */
function tidySpans(spans: IRSpan[]): IRSpan[] {
  const out = spans.filter(s => !s.placeholder).map(s => ({ ...s, text: sanitizePua(s.text ?? "") }))
  out.forEach((s, i) => {
    if (s.underline && !/[\p{L}\p{N}]/u.test(s.text) && (LINK_END.test(out[i - 1]?.text ?? "") || LINK_START.test(out[i + 1]?.text ?? ""))) s.underline = false
  })
  const edge = (list: IRSpan[], trim: (t: string) => string): void => {
    for (const s of list) {
      if (!s.code) s.text = trim(s.text)
      if (s.text) return
    }
  }
  edge(out, t => t.trimStart())
  edge([...out].reverse(), t => t.trimEnd())
  return out
}

/** 문단 안 빈 줄 뒤에서 탭이나 네 칸으로 시작하는 줄은 마크다운에서 코드 블록이 된다. 그 들여쓰기를 지운다 */
const dropCodeIndent = (md: string): string =>
  md.replace(/(\n[ \t]*\n)([ \t]+)(?=\S)/g, (m, blank: string, indent: string) => indent.includes("\t") || indent.length > 3 ? blank : m)

/** 강제 줄바꿈이 든 강조 조각을 줄마다 나눈다. 표지가 줄(칸에서는 <br>)을 넘으면 줄 단위로 읽는 쪽(칸 문단 나누기·patch)에서 짝이 갈라진다 */
function splitSpanLines(s: IRSpan): IRSpan[] {
  if (!/[\r\n]/.test(s.text ?? "") || !(s.bold || s.italic || s.strike || s.underline || s.code)) return [s]
  return s.text.split(/(\r\n|[\r\n])/).map((text, i) => i % 2 ? { text } : { ...s, text })
}

/** 조각이 링크 "[글](주소)" 로 시작하는지·끝나는지 */
const LINK_START = /^\[[^[\]\n]*\]\((?:https?:|mailto:|tel:|#)/i, LINK_END = /\]\((?:https?:|mailto:|tel:|#)[^()\s]*\)$/i

/** 글 전체가 링크 하나인 조각 "[글](주소)": 글 앞 · 글 · 글 뒤 */
const LINK_ONLY = /^(\s*\[)([^[\]\n]*)(\]\((?:https?:|mailto:|tel:|#)[^()\s]*\)\s*)$/i

/**
 * 왕복 채널 run-span → 강조 마커 재방출. 마커는 텍스트에 밀착해야 유효하므로
 * span 가장자리 공백은 마커 밖으로 옮긴다. 코드 span 내부는 이스케이프 없이 원문 — IR 의 \$ 도 $ 로 푼다(escapeLiteralDollar 역).
 * 코드 안에서는 역슬래시가 글자라, 그대로 내면 `echo $HOME` 이 `echo \$HOME` 이 되고 왕복할 때마다 역슬래시가 늘었다.
 * 링크 하나뿐인 조각은 마커를 링크 글 안에 둔다: "**[글](주소)**에서" 는 닫는 ** 가 ")" 와 글자 사이라 CommonMark 가 강조로 읽지 않는다
 */
function spansToMarkdown(spans: IRSpan[], inCell = false, label = false): string {
  let out = ""
  for (const s of tidySpans(spans).flatMap(splitSpanLines)) {
    const text = s.text
    if (!text) continue
    let marker = s.code ? "`" : s.bold && s.italic ? "***" : s.bold ? "**" : s.italic ? "*" : ""
    if (s.strike && !s.code) marker = `~~${marker}` // 닫힘은 아래 close 에서 역순 조합 (~~**…**~~)
    const uWrap = !!s.underline && !s.code // 밑줄은 태그 쌍이라 역순 조합 불가 — 별도 최외곽 래핑
    if (!marker && !uWrap) {
      out += escapeGfm(text, inCell, label)
      continue
    }
    // 앞뒤 빈칸은 trim 이 걷는 글자(정규식 \s 와 같다). 종전 /^(\s*)([\s\S]*?)(\s*)$/ 는 가운데 긴 빈칸에서 제곱으로 되짚었다
    const link = s.code ? null : LINK_ONLY.exec(text), [before, body, after] = link ? link.slice(1) : ["", text, ""]
    const core = body.trim()
    if (!core) {
      out += text
      continue
    }
    const lead = before + body.slice(0, body.length - body.trimStart().length), tail = body.slice(body.trimEnd().length) + after
    let open = marker
    let close = [...marker].reverse().join("")
    if (s.code) {
      // 코드 스팬 펜스는 내용 안 가장 긴 백틱 연속보다 길게(CommonMark) — 내용의 백틱이 스팬을 닫고 뒤 글이 원시 Markdown·HTML 이 되지 않게
      const run = Math.max(0, ...(core.match(/`+/g) ?? []).map(r => r.length))
      const pad = /^`|`$/.test(core) ? " " : ""
      open = "`".repeat(run + 1) + pad
      close = pad + "`".repeat(run + 1)
    }
    if (uWrap) { open = "<u>" + open; close = close + "</u>" } // <u>~~**…**~~</u>
    out += lead + open + (s.code ? core.replace(/\\\$/g, "$") : escapeGfm(core, inCell, label || !!link)) + close + tail
  }
  return out
}

function listToMarkdown(block: IRBlock, options: MarkdownOptions | undefined, indent = ""): string[] {
  // 문단·1단 목록과 같은 PUA 정리. 항목 안 줄 나눔·들여쓰기를 지켜야 해서 sanitizeText 의 trim·공백 접합은 쓰지 않는다
  const text = sanitizePua(block.text ?? "")
  const marker = block.listMarker ?? (block.listType === "ordered" ? "1." : "-")
  const noteTable = noteTableMarkdown(block, options?.tableFormat === "gfm")
  const note = block.footnoteText && !noteTable ? ` (주: ${block.footnoteText})` : ""
  const rendered = escapeBlockStart(escapeItemHead(escapeGfm(text + note))) + noteTable
  const childIndent = indent + " ".repeat(marker.length + 1)
  const [head, ...rest] = rendered.split("\n")
  const indentLine = (line: string) => line ? childIndent + line : ""
  const lines = [`${indent}${marker}${head ? " " + head : ""}`, ...rest.map(indentLine)]
  const appendChild = (childLines: string[], startAfterBlank: boolean) => {
    if (!head && lines.length === 1) {
      lines[0] += " " + childLines[0].slice(childIndent.length)
      for (let i = 1; i < childLines.length; i++) lines.push(childLines[i]) // 줄 수십만 개 항목도 스택을 넘지 않게
      return
    }
    if (startAfterBlank) lines.push("")
    for (const l of childLines) lines.push(l)
  }
  let previousListType: IRBlock["listType"]
  for (const child of block.children ?? []) {
    if (child.type === "list") {
      // CommonMark §5.2: 1 이 아닌 번호로 시작하는 목록은 문단과 빈 줄로 구분한다.
      const startAfterBlank = child.listType === "ordered" && previousListType !== "ordered"
        && child.listMarker !== undefined && child.listMarker !== "1."
      appendChild(listToMarkdown(child, options, childIndent), startAfterBlank)
      previousListType = child.listType
    } else {
      const childText = blocksToMarkdown([child], options)
      if (childText) {
        appendChild(childText.split("\n").map(indentLine), true)
        previousListType = undefined
      }
    }
  }
  return lines
}

/** 앞 쪽에서 이어진 목록 (PDF 쪽별 사영이 표시): 제 글은 앞 쪽에 실렸으므로 하위 항목만 들여쓰기 없이 낸다 */
const CONTINUED_LISTS = new WeakSet<IRBlock>()
export function markContinuedList(block: IRBlock): void {
  CONTINUED_LISTS.add(block)
}

/** blocksToMarkdown 렌더 옵션 */
export interface MarkdownOptions {
  /** 표 출력 형식 (`ParseOptions.tableFormat`). "gfm": 모든 표를 HTML 없이 GFM 파이프 표로 — 셀 안 표는 부모 뒤 독립 표로 꺼내고
   *  부모·자식 관계를 HTML 주석 표지로 남긴다. 기본(미지정)은 병합·중첩 표를 HTML 로 */
  tableFormat?: "gfm"
}

interface ListBlock<T> {
  type: string
  listMarker?: string
  children?: T[]
}

function hasStructuredListChildren<T extends ListBlock<T>>(block: T): block is T & { children: T[] } {
  return block.type === "list" && block.listMarker !== undefined && !!block.children?.length
}

export function flattenStructuredListItems<T extends ListBlock<T>>(blocks: T[]): T[] {
  if (!blocks.some(hasStructuredListChildren)) return blocks
  return blocks.flatMap(block => hasStructuredListChildren(block)
    ? [block, ...flattenStructuredListItems(block.children)]
    : [block])
}

function cellFlow(cell: IRCell): IRBlock[] | undefined {
  return cell.blocks && flattenStructuredListItems(cell.blocks)
}

function listMarkerPrefix(block: IRBlock): string {
  return block.type === "list" && block.listMarker ? block.listMarker + " " : ""
}

/**
 * tableFormat "gfm" 관계 표지용 표 id(`t1`…, `IRTable.markdownId`) — 블록 트리 전위 순회 순번(캡션 안 표 → 표 → 셀 안 표).
 * id 가 없는 표에만 이미 붙은 최댓값 다음 번호를 붙인다 — 쪽·청크 재렌더가 문서 전체 렌더에서 붙인 번호를 그대로 쓴다
 */
export function assignTableIds(blocks: IRBlock[]): void {
  const tables: IRTable[] = []
  const walk = (bs: IRBlock[] | undefined): void => {
    for (const b of bs ? flattenStructuredListItems(bs) : []) {
      if (b.type !== "table" || !b.table) continue
      walk(b.table.captionBlocks)
      tables.push(b.table)
      for (const row of b.table.cells) for (const cell of row) walk(cell.blocks)
    }
  }
  walk(blocks)
  let next = 1
  for (const t of tables) {
    const n = t.markdownId ? Number(t.markdownId.slice(1)) : 0
    if (n >= next) next = n + 1
  }
  for (const t of tables) if (!t.markdownId) t.markdownId = `t${next++}`
}

export function blocksToMarkdown(blocks: IRBlock[], options?: MarkdownOptions): string {
  const gfm = options?.tableFormat === "gfm"
  if (gfm) assignTableIds(blocks)
  const lines: string[] = []

  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]

    // 헤딩 블록 — escapeGfm 필수: 마스킹 별표("홍**")가 볼드로 소비·삭제되는 것 방지
    if (block.type === "heading" && block.text) {
      const prefix = "#".repeat(Math.min(block.level || 2, 6))
      const headingText = block.preserveWhitespace ? block.text : sanitizeText(block.text)
      // 헤딩 문단의 각주도 문단과 같은 " (주: …)" — 종전엔 헤딩 경로가 footnoteText 를 버려 개요 문단·
      // 헤딩 감지 문단의 주석이 마크다운에서 사라졌다 (정책연구 "2. 미국76)" 주석 76)
      const noteTable = noteTableMarkdown(block, gfm)
      const note = block.footnoteText && !noteTable ? ` (주: ${block.footnoteText})` : ""
      // 글이 " #" 로 끝나면 제목을 닫는 표지로 읽혀 사라진다 → \#
      if (headingText) lines.push("", escapeBlockStart(`${prefix} ${escapeGfm(headingText + note).replace(/(?<=[ \t])#+$/, "\\$&")}`) + noteTable, "")
      continue
    }

    // 이미지 블록 — ![image](filename) 참조, 그림 설명(imageAlt)은 다음 줄 "*그림: 설명*", 읽은 QR 값은 그 뒤 줄마다(#187).
    // 대괄호 글 "image" 는 그대로 둔다 — 그림 링크 접두사·빈 그림 빼기·형식 변환·roundtrip 이 이 꼴을 정규식으로 찾는다
    if (block.type === "image" && block.text) {
      lines.push("", `![image](${block.text})`, ...(block.alt ? [altLine(block.alt)] : []), ...(block.qr ?? []).flatMap(qrLines), "")
      continue
    }

    // 구분선 블록
    if (block.type === "separator") {
      lines.push("", "---", "")
      continue
    }

    if (block.type === "list" && block.listMarker !== undefined) {
      for (const line of listToMarkdown(block, options)) lines.push(line)
      continue
    }

    // 리스트 블록
    if (block.type === "list" && block.text) {
      let listText = sanitizeText(block.text)
      if (!listText) continue
      // 균등배분 접기가 번호 뒤 공백까지 지웠으면 되살린다 — "13. 농 업 기 술 센 터" 가 "13.농업기술센터" 가 돼 번호 목록이 아닌 줄로 보고
      // "1. " 를 또 붙였다(여수 업무계획 목차). 표 칸·문단 글은 접기 그대로 둔다
      const num = /^(\d{1,3}[.)])\s/.exec(block.text.trim())?.[1]
      if (num && listText.startsWith(num) && !/^\s/.test(listText.slice(num.length))) listText = `${num} ${listText.slice(num.length)}`
      // 텍스트가 이미 번호로 시작하면 그대로 출력 (원래 번호 보존)
      const alreadyNumbered = block.listType === "ordered" && /^\d+\.\s/.test(listText)
      // 글이 이미 "- " 부호로 시작하는 비번호 항목(PDF 목록 감지는 부호째 둔다)에 "- " 를 또 붙이지 않는다
      const alreadyBulleted = block.listType !== "ordered" && /^-\s/.test(listText)
      const prefix = alreadyNumbered || alreadyBulleted ? "" : block.listType === "ordered" ? "1. " : "- "
      // 각주는 문단과 같은 " (주: …)" — 목록 경로가 footnoteText 를 버려 각주 글이 사라졌다
      const noteTable = noteTableMarkdown(block, gfm)
      const own = prefix ? "" : /^(?:\d+\.|-)\s+/.exec(listText)?.[0] ?? ""
      const continued = CONTINUED_LISTS.has(block)
      if (!continued) lines.push(`${prefix}${own}${escapeBlockStart(escapeItemHead(escapeGfm(listText.slice(own.length) + (block.footnoteText && !noteTable ? ` (주: ${block.footnoteText})` : ""))))}${noteTable}`)
      if (block.children) {
        // 하위 항목은 이 항목의 글이 시작하는 칸에 맞춘다(CommonMark §5.2). "1. " 아래 두 칸이면 하위 항목이 아니라 새 목록이 된다
        const childIndent = continued ? "" : " ".repeat((prefix || own).length)
        for (const child of block.children) {
          // 제 번호 표지가 있으면(PPTX 자동 번호 "(1)"·"a)") 표지 목록과 같은 경로로. listType 만 보면 모두 "1." 이 됐다.
          // 제 하위 목록이 있는 항목(PPTX·PPT 3단 이상 글머리)도 그 경로로: 아래 한 줄 경로는 하위 목록을 내지 않는다
          if (child.type === "list" && (child.listMarker !== undefined || child.children?.length)) {
            for (const line of listToMarkdown(child, options, childIndent)) lines.push(line)
            continue
          }
          const childPrefix = child.listType === "ordered" ? "1." : "-"
          // 글이 이미 제 번호·부호로 시작하면 그것을 표지로 쓴다(부모 항목과 같은 규칙) — "1. 1\\. 出版社无法…" 처럼 번호가 두 번 찍혔다(중문 계약서)
          // 2단 항목도 1단 항목과 같은 PUA 정리. 종전엔 이 경로만 건너뛰어 글꼴 기호 코드가 그대로 실렸다
          const ct = sanitizePua(child.text || ""), own = /^(\d{1,3}\.|-)\s+/.exec(ct)
          const mine = own && (child.listType === "ordered") === (own[1] !== "-")
          lines.push(mine ? `${childIndent}${own![0]}${escapeBlockStart(escapeItemHead(escapeGfm(ct.slice(own![0].length))))}` : `${childIndent}${childPrefix} ${escapeBlockStart(escapeItemHead(escapeGfm(ct)))}`)
        }
      }
      continue
    }

    if (block.type === "paragraph" && (block.text || block.footnoteText)) {
      let text = block.preserveWhitespace ? block.text ?? "" : sanitizeBlockText(block, block.text ?? "")
      if (!text && !block.footnoteText) continue
      // 목록 바로 뒤 문단은 빈 줄로 띄운다 — 붙어 있으면 CommonMark 가 마지막 항목의 이어진 글(lazy continuation)로 읽는다
      if (lines.length && lines[lines.length - 1] !== "") lines.push("")

      // 별표 패턴 (기존 호환)
      if (/^\[별표\s*\d+/.test(text)) {
        const nextBlock = blocks[i + 1]
        if (nextBlock?.type === "paragraph" && nextBlock.text && /관련\)?$/.test(nextBlock.text)) {
          lines.push("", `## ${escapeGfm(text)} ${escapeGfm(nextBlock.text)}`, "")
          i++
        } else {
          lines.push("", `## ${escapeGfm(text)}`, "")
        }
        continue
      }

      if (/^\([^)]*조[^)]*관련\)$/.test(text)) {
        lines.push(`*${escapeGfm(text)}*`, "")
        continue
      }

      // gongmun 리스트 부호 문단('- '·'1) ', listDepth) — 들여쓰기 대신 부호를 이스케이프해 글자 부호로 낸다. 2칸/단계 들여쓰기는
      // 위 "○" 가 마크다운 목록이 아니라 4칸부터 코드 블록이 됐다(뷰어에서 항목이 목록으로 안 보임). □·○ 처럼 글자 부호로 두면
      // 재생성 때 리터럴 부호 재분류(gen-gongmun-fit literalMarkerDepth)가 단계를 다시 매긴다
      const listHead = (md: string) => block.listDepth ? escapeItemHead(md) : md
      const noteTable = noteTableMarkdown(block, gfm)

      // 인라인 강조 run-span (왕복 채널 — 자사 생성 파일 + 외래 실속성 복원) → 마커 재방출.
      // 마커 자체는 이스케이프 대상이 아니므로 span 내부 텍스트만 escapeGfm 후 감싼다
      if (block.spans?.length) {
        // 링크 라벨이 될 글의 [·] 는 문자 참조로 (escapeLinkLabel): 코드 span 안 괄호는 링크를 닫지 못해 그대로
        const href = block.href ? sanitizeHref(block.href) : null
        let rendered = href ? spansToMarkdown(block.spans.map(s => s.code ? s : { ...s, text: escapeLinkLabel(s.text ?? "") }), false, true) : spansToMarkdown(block.spans)
        if (href) rendered = `[${rendered}](${href})`
        if (block.footnoteText) rendered += noteTable || escapeGfm(` (주: ${block.footnoteText})`)
        rendered = dropCodeIndent(rendered)
        lines.push(block.quote ? escapeBlockStart(rendered).split("\n").map(l => "> " + l).join("\n") : listHead(escapeBlockStart(rendered)), "")
        continue
      }

      // 하이퍼링크가 있으면 텍스트에 링크 삽입 (javascript: 등 위험 스킴 제거)
      if (block.href) {
        const href = sanitizeHref(block.href)
        if (href) text = `[${escapeLinkLabel(text)}](${href})` // 라벨 [·] 는 문자 참조로 ("[a]b](주소)" 방지)
      }

      // 각주가 있으면 괄호로 인라인 삽입
      if (block.footnoteText && !noteTable) {
        text += ` (주: ${block.footnoteText})`
      }

      if (!block.preserveWhitespace) text = dropCodeIndent(text)
      // 여러 줄 인용문(요약 상자 문단 여럿)은 줄마다 "> " — 접두 없는 줄은 md 파서가 인용문에서 떼어 낸다
      lines.push((block.quote ? escapeBlockStart(escapeGfm(text)).split("\n").map(l => "> " + l).join("\n") : listHead(escapeBlockStart(escapeGfm(text)))) + noteTable, "")
    } else if (block.type === "table" && block.table) {
      // 테이블 앞에 빈 줄 보장 (마크다운 렌더링 필수)
      if (lines.length > 0 && lines[lines.length - 1] !== "") {
        lines.push("")
      }
      // 표 캡션 — 표 위에 강조 문단으로 출력 (v3.0). 원문에서 표 아래에 있던 캡션(captionBelow)은 표 뒤에
      const caption = captionToMarkdown(block.table, gfm)
      if (!block.table.captionBelow) for (const l of caption) lines.push(l)
      const tableMd = tableToMarkdown(block.table, gfm)
      if (tableMd) {
        lines.push(tableMd)
        lines.push("")
      }
      if (block.table.captionBelow) for (const l of caption) lines.push(l)
    }
  }

  return lines.join("\n").trim()
}

/** 표 캡션 → 마크다운 줄. 캡션 안 표(#55 captionBlocks)는 " / " 평탄화 글 대신 표로 낸다 — 종전엔 IR 에만 있고
 *  마크다운에서 표 구조가 사라졌다(issue1891 공사비 6×5). 글 문단은 종전처럼 강조 문단 */
function captionToMarkdown(table: IRTable, gfm = false): string[] {
  if (table.captionBlocks?.length) {
    return table.captionBlocks.flatMap(b => {
      if (b.type === "table" && b.table) {
        const md = tableToMarkdown(b.table, gfm)
        return [...captionToMarkdown(b.table, gfm), ...(md ? [md, ""] : [])]
      }
      if (b.type === "image" && b.text) return [blocksToMarkdown([b]), ""]
      const t = (sanitizeBlockText(b, visibleText(b)) + noteSuffix(b)).trim()
      return t ? [`**${escapeGfm(t)}**`, ""] : []
    })
  }
  const caption = table.caption ? sanitizeText(table.caption) : ""
  return caption ? [`**${escapeGfm(caption)}**`, ""] : []
}

/** 표 캡션 → HTML 칸 글 (중첩표 캡션). 캡션 안 표는 표로 */
function captionToHtml(table: IRTable): string {
  if (table.captionBlocks?.length) return cellInnerHtml({ text: "", colSpan: 1, rowSpan: 1, blocks: table.captionBlocks })
  const cap = table.caption ? sanitizeText(table.caption) : ""
  return cap ? escapeHtmlCellText(cap).replace(/\n/g, "<br>") : ""
}

/** 병합 셀 존재 여부 확인 */
function hasMergedCells(table: IRTable): boolean {
  for (const row of table.cells) {
    for (const cell of row) {
      if (cell.colSpan > 1 || cell.rowSpan > 1) return true
    }
  }
  return false
}

/** 셀 내부에 중첩 표 블록 존재 여부 — v3.0 */
function hasNestedTables(table: IRTable): boolean {
  for (const row of table.cells) {
    for (const cell of row) {
      if (cellFlow(cell)?.some(b => b.type === "table" && b.table)) return true
    }
  }
  return false
}

/**
 * 셀에 GFM 표 문법으로 담을 수 없는 구조 콘텐츠(중첩표·구분선)가 있는가 (#76 Task 4) — hasNestedTables 의 일반화.
 * 이미지는 GFM 셀에 `![image](src)` 로 인라인할 수 있어 여기 세지 않는다 — 대신 GFM 경로가 blocks 를 직접 직렬화해
 * (아래 tableToMarkdown) 병합 없는 단순 표의 셀 이미지가 사라지지 않게 한다. span 문단(왕복 채널)도 GFM 그대로.
 */
export function hasStructuredCellContent(table: IRTable): boolean {
  for (const row of table.cells) {
    for (const cell of row) {
      if (cellFlow(cell)?.some(b => (b.type === "table" && b.table) || b.type === "separator" || hasNoteTable(b))) return true
    }
  }
  return false
}

/** 셀 문단 블록의 각주 표기 — 본문 문단과 같은 " (주: …)" (셀 평탄화 text 와 같은 모양).
 *  라운드트립 HTML 표 재현(markdown-units replicateCellInnerHtml)과 공용 */
export function noteSuffix(b: IRBlock): string {
  return b.footnoteText ? ` (주: ${b.footnoteText})` : ""
}

const hasNoteTable = (b: IRBlock): boolean =>
  !!b.footnoteText && !!b.footnoteBlocks && flattenStructuredListItems(b.footnoteBlocks).some(x => x.type === "table" && x.table)

/** HTML 칸의 주석 표 — 글과 표를 따로 이스케이프해 원래 격자와 순서를 남긴다. 왕복 표 재현과 공용. */
export function noteTableHtml(b: IRBlock): string {
  if (!hasNoteTable(b)) return ""
  const inner = cellInnerHtml({ text: "", colSpan: 1, rowSpan: 1, blocks: b.footnoteBlocks })
  return ` (주: ${inner.replace(/\n/g, "")})`
}

/**
 * 주석 안 표(footnoteBlocks, #149)가 있는 문단·제목·목록의 각주 표기 " (주: …)" — 표 자리는 footnoteText 의 " / " 평탄화 글
 * 대신 한 줄 HTML 표(되돌릴 수 있는 격자), 글은 escapeGfm. 같은 줄이라 문단·라운드트립 유닛 경계가 그대로다.
 * 표가 없거나 tableFormat "gfm"(HTML 없이)이면 "" — 호출자가 종전 footnoteText 표기를 낸다
 */
function noteTableMarkdown(b: IRBlock, gfm: boolean): string {
  if (gfm || !hasNoteTable(b)) return ""
  const parts = flattenStructuredListItems(b.footnoteBlocks!).map(x => {
    if (x.type !== "table" || !x.table) return escapeGfm(listMarkerPrefix(x) + visibleBlockText(x))
    const cap = captionToHtml(x.table)
    return (cap ? cap + "<br>" : "") + tableToHtml(x.table).replace(/\n/g, "")
  })
  return ` (주: ${parts.filter(Boolean).join(" ")})`
}

/** 블록의 보이는 글 — 미기입 누름틀 안내문(placeholder span)은 뺀다 (렌더·보이는 표 판정용, IR text 는 그대로) */
export function visibleText(b: IRBlock): string {
  return b.spans?.some(s => s.placeholder) ? b.spans.filter(s => !s.placeholder).map(s => s.text).join("") : (b.text ?? "")
}

function visibleBlockText(block: IRBlock): string {
  const text = visibleText(block)
  return block.preserveWhitespace ? text : sanitizeBlockText(block, text)
}

function visibleCellText(cell: IRCell, softWrap = false): string {
  if (cell.preserveWhitespace) return cell.text
  return sanitizeText(softWrap ? softWrappedText(cell) : cell.text)
}

/**
 * HTML 표 셀 글 → HTML 글. 병합·중첩 표는 HTML 로 나가는데 v4.14.4 까지 셀 글을 그대로 실어, 원문
 * `<script>`·`<img onerror>` 가 살아있는 태그가 되고 "x<y"·"A & B" 가 태그·엔티티로 먹혔다 (GFM 경로는
 * escapeGfm 이 막는다). kordoc 자신의 밑줄 마커 <u>·</u>(HWP5·PDF 가 글에 넣음)와 첨자 <sup>·<sub> 는 escapeGfm 처럼 태그로 둔다.
 * 셀 줄바꿈 <br> 은 이 뒤에 넣으므로 원문 글자 "<br>"(&lt;br&gt;)와 갈린다. 읽는 쪽은 utils unescapeHtml
 */
export function escapeHtmlCellText(text: string): string {
  // 태그 모양 원문 글자(IR \<sub>, escapeLiteralTags)는 HTML 에 역슬래시 이스케이프가 없어 &lt;sub&gt; 로 (#122)
  return escapeHtml(text).replace(/(\\)?&lt;(\/?)(u|sup|sub)&gt;/g, (_, esc, sl, tag) => esc ? `&lt;${sl}${tag}&gt;` : `<${sl}${tag}>`)
}

/** 칸 글 → HTML. DOCX·PDF 파서가 칸 글에 적는 ![image](이름) 은 HTML 안에서 그림이 되지 않아 그림 블록과 같은 <img> 로 낸다 */
export function cellTextHtml(text: string): string {
  return escapeHtmlCellText(text).replace(/!\[image\]\((image_\d+\.\w+)\)/g, '<img src="$1" alt="image">').replace(/\n/g, "<br>")
}

/** 셀 내부 콘텐츠 → HTML — blocks(중첩표/다중문단) 있으면 구조 보존 재귀 렌더링 */
function cellInnerHtml(cell: IRCell): string {
  const blocks = cellFlow(cell)
  if (blocks?.length) {
    return blocks
      .map(b => {
        if (b.type === "table" && b.table) {
          // 중첩표 캡션도 보존 — 표 위에 텍스트로
          const cap = captionToHtml(b.table)
          return (cap ? cap + "<br>" : "") + tableToHtml(b.table)
        }
        if (b.type === "image" && b.text) return `<img src="${escapeHtml(b.text, true)}" alt="image">`
          + (b.alt ? `<br><em>그림: ${escapeHtmlCellText(b.alt)}</em>` : "") + (b.qr ?? []).map(v => "<br>" + escapeHtmlCellText(v).replace(/\r?\n/g, "<br>")).join("")
        const note = noteTableHtml(b)
        const t = (listMarkerPrefix(b) + visibleBlockText(b) + (note ? "" : noteSuffix(b))).trim()
        return ((t ? cellTextHtml(t) : "") + note).trim()
      })
      .filter(Boolean)
      .join("<br>")
  }
  return cellTextHtml(visibleCellText(cell, true))
}

/** 병합 테이블 → HTML <table> 출력 (rowspan/colspan 보존) */
function tableToHtml(table: IRTable): string {
  const { cells, rows: numRows, cols: numCols } = table
  const skip = new Set<string>()
  const lines: string[] = ["<table>"]

  for (let r = 0; r < numRows; r++) {
    const tag = r === 0 ? "th" : "td"
    const rowHtml: string[] = []
    for (let c = 0; c < numCols; c++) {
      if (skip.has(`${r},${c}`)) continue
      const cell = cells[r]?.[c]
      if (!cell) continue

      // 병합 영역 skip 마킹
      for (let dr = 0; dr < cell.rowSpan; dr++) {
        for (let dc = 0; dc < cell.colSpan; dc++) {
          if (dr === 0 && dc === 0) continue
          if (r + dr < numRows && c + dc < numCols) skip.add(`${r + dr},${c + dc}`)
        }
      }

      const text = cellInnerHtml(cell)
      const attrs: string[] = []
      if (cell.colSpan > 1) attrs.push(`colspan="${cell.colSpan}"`)
      if (cell.rowSpan > 1) attrs.push(`rowspan="${cell.rowSpan}"`)
      const attrStr = attrs.length ? " " + attrs.join(" ") : ""
      rowHtml.push(`<${tag}${attrStr}>${text}</${tag}>`)
    }
    // 위 행 rowspan 에 통째로 덮인 행도 빈 <tr></tr> 로 남긴다 — 빼면 브라우저가 rowspan 을 다음
    // 행에 먹여 아래 셀이 오른쪽으로 밀리고, md→hwpx 재생성도 행 수가 줄어 병합이 표 밖으로 나간다
    lines.push(`<tr>${rowHtml.join("")}</tr>`)
  }

  lines.push("</table>")
  return lines.join("\n")
}

/** 셀 문단·이미지의 공통 직렬화 — 1칸·1열로 접혀도 GFM과 같은 내용을 남긴다. */
function hasInlineContent(b: IRBlock): boolean {
  return !!(b.spans?.length || b.footnoteText || (b.type === "image" && b.text))
}

export function hasInlineCellBlocks(cell: IRCell): boolean {
  return !!cellFlow(cell)?.some(hasInlineContent)
}

/**
 * 값 전체가 http(s) 주소 하나인 QR 값의 주소 — 마크다운 자동 링크 `<주소>` 로 낸다. 맨 주소면 GFM 이 링크 밖으로
 * 떼는 끝 글자(. * _ ~ 등)까지 링크에 넣는다. 다른 스킴(javascript: 등)은 null — 글로 둔다
 */
function qrUrl(value: string): string | null {
  const v = value.trim()
  return /^https?:\/\/[^\s<>\x00-\x1f\x7f]+$/i.test(v) ? v : null
}

/**
 * 표 밖 QR 값의 줄들(#187) — 그림 자리 문단의 이어지는 줄로 남긴다. 값의 줄 경계(Python splitlines 와 같은 문자)마다
 * 한 줄, 앞뒤 공백을 걷고 빈 줄은 뺀다(빈 줄은 문단을 끝낸다). 문단을 끊는 줄머리 표지는 \ 로 지운다:
 * 목록 "- "·"+ "·"1. "·"1) ", 인용 ">", setext 밑줄 "==="·"---" (#·*·_·`·~·<·| 는 escapeGfm 이 맡는다)
 */
function qrLines(value: string): string[] {
  const url = qrUrl(value)
  if (url) return [`<${url}>`]
  return value.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/).map(l => l.trim()).filter(Boolean).map(l => escapeGfm(l)
    .replace(/^(?:[-+](?=[ \t]|$)|>|(?=(?:=+|-+)[ \t]*$))/, m => "\\" + m)
    .replace(/^(0{0,8}1)([.)])(?=[ \t]|$)/, "$1\\$2"))
}

/** 그림 설명 한 줄 — 기울임 "*그림: 설명*". 설명 안 * _ 등은 escapeGfm 이 글자로 둔다 */
function altLine(alt: string, inCell = false): string {
  return `*그림: ${escapeGfm(alt, inCell)}*`
}

function cellBlockToMarkdown(b: IRBlock, inCell: boolean): string {
  if (b.type === "image" && b.text) return `![image](${b.text})` + (b.alt ? "<br>" + altLine(b.alt, inCell) : "") + (b.qr ?? []).map(v => {
    const url = qrUrl(v)
    return "<br>" + (url ? `<${url}>` : escapeGfm(v, inCell).replace(/\r?\n/g, "<br>"))
  }).join("")
  const marker = escapeGfm(listMarkerPrefix(b), inCell)
  return marker + (b.spans?.length
    ? spansToMarkdown(b.spans, inCell) + escapeGfm(noteSuffix(b), inCell)
    : escapeGfm(visibleBlockText(b) + noteSuffix(b), inCell))
}

/** 칸 마크다운. 구분자 "<br>" 은 표 칸 안이고, "\n" 은 1열 표를 글 줄로 풀 때다(줄머리 표지 이스케이프가 필요한 문단 자리) */
export function cellToMarkdown(cell: IRCell, separator: string): string {
  const inCell = separator === "<br>"
  const blocks = cellFlow(cell)
  if (!blocks?.some(hasInlineContent)) return escapeGfm(visibleCellText(cell, inCell), inCell)
  const md = blocks
    .map(b => cellBlockToMarkdown(b, inCell))
    .filter(Boolean)
    .join(separator)
  return inCell ? md : dropCodeIndent(md)
}

/**
 * tableFormat "gfm" 표 — 파이프 표 뒤에 셀 안 표를 전위 깊이 우선으로 꺼내 둔다. 셀에는 자식 표 자리에
 * `<!-- <table parent_id child_id /> -->`, 자식 표 바로 윗줄에 `<!-- <table id parent_id /> -->`.
 * 자식 표가 있는 루트 표는 바로 윗줄에 부모 없는 id 표지 — 셀 표지의 parent_id 가 가리키는 표가 어느 것인지 드러낸다.
 * 머리 행(leadingHeaderRows)이 두 줄 이상 그려지면 그 표의 표지에 `header_rows` 로 그 수를 적는다 — GFM 머리는 한 줄이라
 * 둘째 줄부터는 본문 행으로 그려진다. 맨 위부터 그려진 행 수다(구분선은 세지 않는다).
 * 맨 줄의 HTML 태그는 CommonMark HTML 블록을 열어 뒤 표를 원문으로 남기고, 셀 안 태그는 HTML 파서가 진짜 표로 열어 — 주석으로 감싼다
 */
function tableToGfm(table: IRTable, parentId?: string): string {
  if (table.rows === 0 || table.cols === 0) return ""
  const nested: { table: IRTable; md: string }[] = []
  const markerless = new Map<IRCell, string>()
  const shown = { headerRows: 0 }
  // 세로 병합 칸은 덮인 행마다 같은 값을 채운다 — 행 단위로 잘린 청크도 각 행이 자기 값을 갖게. 표지는 시작 칸에만
  const md = pipeTable(table, cell => gfmCellText(cell, table.markdownId!, nested, markerless), (cell, text) => markerless.get(cell) ?? text, shown)
  if (!md) return ""
  const headerRows = shown.headerRows > 1 ? ` header_rows="${shown.headerRows}"` : ""
  const out = parentId || headerRows || hasNestedTables(table)
    ? [`<!-- <table id="${table.markdownId}"${parentId ? ` parent_id="${parentId}"` : ""}${headerRows} /> -->`, md]
    : [md]
  for (const child of nested) out.push("", ...captionToMarkdown(child.table, true), child.md)
  return out.join("\n")
}

/**
 * 표 맨 위부터 이어진 머리 행 수 — 행의 모든 자리가 머리 칸(`IRCell.isHeader`)이거나 머리 칸이 걸친 자리인 행만 센다.
 * 머리 칸과 보통 칸이 섞인 행(행 이름 열), 머리 칸이 위에서 걸쳐 내려왔을 뿐인 행은 세지 않는다 — 본문 행을 머리 행이라 알리지 않게.
 * 쪽마다 되풀이할 행을 세는 headerRowCount(hwp-table-page)와 쓰임이 다르다: 거기는 걸친 칸을 자를 수 없어 그런 행까지 넣는다.
 * 모든 행이 머리 칸이면 둘 다 0 이다: 표 전체를 제목 칸으로 지정한 문서(31행 업무 위임표)라 머리와 본문이 나뉘지 않는다
 */
function leadingHeaderRows(table: IRTable): number {
  const { cells, rows, cols } = table
  // 열마다 위 머리 칸이 걸쳐 내려온 끝(그 행은 넣지 않는다). 보통 칸을 만나면 바로 끝나니 걸친 칸은 늘 머리 칸이다
  const until = new Array<number>(cols).fill(0)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (until[c] > r) continue
      const cell = cells[r]?.[c]
      if (!cell?.isHeader) return r
      const end = r + Math.max(1, cell.rowSpan || 1), span = Math.max(1, cell.colSpan || 1)
      for (let dc = 0; dc < span && c + dc < cols; dc++) until[c + dc] = end
      c += span - 1
    }
  }
  return 0
}

/** gfm 셀 글 — 셀 안 표는 표지로 바꾸고 nested 에 모은다(셀 안 순서). 구분선은 뺀다. 표지와 글 사이는 공백, 문단 사이는 <br>.
 *  표지를 넣은 칸은 표지를 뺀 글을 markerless 에 남긴다(세로 병합 덮인 행 채움용) */
function gfmCellText(cell: IRCell, parentId: string, nested: { table: IRTable; md: string }[], markerless: Map<IRCell, string>): string {
  const blocks = cellFlow(cell)
  if (!blocks?.some(b => (b.type === "table" && b.table) || b.type === "separator")) return cellToMarkdown(cell, "<br>")
  let out = ""
  let text = ""
  let hasMarker = false
  let prevMarker = false
  for (const b of blocks) {
    if (b.type === "separator") continue
    let part: string
    const marker = b.type === "table" && !!b.table
    if (marker) {
      const md = tableToGfm(b.table!, parentId)
      if (!md) continue
      nested.push({ table: b.table!, md })
      part = `<!-- <table parent_id="${parentId}" child_id="${b.table!.markdownId}" /> -->`
    } else {
      part = cellBlockToMarkdown(b, true)
      if (!part) continue
      text += text ? "<br>" + part : part
    }
    out += out ? (marker || prevMarker ? " " : "<br>") + part : part
    prevMarker = marker
    hasMarker ||= marker
  }
  if (hasMarker) markerless.set(cell, text)
  return out
}

/** 통째로 빈 1열 표(서식의 한 칸 입력 상자)인가 — 기본 출력은 이런 표를 내지 않는다 */
export function isEmptyColumnTable(table: IRTable): boolean {
  return table.rows > 0 && table.cols === 1 && tableToMarkdown({ ...table, renderAsTable: undefined }) === ""
}

/** 통째로 빈 1열 표를 표로 내게 한다 (ParseOptions.keepTrailingEmptyCols — 끝 빈 열처럼 채울 자리다). 칸 안의 표는 이미 HTML 로 나온다 */
export function showEmptyColumnTables(blocks: IRBlock[]): void {
  for (const b of blocks) if (b.type === "table" && b.table && isEmptyColumnTable(b.table)) b.table.renderAsTable = true
}

function tableToMarkdown(table: IRTable, gfm = false): string {
  if (table.rows === 0 || table.cols === 0) return ""

  const { cells, rows: numRows, cols: numCols } = table

  // tableFormat "gfm": 아래에서 HTML 로 가는 표(구조 콘텐츠·renderAsTable·병합)도 파이프 표로.
  // 머리 행이 두 줄 이상인 여러 열 표도 이 길로 — 표지를 다는 곳이 여기 하나다(병합·구조 콘텐츠가 없으면 파이프 표는 아래와 같다)
  if (gfm && (hasStructuredCellContent(table) || table.renderAsTable || hasMergedCells(table) || (numCols > 1 && leadingHeaderRows(table) > 1))) {
    return tableToGfm(table)
  }

  // 구조 콘텐츠(중첩표·구분선)는 항상 HTML (#76 — hasNestedTables 일반화). GFM 은 셀 안 표를 담을 수
  // 없어 1×1·1열 경로가 중첩표를 " / " 평탄화 줄로 뭉갠다 — 수식이 섞였다고 GFM 으로 보내면 표 구조가
  // 통째로 사라졌다 (issue1949 3×1 틀 안 중첩표 13개 → 표 0개). 병합 칸이 있는 표도 수식과 무관하게 HTML — GFM 은 병합을
  // 빈 칸으로 펴 열이 밀린다(대기환경보전법 별표 17열 부과계수 표·결재 대장). HTML 칸 안의 $...$ 를 수식으로 그리지 않는
  // 렌더러가 있어도 LaTeX 원문은 남는다
  if (hasStructuredCellContent(table)) return tableToHtml(table)
  if (table.renderAsTable) return tableToHtml(table)
  if (hasMergedCells(table)) return tableToHtml(table)

  // 1열·1칸 표는 문단 줄로 풀리니 줄을 다 이은 뒤 문단과 같은 블록 표지 이스케이프를 건다(setext 밑줄은 윗줄을 봐야 안다). 종전엔 빠져
  // "비고" 아래 "-"(해당 없음) 칸이 사라지고 "비고" 가 제목이 됐다. 패치의 재현(roundtrip replicateColumnTable·oneCellLines)도 같다
  // 칸 문단·그림은 폭을 접어 1열이 되어도 원래 블록 순서와 표시 글을 유지한다.
  if (numCols === 1 && cells.some(row => row[0] && hasInlineCellBlocks(row[0]))) {
    return escapeBlockStart(cells.map(row => cellToMarkdown(row[0], "\n")).filter(Boolean).join("\n"))
  }

  // 1행 1열 → 구조화된 텍스트 (빈 셀이면 스킵)
  if (numRows === 1 && numCols === 1) {
    const content = visibleCellText(cells[0][0])
    if (!content) return ""
    return escapeBlockStart(content
      .split(/\n/)
      .map(line => {
        const trimmed = line.trim()
        if (!trimmed) return ""
        if (/^\d+\.\s/.test(trimmed)) return `**${escapeGfm(trimmed)}**`
        if (/^[가-힣]\.\s/.test(trimmed)) return `  ${escapeGfm(trimmed)}`
        return escapeGfm(trimmed)
      })
      .filter(Boolean)
      .join("\n"))
  }

  // 1열 다행 테이블 → 각 행을 별도 라인으로 출력 (목록성 데이터). 셀 안 줄바꿈은 줄로 남긴다 —
  // 별지서식(청구서류)의 1열 틀 표는 셀 하나에 기입 항목이 줄마다 들어 있어, 공백으로 이으면
  // "1. 소속 2. 성명 3. …" 한 줄로 뭉개진다 (v4.12.1)
  if (numCols === 1 && numRows >= 2) {
    return escapeBlockStart(cells
      .map(row => escapeGfm(visibleCellText(row[0])).split("\n").map(l => l.trim()).filter(Boolean).join("\n"))
      .filter(Boolean)
      .join("\n"))
  }

  return pipeTable(table, cell => cellToMarkdown(cell, "<br>"))
}

/** 파이프 표 — 병합 칸은 시작 칸에만 값, 덮인 칸은 빈 칸. rowSpanFill 을 주면 세로 병합의 덮인 행(시작 열)에
 *  그 값을 넣는다(시작 칸 글을 받아 채울 글을 낸다). 가로로 덮인 칸은 그대로 빈 칸.
 *  shown 을 주면 그려진 행 가운데 머리 행(leadingHeaderRows) 수를 적어 준다 */
function pipeTable(table: IRTable, cellText: (cell: IRCell) => string, rowSpanFill?: (cell: IRCell, text: string) => string, shown?: { headerRows: number }): string {
  const { cells, rows: numRows, cols: numCols } = table
  const headerRows = shown ? leadingHeaderRows(table) : 0

  // 병합 셀: 행/열 병합된 셀은 빈 칸으로
  const display: string[][] = Array.from({ length: numRows }, () => Array(numCols).fill(""))
  const skip = new Set<string>()

  for (let r = 0; r < numRows; r++) {
    for (let c = 0; c < numCols; c++) {
      if (skip.has(`${r},${c}`)) continue
      const cell = cells[r]?.[c]
      if (!cell) continue
      // 왕복 채널 셀 spans (v4.0.4) — 강조 마커 재방출 (문단별, 개행은 <br> 규약).
      // 이미지 블록이 있는 셀도 blocks 순서대로 직렬화 — text 평탄화에 참조가 없어도 `![image](src)` 가 남는다 (#76)
      // 문단 안 줄바꿈(span 글의 \n)도 <br> — 종전엔 blocks 경로만 빠져 GFM 행이 칸 중간에서 끊겼다(issue6143 5×2 → 3×2)
      const text = cellText(cell)
      display[r][c] = gfmCellMarkdown(text)
      const fill = rowSpanFill ? gfmCellMarkdown(rowSpanFill(cell, text)) : ""

      // colSpan/rowSpan: 병합된 열은 빈 칸으로 유지 (텍스트 중복 방지)
      for (let dr = 0; dr < cell.rowSpan; dr++) {
        for (let dc = 0; dc < cell.colSpan; dc++) {
          if (dr === 0 && dc === 0) continue
          if (r + dr < numRows && c + dc < numCols) {
            skip.add(`${r + dr},${c + dc}`)
            if (dc === 0) display[r + dr][c] = fill
          }
        }
      }
      // colSpan > 1이면 display 열 인덱스를 건너뜀
      c += cell.colSpan - 1
    }
  }

  // rowSpan 잔류 처리: 병합에 덮인 칸만 있는 빈 행(병합+수식 GFM 경로)만 뺀다.
  // "첫 열만 값인 행을 다음 행 첫 칸에 합치기"(v0.1)는 뺐다 — 서로 다른 행을 한 행으로 섞었다(희소 시트 "보고서" 행과
  // "금액 | 비고" 행이 한 행이 됨 #91, 개조식 과제 표 "① 규제영역" 행). 병합은 IR 이 rowSpan 으로 이미 나타낸다
  const uniqueRows: string[][] = []
  for (let r = 0; r < display.length; r++) {
    const row = display[r]
    // 앵커 셀이 전부 빈 텍스트인 진짜 빈 행은 문서 구조 — 보존해야 왕복이 성립한다
    if (row.every(cell => cell === "") && row.some((_, c) => skip.has(`${r},${c}`))) continue
    if (r < headerRows) shown!.headerRows++
    uniqueRows.push(row)
  }

  if (uniqueRows.length === 0) return ""

  const md: string[] = []
  md.push("| " + uniqueRows[0].join(" | ") + " |")
  md.push("| " + uniqueRows[0].map(() => "---").join(" | ") + " |")
  for (let i = 1; i < uniqueRows.length; i++) {
    md.push("| " + uniqueRows[i].join(" | ") + " |")
  }
  return md.join("\n")
}
