/** OCR 숫자 다시 읽기 판정(engine.ts 에서 나눔): 천 단위 묶음이 틀린 수, 숫자 하나뿐인 글, 소수·숫자 쌍 */

import { restoreSymbols } from "./postprocess.js"

/** 천 단위 쉼표로 묶인 수 가운데 자릿수가 어긋난 것이 있는가 — 첫 묶음 1~3자리, 쉼표 뒤 3자리 ("1,234" 바름, "37,369,00"·"302543,00"·"102,260,,00" 틀림) */
export function badThousands(text: string): boolean {
  for (const m of text.matchAll(/(?<![\d.,])\d+(?:,\d*)*,\d+(?![\d,])/g)) {
    const [head, ...rest] = m[0].split(",")
    if (head.length > 3 || rest.some(g => g.length !== 3)) return true
  }
  return false
}
/** 수 하나만 든 글 — 부호·괄호, 소수("2,51.8" 면적), 금액 단위 꼬리("67,05,00,000원"·"1,234명"·"12%")까지. 단위째 읽힌 기금운용계획 금액 열이 재인식에서 빠졌다(관보) */
export function singleNumberText(text: string): boolean {
  return /^[-−(△▲]?\d[\d,]*(?:\.\d+)?\)?\s?(?:[가-힣]{1,2}|%)?$/.test(text.trim())
}
/**
 * 숫자 재인식 결과 반영 — 숫자 밖 글자가 같으면 다시 읽은 글 그대로, 다르면 원래 글의 수만 다시 읽은 수로 바꾼다(수가 하나씩일 때).
 * 늘려 읽으면 칸 테두리를 "|"·"]" 로 붙여 읽거나 앞 "△" 를 빠뜨려(관보 기금 금액 "△19,454,00,000원" → "19,454,000,000원") 버려졌다
 */
/** 수 짝("12.1/18.1", 기온 최저/최고) */
export const NUMBER_PAIR = /^[-−]?\d+(?:\.\d+)?\/[-−]?\d+(?:\.\d+)?$/
export const DECIMAL_PAIR = /^[-−]?\d+\.\d+\/[-−]?\d+\.\d+$/
/**
 * 점이 빠진 수 짝의 재인식 결과 반영 — 다시 읽은 글이 양쪽 다 소수이고, 원래 숫자를 차례로 품으며, 숫자가 하나까지만 늘었을 때만
 * ("121/18.1" → "12.1/18.1", "31/1.8" → "3.1/11.8")
 */
export function rereadDecimalPair(original: string, reread: string): string | null {
  const r = reread.trim()
  if (!DECIMAL_PAIR.test(r)) return null
  const a = original.replace(/\D/g, ""), b = r.replace(/\D/g, "")
  let i = 0
  for (const ch of b) if (ch === a[i]) i++
  return i === a.length && b.length - a.length <= 1 ? r : null
}
export function rereadNumberText(original: string, reread: string): string | null {
  const skeleton = (t: string) => t.replace(/[\d,\s]/g, "")
  if (skeleton(reread) === skeleton(original)) return restoreSymbols(reread.trim())
  const num = (t: string) => t.match(/\d[\d,]*\d|\d/g) ?? []
  const before = num(original), after = num(reread)
  if (before.length !== 1 || after.length !== 1) return null
  // 붙어 읽힌 같은 숫자를 되살리는 재인식이라 자릿수가 늘고 원래 숫자를 차례로 품어야 한다 — "0,05" 가 "5" 로 바뀌었다(ODL 027 차트 눈금)
  const a = before[0].replace(/,/g, ""), b = after[0].replace(/,/g, "")
  let i = 0
  for (const ch of b) if (ch === a[i]) i++
  return b.length > a.length && i === a.length ? original.replace(before[0], after[0]) : null
}
