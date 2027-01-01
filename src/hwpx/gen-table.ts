/**
 * HWPX 표 XML 생성 (generator.ts에서 분리) — GFM 그리드 표와
 * 병합(colspan/rowspan) HTML 표 경로.
 *
 * 열폭은 내용 실폭(text-metrics) 비례 배분 — 균등 1/n 분할 아님.
 * 공문서 모드는 실측 정부 양식 표 문법(헤더 음영·bold·하변 이중선, 외곽 0.4mm
 * 위계, 라벨열, 셀 CENTER 130%/LEFT, 축폭+우측 배치)을 적용한다 (style 인자).
 * 서식 프로필(#41, remap)이 표에 매칭되면 셀 좌표별 실측 서식(bf·charPr·행높이·열폭)이
 * 최우선 — 프로필 미매칭 셀만 기본/공문서 문법으로 채운다.
 */

import { parseHtmlTable, htmlCellInnerToLines, keepCellRefs, splitCellByTopLevelTables, splitHtmlCaption, htmlTablesToText, type HtmlCellRow, type HtmlRowInfo } from "../roundtrip/markdown-units.js"
import { MAX_COLS, MAX_ROWS } from "../table/builder.js"
import { CELL_BR } from "../table/md-escape.js"
import { closeAtBreaks } from "../table/break-marks.js"
import { clampSpan } from "./parser-shared.js"
import { resetTableBudget, claimTableRows, noteFoldedCells, noteFlattenedTable, fitGfmRows, maxRowLength } from "./gen-table-budget.js"
import { CHAR_NORMAL, CHAR_BOLD, CHAR_TABLE_HEADER, PARA_NORMAL, PARA_CELL_CENTER, PARA_CELL_RIGHT, escapeXml, escapeTextXml, type ResolvedTheme } from "./gen-ids.js"
import { generateRuns, decodeCharRefs, formatMarksToTags, markHtmlFormats, stripFormatMarks, withPicWidth, parseInlineMarkdown, type CellAlign } from "./md-runs.js"
import { measureTextWidth } from "./text-metrics.js"
import { TableBfRegistry, dataCellSpec } from "./gen-table-bf.js"
import { takeProfile, normalizeAnchor, normalizeRowAnchor, type ProfileRemap, type TableRemap } from "./gen-profile.js"
import { DATA_TABLE_ID_BASE } from "./geometry.js"
import { ImageRegistry, isPictureOnly, splitImageRefs } from "./gen-image.js"
import { imageRefUrl, MD_IMAGE_REF_RE, replaceImageRefs } from "../shared/image-ref.js"
import { unescapeHtml } from "../utils.js"

// 표 id 네임스페이스는 geometry.ts SSOT (v4.0.5 P0-3)
const TABLE_ID_BASE = DATA_TABLE_ID_BASE
let tableIdCounter = TABLE_ID_BASE
function nextTableId(): number { return ++tableIdCounter }
/** 문서 생성마다 표 id 카운터 리셋: 같은 프로세스 연속 호출에도 결정적 출력 유지. 표 칸 예산도 새로 연다 */
export function resetTableIds(): void { tableIdCounter = TABLE_ID_BASE; resetTableBudget() }

/** 공문서 표 스타일 — gen-section이 ResolvedGongmun에서 해석해 전달 */
export interface GongmunTableStyle {
  /** 표 전체 폭(HWPUNIT) — 본문 폭 맞춤 */
  totalWidth: number
  /** 셀 본문 charPr (개조식: 맑은 고딕 12pt) */
  charPr: number
  /** 셀 안 강조 charPr */
  boldCharPr: number
  /** 폭·행높이 측정용 글자 높이(charPr height) */
  charHeight: number
  /** 헤더행 음영 borderFill (#E6E6E6) — bfRegistry 부재 시 폴백 */
  headerBf: number
  /** 가운데정렬 paraPr */
  centerParaPr: number
  /** 표 셀 전용 paraPr — CENTER 130% (실측 GT1 표⑪). 미지정 시 centerParaPr */
  tblCenterParaPr?: number
  /** 표 셀 장문 열 paraPr — LEFT 130%. 미지정 시 PARA_NORMAL */
  tblLeftParaPr?: number
  /**
   * 표 테두리 위계 레지스트리 — 지정 시 실측 문법 적용:
   * 외곽 0.4mm / 내부 0.12mm / 헤더행 하변 DOUBLE_SLIM 0.5mm / 헤더 bold /
   * 라벨열 음영 / 축폭(본문폭 −1800) + 호스트 우측정렬 (gap_tables TBL-01~11)
   */
  bfRegistry?: TableBfRegistry
  /** 데이터 표 호스트 문단 paraPr(RIGHT) — bfRegistry와 함께 지정 */
  rightParaPr?: number
  /** 헤더행 음영색 (기본 #E6E6E6 — 실측 GT1·샘플양식1) */
  headerFill?: string
  /** 라벨열 음영색 (기본 #E7E7E7 — 실측 GT6/GT7 표3) */
  labelFill?: string
  /** 셀 글꼴 폭 클래스(v5) — 열폭·행높이 측정에 사용. 미지정 hcr */
  faceClass?: import("./text-metrics.js").FaceClass
  /** 본문 행 강조 바탕: 행 칸 글을 받아 바탕색(없으면 undefined). 광진구 보고서 "우리 구" 줄 */
  highlightRow?: (cells: string[]) => string | undefined
}

/** 현재 표의 폭 측정 클래스 — generateTable/generateHtmlTableXml 진입 시 style에서 설정 */
let curFace: import("./text-metrics.js").FaceClass = "hcr"

/** 실측 데이터 표 폭 여유 — GT6 46194·GT7 46372·GT11 46544 ≈ 본문폭 −1800 */
export const DATA_TABLE_INSET = 1800

/**
 * 표 `<hp:pos>` — 2행 이상 최상위 표는 부유(treatAsChar=0, 자리차지)로 앵커한다.
 *
 * 한글은 글자처럼 취급(treatAsChar=1) 표를 한 줄의 글자로 보아 `pageBreak="CELL"`이어도
 * 쪽 경계에서 나누지 않는다 — 표 전체가 다음 쪽으로 넘어가 앞 쪽이 비고, 한 쪽을 넘는
 * 표는 하단이 잘린다 (한글 2024 COM 실렌더: 한컴 저장본 표를 부풀려도 동일, treatAsChar=0
 * 으로만 셀 단위 분할·헤더 반복이 동작). 1행 표(밴드 박스 등)와 중첩표는 나눌 일이 없어
 * 글자처럼 취급을 유지한다. 부유 표의 좌우 정렬은 호스트 문단 정렬 대신 horzAlign이 맡는다.
 */
function tablePosXml(float: boolean, right: boolean): string {
  return float
    ? `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="${right ? "RIGHT" : "LEFT"}" vertOffset="0" horzOffset="0"/>`
    : `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="0" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>`
}

/**
 * 표 `<hp:outMargin>` — 부유 표는 아래 여백을 한 줄 피치(글자높이×1.6)로 둔다.
 * 글자처럼 취급일 때는 호스트 문단의 줄 leading이 표 아래 간격이 됐지만, 부유 표는 본문이
 * 표 바닥에 바로 붙고 다음 문단의 '문단 위' 간격도 호스트 문단 기준이라 흡수된다
 * (한글 2024 실렌더: 띠 제목·ㅇ 항목이 표 괘선에 밀착). 실측 2000HU(7mm) 전후가 자연스러움.
 */
function tableOutMarginXml(float: boolean, charHeight: number): string {
  const bottom = float ? Math.round(charHeight * 1.6) : 0
  return `<hp:outMargin left="0" right="0" top="0" bottom="${bottom}"/>`
}

/** 부유 표의 `<hp:tbl>` 배치 속성 — 자리차지(TOP_AND_BOTTOM)라 본문이 표 옆으로 흐르지 않는다 */
const FLOAT_TBL_ATTRS = ` textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None"`

// ─── 서식 프로필 매칭 헬퍼 (#41) ─────────────────────

/** 마크다운 셀 → 매칭 앵커. 이미지 참조는 원본 XML 텍스트에 없으므로 제거 후 정규화. */
function anchorOfMarkdownCell(cell: string): string {
  return normalizeAnchor(replaceImageRefs(cell, () => ""))
}

/** HTML 셀 inner → 매칭 앵커. 중첩표 내용은 추출기 직속 텍스트 규칙에 맞춰 제외. */
function anchorOfHtmlCell(inner: string): string {
  const noNested = inner.replace(/<table[\s\S]*?<\/table>/gi, "")
  const { lines } = htmlCellInnerToLines(noNested, undefined, keepCellRefs)
  return normalizeAnchor(decodeCharRefs(lines.join("")))
}

/** 프로필 열폭 — col_widths > width/cols. 없으면 null(호출부가 내용 비례 계산) */
function profileColWidths(tp: TableRemap | null, colCnt: number): number[] | null {
  if (!tp) return null
  if (tp.colWidths && tp.colWidths.length === colCnt) return tp.colWidths
  if (tp.width) return Array(colCnt).fill(Math.floor(tp.width / colCnt))
  return null
}

// ─── 열폭 계산 (내용 비례) ───────────────────────────

/** 셀 좌우 마진(141×2) + 조판 여유 */
// 셀 좌우 실패딩 = tbl inMargin 510×2(hasMargin=0이라 cellMargin 아닌 inMargin 적용)
// + 여유 180. 종전 582는 실패딩(1020)보다 작아 짧은 열("구분"·"단기")이 필요폭보다
// 좁게 배분돼 한 글자씩 세로로 갈라졌다 (v4.0.2 실렌더 QA 확인)
const CELL_PAD = 1200
/** 칸 그림 폭 상한 = 칸 폭 - 표 안쪽 여백 좌우(inMargin 510 × 2, 칸 hasMargin="0") */
const cellPicW = (cellW: number): number => Math.max(cellW - 1020, 100)

/** GFM 셀 표시문자 — XML 방출과 같은 인라인 파서. 이미지는 별도 pic run이라 폭에서 제외. */
/** HTML 칸 줄의 링크 [글](주소) — 파서가 칸 글에 넣는 꼴, htmlCellInnerToLines 가 <a href> 를 되돌린 꼴 */
const HTML_CELL_LINK = /(?<!!)(\[[^[\]\n]*\]\((?:https?:|mailto:|tel:|#)[^()\s]*\))/gi
/** 칸 글 HTML → 글자로만 읽히는 마크다운: 문자 참조를 한 번 풀고 표지를 모두 가린다. 받는 쪽은 parseInlineMarkdown(되푸는 글자가 이보다 넓다) */
export const literalMarkdown = (html: string): string => decodeCharRefs(html).replace(/[\\`*_{}[\]()#+\-.!|~<>$&]/g, "\\$&")

/** HTML 칸 줄 → 런. 칸 글은 마크다운이 아니라 링크는 하이퍼링크로, 첨자·밑줄(markHtmlFormats 센티널)은 그 글자 모양으로, 나머지는 글 그대로 */
function htmlCellRuns(html: string, charPr: number): string {
  const parts = html.split(HTML_CELL_LINK)
  if (parts.length === 1 && stripFormatMarks(html) === html) return `<hp:run charPrIDRef="${charPr}"><hp:t>${escapeTextXml(decodeCharRefs(html))}</hp:t></hp:run>`
  return generateRuns(formatMarksToTags(parts.map((p, i) => i % 2
    ? p.replace(/^\[(.*)\]\((.*)\)$/, (_, label: string, dest: string) => `[${literalMarkdown(label)}](${literalMarkdown(dest)})`) : literalMarkdown(p)).join("")), charPr)
}

function markdownCellLines(text: string): string[] {
  return closeAtBreaks(text).split(CELL_BR).map((seg) => {
    // 평문은 인라인 파서의 모든 전처리·강조·링크 패턴과 무관하다.
    if (!/[\\`*_!\[<~&\x00]/.test(seg)) return seg.trim()
    return parseInlineMarkdown(replaceImageRefs(seg, () => "")).map((span) => span.text).join("").trim()
  })
}

/** 한 표 안의 반복 셀(구분·담당·비고 등)은 표시문자 분해를 한 번만 한다. */
function markdownTableLines(rows: string[][]): string[][][] {
  const cache = new Map<string, string[]>()
  return rows.map((row) => row.map((cell) => {
    let lines = cache.get(cell)
    if (!lines) { lines = markdownCellLines(cell); cache.set(cell, lines) }
    return lines
  }))
}

/** 셀 텍스트 실폭 — 표시문자 줄 중 최장 줄 기준 */
function cellContentWidth(lines: string[], charHeight: number): number {
  let max = 0
  for (const seg of lines) {
    const w = measureTextWidth(seg.trim(), charHeight, 100, { faceClass: curFace })
    if (w > max) max = w
  }
  return max
}

/** 셀 최장 '어절' 폭 — 열 하한의 기준. 이보다 좁으면 어절이 글자 단위로 세로 분해된다 */
function cellMinWordWidth(lines: string[], charHeight: number): number {
  let max = 0
  for (const seg of lines) {
    // 일반 공백에서만 끊는다 — 묶음 빈칸(U+00A0, 날짜·금액)은 JS \s 에 걸리지만 한 어절이다
    for (const word of seg.trim().split(/[ \t]+/)) {
      const w = measureTextWidth(word, charHeight, 100, { faceClass: curFace })
      if (w > max) max = w
    }
  }
  return max
}

/** 열 역할 — 헤더 텍스트로 판정. content(주요 내용 열)는 넓게, remark(비고·근거·마지막 보조 열)는 좁게 */
export type ColRole = "content" | "remark" | null

// 실측(서울 실결재 데이터표 462개, 3열+): 내용·사항류 열 폭 중앙값 51%(p75 63%), 비고 열 21%(p75 26%),
// 마지막 열 26%. 최협 헤더는 구분·연번·비고·시간. 비고를 먼저 보고(참고사항·비고사항) 내용류를 본다.
const REMARK_HEAD = /^(비고|비고란|비고사항|참고|참고사항|출처|(관련|법적|추진)?근거|근거법령|담당(자|부서)?|연락처)$/u
const CONTENT_HEAD = /(내용|사항|실적|계획|방안|사유|개요|설명|임무|역할|현황|성과)$/u
/** 비고류 열 폭 상한(전체 대비) — 실측 p75 26% */
const REMARK_SHARE = 0.25
/** 내용류 열 비례 배분 가중 — 3열 all-short 표에서 25/50/25(실측 중앙값 51%) */
const CONTENT_WEIGHT = 2

export function colRoles(headers: string[], markdown = true): ColRole[] {
  const clean = headers.map((h) => markdown
    ? markdownCellLines(h ?? "").join("").replace(/\s+/g, "")
    : (h ?? "").replace(MD_IMAGE_REF_RE, "").replace(/\*\*|__|`|\s+/g, ""))
  const roles: ColRole[] = clean.map((h) => (REMARK_HEAD.test(h) ? "remark" : h.length <= 12 && CONTENT_HEAD.test(h) ? "content" : null))
  // 내용 열이 있는 3열+ 표의 마지막 열(근거·일정 등)은 비고처럼 좁게 — 실측 마지막 열 중앙값 26%
  const last = roles.length - 1
  if (roles.length >= 3 && roles.includes("content") && roles[last] === null) roles[last] = "remark"
  return roles
}

/**
 * 열폭 배분 — 짧은 열은 실폭 고정, 긴 열이 잔여를 내용폭 비례로 가져간다
 * (실제 공문서 표 관행: 라벨·수치 열은 한 줄에 딱 맞고 서술 열이 넓다).
 *
 * 1) 실폭(내용+패딩)이 균등분할분 이하인 열은 실폭으로 확정 — 수치 열이
 *    긴 서술 열에 밀려 "4,673"이 두 줄로 꺾이는 협착 방지 (실렌더 확인)
 * 2) 나머지 열은 잔여 폭을 내용폭 비례 배분. 최소폭(전체 6%) 보장·80% 캡.
 *    확정 열이 각자 균등분할분 이하만 가져가므로 잔여 ≥ 남은 열 수 × 균등분할분
 *    ≥ 남은 열 수 × minW — 음수 폭 불가 불변식 유지.
 */
/** 짧은 열 실폭 여유 — 근사 폭 클래스는 12%(실제 셀 글꼴이 더 넓을 수 있음), 실측 폭표 글꼴은 반올림 여유 3% */
export function colSlack(faceClass: import("./text-metrics.js").FaceClass): number {
  return faceClass.startsWith("font:") ? 1.03 : 1.12
}

export function computeColWidths(colMax: number[], totalWidth: number, colMinWord: number[] = [], roles: ColRole[] = [], slack = 1.12): number[] {
  const colCnt = colMax.length
  const minW = Math.min(Math.max(2000, Math.round(totalWidth * 0.06)), Math.floor(totalWidth / colCnt))
  const cap = Math.round(totalWidth * 0.8)
  // 열별 상한 — remark 열은 25%(최장 어절보다는 좁아지지 않게), 나머지 80%. 역할 미지정이면 종전과 동일
  const capOf = colMax.map((_, i) => (roles[i] === "remark" ? Math.min(cap, Math.max(Math.round(totalWidth * REMARK_SHARE), (colMinWord[i] ?? 0) + CELL_PAD)) : cap))
  const raw = colMax.map((w, i) => Math.min(Math.max(w + CELL_PAD, minW), capOf[i]))
  // 비례 배분 가중 — content 열은 같은 내용폭이라도 2배 몫
  const wgt = raw.map((r, i) => (roles[i] === "content" ? r * CONTENT_WEIGHT : r))
  // 열 하한 = 최장 어절 폭 + 실패딩 — 이보다 좁으면 어절이 글자 단위로 세로 분해
  // ("구/분", "소요예/산" — v4.0.2 실렌더 QA). 어절 경계 줄바꿈은 허용.
  const floor = raw.map((r, i) => Math.min(Math.max(minW, (colMinWord[i] ?? 0) + CELL_PAD), r, capOf[i]))
  const widths = Array<number>(colCnt).fill(0)
  const free = new Set(raw.map((_, i) => i))
  let budget = totalWidth
  let sumFloorFree = floor.reduce((a, b) => a + b, 0)
  // 1) 짧은 열부터 실폭(×slack 여유 — 근사 폭 클래스는 실제 셀 폰트가 더 넓을 수
  //    있음) 확정하고 최장 열(서술 열)만 유연하게 남긴다 — 실측 관행: 라벨·수치·날짜
  //    열은 한 줄에 딱 맞고 서술 열이 잔여를 흡수하며 줄바꿈. 종전 "균등분할분 이하만
  //    확정"은 "소요예산(백만원)"류 중간 폭 헤더가 비례 배분에 밀려 세로로 갈라지는
  //    결함. 남은 열들이 각자 하한을 못 받게 되면 확정 중단.
  for (const i of [...raw.keys()].sort((a, b) => raw[a] - raw[b])) {
    if (free.size <= 1) break
    // remark 열은 여유를 줘도 상한을 넘지 않는다
    const fixed = roles[i] === "remark" ? Math.min(Math.round(raw[i] * slack), capOf[i]) : Math.round(raw[i] * slack)
    if (budget - fixed < sumFloorFree - floor[i]) break
    widths[i] = fixed; free.delete(i); budget -= fixed; sumFloorFree -= floor[i]
  }
  const sumFreeRaw = [...free].reduce((a, i) => a + raw[i], 0)
  if (budget > sumFreeRaw * 1.6) {
    // 전 열이 짧은 표(잔여 과잉) — 확정을 버리고 내용폭 비례로 전폭 배분
    // (마지막 한 열만 비대해지는 것 방지, 표 폭은 totalWidth 유지)
    const sumRaw = raw.reduce((a, b) => a + b, 0)
    const sumWgt = wgt.reduce((a, b) => a + b, 0)
    // raw[i]는 measureTextWidth의 float — 다른 분기(round/floor)와 달리 정수화가 빠져
    // 소수 폭이 XML로 새면 HWPUNIT 정수 규약 위반·합 불변식 붕괴. round + 열별 캡 재적용.
    // 잔여는 가중(content ×2) 비례 — 비고 열이 캡을 넘긴 몫은 아래 잔여 정산이 내용폭 큰 열로 돌린다.
    for (let i = 0; i < colCnt; i++) widths[i] = Math.min(capOf[i], Math.round(raw[i]) + Math.floor((wgt[i] / sumWgt) * (totalWidth - sumRaw)))
    free.clear()
  } else {
    // 2) 긴 열 비례 배분 — 하한(최장 어절) 미달 열은 하한 확정 후 재배분.
    //    잔여가 하한 합보다 작으면 하한 비례 축소(표 폭 불변식 유지)
    for (;;) {
      const sum = [...free].reduce((a, i) => a + wgt[i], 0)
      const short = [...free].filter((i) => (wgt[i] / sum) * budget < floor[i])
      if (short.length === 0) break
      const shortSum = short.reduce((a, i) => a + floor[i], 0)
      const scale = Math.min(1, (budget - (free.size - short.length) * minW) / shortSum)
      for (const i of short) { widths[i] = Math.max(minW, Math.floor(floor[i] * scale)); free.delete(i); budget -= widths[i] }
      if (free.size === 0) break
    }
    const sum = [...free].reduce((a, i) => a + wgt[i], 0)
    for (const i of free) widths[i] = Math.min(capOf[i], Math.floor((wgt[i] / sum) * budget))
  }
  // 잔여 정산 — sum == totalWidth 불변식 (v4.0.5 P1-3: 음수 잔여도 정산).
  // 양수 잔여(내림 손실·remark 캡 회수분)는 가중 내용폭 큰 열부터 1씩 — 단 열별 캡 초과 열은 건너뛴다
  // (전 열 캡 도달 시엔 합 불변식이 캡보다 우선). all-short 분기의 round 상향으로
  // sum > totalWidth가 되던 케이스는 음수 잔여 루프가 최광열부터 1씩 회수한다.
  let rem = totalWidth - widths.reduce((a, b) => a + b, 0)
  const order = [...raw.keys()].sort((a, b) => wgt[b] - wgt[a])
  for (let k = 0, skipped = 0; rem > 0; k = (k + 1) % colCnt, rem--) {
    // 캡 존중: colCnt회 연속 스킵이면 전 열 캡 — 그때만 캡 초과 허용
    while (widths[order[k]] >= capOf[order[k]] && skipped < colCnt) { skipped++; k = (k + 1) % colCnt }
    skipped = 0
    widths[order[k]]++
  }
  for (let k = 0, spins = 0; rem < 0; k = (k + 1) % colCnt, rem++) {
    while (widths[order[k]] <= 1 && spins < colCnt) { spins++; k = (k + 1) % colCnt }
    if (widths[order[k]] <= 1) break // 전 열 1 이하(degenerate) — 더 회수 불가
    spins = 0
    widths[order[k]]--
  }
  return widths
}

/** 행 높이 추정 — 각 셀의 줄바꿈 수 시뮬레이션(최다 줄 기준) */
function estimateRowHeight(cellWidths: number[][], widths: number[], charHeight: number): number {
  let maxLines = 1
  cellWidths.forEach((cell, c) => {
    const usable = Math.max((widths[c] ?? widths[widths.length - 1]) - CELL_PAD, 1000)
    let lines = 0
    for (const w of cell) lines += Math.max(1, Math.ceil(w / usable))
    if (lines > maxLines) maxLines = lines
  })
  return maxLines * Math.round(charHeight * 1.6) + 282
}

// ─── GFM 그리드 표 ──────────────────────────────────

/**
 * 표가 한 줄 셀로 다 들어가기 위한 자연 폭(HWPUNIT) — 열별 최장 내용 + 패딩(×colSlack 여유) 합.
 * v5 엔진이 셀 글자 크기 자동 축소(12→11→10pt, 실측 셀 pt 분포) 판단에 쓴다.
 */
export function requiredTableWidth(rows: string[][], charHeight: number, faceClass: import("./text-metrics.js").FaceClass = "hcr"): number {
  const prev = curFace
  curFace = faceClass
  const colCnt = maxRowLength(rows)
  const colMax = Array<number>(colCnt).fill(0)
  for (const row of markdownTableLines(rows)) row.forEach((cell, c) => { const w = cellContentWidth(cell, charHeight); if (w > colMax[c]) colMax[c] = w })
  curFace = prev
  return colMax.reduce((a, w) => a + Math.round((w + CELL_PAD) * colSlack(faceClass)), 0)
}

/** 합계 행 위치 — top: 머리행 바로 아래(공문 실무), bottom: 맨 아래, keep: 원고 그대로 */
export type TotalRowPosition = "top" | "bottom" | "keep"
export const TOTAL_LABEL_RE = /^(?:합\s*계|총\s*계|계|총\s*합\s*계)$/

/**
 * 지정이 없을 때의 합계 행 위치 — 서식 프로필(--profile)은 셀 좌표로 서식을 입히므로 행을 옮기면 참조 문서의
 * 합계 행 음영·굵게가 엉뚱한 행에 붙는다. 그래서 프로필이 있으면 원고 그대로, 없으면 공문 관행대로 맨 위
 */
export function resolveTotalRow(setting: TotalRowPosition | null | undefined, hasProfile: boolean): TotalRowPosition {
  return setting ?? (hasProfile ? "keep" : "top")
}

/**
 * 첫 칸이 합계·총계·계인 행을 정한 자리로 옮긴다(머리행은 첫 행). 공문 표는 합계를 머리행 바로 아래 두는 것이
 * 실무 관행이다(구청 실무자 확인 2026-10-21) — 원고가 맨 아래에 써도 옮긴다. 소계는 묶음 순서가 의미라 그대로,
 * 합계 행이 둘 이상이면 어느 쪽이 전체 합계인지 알 수 없어 건드리지 않는다.
 */
export function placeTotalRow(rows: string[][], position: TotalRowPosition): string[][] {
  if (position === "keep" || rows.length < 3) return rows
  const label = (r: string[]) => (r.find((c) => c.trim()) ?? "").replace(/[*_`]/g, "").trim()
  const hits = rows.map((r, i) => (i > 0 && TOTAL_LABEL_RE.test(label(r)) ? i : -1)).filter((i) => i > 0)
  if (hits.length !== 1) return rows
  const at = hits[0], to = position === "top" ? 1 : rows.length - 1
  if (at === to) return rows
  const out = rows.filter((_, i) => i !== at)
  out.splice(to, 0, rows[at])
  return out
}

export function generateTable(rows: string[][], theme: ResolvedTheme, style: GongmunTableStyle | null = null, remap: ProfileRemap | null = null, seq = 0, images: ImageRegistry | null = null, aligns: CellAlign[] = []): string {
  curFace = style?.faceClass ?? "hcr"
  const fitted = fitGfmRows(rows)
  // 문서 표 칸 예산을 다 썼다: 행마다 칸 글을 이어 문단으로 낸다
  if (!fitted) {
    const map = style ? (id: number) => (id === CHAR_NORMAL ? style.charPr : id === CHAR_BOLD ? style.boldCharPr : id) : undefined
    const charPr = style ? style.charPr : CHAR_NORMAL
    return rows.map((row) => {
      const runs = generateRuns(row.map((c) => c.trim()).filter(Boolean).join(" ").replace(CELL_BR, " "), CHAR_NORMAL, map)
      return `<hp:p paraPrIDRef="0" styleIDRef="0">${runs || `<hp:run charPrIDRef="${charPr}"><hp:t></hp:t></hp:run>`}</hp:p>`
    }).join("")
  }
  rows = fitted
  const rowCnt = rows.length
  const colCnt = maxRowLength(rows)
  const reg = style?.bfRegistry ?? null
  // 실측 모드: 데이터 표는 본문폭보다 좁게 + 호스트 우측정렬 (TBL-09)
  const totalW = style ? (reg ? style.totalWidth - DATA_TABLE_INSET : style.totalWidth) : 44000
  const measureH = style?.charHeight ?? 1000

  // 서식 프로필 매칭 (#41) — 매칭되면 셀 좌표별 실측 서식 최우선.
  // 첫 행 전체 지문(0.3.0)은 (0,0) 빈 셀일 때의 2순위 키 (이미지 참조는 앵커와 동일 규칙 제거)
  const rowAnchor = normalizeRowAnchor((rows[0] ?? []).map(c => replaceImageRefs(c, () => "")))
  const prof = takeProfile(remap, rowCnt, colCnt, anchorOfMarkdownCell(rows[0]?.[0] ?? ""), seq, rowAnchor)

  // 열별 최대 내용폭 (헤더 포함 / 본문만) → 비례 열폭 + 짧은 열 가운데 정렬 판단
  const colMax = Array(colCnt).fill(0)
  const colMaxBody = Array(colCnt).fill(0)
  const colMinWord = Array(colCnt).fill(0)
  // 동일 표시문자를 폭·어절 하한·행높이에서 재사용 — 문법 정규화를 각각 반복하지 않는다.
  const cellLines = markdownTableLines(rows)
  const cellWidths = cellLines.map((row) => row.map((lines) =>
    lines.map((line) => measureTextWidth(line, measureH, 100, { faceClass: curFace }))))
  cellLines.forEach((row, r) => row.forEach((cell, c) => {
    const w = cellWidths[r][c].reduce((max, width) => Math.max(max, width), 0)
    if (w > colMax[c]) colMax[c] = w
    if (r > 0 && w > colMaxBody[c]) colMaxBody[c] = w
    const mw = cellMinWordWidth(cell, measureH)
    if (mw > colMinWord[c]) colMinWord[c] = mw
  }))
  // 열 역할(내용 넓게·비고 좁게)은 공문서 모드만 — 범용 경로 산출물 바이트 불변
  const roles = style ? colRoles(rows[0] ?? []) : []
  const colWidths = profileColWidths(prof, colCnt) ?? computeColWidths(colMax, totalW, colMinWord, roles, colSlack(curFace))
  // 본문 셀이 전부 한 줄에 들어가는 열은 가운데 정렬 (숫자·라벨 열 관행) — 내용(서술) 열은 넓혀서 한 줄에
  // 들어가도 LEFT (실측 TBL-11 장문 열 LEFT, 2026-09-06 실렌더: 가운데 정렬된 서술 셀이 떠 보임)
  const colCentered = colWidths.map((w, c) => roles[c] !== "content" && colMaxBody[c] + CELL_PAD <= w)
  // 라벨열 감지 — 2열 표에서 1열이 짧은 라벨이면 음영+bold (실측: GT6/GT7 표3 라벨|값 패턴)
  const labelCol0 = !!reg && colCnt === 2 && colCentered[0] && rows.every((r) => (r[0] ?? "").replace(/\*\*|__|`/g, "").length <= 12)

  const tblId = nextTableId()

  // theme.tableHeaderColor 또는 tableHeaderBold가 설정되면 첫 행 셀에 별도 charPr 사용
  // (공문서 style이 있으면 style이 우선 — charPr 9는 표 전용 폰트·크기와 어긋난다)
  const useHeaderStyle =
    !style && (theme.tableHeader !== theme.body || theme.tableHeaderBold)

  const mapId = style
    ? (id: number) => (id === CHAR_NORMAL ? style.charPr : id === CHAR_BOLD ? style.boldCharPr : id)
    : undefined

  const rowHeights = cellWidths.map((row) => style ? estimateRowHeight(row, colWidths, measureH) : 1500)

  const pictureHead = !!style && !!images && isPictureRow((rows[0] ?? []).map((cell) => closeAtBreaks(cell).split(CELL_BR)), images)

  const trElements = rows.map((row, rowIdx) => {
    // 부족한 셀은 빈 문자열로 채워 colCnt 맞춤
    const cells: string[] = row.length < colCnt ? [...row, ...Array<string>(colCnt - row.length).fill("")] : row
    const isHeaderRow = rowIdx === 0 && !pictureHead
    const cellH = rowHeights[rowIdx]
    const baseCharPr = style ? style.charPr : CHAR_NORMAL
    const headerCharPr = isHeaderRow && useHeaderStyle ? CHAR_TABLE_HEADER : baseCharPr
    const rowFill = !isHeaderRow && style?.highlightRow ? style.highlightRow(cells) : undefined
    const tdElements = cells.map((cell, colIdx) => {
      const k = `${rowIdx},${colIdx}`
      const isLabelCell = labelCol0 && colIdx === 0
      // 헤더행·라벨열은 bold (실측: GT1 표⑪ 헤더 bold, GT6/GT7 라벨열 bold — TBL-05·06)
      const defaultCharPr = style
        ? (reg && (isHeaderRow || isLabelCell) ? style.boldCharPr : style.charPr)
        : (isHeaderRow ? headerCharPr : baseCharPr)
      const cellCharPr = prof?.cellChar.get(k) ?? defaultCharPr
      // 셀 문단 — 실측: 헤더·짧은 열 CENTER 130%, 장문 열 LEFT (JUSTIFY 아님, TBL-11)
      const centered = rowIdx === 0 || colCentered[colIdx]
      const paraPrId = style
        ? (centered ? (style.tblCenterParaPr ?? style.centerParaPr) : (reg ? (style.tblLeftParaPr ?? PARA_NORMAL) : PARA_NORMAL))
        // 공문서 표는 실측 관행대로 열 내용이 정렬을 정하고, 범용 표는 원고의 구분 줄을 따른다
        : aligns[colIdx] === "center" ? PARA_CELL_CENTER : aligns[colIdx] === "right" ? PARA_CELL_RIGHT : PARA_NORMAL
      // <br>은 kordoc GFM 셀 규약(파서가 셀 내 개행을 <br>로 방출) — 문단 분리로 복원.
      // 셀 안 이미지 참조는 placeholder <hp:pic>로 보존 (v4.0.5 — alt 텍스트 각인이
      // 이미지 열을 빈 열로 만들어 재파싱 후행 열 트림을 유발하던 결함)
      const p = closeAtBreaks(cell).split(CELL_BR).map((seg) => {
        let picRuns = ""
        if (images) {
          const { text: rest, urls } = splitImageRefs(seg)
          if (urls.length > 0) {
            const pics = urls.map((u) => { const part = images.take(u); return part ? images.inlinePicXml(part, cellPicW(colWidths[colIdx])) : null })
            if (pics.every(Boolean)) {
              seg = rest
              picRuns = `<hp:run charPrIDRef="${cellCharPr}">${pics.join("")}</hp:run>`
            }
          }
        }
        const runs = withPicWidth(cellPicW(colWidths[colIdx]), () => generateRuns(seg, cellCharPr, prof?.cellChar.has(k) ? undefined : mapId))
        const body = (runs || (picRuns ? "" : `<hp:run charPrIDRef="${cellCharPr}"><hp:t></hp:t></hp:run>`)) + picRuns
        return `<hp:p paraPrIDRef="${paraPrId}" styleIDRef="0">${body}</hp:p>`
      }).join("")
      // 테두리 — 프로필 실측 최우선, 다음 위계 레지스트리(TBL-01·02), 폴백 기본
      const bf = prof?.cellBf.get(k)
        ?? (reg
          ? reg.get(dataCellSpec({
              row: rowIdx, rowEnd: rowIdx, col: colIdx, colEnd: colIdx,
              rowCnt, colCnt, headerRows: pictureHead ? 0 : 1,
              fill: isHeaderRow ? (style!.headerFill ?? "#E6E6E6") : rowFill ?? (isLabelCell ? (style!.labelFill ?? "#E7E7E7") : undefined),
            }))
          : style && isHeaderRow ? style.headerBf : 2)
      const h = prof?.cellH.get(k) ?? cellH
      // <hp:tc> 필수 속성 + subList + cellAddr + cellSpan + cellSz + cellMargin
      return `<hp:tc name="" header="${isHeaderRow ? 1 : 0}" hasMargin="0" protect="0" editable="1" dirty="0" borderFillIDRef="${bf}">`
        + `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="${style ? "CENTER" : "TOP"}" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${p}</hp:subList>`
        + `<hp:cellAddr colAddr="${colIdx}" rowAddr="${rowIdx}"/>`
        + `<hp:cellSpan colSpan="1" rowSpan="1"/>`
        + `<hp:cellSz width="${colWidths[colIdx]}" height="${h}"/>`
        + `<hp:cellMargin left="141" right="141" top="141" bottom="141"/>`
        + `</hp:tc>`
    }).join("")
    return `<hp:tr>${tdElements}</hp:tr>`
  }).join("")

  const tblW = colWidths.reduce((a, b) => a + b, 0)
  const tblH = rowHeights.reduce((a, b) => a + b, 0)

  // 실측 모드: 데이터 표 호스트 문단 RIGHT (실측: GT6/GT7/GT11 관행, TBL-09)
  const hostPr = reg && style?.rightParaPr !== undefined ? style.rightParaPr : 0
  // 2행 이상은 부유 앵커 — 한글이 쪽 경계에서 나눌 수 있도록 (tablePosXml 참조)
  const float = rowCnt >= 2

  // <hp:tbl>에 필수 속성 + <hp:sz>/<hp:outMargin>/<hp:inMargin>
  const tblInner = `<hp:sz width="${tblW}" widthRelTo="ABSOLUTE" height="${tblH}" heightRelTo="ABSOLUTE" protect="0"/>`
    + tablePosXml(float, hostPr !== 0)
    + tableOutMarginXml(float, measureH)
    + `<hp:inMargin left="510" right="510" top="141" bottom="141"/>`
    + trElements

  // 공문서: 쪽 넘어가면 헤더행 반복 (repeatHeader)
  const tbl = `<hp:tbl id="${tblId}" zOrder="0" numberingType="TABLE"${float ? FLOAT_TBL_ATTRS : ""} pageBreak="CELL" repeatHeader="${style && !pictureHead ? 1 : 0}" rowCnt="${rowCnt}" colCnt="${colCnt}" cellSpacing="0" borderFillIDRef="2" noShading="0">${tblInner}</hp:tbl>`

  return `<hp:p paraPrIDRef="${hostPr}" styleIDRef="0"><hp:run charPrIDRef="0">${tbl}</hp:run></hp:p>`
}

/** 사진 줄인가: 글이 든 칸마다 그림만 든 줄(<br> 구간)이 있다. 넣지 못해 대체 글로 남는 그림은 글이다. 실문서 519건의 사진 줄 651개는
 *  모두 바탕색이 없고, 머리 줄로 적으면 쪽이 넘어갈 때마다 첫 사진 줄이 되풀이된다 */
function isPictureRow(cells: string[][], images: ImageRegistry): boolean {
  const filled = cells.filter((segs) => segs.some((seg) => seg.trim()))
  return filled.length > 0 && filled.every((segs) => segs.some((seg) => isPictureOnly(seg) && splitImageRefs(seg).urls.every((u) => images.take(u))))
}

// ─── HTML 표 생성 (병합셀 colspan/rowspan + 중첩표 재귀) ───
//

// kordoc parse는 병합/중첩표를 <table><tr><th|td colspan rowspan>…</table> HTML로
// 내보낸다. 그 출력을 다시 HWPX로 만들 때 구조를 보존한다 — parse → 편집 →
// markdownToHwpx 라운드트립의 표 구멍을 막는 경로.

interface PlacedHtmlCell {
  r: number
  c: number
  colSpan: number
  rowSpan: number
  inner: string
  isHeader: boolean
}

/** HTML 행 목록 → 그리드 배치 (colspan/rowspan 점유 반영) */
function layoutHtmlRows(rows: HtmlRowInfo[]): { placed: PlacedHtmlCell[]; rowCnt: number; colCnt: number } {
  // 점유는 행마다 열 상한(MAX_COLS) 칸의 바이트 배열에 구간으로 칠한다. 종전엔 "행,열" 문자열 집합에 rowspan × colspan 을 다
  // 넣어 rowspan 10000·colspan 200 칸 하나가 200만 개였다(505바이트 원고 7초·1.6GB 뒤 "Set maximum size exceeded").
  // rowspan 은 실제 행 수로 먼저 줄인다(넘는 행은 그리지 않는다, 아래 meta 의 클램프와 같은 값)
  const occ: Uint8Array[] = []
  const placed: PlacedHtmlCell[] = []
  let colCnt = 0
  let folded = 0
  for (let r = 0; r < rows.length; r++) {
    let c = 0
    for (const cell of rows[r].cells) {
      while (c < MAX_COLS && occ[r]?.[c]) c++
      // 열 상한 밖 칸(파서와 같은 200열)은 글을 마지막으로 놓인 칸(이 행에 놓인 칸이 있으면 그 행의 마지막 칸)에 합친다
      if (c >= MAX_COLS) {
        const host = placed[placed.length - 1]
        const text = htmlTablesToText(cell.inner).trim()
        if (host && text) host.inner = host.inner ? `${host.inner}<br>${text}` : text
        folded++
        continue
      }
      // 파서 쪽(section-walker clampSpan)과 동일 한도
      let colSpan = Math.min(clampSpan(cell.colSpan, MAX_COLS), MAX_COLS - c)
      // 위 행의 세로 병합이 차지한 열에 닿으면 그 앞까지만 병합한다(견본 모드 gridFromHtml 과 같다). 두 칸이 한 자리를 겹쳐 차지했다
      for (let dc = 1; dc < colSpan; dc++) if (occ[r]?.[c + dc]) { colSpan = dc; break }
      const rowSpan = Math.min(clampSpan(cell.rowSpan, MAX_ROWS), rows.length - r)
      placed.push({ r, c, colSpan, rowSpan, inner: cell.inner, isHeader: rows[r].tag === "th" })
      for (let dr = 0; dr < rowSpan; dr++) (occ[r + dr] ??= new Uint8Array(MAX_COLS)).fill(1, c, c + colSpan)
      c += colSpan
      colCnt = Math.max(colCnt, c)
    }
  }
  // 문서 표 칸 예산: 격자(행 × 열)가 남은 예산을 넘으면 넘는 행의 칸 글을 남은 마지막 칸에 합친다.
  // 한 행도 못 깔면 행 0 을 돌려 호출부가 표 글을 문단으로 낸다
  let rowCnt = rows.length
  if (colCnt > 0) {
    rowCnt = claimTableRows(colCnt, rows.length)
    if (rowCnt === 0) {
      noteFlattenedTable()
      return { placed: [], rowCnt: 0, colCnt }
    }
    if (rowCnt < rows.length) {
      const keep = placed.filter((p) => p.r < rowCnt)
      const host = keep[keep.length - 1]
      const texts = placed.filter((p) => p.r >= rowCnt).map((p) => htmlTablesToText(p.inner).trim()).filter(Boolean)
      folded += placed.length - keep.length
      if (host && texts.length) host.inner = [host.inner, ...texts].filter(Boolean).join("<br>")
      placed.length = 0
      placed.push(...keep)
    }
  }
  if (folded) noteFoldedCells(folded)
  // 격자 구멍 충전 (v4.0.5 P1-2) — colCnt보다 짧은 <tr>(rowspan 미커버)은 tc가 누락된
  // malformed 표가 된다(행 셀폭 합 ≠ tblW → 한컴 거부/오배치). GFM 경로의 빈 셀 패딩과
  // 대칭으로, 미점유 좌표를 빈 셀로 채워 "모든 행의 tc 폭 합 == tblW"를 보장한다.
  for (let r = 0; r < rowCnt; r++) {
    for (let c = 0; c < colCnt; c++) {
      if (!occ[r]?.[c]) placed.push({ r, c, colSpan: 1, rowSpan: 1, inner: "", isHeader: rows[r].tag === "th" })
    }
  }
  placed.sort((a, b) => a.r - b.r || a.c - b.c)
  return { placed, rowCnt, colCnt }
}

/** 칸 안 중첩 표 단계 상한: 양식 채우기·소스맵의 표 중첩 상한과 같은 16. 더 안쪽 표는 칸 글로 넣는다 */
const MAX_HTML_TABLE_DEPTH = 16

/**
 * HTML 표 원문 → <hp:tbl> XML. 병합셀은 cellSpan/cellAddr로, 셀 안 중첩표는
 * subList 안에 재귀 생성한다. 파싱 불가면 null (호출부가 문단 폴백).
 * @param totalWidth 표 전체 폭(HWPUNIT) — 중첩표는 부모 셀폭에 맞춰 축소
 * @param depth 중첩 단계 (맨 바깥 0): MAX_HTML_TABLE_DEPTH 에 닿으면 칸 안 표를 글로 (1,500겹 표에서 호출 스택이 넘쳤다)
 */
export function generateHtmlTableXml(rawHtml: string, theme: ResolvedTheme, totalWidth: number = 44000, style: GongmunTableStyle | null = null, remap: ProfileRemap | null = null, seq = 0, images: ImageRegistry | null = null, nested = false, depth = 0): string | null {
  // 밑줄과 첨자는 문단·GFM 칸처럼 그 글자 모양으로(종전엔 밑줄을 글만 남기고 첨자를 "m^2" 로 폈다).
  // 원문 글자 "<sub>" 는 \<sub> 나 &lt;sub&gt; 라 그대로 둔다. 파서가 글자 $ 를 적는 "\$" 는 푼다(종전엔 왕복할 때마다 역슬래시가
  // 하나씩 늘었다). 중첩 표는 맨 바깥 호출에서 이미 바뀐 글이다
  const rows = parseHtmlTable(depth ? rawHtml : markHtmlFormats(rawHtml).replace(/\\\$/g, "$"))
  if (!rows || rows.length === 0) return null
  const { placed, rowCnt, colCnt } = layoutHtmlRows(rows)
  if (rowCnt === 0 || colCnt === 0) return null
  const row0Cells = placed.filter((p) => p.r === 0)
  const pictureHead = !!style && !!images && isPictureRow(row0Cells.map((p) => htmlCellInnerToLines(p.inner, undefined, keepCellRefs).rows.map((r) => r.markdown)), images)
  if (pictureHead) for (const p of row0Cells) p.isHeader = false

  const measureH = style?.charHeight ?? 1000
  // 폭 클래스 — 종전엔 설정하지 않아 직전 GFM 표의 값(또는 초기 hcr)을 물려받았다
  curFace = style?.faceClass ?? "hcr"
  // 서식 프로필 매칭 (#41) — 첫 행 전체 지문(0.3.0)은 병합 셀의 시작 열 위치에 텍스트,
  // 커버 열은 빈 문자열 (추출기의 row0Texts 키 공간과 동일)
  const first = placed.find(p => p.r === 0 && p.c === 0) ?? placed[0]
  const row0 = Array.from({ length: colCnt }, () => "")
  for (const cell of placed) {
    if (cell.r === 0 && cell.c < colCnt) row0[cell.c] = anchorOfHtmlCell(cell.inner)
  }
  const prof = takeProfile(remap, rowCnt, colCnt, first ? anchorOfHtmlCell(first.inner) : "", seq, normalizeRowAnchor(row0))

  // 열별 최대 내용폭 — colSpan 셀은 폭/span 만큼 각 열에 기여
  const colMax = Array(colCnt).fill(0)
  const colMaxBody = Array(colCnt).fill(0)
  const colMinWord = Array(colCnt).fill(0)
  const cellLines = placed.map((cell) => htmlCellInnerToLines(cell.inner, undefined, keepCellRefs).lines.map((l) => stripFormatMarks(decodeCharRefs(l))))
  placed.forEach((cell, i) => {
    // 줄이 수십만 개인 칸(예산 밖 행 글을 합친 칸)에서 Math.max(...배열) 이 호출 스택을 넘지 않게 reduce
    const w = cellLines[i].reduce((m, l) => Math.max(m, measureTextWidth(l.trim(), measureH, 100, { faceClass: curFace })), 0) / cell.colSpan
    // 최장 어절(열 하한) — 병합 셀은 첫 열에만 기여 (분할 배분 시 하한 과대 방지)
    // HTML 경로의 어절 하한 정규화는 유지 — GFM 인라인 측정 변경을 HTML 리터럴에 확장하지 않는다.
    const mw = cell.colSpan === 1 ? cellMinWordWidth(cellLines[i].flatMap((line) =>
      line.replace(MD_IMAGE_REF_RE, "").replace(/\*\*|__|`/g, "").split(/<br\s*\/?>/i)), measureH) : 0
    for (let dc = 0; dc < cell.colSpan; dc++) {
      const c = cell.c + dc
      if (w > colMax[c]) colMax[c] = w
      if (!cell.isHeader && w > colMaxBody[c]) colMaxBody[c] = w
      if (dc === 0 && mw > colMinWord[c]) colMinWord[c] = mw
    }
  })
  const headers = Array.from({ length: colCnt }, () => "")
  for (const [i, cell] of placed.entries()) if (cell.r === 0 && cell.c < colCnt) headers[cell.c] = cellLines[i].join(" ")
  const roles = style ? colRoles(headers, false) : []
  const colWidths = profileColWidths(prof, colCnt) ?? computeColWidths(colMax, totalWidth, colMinWord, roles, colSlack(curFace))
  const colCentered = colWidths.map((w, c) => roles[c] !== "content" && colMaxBody[c] + CELL_PAD <= w)

  const cellH = style ? Math.round(measureH * 1.6) + 282 : 1500
  const tblW = colWidths.reduce((a, b) => a + b, 0)
  const tblId = nextTableId()
  const useHeaderStyle = !style && (theme.tableHeader !== theme.body || theme.tableHeaderBold)
  const spanW = (cell: PlacedHtmlCell) => colWidths.slice(cell.c, cell.c + cell.colSpan).reduce((a, b) => a + b, 0)

  const reg = style?.bfRegistry ?? null
  // 헤더 행 수 — 연속된 th 행 (이중선 경계 판정용)
  let htmlHeaderRows = 0
  while (!pictureHead && htmlHeaderRows < rows.length && rows[htmlHeaderRows].tag === "th") htmlHeaderRows++

  // Pass 1 — 셀별 내용 높이를 재고 행별 최대치(tableRowHeights)를 확정한다.
  //   · rowSpan은 실제 그리드 행수로 클램프 — 오버스팬은 무효 HWPX + 맨아랫줄 병합셀
  //     하변 위계(thick) 오판을 부른다.
  //   · 높이는 명시 <br> 줄 수가 아니라 셀폭 기준 줄바꿈까지 시뮬 — GFM estimateRowHeight와
  //     정합(명시 개행 없는 긴 서술 셀이 타 뷰어에서 잘리는 것 방지).
  const tableRowHeights = Array<number>(rowCnt).fill(cellH)
  const meta = placed.map((cell, i) => {
    const rowSpan = Math.min(cell.rowSpan, rowCnt - cell.r)
    const lines = cellLines[i]
    // 중첩표 — 셀폭(마진 제외)에 맞춰 1회 재귀 생성, Pass 2에서 재사용(재호출 방지).
    // texts[i]는 i번째 표 앞 텍스트 — Pass 2가 원문 배치 순서대로 방출한다 (#49).
    // 생성 실패 표는 null로 자리를 지켜 텍스트 조각과의 인덱스 정합 유지
    let nestedH = 0
    const { texts: segTexts, tables: nestedTables } = depth + 1 < MAX_HTML_TABLE_DEPTH
      ? splitCellByTopLevelTables(cell.inner)
      : { texts: [htmlTablesToText(cell.inner)], tables: [] }
    const nestedXmls: (string | null)[] = nestedTables.map((nestedHtml, k) => {
      // 중첩 표 제목 <caption> 은 표 앞 칸 글로 (표 생성은 칸만 읽는다)
      const { caption, html: nested } = splitHtmlCaption(nestedHtml)
      if (caption.trim()) segTexts[k] += `<br>${caption}`
      // 중첩표 폭 = 부모 셀폭 − 여유(1020), 가독 하한 4000 — 단 하한이 부모 셀폭을
      // 넘으면 셀 경계를 침범하므로 상한(셀폭 − 마진 282)에 양보한다 (v4.0.5 P1-3)
      const sw = spanW(cell)
      const nestedW = Math.max(Math.min(Math.max(sw - 1020, 4000), sw - 282), 500)
      const nestedXml = generateHtmlTableXml(nested, theme, nestedW, style ? { ...style, totalWidth: nestedW } : null, null, 0, images, true, depth + 1)
      if (nestedXml) {
        // 재귀가 확정한 실높이(hp:sz — 셀 성장·줄바꿈 반영)를 재사용. 행수×cellH 추정은
        // 중첩 셀이 접히면(긴 텍스트 wrap) 과소해 호스트 행이 중첩표를 못 담았다 (v4.0.4)
        const szH = nestedXml.match(/<hp:sz [^>]*height="(\d+)"/)?.[1]
        nestedH += (szH ? Number(szH) : ((nested.match(/<tr[\s>]/gi) ?? []).length) * cellH) + 300
      } else {
        // 표로 못 낸 중첩 표(문서 표 칸 예산을 다 씀)는 칸 글로 남긴다. 글 없는 빈 표는 종전처럼 아무것도 안 낸다
        const text = htmlTablesToText(nested).trim()
        if (text) segTexts[k] += `<br>${text}`
      }
      return nestedXml
    })
    const segRows = segTexts.map((t) => htmlCellInnerToLines(t, undefined, keepCellRefs).rows)
    // 셀폭 기준 줄바꿈 수 — <br> 분리 각 줄이 폭을 넘으면 추가로 접힌다
    const usable = Math.max(spanW(cell) - CELL_PAD, 1000)
    let wrapLines = 0
    for (const line of lines) wrapLines += Math.max(1, Math.ceil(measureTextWidth(line.trim(), measureH, 100, { faceClass: curFace }) / usable))
    const lineH = style ? Math.round(measureH * 1.6) : 800
    const contentH = Math.max(cellH * rowSpan, Math.max(wrapLines, 1) * lineH + nestedH)
    const cellHeight = Math.max(prof?.cellH.get(`${cell.r},${cell.c}`) ?? 0, contentH)
    const perRow = Math.ceil(cellHeight / rowSpan)
    for (let r = cell.r; r < cell.r + rowSpan; r++) tableRowHeights[r] = Math.max(tableRowHeights[r], perRow)
    return { cell, rowSpan, lines, nestedXmls, segRows }
  })

  // Pass 2 — 확정된 행높이로 셀 XML 생성. 셀 높이 = 점유 행들의 확정 높이 합이라
  //   같은 행 셀들의 높이가 일치하고 열별 합이 hp:sz(tableH)와 정확히 맞는다.
  const tcXmls = meta.map(({ cell, rowSpan, nestedXmls, segRows }) => {
    const k = `${cell.r},${cell.c}`
    const isHeader = cell.isHeader
    const baseCharPr = style ? style.charPr : CHAR_NORMAL
    const headerCharPr = isHeader && useHeaderStyle ? CHAR_TABLE_HEADER : baseCharPr
    const defaultCharPr = style && reg && isHeader ? style.boldCharPr : isHeader ? headerCharPr : baseCharPr
    const charPrId = prof?.cellChar.get(k) ?? defaultCharPr
    const centered = isHeader || (pictureHead && cell.r === 0) || colCentered[cell.c]
    const paraPrId = style
      ? (centered ? (reg ? (style.tblCenterParaPr ?? style.centerParaPr) : style.centerParaPr) : (reg ? (style.tblLeftParaPr ?? PARA_NORMAL) : PARA_NORMAL))
      : PARA_NORMAL
    const paras: string[] = []
    /** <br> 한 구간 = 문단 하나. <img src> 와 글 안 마크다운 참조는 GFM 칸처럼 그 문단의 글 뒤에 pic 으로 (v4.0.5) */
    const pushRow = (row: HtmlCellRow) => {
      let text = row.text, pics = ""
      if (images) {
        const urls = [...row.images]
        // 그림으로 넣지 못하는 참조("![별표](제3조 관련)"·한글이 못 읽는 형식·외부 주소 <img>)는 GFM 칸처럼 대체 글로 남긴다
        if (urls.length) text = row.parts.map((t, i) => (i && !images.take(urls[i - 1]) ? row.alts[i - 1] : "") + t).join("").trim()
        text = text.replace(MD_IMAGE_REF_RE, (_, alt: string, dest: string) => {
          const url = imageRefUrl(unescapeHtml(dest))
          if (!images.take(url)) return alt
          urls.push(url)
          return ""
        })
        pics = urls.map((u) => { const part = images.take(u); return part ? images.inlinePicXml(part, cellPicW(spanW(cell))) : "" }).join("")
      }
      if (!text.trim() && !pics) return
      paras.push(`<hp:p paraPrIDRef="${paraPrId}" styleIDRef="0">${text.trim() ? htmlCellRuns(text, charPrId) : ""}${pics && `<hp:run charPrIDRef="${charPrId}">${pics}</hp:run>`}</hp:p>`)
    }
    // 글·그림·중첩표를 원문 배치 순서대로 방출 (#49). 종전 텍스트 전량 선방출은 표가 앞선 원문에서 순서를 역전시켰고, 그림은
    // 칸의 모든 글과 표 뒤에 한 문단으로 모았다. segRows[i] = i번째 중첩표 앞 구간
    segRows.forEach((seg, si) => {
      for (const row of seg) pushRow(row)
      const nestedXml = nestedXmls[si]
      if (nestedXml) {
        paras.push(`<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${nestedXml}</hp:run></hp:p>`)
      }
    })
    if (paras.length === 0) {
      paras.push(`<hp:p paraPrIDRef="${paraPrId}" styleIDRef="0"><hp:run charPrIDRef="${charPrId}"><hp:t></hp:t></hp:run></hp:p>`)
    }
    // 셀 높이 = 점유 행들의 확정 높이 합 (같은 행 셀 높이 일치, 합 = hp:sz)
    let cellHeight = 0
    for (let r = cell.r; r < cell.r + rowSpan; r++) cellHeight += tableRowHeights[r]
    const rowEnd = cell.r + rowSpan - 1
    // 테두리 — 프로필 최우선, 다음 위계(병합 셀은 끝 행·열 기준 — 클램프된 rowSpan), 폴백 기본
    const bf = prof?.cellBf.get(k)
      ?? (reg
        ? reg.get(dataCellSpec({
            row: cell.r, rowEnd, col: cell.c, colEnd: cell.c + cell.colSpan - 1,
            rowCnt, colCnt, headerRows: htmlHeaderRows,
            fill: isHeader ? (style!.headerFill ?? "#E6E6E6") : undefined,
          }))
        : style && isHeader ? style.headerBf : 2)
    return `<hp:tc name="" header="${isHeader ? 1 : 0}" hasMargin="0" protect="0" editable="1" dirty="0" borderFillIDRef="${bf}">`
      + `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="${style ? "CENTER" : "TOP"}" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${paras.join("")}</hp:subList>`
      + `<hp:cellAddr colAddr="${cell.c}" rowAddr="${cell.r}"/>`
      + `<hp:cellSpan colSpan="${cell.colSpan}" rowSpan="${rowSpan}"/>`
      + `<hp:cellSz width="${spanW(cell)}" height="${cellHeight}"/>`
      + `<hp:cellMargin left="141" right="141" top="141" bottom="141"/>`
      + `</hp:tc>`
  })

  // 행별로 tr 묶기 (placed는 행 순서 유지). 행마다 칸 전체를 거르면 행 수 × 칸 수였다
  const rowTcs: string[][] = Array.from({ length: rowCnt }, () => [])
  tcXmls.forEach((xml, i) => rowTcs[placed[i].r].push(xml))
  const trXmls = rowTcs.map((tcs) => `<hp:tr>${tcs.join("")}</hp:tr>`)

  const tableH = tableRowHeights.reduce((sum, height) => sum + height, 0)
  // 2행 이상 최상위 표는 부유 앵커 (tablePosXml 참조) — 호스트 문단은 호출자가 감싸며
  // 실측 모드(bfRegistry)에서 우측정렬이라 horzAlign도 같이 맞춘다
  const float = !nested && rowCnt >= 2

  return `<hp:tbl id="${tblId}" zOrder="0" numberingType="TABLE"${float ? FLOAT_TBL_ATTRS : ""} pageBreak="CELL" repeatHeader="${style && !pictureHead ? 1 : 0}" rowCnt="${rowCnt}" colCnt="${colCnt}" cellSpacing="0" borderFillIDRef="2" noShading="0">`
    + `<hp:sz width="${tblW}" widthRelTo="ABSOLUTE" height="${tableH}" heightRelTo="ABSOLUTE" protect="0"/>`
    + tablePosXml(float, !!reg && style?.rightParaPr !== undefined)
    + tableOutMarginXml(float, measureH)
    + `<hp:inMargin left="510" right="510" top="141" bottom="141"/>`
    + trXmls.join("")
    + `</hp:tbl>`
}
