/**
 * 머리글·바닥글 제거(세 쪽 이상에서 되풀이되는 꼴)가 놓친 쪽 번호 줄 거르기: 쪽 위·아래 가장자리 띠에 홀로 선 "3"·"- 3"·"3 / 12" 문단.
 * 종전엔 꼴만 보고 지워 본문 숫자가 경고 없이 빠졌다: 마크다운 정리는 "- 10023"(합격자 수험번호)·"9/15"(일정 날짜)·"-15"(측정값) 줄을 쪽 어디서든,
 * 가장자리 띠는 절 번호 "2 | 부서별 주요업무" 의 "2"(여수 업무계획 40쪽)와 네 자리 수험번호 명단의 쪽 끝 세 명을 지웠다.
 * 쪽과 함께 느는 수만 쪽 번호로 본다. 근거가 없으면 글로 남긴다
 */

import type { IRBlock } from "../types.js"

/** "3", "- 3", "3 / 12": 양쪽 줄표 "- 3 -" 는 마크다운 정리(cleanPdfText)가 뺀다 */
const PAGE_NUMBER_LINE = /^(?:[-–—]\s*)?(\d{1,4})(?:\s*\/\s*(\d{1,4}))?$/
const EDGE = 0.1

interface Candidate { block: IRBlock; page: number; band: "top" | "bottom" | "middle" | "unknown"; value: number; total?: number; plain: boolean; cy: number; h: number; x1: number; x2: number }

/** 쪽 번호 줄을 뺀 블록 목록. pageCount 는 문서 전체 쪽 수 */
export function dropPageNumberLines(blocks: IRBlock[], pageHeights: Map<number, number>, pageCount: number, watermarks?: ReadonlyMap<number, IRBlock>): IRBlock[] {
  const body = watermarks?.size ? blocks.filter(b => watermarks.get(b.pageNumber ?? 0) !== b) : blocks
  const all: Candidate[] = []
  for (const block of body) {
    const m = block.type === "paragraph" || block.type === "list" ? PAGE_NUMBER_LINE.exec(block.text?.trim() ?? "") : null
    if (!m) continue
    const page = block.pageNumber ?? 0, ph = pageHeights.get(page), b = block.bbox
    const band = !b || !ph ? "unknown" : b.y <= ph * EDGE ? "bottom" : b.y + b.height >= ph * (1 - EDGE) ? "top" : "middle"
    all.push({ block, page, band, value: +m[1], total: m[2] ? +m[2] : undefined, plain: /^\d+$/.test(m[0]),
      cy: b ? b.y + b.height / 2 : 0, h: b?.height ?? 0, x1: b?.x ?? 0, x2: b ? b.x + b.width : 0 })
  }
  const edge = all.filter(c => c.band !== "middle")
  if (!edge.length) return blocks
  // 쪽과의 차이가 같은 쪽이 그 띠에 숫자 줄이 있는 쪽의 반을 넘으면 쪽과 함께 는다(번호를 새로 시작하는 문서는 셋 이상·1/3 이상). 절 번호 "2"·"7"·"2"·"5"
  // 도 어쩌다 두 쪽은 차이가 같다
  const pagesOf = new Map<string, Set<number>>()
  const key = (c: Candidate) => `${c.band}:${c.value - c.page}:${c.total ?? ""}`
  for (const c of edge) for (const k of [c.band, key(c)]) (pagesOf.get(k) ?? pagesOf.set(k, new Set()).get(k)!).add(c.page)
  const runs = (c: Candidate, min: number) => {
    const same = pagesOf.get(key(c))!.size, n = pagesOf.get(c.band)!.size
    return same >= min && (same * 2 > n || (same >= 3 && same * 3 >= n))
  }
  const near = (a: Candidate, b: Candidate, lines: number) => a !== b && a.page === b.page && Math.abs(a.cy - b.cy) <= lines * Math.max(a.h, b.h)
  // 명단·눈금의 한 줄인가: 세 줄 높이 안에 가로로 겹친 다른 숫자 줄이 있다
  const listed = (c: Candidate) => all.some(o => near(o, c, 3) && Math.min(c.x2, o.x2) > Math.max(c.x1, o.x1))
  // 절 제목의 번호인가: 같은 줄 오른쪽에 그 쪽에만 있는 글이 있다("1 | 재활용 활성화", "2 | 안전 점검". 절마다 한 쪽이면 쪽 번호처럼 는다). 되풀이 머리글
  // 옆 번호("2 업무편람")는 쪽 번호다
  const shape = (b: IRBlock) => b.text?.trim().replace(/\d+/g, "#") ?? ""
  const titlePages = new Map<string, Set<number>>()
  for (const b of body) if (b.text && b.pageNumber) (titlePages.get(shape(b)) ?? titlePages.set(shape(b), new Set()).get(shape(b))!).add(b.pageNumber)
  const titled = (c: Candidate) => body.some(b => b.pageNumber === c.page && !!b.bbox && b.bbox.x >= c.x2 && /\p{L}/u.test(b.text ?? "") &&
    Math.abs(b.bbox.y + b.bbox.height / 2 - c.cy) <= 0.5 * Math.max(c.h, b.bbox.height) && titlePages.get(shape(b))!.size === 1)
  const drop = new Set<IRBlock>()
  for (const c of edge) {
    // 한 쪽에만 있으면 그 쪽 차례와 같은 수(총 쪽수까지 적었으면 그것도)일 때만
    const own = c.value === c.page && (c.total === undefined ? c.plain && !listed(c) : c.total === pageCount)
    if (runs(c, own ? 1 : 2) && !(c.band === "top" && c.plain && titled(c))) drop.add(c.block)
  }
  // 쪽 번호 바로 옆의 총 쪽수 ("10" 과 "15", 시험지는 반 줄 내려 비스듬히). 위아래로 겹치거나 떨어진 숫자는 쪽 끝까지 내려온 명단의 끝줄이다
  const beside = (a: Candidate, b: Candidate) => { const gap = Math.max(a.x1 - b.x2, b.x1 - a.x2); return gap >= 0 && gap <= 3 * Math.max(a.h, b.h) }
  for (const c of edge) if (c.plain && c.value >= c.page && edge.some(o => drop.has(o.block) && o.band === c.band && near(o, c, 2) && beside(o, c))) drop.add(c.block)
  return drop.size ? blocks.filter(b => !drop.has(b)) : blocks
}
