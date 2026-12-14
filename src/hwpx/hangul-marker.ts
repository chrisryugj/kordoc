/**
 * 원고 글 앞 한글 한 글자 부호("가."·"가)"·"(가)")가 정말 법정 항목 부호인지 — 아웃라인(v5·견본)과 리터럴 부호 재분류(개조식·보도자료)가 같이 쓴다.
 * "(주) ○○산업"·"(사) ○○문화원"·"월) 10:00"·"네. 확인 후 …" 도 같은 꼴이라 부호로 읽으면 글자가 지워진다(계약 상대 이름·요일이 사라졌다).
 */
import { hangulOrdinal } from "../shared/numbering.js"

// 정규 시퀀스(초성 14 × 단모음 6 = 84자)의 순번
const ORDINAL = new Map(Array.from({ length: 84 }, (_, i) => [hangulOrdinal(i), i]))

/**
 * 원고에서 법정 부호로 인정하는 한글 부호 모음("가."·"(나)" 꼴째). 부호는 가·나·다 차례로 이어지므로 "가" 이거나
 * 같은 꼴의 바로 앞·뒤 부호가 원고에 함께 있을 때만 부호다. "(사)" 는 "(바)" 나 "(아)" 가 있을 때만 일곱째 항목이다
 */
export function legalHangulMarkers(texts: Iterable<string>): Set<string> {
  const seen = new Map<string, { i: number; open: string; close: string }>()
  for (const t of texts) {
    const m = /^[\s　]*(\(?)([가-힣])([.)])\s/.exec(t)
    const i = m ? ORDINAL.get(m[2]) : undefined
    if (m && i !== undefined && (!m[1] || m[3] === ")")) seen.set(m[1] + m[2] + m[3], { i, open: m[1], close: m[3] })
  }
  return new Set([...seen].filter(([, { i, open, close }]) =>
    i === 0 || seen.has(open + hangulOrdinal(i - 1) + close) || (i < 83 && seen.has(open + hangulOrdinal(i + 1) + close))).map(([k]) => k))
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
