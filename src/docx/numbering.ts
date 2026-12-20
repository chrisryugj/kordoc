/**
 * DOCX 번호 매기기 라벨 — w:lvlText("%1."·"%1.%2"·"[%1]"·"보기") 와 수준별 카운터로 실제 번호를 만든다.
 * 종전엔 번호 목록을 모두 마크다운 "1." 로 냈다: 참고문헌 "[3] ISO 233" 이 "1. ISO 233" 이 되고, 번호 매긴 제목("5.1 개요")은 번호를 잃었다.
 * 카운터는 abstractNum 마다 하나다 — 같은 모양을 쓰는 numId 들은 번호를 잇는다(kats: 첫 제목만 번호 28, 나머지는 스타일 번호 20 인데
 * PDF 는 1·2·3 으로 잇는다). startOverride 가 걸린 numId 는 그 수준을 처음 셀 때 다시 센다(ISO/IEC 29500-1 17.9.27).
 * 다른 수준을 먼저 세도 그 수준의 override 는 아직 쓰지 않는다. 상위 수준이 나오면 w:lvlRestart 대로 더 깊은 수준을 다시 센다.
 */

import { formatNumber, type NumFmt } from "../hwp5/numbering.js"
import { wingdingsChar } from "../shared/symbol-fonts.js"
import {
  digitByDigit, HANGUL_DIGITS, HANJA_DIGITS, nativeKoreanNumber, cycleTable, repeatTable, tableOrDigits, GAPEUL_HANJA, ZODIAC_HANJA,
} from "../shared/numbering.js"

export interface LevelDef {
  numFmt: string; lvlText: string; start: number
  /** 카운터를 나눠 쓰는 목록(abstractNumId) — 없으면 numId */
  list?: string
  /** 이 numId 의 startOverride: 이 numId 가 이 수준을 처음 셀 때 다시 센다 */
  restart?: boolean
  /** w:lvlRestart 값이 0 인 수준은 상위 수준이 나와도 번호를 잇는다 */
  continueAcrossHigherLevels?: boolean
  /** w:lvlRestart 값 N(1 부터): 수준 0~N-1 이 나올 때만 다시 센다. 없으면 바로 위 수준부터(기본값) */
  restartAfter?: number
  /** abstractNum 의 w15:restartNumberingAfterBreak(MS-DOCX 2.5.2.1): 다음 절에서 이 목록 번호를 다시 센다 */
  restartAtSection?: boolean
  /** w:isLgl: 이 수준의 라벨은 상위 번호까지 모두 아라비아 숫자("I. 총칙" 아래 "1.1 목적", ECMA-376 17.9.4) */
  legal?: boolean
  /** w:lvlPicBulletId: 그림 글머리표. lvlText 가 비어도 그림을 그린다 */
  picBullet?: boolean
  /** 수준 글자 글꼴(w:rPr/w:rFonts 의 ascii, 없으면 hAnsi): Wingdings 글머리표 글자를 읽는 데 쓴다 */
  font?: string
}

/** w:numFmt → 번호 글꼴 (모르는 형식은 아라비아 숫자) */
const FMT: Record<string, NumFmt> = {
  upperRoman: "romanUpper", lowerRoman: "romanLower", koreanCounting: "hangulNum", ideographDigital: "hanjaNum",
  // ECMA-376 ST_NumberFormat 의 한자로 세는 형식(chineseCounting·japaneseCounting·taiwaneseCounting 류)은 一·十·十一 로 낸다.
  // 100 이상과 ...Thousand 형식은 아래 countingFormat. 라틴·가나다·초성·원 숫자는 아래 글자 표(REPEAT_TABLES·IDEOGRAPH_TABLES)
  chineseCounting: "hanjaNum", chineseCountingThousand: "hanjaNum", japaneseCounting: "hanjaNum",
  taiwaneseCounting: "hanjaNum", taiwaneseCountingThousand: "hanjaNum",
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

// ECMA-376 ST_NumberFormat 의 글자 표와 표를 넘는 번호. 표를 넘으면 아라비아 숫자:
// ideographTraditional = 천간(甲乙丙…), ideographZodiac = 지지(子丑寅…), ideographEnclosedCircle = U+3220~U+3229(㈠~㈩, 예시 ㈩, 11),
// decimalEnclosedCircle = U+2460~U+2473(①~⑳, 예시 ⑳, 21). decimalEnclosedCircleChinese 는 명세에서 decimalEnclosedCircle 과 같다
const CIRCLED_DIGITS = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳"
const IDEOGRAPH_TABLES: Record<string, string> = {
  ideographTraditional: GAPEUL_HANJA,
  ideographZodiac: ZODIAC_HANJA,
  ideographEnclosedCircle: "㈠㈡㈢㈣㈤㈥㈦㈧㈨㈩",
  decimalEnclosedCircle: CIRCLED_DIGITS,
  decimalEnclosedCircleChinese: CIRCLED_DIGITS,
}

// 표를 다 쓸 때마다 같은 글자를 하나씩 더 겹쳐 쓰는 형식(명세 예시 Z, AA, BB · 하, 가가, 나나 · ｦ, ﾝ, ｱｱ, ｲｲ).
// aiueoFullWidth 의 명세 글자 목록에는 ヰ(U+30F0)·ヱ(U+30F1)까지 48자가 있지만 설명은 "1~46 자리, 46 을 넘으면 처음부터"라
// 반각 aiueo(46자)와 같이 둘을 뺀 46자를 쓴다
const REPEAT_TABLES: Record<string, string> = {
  upperLetter: "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
  lowerLetter: "abcdefghijklmnopqrstuvwxyz",
  ganada: "가나다라마바사아자차카타파하",
  chosung: "ㄱㄴㄷㄹㅁㅂㅅㅇㅈㅊㅋㅌㅍㅎ",
  aiueo: "ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜｦﾝ",
  aiueoFullWidth: "アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヲン",
}

// iroha(ｲﾛﾊ…)·irohaFullWidth(イロハ…)는 48자를 다 쓰면 처음 글자로 돌아간다(명세: 48 을 빼고 남은 값의 글자, 예시 ｽ, ﾝ, ｲ, ﾛ)
const CYCLE_TABLES: Record<string, string> = {
  iroha: "ｲﾛﾊﾆﾎﾍﾄﾁﾘﾇﾙｦﾜｶﾖﾀﾚｿﾂﾈﾅﾗﾑｳヰﾉｵｸﾔﾏｹﾌｺｴﾃｱｻｷﾕﾒﾐｼヱﾋﾓｾｽﾝ",
  irohaFullWidth: "イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセスン",
}

function format(n: number, numFmt: string): string {
  const table = IDEOGRAPH_TABLES[numFmt]
  if (table) return tableOrDigits(n, table)
  const repeated = REPEAT_TABLES[numFmt]
  if (repeated) return repeatTable(n, repeated)
  const cycled = CYCLE_TABLES[numFmt]
  if (cycled) return cycleTable(n, cycled)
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

/** 할 일 목록의 체크 상자 글자 — 빈 상자 ☐(U+2610), 표시한 상자 ☑(U+2611)·☒(U+2612) */
const CHECKBOXES = new Set(["\u2610", "\u2611", "\u2612"])

/**
 * 글머리표 수준의 글자가 체크 상자면 그 글자, 아니면 "". 글머리표는 모양 글자를 버리고 "- " 로 내지만 체크 상자는 항목의 상태라
 * 버리면 한 일과 안 한 일이 같아진다. 유니코드 글자 그대로이거나, Wingdings 글꼴 글자(U+F021~F0FF 또는 0x21~0xFF)가
 * 공용 Wingdings 표에서 ☑·☒ 인 것만 본다. 다른 모양(□·◻ 같은 네모)은 꾸밈 글머리표와 가를 수 없어 종전처럼 버린다
 */
export function checkboxBullet(lv: LevelDef | undefined): string {
  if (lv?.numFmt !== "bullet" || lv.picBullet) return ""
  const glyph = lv.lvlText.trim()
  if (CHECKBOXES.has(glyph)) return glyph
  if (glyph.length !== 1 || !/^\s*wingdings\s*$/i.test(lv.font ?? "")) return ""
  const code = glyph.charCodeAt(0)
  const mapped = code >= 0xf021 && code <= 0xf0ff ? wingdingsChar(code - 0xf000) : wingdingsChar(code)
  return mapped && CHECKBOXES.has(mapped) ? mapped : ""
}

export class ListCounter {
  private readonly counts = new Map<string, Array<number | undefined>>()
  private readonly usedOverrides = new Set<string>()
  private readonly sectionLists = new Set<string>()

  /** 절이 끝났다: w15:restartNumberingAfterBreak 목록은 모든 수준을 다시 센다. 다음 번호는 그 문단 numId 의 시작값(startOverride 포함)부터 */
  endSection(): void {
    for (const key of this.sectionLists) this.counts.delete(key)
  }

  /** numId·ilvl 문단 하나를 세고 라벨을 낸다 — 글머리표(bullet)는 null, 번호 없는 수준(none·빈 lvlText)과 글자가 공백뿐인 글머리표는 "" */
  next(numId: string, ilvl: number, levels: Map<number, LevelDef>): string | null {
    const lv = levels.get(ilvl)
    // 글머리표 수준의 lvlText 는 문단 앞에 그릴 글자다(ECMA-376 17.9.11). 공백뿐이면 Word 는 표지 없이 들여쓰기만 그린다:
    // 목록 항목에 딸린 둘째 문단을 이런 수준으로 적는 문서에서 그 문단마다 "- " 가 붙어 새 항목처럼 보였다. 그림 글머리표는 그림을 그린다
    if (lv?.numFmt === "bullet") return !lv.picBullet && lv.lvlText.trim() === "" ? "" : null
    const key = [...levels.values()].find(l => l.list !== undefined)?.list ?? numId
    if ([...levels.values()].some(l => l.restartAtSection)) this.sectionLists.add(key)
    const c = this.counts.get(key) ?? []
    // ISO/IEC 29500-1 17.9.27: startOverride 는 그 수준이 처음 시작할 때와 lvlRestart 로 다시 셀 때 쓴다(MS-OI29500 에 다른 동작 기록 없음).
    // 그래서 이 numId 가 바로 이 수준을 처음 셀 때만 다시 센다. 다시 셀 때의 시작값은 아래에서 이 numId 의 start(= startOverride)를 쓴다.
    // 다른 수준의 override 는 그 수준 카운터를 건드리지 않는다: 더 얕은 수준은 이 목록을 품은 바깥 항목의 번호라, 안쪽 목록마다
    // startOverride 를 단 새 numId(같은 abstractNum)를 거는 문서에서 안쪽 목록 뒤 바깥 "3." 이 "1." 로 돌아갔다(#378)
    const overrideKey = `${numId}:${ilvl}`
    if (lv?.restart && !this.usedOverrides.has(overrideKey)) {
      this.usedOverrides.add(overrideKey)
      c[ilvl] = undefined
    }
    c[ilvl] = (c[ilvl] ?? (lv?.start ?? 1) - 1) + 1
    for (let k = ilvl + 1; k < c.length; k++) {
      const l = levels.get(k)
      if (!l?.continueAcrossHigherLevels && ilvl < (l?.restartAfter ?? k)) c[k] = undefined
    }
    this.counts.set(key, c)
    if (!lv || lv.numFmt === "none") return ""
    return lv.lvlText.replace(/%([1-9])/g, (_m, d: string) => {
      const k = Number(d) - 1
      return format(c[k] ?? levels.get(k)?.start ?? 1, lv.legal ? "decimal" : levels.get(k)?.numFmt ?? "decimal")
    }).trim()
  }
}
