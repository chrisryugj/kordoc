/**
 * 원고 글 앞 한글 한 글자 부호("가."·"가)"·"(가)")가 정말 법정 항목 부호인지. 아웃라인(v5·견본)과 리터럴 부호 재분류(개조식·보도자료)가 같이 쓴다.
 * "(주) ○○산업"·"(사) ○○문화원"·"월) 10:00"·"네. 확인 후 …" 도 같은 꼴이라 부호로 읽으면 글자가 지워진다(계약 상대 이름·요일이 사라졌다).
 */
import { hangulOrdinal } from "../shared/numbering.js"

// 정규 시퀀스(초성 14 × 단모음 6 = 84자)의 순번
const ORDINAL = new Map(Array.from({ length: 84 }, (_, i) => [hangulOrdinal(i), i]))

/**
 * 원고에서 법정 부호로 인정하는 한글 부호 모음("가."·"(나)" 꼴째). 부호는 가·나·다 차례로 이어지므로, 원고에 있는 같은 꼴 부호가
 * "가" 부터 끊기지 않고 이어질 때만 부호다(굵게 쓴 "**가. 목적**" 도 센다). "가" 가 표 안에 있는 원고처럼 앞이 빠졌으면 가~하 안에서 셋 이상
 * 이어져야 한다. 이웃 하나만 보면 우연히 이웃한 낱말 "(우) 05000"·"(주) ○○산업", "자. …"·"아. …" 가 57·58째, 9·8째 항목이 됐다
 */
export function legalHangulMarkers(texts: Iterable<string>): Set<string> {
  const seen = new Map<string, { i: number; open: string; close: string }>()
  for (const t of texts) {
    const m = /^[\s　]*(?:\*\*|__)?(\(?)([가-힣])([.)])\s/.exec(t)
    const i = m ? ORDINAL.get(m[2]) : undefined
    if (m && i !== undefined && (!m[1] || m[3] === ")")) seen.set(m[1] + m[2] + m[3], { i, open: m[1], close: m[3] })
  }
  return new Set([...seen].filter(([, { i, open, close }]) => {
    let from = i, to = i
    while (from > 0 && seen.has(open + hangulOrdinal(from - 1) + close)) from--
    while (to < 13 && seen.has(open + hangulOrdinal(to + 1) + close)) to++
    return from === 0 || (i < 14 && to - from >= 2)
  }).map(([k]) => k))
}

/** 숫자 부호 갈래 — "3." → "1.", "2)" → "1)", "②" → "①", "나." → "가.", "(나)" → "(가)" */
export function numberClass(marker: string): string {
  return marker.replace(/\d{1,2}/, "1").replace(/[가-힣]/, "가").replace(/[①-⑳]/u, "①").replace(/[㉮-㉻]/u, "㉮")
}

/** 원고 부호가 나타내는 순번(1부터): "3." → 3, "(다)" → 3, "③"·"㉰" → 3. 순번이 없는 부호("-")는 undefined */
export function markerOrdinal(marker: string | undefined): number | undefined {
  const m = marker ? /(\d+)|([가-힣])|([①-⑳㉑-㉟㊱-㊿㉮-㉻])/u.exec(marker) : null
  if (!m) return undefined
  if (m[1]) return Number(m[1])
  if (m[2]) { const i = ORDINAL.get(m[2]); return i === undefined ? undefined : i + 1 }
  const c = m[3].codePointAt(0)!
  return c >= 0x326e && c <= 0x327b ? c - 0x326e + 1 : c >= 0x32b1 ? c - 0x32b1 + 36 : c >= 0x3251 ? c - 0x3251 + 21 : c - 0x2460 + 1
}
