/**
 * DOCX 번호 매기기 라벨 — w:lvlText("%1."·"%1.%2"·"[%1]"·"보기") 와 수준별 카운터로 실제 번호를 만든다.
 * 종전엔 번호 목록을 모두 마크다운 "1." 로 냈다: 참고문헌 "[3] ISO 233" 이 "1. ISO 233" 이 되고, 번호 매긴 제목("5.1 개요")은 번호를 잃었다.
 * 카운터는 abstractNum 마다 하나다 — 같은 모양을 쓰는 numId 들은 번호를 잇는다(kats: 첫 제목만 번호 28, 나머지는 스타일 번호 20 인데
 * PDF 는 1·2·3 으로 잇는다). startOverride 가 걸린 numId 는 처음 쓰일 때 그 수준을 다시 센다.
 * 상위 수준이 나오면 기본적으로 더 깊은 수준을 다시 센다. w:lvlRestart=0 수준의 startOverride 는 그 수준을 처음 셀 때 적용한다.
 */

import { formatNumber, type NumFmt } from "../hwp5/numbering.js"
import {
  digitByDigit, HANGUL_DIGITS, HANJA_DIGITS, nativeKoreanNumber, cycleTable, tableOrDigits, CIRCLED_HANJA_DIGITS, GAPEUL_HANJA, ZODIAC_HANJA,
} from "../shared/numbering.js"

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
  ganada: "ganada", chosung: "jamo", decimalEnclosedCircle: "circled", koreanCounting: "hangulNum", ideographDigital: "hanjaNum",
  // ECMA-376 ST_NumberFormat 의 한자로 세는 형식(chineseCounting·japaneseCounting·taiwaneseCounting 류)은 一·十·十一 로 낸다.
  // 100 이상과 ...Thousand 형식은 아래 countingFormat. decimalEnclosedCircleChinese 는 명세에서 decimalEnclosedCircle 과 같다
  chineseCounting: "hanjaNum", chineseCountingThousand: "hanjaNum", japaneseCounting: "hanjaNum",
  taiwaneseCounting: "hanjaNum", taiwaneseCountingThousand: "hanjaNum", decimalEnclosedCircleChinese: "circled",
}

const HANJA_ONES = "零一二三四五六七八九"

/**
 * ECMA-376 ST_NumberFormat 의 규칙·예시:
 *  - chineseCounting·taiwaneseCounting: 99 까지 一·十·十一·九十九, 100 부터 자리마다(一〇〇·一〇一). 영은 〇(U+3007)·○(U+25CB)
 *  - chineseCountingThousand·taiwaneseCountingThousand: 단위(十·百·千·万/萬)로 세고 빈 자리는 零 하나(一百零五·一千零五·一万零五).
 *    10~19 는 一十·一十一(chinese)·十·十一(taiwanese)
 * japaneseCounting 은 명세 예시가 二十一 까지라 종전 한자 숫자(hanjaNum) 그대로. 0 이하·99999 넘는 번호도 hanjaNum
 */
function countingFormat(n: number, numFmt: string): string | undefined {
  if (n < 100 && (numFmt === "chineseCounting" || numFmt === "taiwaneseCounting")) return undefined
  if (numFmt === "chineseCounting") return digitByDigit(n, "〇" + HANJA_ONES.slice(1))
  if (numFmt === "taiwaneseCounting") return digitByDigit(n, "○" + HANJA_ONES.slice(1))
  if (numFmt !== "chineseCountingThousand" && numFmt !== "taiwaneseCountingThousand") return undefined
  if (n < 10 || n > 99999) return undefined
  const taiwanese = numFmt === "taiwaneseCountingThousand"
  const units = ["", "十", "百", "千", taiwanese ? "萬" : "万"]
  const digits = String(n).split("").map(Number)
  let out = "", gap = false
  digits.forEach((d, i) => {
    const unit = digits.length - 1 - i
    if (d === 0) { gap = out !== ""; return }
    if (gap) { out += "零"; gap = false }
    out += (taiwanese && unit === 1 && d === 1 && i === 0 ? "" : HANJA_ONES[d]) + units[unit]
  })
  return out
}

// ECMA-376 ST_NumberFormat: ideographTraditional = 천간(甲乙丙…), ideographZodiac = 지지(子丑寅…),
// ideographEnclosedCircle = 한자 숫자 열 개(여기서는 ㊀㊁…, 명세의 글자 목록은 ㈠㈡… U+3220~). 표를 넘는 번호는 아라비아 숫자
const IDEOGRAPH_TABLES: Record<string, string> = {
  ideographTraditional: GAPEUL_HANJA,
  ideographZodiac: ZODIAC_HANJA,
  ideographEnclosedCircle: CIRCLED_HANJA_DIGITS,
}

// 가나 번호(ECMA-376 ST_NumberFormat 의 aiueo = ｱｲｳ…, iroha = ｲﾛﾊ…, FullWidth 는 전각). 표를 다 쓰면 처음 글자로 돌아간다
// (명세 예시는 iroha 를 되풀이하고, aiueo 는 47번째를 ｱｱ 로 겹쳐 쓴다)
const KANA_TABLES: Record<string, string> = {
  aiueo: "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜｦﾝ",
  aiueoFullWidth: "アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン",
  iroha: "ｲﾛﾊﾆﾎﾍﾄﾁﾘﾇﾙｦﾜｶﾖﾀﾚｿﾂﾈﾅﾗﾑｳヰﾉｵｸﾔﾏｹﾌｺｴﾃｱｻｷﾕﾒﾐｼヱﾋﾓｾｽﾝ",
  irohaFullWidth: "イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセスン",
}

function format(n: number, numFmt: string): string {
  const table = IDEOGRAPH_TABLES[numFmt]
  if (table) return tableOrDigits(n, table)
  const kana = KANA_TABLES[numFmt]
  if (kana) return cycleTable(n, kana)
  const counted = countingFormat(n, numFmt)
  if (counted !== undefined) return counted
  switch (numFmt) {
    case "decimalZero": return n < 10 ? `0${n}` : String(n)
    // ⑴~⒇ (U+2474~), ⒈~⒛ (U+2488~) — 20 을 넘으면 같은 모양의 괄호수·마침표수
    case "decimalEnclosedParen": return n >= 1 && n <= 20 ? String.fromCodePoint(0x2473 + n) : `(${n})`
    case "decimalEnclosedFullstop": return n >= 1 && n <= 20 ? String.fromCodePoint(0x2487 + n) : `${n}.`
    case "decimalFullWidth": return String(n).replace(/\d/g, d => String.fromCodePoint(0xff10 + Number(d)))
    case "koreanLegal": return nativeKoreanNumber(n)
    // Word 는 koreanDigital·koreanDigital2 를 자리마다 쓴다 — 10 은 "일영"·"一零" (단위를 쓰는 "십" 은 koreanCounting)
    case "koreanDigital": return digitByDigit(n, HANGUL_DIGITS)
    case "koreanDigital2": return digitByDigit(n, HANJA_DIGITS)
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
