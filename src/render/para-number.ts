/**
 * 문단 머리(글머리표·문단 번호·개요 번호)의 글과 자리 — reflow(앞머리 폭)와 그리기가 같은 번호와 폭을 쓴다.
 * 번호 정의의 수준별 머리(`^1.`·`(^3)`)에서 ^N 자리에 N 수준 번호를 그 수준 형식(numFormat)으로 넣는다.
 * 번호는 문서 순서로 센다 — 어떤 수준이 나오면 그 수준이 하나 늘고 더 깊은 수준은 처음부터 다시 센다.
 */

import type { HeadLook, NumberHead, NumberHeads, RenderBorderFill, RenderCharStyle, RenderParaGeom } from "./head-styles.js"
import { findFirst } from "./para-model.js"
import { glyphWidth } from "./reflow-glyph.js"
import { formatNumber, formatHwpNumber, numberCounts, expandLevelPath } from "../hwp5/numbering.js"
import { CIRCLED_HANJA_DIGITS, GAPEUL_HANGUL, GAPEUL_HANJA } from "../shared/numbering.js"

/** 번호 정의 id → 수준별로 몇 번째인가(1부터 수준 인덱스, 시작 번호를 더하기 전. numberCounts) */
export type NumberCounters = Map<string, number[]>

const HANGUL_JAMO = "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ"

function roman(n: number): string {
  const t: Array<[number, string]> = [[1000, "M"], [900, "CM"], [500, "D"], [400, "CD"], [100, "C"], [90, "XC"], [50, "L"], [40, "XL"], [10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]]
  let s = ""
  for (const [v, r] of t) while (n >= v) { s += r; n -= v }
  return s
}

/** 번호 n(1부터)을 한컴 번호 형식으로 */
export function formatHeadNumber(n: number, format: string): string {
  const cyc = (set: string): string => set[(n - 1) % set.length]
  // 번호 0 이하(시작 번호 0): 파서 formatNumber 처럼 아라비아 숫자, 한글·한자 숫자는 "영"·"零"
  if (n < 1 && format !== "HANGUL_PHONETIC" && format !== "IDEOGRAPH") return String(n)
  switch (format) {
    // 하 다음은 거(가~하를 ㅏ·ㅓ·ㅗ… 차례로), 84번째 히 다음은 가, ⑳ 다음은 ①(파서와 같은 formatHwpNumber)
    case "HANGUL_SYLLABLE": return formatHwpNumber(n, "ganada")
    case "HANGUL_JAMO": return cyc(HANGUL_JAMO)
    case "CIRCLED_DIGIT": return formatHwpNumber(n, "circled")
    case "CIRCLED_HANGUL_SYLLABLE": return String.fromCodePoint(0x326e + (n - 1) % 14)
    case "CIRCLED_HANGUL_JAMO": return String.fromCodePoint(0x3260 + (n - 1) % 14)
    case "LATIN_SMALL": return String.fromCharCode(0x61 + (n - 1) % 26)
    case "LATIN_CAPITAL": return String.fromCharCode(0x41 + (n - 1) % 26)
    case "ROMAN_SMALL": return roman(n).toLowerCase()
    case "ROMAN_CAPITAL": return roman(n)
    case "CIRCLED_LATIN_CAPITAL": return String.fromCodePoint(0x24b6 + (n - 1) % 26)
    case "CIRCLED_LATIN_SMALL": return String.fromCodePoint(0x24d0 + (n - 1) % 26)
    // 한글 숫자(일·십·십일)·한자 숫자(一·十·十一)는 열을 넘어도 단위로 센다(종전 IDEOGRAPH 는 11부터 "11")
    case "HANGUL_PHONETIC": return formatNumber(n, "hangulNum")
    case "IDEOGRAPH": return formatNumber(n, "hanjaNum")
    // 원 한자 숫자·갑을병·甲乙丙. 열 개를 다 쓰면 처음으로 돌아간다(계 다음 갑)
    case "CIRCLED_IDEOGRAPH": return cyc(CIRCLED_HANJA_DIGITS)
    case "DECAGON_CIRCLE": return cyc(GAPEUL_HANGUL)
    case "DECAGON_CIRCLE_HANJA": return cyc(GAPEUL_HANJA)
    default: return String(n)
  }
}

/** 줄 앞에 찍는 문단 머리. cells 는 예약 폭(useInstWidth="0")이 차지하는 반각 칸 수, latinDot 은 "•" 를 영문 칸 글꼴로 찍는 번호 머리 */
export interface ParaHead extends HeadLook { ch: string; cells?: number; image?: RenderBorderFill; mark?: string; latinDot?: boolean }

/** 머리 글자의 글자 모양. 번호·개요 머리의 "•" 는 기호 칸이 아니라 영문 칸 HFT 글꼴로 찍힌다
 *  (rhwp issue8483 report: 한컴 2024 PDF 의 개요 머리 "•" 는 HCI Poppy 0.462em. 같은 글꼴 짝의 본문 "•" 는 한양신명조 1em) */
export const headStyle = (head: ParaHead, st: RenderCharStyle): RenderCharStyle => head.latinDot && st.latin?.hft ? { ...st, symbol: st.latin } : st

/** 예약 폭의 칸 수 — 반각 글자 1, 전각 글자 2(소프트 하이픈도 반각) */
const cellsOf = (t: string): number => { let n = 0; for (const c of t) n += c.codePointAt(0)! < 0x100 ? 1 : 2; return n }

const outlineIds = new WeakMap<Element, string>()
/** 문단이 속한 구역의 개요 번호 정의 id(secPr outlineShapeIDRef, 없으면 1. 파서와 같다) */
function outlineId(p: Element): string {
  let root = p
  for (let up = p.parentNode as Element | null; up && up.nodeType === 1; up = up.parentNode as Element | null) root = up
  let id = outlineIds.get(root)
  if (id === undefined) outlineIds.set(root, id = findFirst(root, "secPr")?.getAttribute("outlineShapeIDRef") || "1")
  return id
}

/** 문단 번호나 개요 번호의 정의. 개요는 구역이 가리키는 정의를 쓴다 */
function numberOf(geom: RenderParaGeom, p: Element): { id: string; level: number; heads: NumberHeads } | undefined {
  if (geom.number || !geom.outline) return geom.number
  const id = outlineId(p), heads = geom.outline.defs.get(id)
  return heads?.has(geom.outline.level) ? { id, level: geom.outline.level, heads } : undefined
}

/** 문단 하나의 머리. 번호 문단이면 그 수준 번호를 하나 늘린다. 머리가 없으면 undefined.
 *  형식 글이 빈 번호도 본문과의 거리는 차지한다(rhwp issue3460 한컴 2024 PDF: 왼쪽 여백 230 인 15pt 개요 문단이 거리 50% 만큼 더 들어간 980 에서 시작) */
export function nextParaHead(counters: NumberCounters, geom: RenderParaGeom | undefined, p: Element): ParaHead | undefined {
  if (!geom) return undefined
  if (geom.bullet) return geom.bullet.image || geom.bullet.useInstWidth === false ? { ...geom.bullet, cells: geom.bullet.image ? 2 : cellsOf(geom.bullet.ch) } : geom.bullet
  const num = numberOf(geom, p)
  if (!num) return undefined
  const cur = numberCounts(counters, num.id, num.level), head = num.heads.get(num.level)!
  cur[num.level] = (cur[num.level] ?? 0) + 1
  cur.length = num.level + 1 // 더 깊은 수준은 처음부터
  let cells = 0
  // 수준 숫자가 없는 ^ 는 찍지 않는다(한컴 PDF: 머리 "^  □" 문단이 "  □" 로 시작)
  const ch = expandLevelPath(head.text, num.level).split(/(\^(?:10|\d)?)/).map((t, i) => {
    if (i % 2 === 0) { cells += cellsOf(t); return t }
    if (t === "^") return ""
    const lv = Number(t.slice(1)), h: NumberHead | undefined = num.heads.get(lv)
    const n = formatHeadNumber((h?.start ?? 1) + Math.max((cur[lv] ?? 0) - 1, 0), h?.format ?? "DIGIT")
    cells += cellsOf(n.slice(0, 1)) // 번호는 자릿수와 상관없이 한 글자 몫
    return n
  }).join("")
  return { ...head, ch, ...(head.useInstWidth === false ? { cells } : {}), ...(ch.includes("•") ? { latinDot: true } : {}) }
}

/**
 * 머리가 차지하는 폭(글자 폭 + 너비 보정 + 본문과의 거리)과 그 안에서 머리 글자의 자리. st 는 머리의 글자 모양이다.
 * 예약 폭은 글꼴 폭·장평·자간과 상관없이 전각 1em·반각 0.5em 이다(한컴 PDF 글머리표 18종 1,145문단 가운데 1,117. 돋움체 "−" 는 0.5em 으로 찍히는데 본문은
 * 1em + 간격 뒤, 장평 95%·자간 −5% 도 1em). 번호는 형식 글자대로고 ^N 이 한 글자다(한컴 PDF: "^1" 20pt + 보정 2000 이 "1"·"10" 모두 30pt,
 * "0^1" 12pt + 50% 가 18pt, "^1." 10pt + 50% 가 "26." 도 장평 98% 도 15pt).
 * 폭은 0 아래로 내려가지 않는다(한컴 2024 PDF: 보정 −1000·거리 0 인 10pt 머리는 본문과 같은 자리)
 */
export function paraHeadWidth(head: ParaHead, st: RenderCharStyle): { w: number; at: number } {
  st = headStyle(head, st)
  let own = 0, last = 0
  if (head.cells !== undefined) own = head.cells * st.height / 2
  // 실제 폭: 마지막 글자 뒤에는 자간을 두지 않는다(한컴 PDF: 함초롬돋움 95%·−5% "1." 0.753em, 양재 튼튼B 90%·−5% "(가)" 1.46em)
  else for (const ch of head.ch) { const g = glyphWidth(ch, st); own += last + g.w - g.sp; last = g.sp }
  return {
    w: Math.max(0, own + head.widthAdjust + (head.offsetPct ? Math.trunc(st.height * head.offset / 100) : head.offset)),
    at: head.align === "RIGHT" ? head.widthAdjust : head.align === "CENTER" ? head.widthAdjust / 2 : 0,
  }
}

/**
 * 첫 줄과 둘째 줄부터 글이 시작하는 자리(왼쪽 여백 기준). 자동 내어쓰기 머리는 첫 줄이 들여쓰기와 머리 폭 가운데 큰 쪽에서 시작하고
 * 다음 줄은 거기서 들여쓰기를 뺀 자리다. 자동 내어쓰기가 아니면 첫 줄에만 들여쓰기와 머리 폭을 더한다
 * (한컴 2024 저장본·PDF 43문단: 보정·거리·들여쓰기 조합. 한컴 2022 저장본도 들여쓰기 295·머리 1356 을 더하지 않는다).
 * 들여쓰기나 내어쓰기를 빼면 줄 폭(lineW)이 1440(줄의 최소 폭) 보다 적게 남는 줄에는 그것을 두지 않는다. 글자 크기·정렬과는 상관없다
 * (한컴 저장본: 1492 가 남은 줄은 들여쓰고 1424 가 남은 줄은 들여쓰지 않는다. rhwp issue7816 표본의 한컴 2020 PDF: 1500 이 남으면
 * 들여쓰고 1050 이 남으면 왼쪽 끝에서 시작한다)
 */
export function lineLeads(intent: number, lineW: number, head: ParaHead | undefined, headW: number): { first: number; cont: number } {
  if (lineW - Math.abs(intent) < 1440) intent = 0
  if (!head?.autoIndent) return { first: Math.max(intent, 0) + headW, cont: Math.max(-intent, 0) }
  const first = Math.max(intent, headW)
  return { first, cont: first - intent }
}
