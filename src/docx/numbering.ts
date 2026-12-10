/**
 * DOCX 번호 매기기 라벨 — w:lvlText("%1."·"%1.%2"·"[%1]"·"보기") 와 수준별 카운터로 실제 번호를 만든다.
 * 종전엔 번호 목록을 모두 마크다운 "1." 로 냈다: 참고문헌 "[3] ISO 233" 이 "1. ISO 233" 이 되고, 번호 매긴 제목("5.1 개요")은 번호를 잃었다.
 * 카운터는 abstractNum 마다 하나다 — 같은 모양을 쓰는 numId 들은 번호를 잇는다(kats: 첫 제목만 번호 28, 나머지는 스타일 번호 20 인데
 * PDF 는 1·2·3 으로 잇는다). startOverride 가 걸린 numId 는 처음 쓰일 때 그 수준을 다시 센다.
 * 상위 수준이 나오면 기본적으로 더 깊은 수준을 다시 센다. w:lvlRestart=0 수준의 startOverride 는 그 수준을 처음 셀 때 적용한다.
 */

import { formatNumber, type NumFmt } from "../hwp5/numbering.js"

export interface LevelDef {
  numFmt: string; lvlText: string; start: number
  /** 카운터를 나눠 쓰는 목록(abstractNumId) — 없으면 numId */
  list?: string
  /** 이 numId 의 startOverride — 처음 쓰일 때 다시 센다 */
  restart?: boolean
  /** w:lvlRestart 값이 0 인 수준은 상위 수준이 나와도 번호를 잇는다 */
  continueAcrossHigherLevels?: boolean
}

/** w:numFmt → 번호 글꼴 (모르는 형식은 아라비아 숫자) */
const FMT: Record<string, NumFmt> = {
  upperRoman: "romanUpper", lowerRoman: "romanLower", upperLetter: "latinUpper", lowerLetter: "latinLower",
  ganada: "ganada", chosung: "jamo", decimalEnclosedCircle: "circled", koreanDigital: "hangulNum", ideographDigital: "hanjaNum",
}

const NATIVE_ONES = ["", "하나", "둘", "셋", "넷", "다섯", "여섯", "일곱", "여덟", "아홉"]
const NATIVE_TENS = ["", "열", "스물", "서른", "마흔", "쉰", "예순", "일흔", "여든", "아흔"]
const HANJA_DIGITS = "零一二三四五六七八九"

/** koreanLegal — 고유어 수사 하나·둘·셋 … 아흔아홉 (100 이상·0 은 아라비아 숫자) */
function koreanLegal(n: number): string {
  if (n < 1 || n > 99) return String(n)
  return NATIVE_TENS[Math.floor(n / 10)] + NATIVE_ONES[n % 10]
}

function format(n: number, numFmt: string): string {
  switch (numFmt) {
    case "decimalZero": return n < 10 ? `0${n}` : String(n)
    // ⑴~⒇ (U+2474~), ⒈~⒛ (U+2488~) — 20 을 넘으면 같은 모양의 괄호수·마침표수
    case "decimalEnclosedParen": return n >= 1 && n <= 20 ? String.fromCodePoint(0x2473 + n) : `(${n})`
    case "decimalEnclosedFullstop": return n >= 1 && n <= 20 ? String.fromCodePoint(0x2487 + n) : `${n}.`
    case "decimalFullWidth": return String(n).replace(/\d/g, d => String.fromCodePoint(0xff10 + Number(d)))
    case "koreanLegal": return koreanLegal(n)
    // Word 는 자리마다 한자 숫자를 쓴다 — 10 은 "一零"
    case "koreanDigital2": return String(n).replace(/\d/g, d => HANJA_DIGITS[Number(d)])
  }
  return formatNumber(n, FMT[numFmt] ?? ("digit" as NumFmt))
}

export class ListCounter {
  private readonly counts = new Map<string, Array<number | undefined>>()
  private readonly used = new Set<string>()
  private readonly usedContinuousOverrides = new Set<string>()

  /** numId·ilvl 문단 하나를 세고 라벨을 낸다 — 글머리표(bullet)는 null, 번호 없는 수준(none·빈 lvlText)은 "" */
  next(numId: string, ilvl: number, levels: Map<number, LevelDef>): string | null {
    const lv = levels.get(ilvl)
    if (lv?.numFmt === "bullet") return null
    const key = [...levels.values()].find(l => l.list !== undefined)?.list ?? numId
    const c = this.counts.get(key) ?? []
    if (!this.used.has(numId)) {
      this.used.add(numId)
      for (const [k, l] of levels) if (l.restart && !l.continueAcrossHigherLevels) c[k] = undefined
    }
    // 이 수준과 그 위 수준(라벨 "%2.%3" 이 가리킬 수 있다) 중 아직 적용하지 않은 연속 수준 startOverride
    for (let k = 0; k <= ilvl; k++) {
      const l = levels.get(k)
      if (!l?.restart || !l.continueAcrossHigherLevels) continue
      const overrideKey = `${numId}:${k}`
      if (!this.usedContinuousOverrides.has(overrideKey)) {
        this.usedContinuousOverrides.add(overrideKey)
        c[k] = undefined
      }
    }
    c[ilvl] = (c[ilvl] ?? (lv?.start ?? 1) - 1) + 1
    for (let k = ilvl + 1; k < c.length; k++) {
      if (!levels.get(k)?.continueAcrossHigherLevels) c[k] = undefined
    }
    this.counts.set(key, c)
    if (!lv || lv.numFmt === "none") return ""
    return lv.lvlText.replace(/%([1-9])/g, (_m, d: string) => {
      const k = Number(d) - 1
      return format(c[k] ?? levels.get(k)?.start ?? 1, levels.get(k)?.numFmt ?? "decimal")
    }).trim()
  }
}
