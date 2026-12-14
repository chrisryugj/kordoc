/**
 * 개조식 보고서 전용 XML 조립 — 표지·목차·장 헤더 표 (gen-section에서 사용).
 * 스타일 값·기하는 실측 상수(gaejosik.ts), id 매핑은 gen-ids.ts.
 */

import { type ResolvedGongmun } from "./gongmun.js"
import { TOC_GEOM, formatGaejosikDate, gaejosikSizes, coverGeom, chapterGeom, tocBannerGeom, bodyTitleGeom, GAEJOSIK_BASE_WIDTH } from "./gaejosik.js"
import { simulateWrap, measureTextWidth, faceClassForGen } from "./text-metrics.js"
import { GJ_TABLE_ID_BASE } from "./geometry.js"
import { type MdBlock, generateRuns } from "./md-runs.js"
import { fitParagraph } from "./fit-line.js"
import { polishGongmunText } from "./gongmun-typo.js"
import { leadsWithDate } from "../shared/numbering.js"
import { summaryWarnings } from "./gen-frame-seoul.js"
import type { TableBfRegistry } from "./gen-table-bf.js"
import {
  GONGMUN_CENTER, PARA_NORMAL, CHAR_NORMAL,
  GJ_CHAR_CHAPTER_NUM, GJ_CHAR_CHAPTER_TITLE, GJ_CHAR_COVER_TITLE, GJ_CHAR_COVER_SUB,
  GJ_CHAR_TOC_LABEL, GJ_CHAR_TOC_ROMAN, GJ_CHAR_TOC_ITEM, GJ_CHAR_BAR, GJ_CHAR_BODY_TITLE,
  GJ_PARA_COVER, GJ_PARA_TOC_ITEM, GJ_PARA_CHAPTER, GJ_PARA_BAR,
  GJ_BF_CHAPTER_NUM, GJ_BF_CHAPTER_GAP, GJ_BF_CHAPTER_TITLE,
  GJ_BF_BAR_DARK, GJ_BF_BAR_LIGHT, GJ_BF_TOC_BOX, GJ_BF_TOC_STRIPE,
  escapeTextXml,
} from "./gen-ids.js"

// ─── 공통 조각 ──────────────────────────────────────

/** 장 로마숫자 — 정본 단일 문자 Ⅰ~Ⅻ(U+2160~), 초과 시 조합 */
export function chapterRoman(n: number): string {
  if (n >= 1 && n <= 12) return String.fromCodePoint(0x215f + n)
  const t: [number, string][] = [[10, "Ⅹ"], [9, "Ⅸ"], [5, "Ⅴ"], [4, "Ⅳ"], [1, "Ⅰ"]]
  let s = ""
  for (const [v, r] of t) while (n >= v) { s += r; n -= v }
  return s
}

function emptyPara(paraPrId: number = PARA_NORMAL, pageBreak = false, charPrId: number = CHAR_NORMAL): string {
  const brk = pageBreak ? ` pageBreak="1"` : ""
  return `<hp:p paraPrIDRef="${paraPrId}" styleIDRef="0"${brk}><hp:run charPrIDRef="${charPrId}"><hp:t></hp:t></hp:run></hp:p>`
}

let gjTableId = GJ_TABLE_ID_BASE
/** 문서 생성마다 개조식 표 id 카운터 리셋 (결정적 출력) */
export function resetGjTableIds(): void { gjTableId = GJ_TABLE_ID_BASE }
function cell(opts: {
  bf: number; col: number; w: number; h: number
  row?: number; colSpan?: number; paras?: string; vertAlign?: string
  /** 왕복 채널 셀 이름 (v4.0.5 P2) — `__kordoc_h1`류. 한컴 렌더에는 영향 없는 메타데이터 */
  name?: string
}): string {
  const paras = opts.paras ?? emptyPara()
  return `<hp:tc name="${opts.name ?? ""}" header="0" hasMargin="0" protect="0" editable="1" dirty="0" borderFillIDRef="${opts.bf}">`
    + `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="${opts.vertAlign ?? "CENTER"}" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${paras}</hp:subList>`
    + `<hp:cellAddr colAddr="${opts.col}" rowAddr="${opts.row ?? 0}"/>`
    + `<hp:cellSpan colSpan="${opts.colSpan ?? 1}" rowSpan="1"/>`
    + `<hp:cellSz width="${opts.w}" height="${opts.h}"/>`
    + `<hp:cellMargin left="141" right="141" top="141" bottom="141"/>`
    + `</hp:tc>`
}

/** @param marginW 좌우 outMargin 판정 폭 — 기본 w. 장 헤더 chapterFit 은 본문 폭 표 기준을 넘겨 왼쪽 끝을 종전 자리에 둔다 */
function table(rows: string[], w: number, h: number, cols: number, tblBf: number = 1, bodyWidth: number = GAEJOSIK_BASE_WIDTH, marginW: number = w): string {
  // 본문폭급 표(표지·본문 제목박스)는 outMargin 좌우 0 — 실측(t2): 283을 주면
  // treatAsChar 진행폭(w+566)이 컬럼폭을 넘어 좌우 1mm씩 밀려 우측 여백을 침범한다 (GAP-01 잔여).
  // 실물도 48180 표지 표 2개만 0, 좁은 표(배너·목차박스·장헤더)는 283.
  // 판정은 실제 컬럼폭(bodyWidth) 기준 — 절대 임계 48000은 커스텀 여백(예: 좌우 35mm,
  // 본문폭 39685)에서 본문폭급 표에 283이 붙어 우측 침범을 재현시켰다 (v4.0.5 영역6).
  const outLR = marginW + 566 > bodyWidth ? 0 : 283
  return `<hp:tbl id="${++gjTableId}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="${rows.length}" colCnt="${cols}" cellSpacing="0" borderFillIDRef="${tblBf}" noAdjust="1">`
    + `<hp:sz width="${w}" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/>`
    + `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>`
    + `<hp:outMargin left="${outLR}" right="${outLR}" top="283" bottom="283"/>`
    + `<hp:inMargin left="141" right="141" top="141" bottom="141"/>`
    + rows.map((r) => `<hp:tr>${r}</hp:tr>`).join("")
    + `</hp:tbl>`
}

// ─── 표지 ───────────────────────────────────────────

/**
 * 표지 페이지 문단들 — 파랑 장식 바(상: 긴 진파랑+짧은 연파랑 / 하: 반전) 사이
 * 제목 30pt, 아래에 날짜·기관명 25pt (실측 양식 구조 재현).
 */
export function buildGaejosikCover(title: string, gongmun: ResolvedGongmun, bodyWidth: number = GAEJOSIK_BASE_WIDTH): string[] {
  // 제목칸 높이는 coverTitle 크기에, 폭은 본문폭에 비례 스케일 (A3 기하연동 + margins 대응)
  const g = coverGeom(gongmun.bodyHeight, gongmun.sizes, bodyWidth)
  // 긴 제목 자동 축소 — 30pt로 2줄을 넘으면(꼬리 한두 글자 3줄행 방지) 25pt로.
  // 실측 관행: 원본 양식도 제목 1줄 30pt / 길면 25pt (report-template 역분석과 일치)
  const sz = gaejosikSizes(gongmun.bodyHeight, gongmun.sizes)
  const innerW = g.totalW - 282 // 셀 좌우 마진 제외
  const titleCharPr = simulateWrap(title, innerW, innerW, sz.coverTitle, 100, "keep").lines > 2
    ? GJ_CHAR_COVER_SUB
    : GJ_CHAR_COVER_TITLE
  const titlePara = `<hp:p paraPrIDRef="${GJ_PARA_COVER}" styleIDRef="0"><hp:run charPrIDRef="${titleCharPr}"><hp:t>${escapeTextXml(title)}</hp:t></hp:run></hp:p>`
  // 장식 바 셀 빈 문단 — 전용 소형 charPr(6pt)·저줄간격 paraPr. 기본(15pt·160%)이면
  // 줄높이가 바 높이 818을 넘어 한컴이 행을 3배로 확장한다 (실측 원본도 전용 소형 charPr 사용)
  const barEmpty = emptyPara(GJ_PARA_BAR, false, GJ_CHAR_BAR)
  // 실측 양식과 동일한 3열 그리드 + colSpan 배열 — 행별 셀 폭이 달라도 열 정합 유지
  // (열폭: 10466 / 27753 / 9961 → 상단 바 = 열0+1, 하단 연한 바 = 열1+2)
  const topRow = cell({ bf: GJ_BF_BAR_DARK, col: 0, colSpan: 2, row: 0, w: g.topDarkW, h: g.barH, paras: barEmpty })
    + cell({ bf: GJ_BF_BAR_LIGHT, col: 2, row: 0, w: g.topLightW, h: g.barH, paras: barEmpty })
  // 왕복 채널 (P2) — 표지 제목 셀에 h1 마커. 재파싱 시 장식표 대신 h1 헤딩으로 복원
  const titleRow = cell({ bf: 1, col: 0, colSpan: 3, row: 1, w: g.totalW, h: g.titleH, paras: titlePara, name: "__kordoc_h1" })
  const botRow = cell({ bf: GJ_BF_BAR_DARK, col: 0, row: 2, w: g.botDarkW, h: g.botBarH, paras: barEmpty })
    + cell({ bf: GJ_BF_BAR_LIGHT, col: 1, colSpan: 2, row: 2, w: g.botLightW, h: g.botBarH, paras: barEmpty })
  const tbl = table([topRow, titleRow, botRow], g.totalW, g.barH + g.titleH + g.botBarH, 3, 1, bodyWidth)
  const host = `<hp:p paraPrIDRef="${PARA_NORMAL}" styleIDRef="0"><hp:run charPrIDRef="${CHAR_NORMAL}">${tbl}</hp:run></hp:p>`
  const date = gongmun.cover?.date ?? formatGaejosikDate(new Date())
  const org = gongmun.cover?.org ?? ""
  const sub = (t: string) =>
    `<hp:p paraPrIDRef="${GJ_PARA_COVER}" styleIDRef="0"><hp:run charPrIDRef="${GJ_CHAR_COVER_SUB}"><hp:t>${escapeTextXml(t)}</hp:t></hp:run></hp:p>`
  // 실측 양식 수직 배치: 빈 5 → 제목 표 → 빈 5 → 날짜 → 빈 4(25pt 행) → 기관명
  // (날짜~기관명 사이 빈 문단은 원본이 25pt charPr — 본문 빈 줄보다 간격이 넓다)
  const subEmpty = emptyPara(GJ_PARA_COVER, false, GJ_CHAR_COVER_SUB)
  return [
    ...Array(5).fill(emptyPara()),
    host,
    ...Array(5).fill(emptyPara()),
    sub(date),
    ...(org ? [...Array(4).fill(subEmpty), sub(org)] : []),
  ]
}

// ─── 목차 ───────────────────────────────────────────

/**
 * "목  차" 장식 배너 — 실측(GT3 표②) 1×7 스트라이프 표:
 * 네이비(#193AAA) | 무 | 라벤더(#E0E5FA) | 라벨 | 라벤더 | 무 | 네이비,
 * 열폭 [565,565,1414,13191,1414,565,565] 좌우 대칭, 표 외곽 0.12mm 검정.
 */
function buildTocBanner(gongmun: ResolvedGongmun, bodyWidth: number = GAEJOSIK_BASE_WIDTH): string {
  const g = tocBannerGeom(gongmun.bodyHeight, gongmun.sizes)
  const bfs = [GJ_BF_BAR_DARK, 1, GJ_BF_TOC_STRIPE, 1, GJ_BF_TOC_STRIPE, 1, GJ_BF_BAR_DARK]
  const filler = emptyPara(GJ_PARA_BAR, false, GJ_CHAR_BAR)
  const label = `<hp:p paraPrIDRef="${GONGMUN_CENTER}" styleIDRef="0"><hp:run charPrIDRef="${GJ_CHAR_TOC_LABEL}"><hp:t>목  차</hp:t></hp:run></hp:p>`
  // 왕복 채널 (P2) — 목차는 h2 파생물이므로 non-authoritative: 재파싱 시 통째 스킵(중복 방지)
  const row = g.colWs.map((w, c) =>
    cell({ bf: bfs[c], col: c, w, h: g.h, paras: c === 3 ? label : filler, name: c === 3 ? "__kordoc_toc" : undefined }),
  ).join("")
  const banner = table([row], g.colWs.reduce((a, b) => a + b, 0), g.h, 7, 2, bodyWidth)
  // 호스트 저줄간격(GJ_PARA_BAR 70%) — 160% 줄간격이 표 줄높이에 곱해져
  // 배너+박스가 한 페이지를 넘는 문제 방지 (실렌더 확인)
  return `<hp:p paraPrIDRef="${GJ_PARA_BAR}" styleIDRef="0" pageBreak="1"><hp:run charPrIDRef="${CHAR_NORMAL}">${banner}</hp:run></hp:p>`
}

/** 목차 페이지 문단들 — 스트라이프 배너 라벨 + 보라 테두리 박스 안 Ⅰ Ⅱ Ⅲ… 항목 */
export function buildGaejosikToc(chapters: string[], gongmun: ResolvedGongmun, bodyWidth: number = GAEJOSIK_BASE_WIDTH): string[] {
  const boxW = Math.round((TOC_GEOM.boxW * bodyWidth) / GAEJOSIK_BASE_WIDTH)
  const label = buildTocBanner(gongmun, bodyWidth)
  const items = chapters.map((title, i) =>
    `<hp:p paraPrIDRef="${GJ_PARA_TOC_ITEM}" styleIDRef="0">`
    + `<hp:run charPrIDRef="${GJ_CHAR_TOC_ROMAN}"><hp:t>${chapterRoman(i + 1)}</hp:t></hp:run>`
    + `<hp:run charPrIDRef="${GJ_CHAR_TOC_ITEM}"><hp:t>. ${escapeTextXml(title)}</hp:t></hp:run>`
    + `</hp:p>`,
  ).join("")
  // 실측: 박스 셀 수직 CENTER — 항목 블록이 고정 높이 박스 안에서 가운데 배치
  const box = table(
    [cell({ bf: GJ_BF_TOC_BOX, col: 0, w: boxW, h: TOC_GEOM.boxH, paras: items, name: "__kordoc_toc" })],
    boxW, TOC_GEOM.boxH, 1, 1, bodyWidth,
  )
  // 박스 호스트·간격 문단도 저줄간격 — 배너와 같은 페이지 유지 (실렌더 확인)
  const host = `<hp:p paraPrIDRef="${GJ_PARA_BAR}" styleIDRef="0"><hp:run charPrIDRef="${CHAR_NORMAL}">${box}</hp:run></hp:p>`
  return [label, emptyPara(GJ_PARA_BAR, false, GJ_CHAR_BAR), host]
}

// ─── 본문 첫 페이지 제목 박스 (B6) ────────────────────

/**
 * 본문 첫 페이지 제목 반복 박스 — 실측(GT3 표④): 표지 표①의 축소판 3×3
 * (투톤 바 600 + 제목칸 3566 + 투톤 바 600), 제목 HY헤드라인M 22pt.
 * 목차 뒤·첫 장 앞에 배치. 실무(GT12)는 실제 문서 제목을 넣는다.
 */
/** @param repeat 표지 제목의 반복이면 true(다시 읽을 때 건너뜀), 표지 없는 문서의 제목이면 false(다시 읽으면 # 제목) */
export function buildGaejosikBodyTitle(title: string, gongmun: ResolvedGongmun, bodyWidth: number = GAEJOSIK_BASE_WIDTH, repeat = true): string {
  const g = coverGeom(gongmun.bodyHeight, gongmun.sizes, bodyWidth)
  const bt = bodyTitleGeom(gongmun.bodyHeight, gongmun.sizes)
  const barEmpty = emptyPara(GJ_PARA_BAR, false, GJ_CHAR_BAR)
  const titlePara = `<hp:p paraPrIDRef="${GONGMUN_CENTER}" styleIDRef="0"><hp:run charPrIDRef="${GJ_CHAR_BODY_TITLE}"><hp:t>${escapeTextXml(title)}</hp:t></hp:run></hp:p>`
  const topRow = cell({ bf: GJ_BF_BAR_DARK, col: 0, colSpan: 2, row: 0, w: g.topDarkW, h: bt.barH, paras: barEmpty })
    + cell({ bf: GJ_BF_BAR_LIGHT, col: 2, row: 0, w: g.topLightW, h: bt.barH, paras: barEmpty })
  // 왕복 채널 (P2) — 표지 제목의 반복(파생물)은 재파싱 시 스킵해 h1 중복 방지, 표지 없는 문서의 제목은 h1 로 복원
  const titleRow = cell({ bf: 1, col: 0, colSpan: 3, row: 1, w: g.totalW, h: bt.titleH, paras: titlePara, name: repeat ? "__kordoc_skip" : "__kordoc_h1" })
  const botRow = cell({ bf: GJ_BF_BAR_DARK, col: 0, row: 2, w: g.botDarkW, h: bt.barH, paras: barEmpty })
    + cell({ bf: GJ_BF_BAR_LIGHT, col: 1, colSpan: 2, row: 2, w: g.botLightW, h: bt.barH, paras: barEmpty })
  const box = table([topRow, titleRow, botRow], g.totalW, bt.barH * 2 + bt.titleH, 3, 1, bodyWidth)
  return `<hp:p paraPrIDRef="${PARA_NORMAL}" styleIDRef="0"><hp:run charPrIDRef="${CHAR_NORMAL}">${box}</hp:run></hp:p>`
}

// ─── 요약 상자 ─────────────────────────────────────

/** 요약 상자 글꼴 — 보고서 요약박스(gen-frame-seoul buildSummaryBox)와 같은 한컴돋움 굵게 */
export const GJ_SUMMARY_FONT = "한컴돋움"
/** 문단 좌우 여백(HWPUNIT) — 보고서 요약박스 실측 1000/1000. 개조식 정적 paraPr 를 늘리지 않게 칸 여백으로 띄운다 */
const SUMMARY_PAD = 1000
const SUMMARY_CELL_MARGIN = 141

/** 개조식 요약 상자 계획 — 생성기가 charPr 를 발급하기 전에 줄 수·장평을 정한다 */
export interface GaejosikSummaryPlan {
  /** 상자 문단들 (선두 □·ㅇ·- 부호 뗌) */
  paras: string[]
  /** 인용문에서 왔으면 그 blockIdx (본문에선 건너뛴다), summary 옵션이면 -1 */
  quoteIdx: number
  /** 글자 높이(HWPUNIT) — 본문 크기(기본 15pt, 실측 요약 상자 15pt 79%) */
  height: number
  ratio: number
  spacing: number
  lines: number
  width: number
  warnings: string[]
}

/** 폭 계산용 맨 글 — 강조 표지를 걷고 링크는 글만 (URL 길이가 줄 수에 들어가지 않게) */
const stripInline = (s: string): string => s.replace(/(?<!!)\[([^\]\n]*)\]\([^)\s]*\)/g, "$1").replace(/\*\*|~~|`/g, "")

/**
 * 제목(h1, gaejosikTitleH1) 바로 뒤 — 첫 장 헤더 전 — 인용문, 또는 summary 옵션을 요약 상자로 (서울 실결재 제목 아래 요약 상자 53개 전부 1×1).
 * 제목 h1 이 없으면(h1 이 장) 인용문은 종전대로 ※ 참고. summary 옵션이 있으면 그것이 상자, 인용문은 ※ 참고(v5 보고서와 같음)
 */
/** 표지 날짜 문단 — formatGaejosikDate 모양("2026. 10. 9.") */
const COVER_DATE = /^\d{4}\.\s*\d{1,2}\.\s*\d{1,2}\.?$/

/**
 * 표지가 그린 날짜·기관명 문단 — kordoc 이 만든 개조식을 다시 읽은 마크다운은 "# 제목" 뒤에 표지 날짜(와 기관명) 문단이 온다.
 * 표지가 그 값을 받고 본문에서 뺀다. 종전엔 다시 만들면 날짜가 본문에 한 번 더 찍히고, 그 뒤 `>` 요약이 "제목 바로 뒤"가 아니라
 * 요약 상자가 되지 않았다. 옵션으로 준 표지 날짜·기관명이 있으면 손대지 않는다. 기관명은 날짜 바로 뒤 짧은 한 줄이 인용문·제목 앞일 때만.
 */
export function coverMetaBlocks(blocks: MdBlock[], h1: number, g: ResolvedGongmun): { date?: number; org?: number; dateText?: string } {
  const out: { date?: number; org?: number; dateText?: string } = {}
  if (h1 < 0 || !g.cover || g.cover.date !== null) return out
  // "2026. 9. 30." 은 마크다운에서 2026번 번호 목록 항목("9. 30.")으로도 읽힌다
  const d = blocks[h1 + 1]
  const dateText = d?.type === "list_item" && d.ordered && !d.indent ? `${d.marker} ${d.text}` : d?.type === "paragraph" ? d.text : ""
  if (!COVER_DATE.test((dateText ?? "").trim())) return out
  out.date = h1 + 1
  out.dateText = dateText!.trim()
  const o = blocks[h1 + 2], after = blocks[h1 + 3]
  const t = (o?.text ?? "").trim()
  if (!g.cover.org && o?.type === "paragraph" && t && !t.includes("\n") && [...t].length <= 40 && !/[.!?]$/.test(t) &&
    (after?.type === "blockquote" || after?.type === "heading")) out.org = h1 + 2
  return out
}

/**
 * 문서 제목으로 쓰는 h1 — 표지가 있으면 첫 h1(표지 제목). 표지가 없으면 제목 상자(bodyTitleBox)가 켜졌고 맨 앞 제목이 h1 하나뿐이며
 * 그 뒤에 ## 장이 있을 때만(종전엔 장 「Ⅰ」이 됐다). h1 이 여럿이거나 ## 이 없으면 -1(h1 은 종전대로 장).
 */
export function gaejosikTitleH1(blocks: MdBlock[], g: ResolvedGongmun): number {
  const h1 = blocks.findIndex((b) => b.type === "heading" && (b.level ?? 1) === 1)
  if (g.cover || h1 < 0) return h1
  if (!g.bodyTitleBox || blocks.findIndex((b) => b.type === "heading") !== h1) return -1
  const later = blocks.slice(h1 + 1).filter((b) => b.type === "heading")
  return later.some((b) => (b.level ?? 1) === 2) && !later.some((b) => (b.level ?? 1) === 1) ? h1 : -1
}

export function planGaejosikSummary(blocks: MdBlock[], g: ResolvedGongmun, bodyWidth: number): GaejosikSummaryPlan | null {
  if (g.preset !== "gaejosik") return null
  let text = g.summary ? polishGongmunText(g.summary) : ""
  let quoteIdx = -1
  const h1 = gaejosikTitleH1(blocks, g)
  if (!text && h1 >= 0) {
    const meta = coverMetaBlocks(blocks, h1, g)
    const at = h1 + 1 + (meta.date !== undefined ? 1 : 0) + (meta.org !== undefined ? 1 : 0)
    const next = h1 >= 0 ? blocks[at] : undefined
    if (next?.type === "blockquote" && next.text?.trim()) { text = next.text; quoteIdx = at }
  }
  const paras = text.split("\n").map((l) => l.trim().replace(/^[□■○ㅇ◦●\-–ㆍ·•]\s*/u, "")).filter(Boolean)
  if (!paras.length) return null
  const width = bodyWidth - 566
  const avail = width - 2 * SUMMARY_CELL_MARGIN - 2 * SUMMARY_PAD
  const height = g.bodyHeight
  const pt = height / 100
  // 한 문단이면 꼬리 고아 줄을 장평·자간으로 끌어올린다(보고서 요약박스와 같음). 여러 문단은 charPr 하나라 100%
  const f = paras.length === 1 ? fitParagraph(stripInline(paras[0]), GJ_SUMMARY_FONT, pt, avail, avail) : null
  const ratio = f?.ratio ?? 100, spacing = f?.spacing ?? 0
  const faceClass = faceClassForGen(GJ_SUMMARY_FONT)
  const lines = paras.reduce((n, p) => n + simulateWrap(stripInline(p), avail * 0.995, avail * 0.995, height, ratio, "keep", { faceClass, spacingPct: spacing }).lines, 0)
  return { paras, quoteIdx, height, ratio, spacing, lines, width, warnings: summaryWarnings(paras.join("\n"), lines) }
}

/** 요약 상자 1×1 — #DFE6F7 음영·0.4mm 검정 테두리, 한컴돋움 굵게 양쪽 160% (보고서 요약박스 실측) */
export function buildGaejosikSummary(plan: GaejosikSummaryPlan, charPrId: number, bfReg: TableBfRegistry, bodyWidth: number): string {
  const bf = bfReg.get({ t: "thick", b: "thick", l: "thick", r: "thick", fill: "#DFE6F7" })
  const pad = SUMMARY_CELL_MARGIN + SUMMARY_PAD
  const paras = plan.paras.map((p) => `<hp:p paraPrIDRef="${PARA_NORMAL}" styleIDRef="0">${generateRuns(p, charPrId, () => charPrId)}</hp:p>`).join("")
  const h = plan.lines * Math.round(plan.height * 1.6) + 280 + 600
  const tcXml = `<hp:tc name="__kordoc_summary" header="0" hasMargin="1" protect="0" editable="1" dirty="0" borderFillIDRef="${bf}">`
    + `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="CENTER" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${paras}</hp:subList>`
    + `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/>`
    + `<hp:cellSz width="${plan.width}" height="${h}"/>`
    + `<hp:cellMargin left="${pad}" right="${pad}" top="${SUMMARY_CELL_MARGIN}" bottom="${SUMMARY_CELL_MARGIN}"/>`
    + `</hp:tc>`
  return `<hp:p paraPrIDRef="${PARA_NORMAL}" styleIDRef="0"><hp:run charPrIDRef="${CHAR_NORMAL}">${table([tcXml], plan.width, h, 1, 1, bodyWidth)}</hp:run></hp:p>`
}

// ─── 절 띠·표 캡션·단위·자료 줄 ────────────────────────

/** 장 안 번호 절 — `### 1. 제목`(번호 없는 ### 은 종전대로 □) */
const GJ_SECTION_RE = /^(\d{1,2})[.)]\s+(\S.*)$/
/** 절 번호와 제목. 날짜로 시작하는 ### ("### 10. 28. 준비 회의")은 월이 번호칸으로 갈라지지 않게 절이 아니다 */
export function gjSection(text: string): [num: string, title: string] | null {
  const m = leadsWithDate(text) ? null : GJ_SECTION_RE.exec(text)
  return m && [m[1], m[2]]
}
/** 표 캡션 — 「< 제목 >」(실측 202건/63문서, 꺾쇠 안 공백 없는 꼴 84건). 전각 ＜ ＞ 도 받는다 */
export const GJ_CAPTION_RE = /^[<＜]\s*[^<>＜＞]{1,60}?\s*[>＞]$/
/** 단위 줄 — 「(단위: 억원)」(실측 183건/35문서, 오른쪽 180건) */
export const GJ_UNIT_RE = /^\(\s*단위\s*[:：]/
/** 표 바로 뒤 출처 줄 — 「자료 : …」「출처: …」「※ 출처 : …」 */
export const GJ_SOURCE_RE = /^(?:※\s*)?(?:자료|출처)\s*[:：]/

/** 개조식 추가 글자 모양 id — 절 띠 번호·표 캡션·단위 줄(쓰일 때만 헤더에 낸다) */
export interface GaejosikExtraChars { sectionNum: number; caption: number; unit: number }

/** 원고에 절 띠·캡션·단위 줄이 있는지 — 없으면 추가 글자 모양을 내지 않는다(기존 산출물 불변) */
export function gaejosikNeedsExtraChars(blocks: MdBlock[]): boolean {
  return blocks.some((b) => (b.type === "heading" && b.level === 3 && gjSection((b.text || "").trim()))
    || (b.type === "paragraph" && (GJ_CAPTION_RE.test((b.text || "").trim()) || GJ_UNIT_RE.test((b.text || "").trim()))))
}

/**
 * 절 띠 — 장(Ⅰ) 안 번호 절. 코퍼스 실측(□ 문서 300건 중 26건 156개, 로마 장 보고서 34건 중 11건이 이 꼴):
 * 1×3 [번호칸 약 10mm 진한 채움·흰 글자 HY헤드라인M 16(37건)][간격 2mm(47건)][제목칸 채움 없음(114/156)·아래 실선 0.5mm(64건)],
 * 제목 HY헤드라인M 16. 번호칸 채움은 같은 문서 장 머리 남색 #193AAA (실측 진한 채움 #231E7E·#333399·#3057B9·#203A7B 10건)
 */
export function buildGaejosikSection(num: string, title: string, bodyWidth: number, bfReg: TableBfRegistry, numChar: number, titleChar: number): string {
  const w = bodyWidth - 566, numW = 2835, gapW = 567, titleW = w - numW - gapW, h = 2551
  const none = bfReg.get({ t: "none", b: "none", l: "none", r: "none" })
  const fill = bfReg.get({ t: "none", b: "none", l: "none", r: "none", fill: "#193AAA" })
  const under = bfReg.get({ t: "none", b: ["0.5 mm", "#000000"], l: "none", r: "none" })
  const numPara = `<hp:p paraPrIDRef="${GONGMUN_CENTER}" styleIDRef="0"><hp:run charPrIDRef="${numChar}"><hp:t>${escapeTextXml(num)}</hp:t></hp:run></hp:p>`
  const titlePara = `<hp:p paraPrIDRef="${PARA_NORMAL}" styleIDRef="0"><hp:run charPrIDRef="${titleChar}"><hp:t> ${escapeTextXml(title)}</hp:t></hp:run></hp:p>`
  const row = cell({ bf: fill, col: 0, w: numW, h, paras: numPara })
    + cell({ bf: none, col: 1, w: gapW, h })
    + cell({ bf: under, col: 2, w: titleW, h, paras: titlePara, name: "__kordoc_h3n" })
  return `<hp:p paraPrIDRef="${GJ_PARA_CHAPTER}" styleIDRef="0"><hp:run charPrIDRef="${CHAR_NORMAL}">${table([row], w, h, 3, 1, bodyWidth)}</hp:run></hp:p>`
}

// ─── 장 헤더 표 ─────────────────────────────────────

/** chapterFit 제목 칸 여유 — 셀 안 여백(141×2) + 폭표 오차로 한 글자가 꺾이지 않게 둔 조판 여유 */
const CHAPTER_FIT_PAD = 282 + 300

/**
 * 장 헤더 — [Ⅰ(흰 글자·파랑 음영)] [간격(좌선)] [제 목(회색 상하선·연회색 음영)]
 * 1×3 표, 실측 기하. n은 1-based 장 번호.
 * chapterFit 이면 제목 칸을 글자 실폭(앞 공백만큼 뒤 여백 포함)에 맞추되 본문 폭 제목 칸을 넘지 않는다.
 */
export function buildGaejosikChapter(n: number, title: string, gongmun?: ResolvedGongmun, bodyWidth: number = GAEJOSIK_BASE_WIDTH, srcLevel: number = 2): string {
  // 행높이는 chapter 크기에, 폭은 본문폭에 비례 스케일 (A3 기하연동 + margins 대응)
  const g = gongmun ? chapterGeom(gongmun.bodyHeight, gongmun.sizes, bodyWidth) : chapterGeom(1500, {}, bodyWidth)
  const titleW = gongmun?.chapterFit
    ? Math.min(g.titleW, Math.ceil(measureTextWidth(` ${title} `, gaejosikSizes(gongmun.bodyHeight, gongmun.sizes).chapter, 100,
      { faceClass: faceClassForGen(gongmun.fonts.heading ?? "HY헤드라인M") })) + CHAPTER_FIT_PAD)
    : g.titleW
  const numPara = `<hp:p paraPrIDRef="${GONGMUN_CENTER}" styleIDRef="0"><hp:run charPrIDRef="${GJ_CHAR_CHAPTER_NUM}"><hp:t>${chapterRoman(n)}</hp:t></hp:run></hp:p>`
  const titlePara = `<hp:p paraPrIDRef="${PARA_NORMAL}" styleIDRef="0"><hp:run charPrIDRef="${GJ_CHAR_CHAPTER_TITLE}"><hp:t> ${escapeTextXml(title)}</hp:t></hp:run></hp:p>`
  // 왕복 채널 (P2) — 제목 셀에 원본 헤딩 레벨 마커. 재파싱 시 장식표 대신 헤딩으로 복원
  const row = cell({ bf: GJ_BF_CHAPTER_NUM, col: 0, w: g.numW, h: g.rowH, paras: numPara })
    + cell({ bf: GJ_BF_CHAPTER_GAP, col: 1, w: g.gapW, h: g.rowH })
    + cell({ bf: GJ_BF_CHAPTER_TITLE, col: 2, w: titleW, h: g.rowH, paras: titlePara, name: `__kordoc_h${Math.min(Math.max(srcLevel, 1), 6)}` })
  const tbl = table([row], g.numW + g.gapW + titleW, g.rowH, 3, 1, bodyWidth, g.numW + g.gapW + g.titleW)
  return `<hp:p paraPrIDRef="${GJ_PARA_CHAPTER}" styleIDRef="0"><hp:run charPrIDRef="${CHAR_NORMAL}">${tbl}</hp:run></hp:p>`
}
