/** 페이지/섹션 범위 파싱 유틸리티 */

import { KordocError } from "./utils.js"

/**
 * 쪽 지정 글의 조각 하나: "5"·"1-3"·"1~3"·"1–3"(반각 대시)·"1—3"·"1-3쪽"·"3쪽". 숫자 뒤에 "쪽"·"페이지" 는 붙여도 된다.
 * 종전엔 "a-b" 꼴이 아닌 조각을 parseInt 로 읽어 "1~3"·"1–3"·"1-3쪽" 이 경고 없이 1쪽만이었다
 */
const PART_RE = /^(\d+)\s*(?:쪽|페이지)?(?:\s*[-~～〜–—]\s*(\d+)\s*(?:쪽|페이지)?)?$/

/** 쪽 지정 글을 [시작, 끝] 조각으로. 빈 조각(쉼표 뒤 공백)은 건너뛰고, 읽지 못한 조각이 있으면 KordocError */
function stringParts(spec: string): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (const part of spec.split(",")) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const m = PART_RE.exec(trimmed)
    if (!m) {
      const where = trimmed === spec.trim() ? `"${trimmed}"` : `"${spec}" 의 "${trimmed}"`
      throw new KordocError(`쪽 범위 ${where} 를 읽지 못했습니다. "1-3, 5" 처럼 쪽 번호와 붙임표(-)나 물결표(~), 쉼표로 적으세요`)
    }
    const start = parseInt(m[1], 10)
    out.push([start, m[2] === undefined ? start : parseInt(m[2], 10)])
  }
  return out
}

/** 쪽 지정 글이 읽을 수 없으면 할 일을 적은 문장, 읽을 수 있으면(숫자·배열 포함) null. parse·렌더·CLI·MCP 가 처음에 거절할 때 쓴다 */
export function pageRangeError(spec: unknown): string | null {
  if (typeof spec !== "string") return null
  try {
    stringParts(spec)
    return null
  } catch (err) {
    return (err as Error).message
  }
}

/**
 * 페이지 범위 지정을 1-based Set<number>로 변환.
 *
 * @param spec - 5 또는 [1,2,3] 또는 "1-3"·"1~3"·"1-3쪽" 또는 "1,3,5-7". 읽지 못한 조각이 든 글은 KordocError
 * @param maxPages - 최대 페이지 수 (클램핑 상한)
 * @returns 1-based 페이지 번호 Set
 */
export function parsePageRange(spec: number | number[] | string, maxPages: number): Set<number> {
  const result = new Set<number>()
  if (maxPages <= 0) return result
  // 쪽 하나를 숫자로(pages: 5). 종전엔 배열·문자열만 보아 있는 쪽인데도 빈 결과였다
  if (typeof spec === "number") spec = [spec]

  if (Array.isArray(spec)) {
    for (const n of spec) {
      const page = Math.round(n)
      if (page >= 1 && page <= maxPages) result.add(page)
    }
    return result
  }

  if (typeof spec !== "string" || spec.trim() === "") return result

  for (const [from, to] of stringParts(spec)) {
    const start = Math.max(1, from)
    const end = Math.min(maxPages, to)
    for (let i = start; i <= end; i++) result.add(i)
  }

  return result
}

/**
 * 쪽 지정(parsePageRange 와 같은 문법)에서 작은 번호부터 n 쪽. 문서 쪽 수를 모를 때 쓴다(문서보다 큰 번호는 부르는 쪽이 거른다).
 * 큰 범위("1-100000")를 다 펼치지 않는다
 */
export function firstPages(spec: number | number[] | string, n: number): number[] {
  const got = new Set<number>()
  const add = (start: number, end: number): void => {
    const from = Math.max(1, start)
    for (let p = from; p <= end && p < from + n; p++) got.add(p)
  }
  if (typeof spec === "number") spec = [spec]
  if (Array.isArray(spec)) {
    for (const x of spec) add(Math.round(x), Math.round(x))
  } else if (typeof spec === "string") {
    for (const [from, to] of stringParts(spec)) add(from, to)
  }
  return [...got].sort((a, b) => a - b).slice(0, n)
}

/**
 * 파싱 상한 이후에 실제 문서 범위에 속하는 요청이 있는가. 경고용으로 전체 범위를 Set에 펼치면
 * 페이지 상한을 우회해 거대한 범위만큼 메모리를 쓰므로 구간 교차만 검사한다.
 * 배열의 Math.round 등 parsePageRange의 문법은 그대로 따른다.
 */
export function hasRequestedPagesAfter(spec: number | number[] | string, maxParsed: number, total: number): boolean {
  if (total <= 0 || total <= maxParsed) return false
  if (typeof spec === "number") spec = [spec]
  const beyond = (page: number): boolean => page >= 1 && page <= total && page > maxParsed
  if (Array.isArray(spec)) return spec.some(n => beyond(Math.round(n)))
  if (typeof spec !== "string" || spec.trim() === "") return false

  for (const [from, to] of stringParts(spec)) {
    const start = Math.max(1, from, Math.floor(maxParsed) + 1)
    const end = Math.min(total, to)
    if (start <= end) return true
  }
  return false
}
