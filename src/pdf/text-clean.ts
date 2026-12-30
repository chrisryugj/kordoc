/**
 * PDF 마크다운 최종 정리.
 *
 * 페이지 번호 제거, 균등배분 후처리, 취소선 복원, 한글 줄바꿈 병합.
 * blocksToMarkdown 이후의 문자열 수준 후처리를 담당한다.
 */

import { latinSoftWrap } from "./cell-text.js"
import type { IRBlock, IRTable } from "../types.js"
import { blankGlyphsToSpaces, stripControlChars } from "./quality.js"
import { collapseEvenSpacing } from "./text-line.js"
import { wrapJoiner } from "./line-wrap.js"
import { FRAME_TITLE_BLOCKS } from "./table-meta.js"
import { pushAll } from "./large-arrays.js"

/**
 * 한컴 PDF 가 가운뎃점(ㆍ U+318D)을 조합형 중성 아래아(ᆞ U+119E)로 내는 것을 되돌린다.
 * 실측(v4.12.3, 별지서식·별표 573쌍): PDF 출력의 가운뎃점 3,238자 중 340자(41문서)가 U+119E,
 * HWP5 원본은 전부 U+318D. 옛한글 자모 결합(앞이 초성 U+1100~115F)만 남긴다.
 */
export function normalizeAraea(text: string): string {
  return text.replace(/(?<![\u1100-\u115F])\u119E/g, "\u318D")
}

/**
 * 한컴 PDF 의 "유니코드 없는 글리프" 자리표시 U+F000 제거. 한컴 PDF 는 ToUnicode 를 못 만든 글리프를 전부 U+F000 으로
 * 낸다 — 자동 글머리표·자동 번호(□·①), 일부 괄호(《), 칸 채움 글자까지 같은 코드라(보도자료 246건 실측: 줄머리 33·줄 안
 * 125) 원래 글자를 되살릴 수 없고, 남기면 두부 글자로 찍힌다. 페이지 품질 신호(PUA 비율) 계산 뒤에 지운다
 */
const stripNoUnicodeGlyph = (text: string): string => (text.includes("\uF000") ? text.replace(/\uF000/g, "") : text)

/**
 * 홀로 선 첫소리 자모(U+1100~1112, 뒤에 가운뎃소리 없음) → 호환 자모(ㄱ~ㅎ). 한컴 PDF 가 글머리 "ㅇ" 을 조합형 첫소리 ᄋ(U+110B)로
 * 내는 문서가 있다(규제영향분석서 "ᄋ (추진배경)", 환승센터 보도자료 "ᄋ 수도권") — 원문(HWPX)은 U+3147. 가운뎃소리가 뒤따르는
 * 옛한글 음절 조합은 그대로 둔다(normalizeAraea 와 같은 원칙)
 */
const CHOSEONG_COMPAT = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"
const normalizeLoneChoseong = (text: string): string =>
  /[\u1100-\u1112]/.test(text) ? text.replace(/[\u1100-\u1112](?![\u1160-\u11A7\uD7B0-\uD7C6])/g, c => CHOSEONG_COMPAT[c.charCodeAt(0) - 0x1100]) : text

const cleanChars = (text: string): string => normalizeLoneChoseong(normalizeAraea(stripNoUnicodeGlyph(stripControlChars(blankGlyphsToSpaces(text)))))

/** 블록 트리의 텍스트에서 비표시 제어문자 제거 + 조합형 가운뎃점 정규화 (in-place, 셀 blocks 포함) */
export function sanitizeBlockControlChars(blocks: IRBlock[]): void {
  for (const b of blocks) {
    if (b.text) b.text = cleanChars(b.text)
    if (b.table) {
      if (b.table.caption) b.table.caption = cleanChars(b.table.caption)
      for (const row of b.table.cells) {
        for (const cell of row) {
          if (cell.text) cell.text = cleanChars(cell.text)
          if (cell.blocks) sanitizeBlockControlChars(cell.blocks)
        }
      }
    }
    if (b.children) sanitizeBlockControlChars(b.children)
  }
}

/**
 * 최상위 1×1 상자를 원문 문단·중첩표 순서대로 편다. 기하 없는 종전 셀은 줄 경계를 보존한다.
 * 1×1 셀 줄바꿈은 표 셀 줄바꿈 보존 정책(v4.12.1 1열 다행)과 같이 지켜야 하는데, 1×1 은
 * tableToMarkdown 이 "줄\n줄" 로 내고 cleanPdfText 의 mergeKoreanLines 가 한글 줄을 이어 붙여
 * "선 서 나는 헌법을 …"(선서문 안쪽 상자, 제목 줄+본문 줄 결합)이 됐다. 문단 블록 사이는 빈 줄이라
 * 병합 대상이 아니다. 실측 파급: 별지서식·별표·보고서 897 PDF 중 10문서 12표.
 */
/** 영문 캡션 표지 한 칸 — "Figure 4", "Diagram 5", "Table 2.1" */
const CAPTION_LABEL = /^(?:figure|fig\.|diagram|table|chart|graph|exhibit|box)\s*[\dIVX][\w.\-]*$/i

/** 캡션 표지 칸 + 캡션 글 칸 1×2 표(워드 캡션 상자) → 캡션 문단 한 줄 */
function captionTableText(t: IRTable | undefined): string | null {
  if (!t || t.rows !== 1 || t.cols !== 2) return null
  const [label, body] = t.cells[0]
  if (!label || !body || label.blocks?.length || body.blocks?.length || !CAPTION_LABEL.test(label.text.trim()) || !body.text.trim()) return null
  return `${label.text.trim()} ${body.text.replace(/\s*\n\s*/g, " ").trim()}`
}

export function splitSingleCellTables(blocks: IRBlock[]): IRBlock[] {
  const out: IRBlock[] = []
  for (const b of blocks) {
    const t = b.type === "table" ? b.table : undefined
    const title = t && FRAME_TITLE_BLOCKS.get(t)
    if (title) { out.push({ ...title, text: `${t!.cells[0][0].text.trim()} ${t!.cells[0][2].text.trim()}` }); continue }
    // 캡션 상자 — 표가 아니라 캡션 문단이다(1칸 틀 안에 든 것도)
    // 틀 칸 글은 비었거나 안쪽 표 글을 되풀이한 것
    const only = t && t.rows === 1 && t.cols === 1 && t.cells[0]?.[0]?.blocks?.length === 1 ? t.cells[0][0].blocks[0] : undefined
    const squash = (s: string) => s.replace(/\s/g, "")
    const inner = only && (!squash(t!.cells[0][0].text) ||
      (only.type === "table" && squash(t!.cells[0][0].text) === squash(only.table!.cells.flat().map((c) => c.text).join("")))) ? only : undefined
    const caption = captionTableText(t) ?? (inner?.type === "table" ? captionTableText(inner.table) : null)
    if (caption) { out.push({ type: "paragraph", text: caption, pageNumber: b.pageNumber, bbox: b.bbox }); continue }
    const cell = t && t.rows === 1 && t.cols === 1 ? t.cells[0]?.[0] : undefined
    if (!cell) { out.push(b); continue }
    const lines = (cell.text ?? "").split(/\n/).map((l) => l.trim()).filter(Boolean)
    // 표에 붙은 캡션은 푼 줄 앞 문단으로 남긴다 (표를 풀면서 캡션까지 사라지던 것)
    if (t?.caption?.trim()) out.push({ type: "paragraph", text: t.caption.trim(), pageNumber: b.pageNumber, bbox: b.bbox })
    if (cell.blocks?.length) { pushAll(out, splitSingleCellTables(cell.blocks)); continue }
    for (const text of lines) out.push({ type: "paragraph", text, pageNumber: b.pageNumber, bbox: b.bbox })
  }
  return out
}

/**
 * 표 칸의 라틴 글 꺾인 줄을 공백으로 잇는다 — 영문 조판은 칸 폭에서 낱말 단위로 줄을 꺾을 뿐 문단을 가르지 않는다
 * ("GATS XVII⏎Reservation⏎(1994)"). 한글 줄(한컴 칸 문단 경계는 칸 글 조립의 꺾임 판정이 맡음)·숫자만 든 줄(쌓인 값)·
 * 새 항목(부호·번호) 줄은 그대로 둔다. 칸 글 줄을 문단으로 다시 푸는 단계(1×1 표 풀기) 뒤에 부른다
 */
export function joinLatinCellWraps(blocks: IRBlock[]): void {
  for (const b of blocks) {
    if (b.type !== "table" || !b.table) continue
    for (const row of b.table.cells) for (const cell of row) {
      if (cell.text.includes("\n")) {
        const lines = cell.text.split("\n")
        const out = [lines[0]]
        for (const line of lines.slice(1)) {
          if (latinSoftWrap(out[out.length - 1], line)) out[out.length - 1] = out[out.length - 1].trimEnd() + " " + line.trim()
          else out.push(line)
        }
        cell.text = out.join("\n")
      }
      if (cell.blocks) joinLatinCellWraps(cell.blocks)
    }
  }
}

export const DASHED_PAGE_NUMBER = /^\s*(?:[-–—]\s*)?[-–—]\s*\d{1,4}\s*[-–—]\s*$/gm

/**
 * @param opts.keepLoneNumbers 홀로 선 숫자 줄("- 10023"·"9/15" 까지)을 남긴다. 파서가 쪽 가장자리 띠의 쪽번호 문단을 이미 뺐을 때(본문 한가운데 차트 축
 *  눈금·장 번호·수험번호·날짜는 글이다, page-number-lines.ts). 양쪽에 줄표를 두른 "- 2 -" 는 본문에 쓰는 일이 없어 어디서든 뺀다
 * @param opts.keepPageNumbers "- 2 -" 도 남긴다 (removeHeaderFooter: false)
 * @param opts.keepFirstPageNumber 워터마크로 확인한 첫 줄만 남긴다 (외부 OCR 한 문단 안에 쪽번호도 있을 수 있다)
 * @param opts.typedPair 한 글자 짝이 원문이 공백 글리프로 띄어 친 것인가 — 균등배분 공백 정리에서 뺀다 (collapseEvenSpacing typed)
 */
export function cleanPdfText(text: string, opts?: { keepLoneNumbers?: boolean; keepPageNumbers?: boolean; keepFirstPageNumber?: boolean; typedPair?: (pair: string) => boolean }): string {
  let clean = normalizeAraea(stripControlChars(text))
  if (!opts?.keepLoneNumbers) {
    clean = clean
      // 문서 시작 단독 페이지 번호
      .replace(/^\d{1,4}\n/, "")
      // 단독 페이지 번호 (줄 끝에 혼자 있는 숫자)
      .replace(/\n\d{1,4}\n/g, "\n")
      // 문서 마지막 단독 페이지 번호
      .replace(/\n\d{1,4}$/, "")
  }
  // 단독 숫자 헤딩 제거 ("# 6\n재무과" → "\n재무과") — 파서 경로(keepLoneNumbers)는 글자 없는 제목을 이미 강등했고 남은 것은 장 번호다
  if (!opts?.keepLoneNumbers) clean = clean.replace(/^#{1,6}\s*\d{1,4}\s*$/gm, "")
  // "- 2 -" 스타일 페이지 번호 (독립 라인 및 목록 항목 형태 포함)
  if (opts?.keepLoneNumbers) {
    if (!opts.keepPageNumbers) {
      // 공백에 줄바꿈도 포함되므로 첫 줄의 줄표 하나가 다음 줄 쪽번호에 딸려가지 않게 한다.
      const start = opts.keepFirstPageNumber ? clean.search(/[\r\n]/) : 0
      if (start >= 0) clean = clean.slice(0, start) + clean.slice(start).replace(DASHED_PAGE_NUMBER, "")
    }
  } else {
    clean = clean
      .replace(/^[\s]*[-–—]\s*[-–—]?\d+[-–—]?[\s]*[-–—]?[\s]*$/gm, "")
      // "1 / 5" 스타일 페이지 번호
      .replace(/^\s*\d+\s*\/\s*\d+\s*$/gm, "")
  }
  return mergeKoreanLines(
    clean
      // 띄어 찍은 점 리더(". . . . .")는 목차 채움선 — 점만 잇는다 (글자 사이 공백은 조판이 넣은 간격일 뿐)
      .replace(/\.(?: \.){3,}/g, m => ".".repeat((m.length + 1) >> 1))
  )
    // 균등배분 문자열 후처리 (pdfjs가 합친 TextItem + buildGridTable 셀 텍스트) — 홀로 선 한 글자 셋 이상 연속만 붙인다
    // (collapseEvenSpacing whole=false). 줄 전체 한 글자 비율 규칙은 기호·등호 토큰까지 한 글자로 세어 원문 띄어쓰기를 통째로
    // 지웠고("□ 개 요" → "□개요", "N = 잠수펌프의 수" → "N=잠수펌프의수"), 표 칸은 이미 칸 조립(cleanCellText)·builder sanitizeText
    // 가 다룬다 — 이 단계의 whole 규칙을 끄면 hwpx↔pdf 752쌍 중 30문서 나아지고 2문서(각 1~2어절) 나빠진다
    // LaTeX 수식 라인 ($...$ / $$...$$) 은 공백이 토큰 구분자라 collapse 시 `\cdot d` → `\cdotd` 로 망가짐 — skip
    .replace(/^(?!\| ---).*$/gm, line => {
      if (/^\s*\${1,2}.+\${1,2}\s*$/.test(line)) return line
      // 표 행은 칸마다(칸 안 <br> 줄마다) — 행 전체를 한 줄로 세면 칸 구분자 "|" 가 한 글자 토큰으로 잡혀 짧은 칸이 늘어선 머리 행이
      // 통째로 붙었다("| 시 간 | 분 | 내 용 | 비 고 |" → "|시간|분|내용|비고|", 보도자료 세부 일정표 — 원문 칸 글은 "시 간", 86문서)
      if (line.startsWith("|")) {
        return line.replace(/(?:\\.|[^|\\])+/g, cell => cell.split("<br>").map(seg => seg.replace(/\S(?:.*\S)?/, t => collapseEvenSpacing(t, false, opts?.typedPair))).join("<br>"))
      }
      // 마크다운 머리 표지("# "·"- ")는 한 글자 토큰으로 세지 않는다 — "# 목 차" 가 "#목차"(헤딩 표지 깨짐)로 붙던 것
      const mark = /^(?:#{1,6}|-) /.exec(line)?.[0] ?? ""
      return mark + collapseEvenSpacing(line.slice(mark.length), false, opts?.typedPair)
    })
    // (종전 "마커 뒤 2글자 균등배분 합침" — "□ 일 시" → "□ 일시" — 은 뺐다: 원문(HWPX)이 공백을 쳐서 띄운 표제라 hwpx↔pdf 에서
    // 붙이면 틀린 곳이 맞는 곳보다 많았다(규칙을 빼면 11문서 나아지고 1문서 나빠짐). 뒤 글자가 긴 낱말 머리면 "□ 본 보도자료" →
    // "□ 본보도자료" 로 낱말을 깨기도 했다(47문서))
    // 취소선 복원: builder escapeGfm이 ~를 \~로 이스케이프 — 쌍(~~)만 되살림
    .replace(/\\~\\~/g, "~~")
    // 인접 취소선 run이 붙어 생긴 빈 마크(~~~~) 정리
    .replace(/~~~~/g, "")
    // 내용이 사라져 빈 밑줄 쌍(<u></u>) 정리 (escapeGfm은 <>를 건드리지 않아 복원 불필요)
    .replace(/<u>\s*<\/u>/g, "")
    .replace(/<(sup|sub)>\s*<\/\1>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

function startsWithMarker(line: string): boolean {
  const t = line.trimStart()
  return /^[가-힣ㄱ-ㅎ][.)]/.test(t) || /^\d+[.)]/.test(t) || /^\([가-힣ㄱ-ㅎ\d]+\)/.test(t) ||
    /^[○●※▶▷◆◇■□★☆\-·]\s/.test(t) || /^제\d+[조항호장절]/.test(t)
}

function isStandaloneHeader(line: string): boolean {
  return /^제\d+[조항호장절](\([^)]*\))?(\s+\S+){0,7}$/.test(line.trim())
}

function mergeKoreanLines(text: string): string {
  if (!text) return ""
  const lines = text.split("\n")
  if (lines.length <= 1) return text
  const result: string[] = [lines[0]]

  for (let i = 1; i < lines.length; i++) {
    const prev = result[result.length - 1]
    const curr = lines[i]
    const currTrimmed = curr.trim()
    // 마크다운 헤딩/테이블/구분선은 병합하지 않음
    if (/^#{1,6}\s/.test(prev) || /^#{1,6}\s/.test(curr) || /^\|/.test(currTrimmed) || /^---/.test(currTrimmed)) {
      result.push(curr)
      continue
    }
    // 쉼표로 끝나는 줄 + 다음 줄 = 연속 문장
    if (/,$/.test(prev.trim()) && currTrimmed.length > 0) {
      result[result.length - 1] = prev + "\n" + curr
      continue
    }
    // (※ 로 시작하는 줄 = 이전 줄의 부연설명
    if (/^\(※/.test(currTrimmed)) {
      result[result.length - 1] = prev + " " + currTrimmed
      continue
    }
    // 한글 줄바꿈 병합 — 마커(○, □ 등)로 시작하는 이전 줄은 합치지 않음
    // 이음자는 어절 판정(wrapJoiner, 좌표·문서 어휘 없이 조사·어미 형태만) — 무조건 공백이면 블록 안 어절 중간 꺾임이 "이정표입 니다"
    if (/[가-힣·,\-]$/.test(prev) && /^[가-힣(]/.test(curr) &&
        !startsWithMarker(curr) && !isStandaloneHeader(prev) &&
        !startsWithMarker(prev)) {
      result[result.length - 1] = prev + wrapJoiner(prev, curr) + curr
    } else {
      result.push(curr)
    }
  }
  return result.join("\n")
}
