/**
 * xlsxPercent 옵션: 백분율 서식 칸(XLSX·XLS)을 엑셀 화면 글로. 서식 코드 규칙은 ECMA-376 Part 1 §18.8.31(numFmts)과 엑셀 숫자 서식 도움말을 따른다.
 * 판정은 첫 구역에 따옴표·역슬래시 밖 % 가 있는 서식(내장 9 "0%"·10 "0.00%" 포함). 값은 고른 구역의 자리·글자로 짓는다.
 */

/** 서식 낱말: lit 이면 화면에 그대로 찍히는 글, 아니면 서식 글자 한 자(자리 0·#·?, 소수점, 쉼표, %, - ( △ 등) */
interface FmtToken { s: string; lit: boolean }
/** 서식 구역 하나: 낱말과 조건([<0]·[>=100] 등) */
interface FmtSection { tokens: FmtToken[]; cond?: { op: string; n: number } }

/** 백분율 칸의 화면 꼴. 서식 코드는 구역(sections), min~max 는 "0.00%" 꼴 소수 자리만 줄 때(min 을 넘는 끝 0 은 뺀다) */
export type PercentDigits = { sections: FmtSection[] } | { min: number; max: number }

/**
 * 서식 코드 → 구역. 따옴표 글·역슬래시 글자는 그 글, [$₩-412] 는 기호, [<0] 같은 조건은 구역 조건, 다른 대괄호([Red]·[DBNum1]·[$-412])는 없음,
 * 빈칸 너비 _x 는 빈칸 하나, 채움 *x 는 없음. 따옴표 안 ; 은 구역을 나누지 않는다
 */
function formatSections(code: string): FmtSection[] {
  const sections: FmtSection[] = [{ tokens: [] }]
  for (const m of code.matchAll(/"([^"]*)"?|\\([\s\S])|\[\$([^\]-]*)[^\]]*\]|\[(<>|<=|>=|<|>|=)([^\]]*)\]|\[[^\]]*\]?|_[\s\S]?|\*[\s\S]?|[\s\S]/g)) {
    const t = m[0], section = sections[sections.length - 1]
    if (t === ";") { sections.push({ tokens: [] }); continue }
    if (m[4] && m[5].trim() && Number.isFinite(Number(m[5]))) { section.cond = { op: m[4], n: Number(m[5]) }; continue }
    const lit = m[1] ?? m[2] ?? m[3] ?? (t[0] === "_" ? " " : t[0] === "[" || t[0] === "*" ? "" : null)
    section.tokens.push(lit === null ? { s: t, lit: false } : { s: lit, lit: true })
  }
  return sections
}

const chars = (s: FmtSection) => s.tokens.filter(t => !t.lit).map(t => t.s).join("")

/** 백분율 서식이면 그 꼴, 아니면 null. 텍스트 구역(@ 가 든 구역)은 숫자에 쓰지 않는다 */
export function percentDecimals(fmtId: number, custom: Map<number, string>): PercentDigits | null {
  const code = fmtId === 9 ? "0%" : fmtId === 10 ? "0.00%" : custom.get(fmtId)
  if (!code) return null
  const sections = formatSections(code).slice(0, 4).filter(s => !chars(s).includes("@")).slice(0, 3)
  // 대괄호·따옴표를 서식 글자로 보면 [Red] 의 d·[Magenta] 의 M 을 날짜 글자로, "_%" 의 % 를 백분율로 봤다
  if (!sections.length || !chars(sections[0]).includes("%") || /[yYmMdDhHsS]/.test(chars(sections[0]))) return null
  return { sections }
}

type Cond = NonNullable<FmtSection["cond"]>
const meets = (n: number, c: Cond) =>
  c.op === "<" ? n < c.n : c.op === "<=" ? n <= c.n : c.op === ">" ? n > c.n : c.op === ">=" ? n >= c.n : c.op === "=" ? n === c.n : n !== c.n
/** 음수(와 0)만 받는 조건: 그 구역에 든 음수는 부호를 구역 글자가 맡는다 */
const negativeOnly = (c: Cond) => (c.op === "<" || c.op === "<=" || c.op === "=") && c.n <= 0

/**
 * 값에 쓸 구역과, 음수면 맨 앞에 "-" 를 붙일지. 조건이 없으면 양수·음수·0 구역(둘째·셋째가 없으면 첫 구역에 "-").
 * 조건이 있으면 왼쪽부터 맞는 구역: 조건 없는 첫 구역은 [>0], 셋째 구역이 있을 때 조건 없는 둘째 구역은 [<0], 셋째(두 구역이면 둘째)는 나머지.
 * 음수만 받는 조건의 구역은 부호를 찍지 않고, 나머지 구역에 든 음수는 "-" 를 찍는다(셋째 구역이 "-" 면 "--")
 */
function pickSection(n: number, sections: FmtSection[]): { section: FmtSection; sign: boolean } | null {
  const [s1, s2, s3] = sections
  if (!s1.cond && !s2?.cond) {
    if (n < 0 && s2) return { section: s2, sign: false }
    return { section: n === 0 && s3 ? s3 : s1, sign: true }
  }
  const c1 = s1.cond ?? { op: ">", n: 0 }
  if (meets(n, c1)) return { section: s1, sign: !negativeOnly(c1) }
  const c2 = s2?.cond ?? (s3 ? { op: "<", n: 0 } : undefined)
  if (s2 && (!c2 || meets(n, c2))) return { section: s2, sign: !c2 || !negativeOnly(c2) }
  return s3 ? { section: s3, sign: true } : null
}

/**
 * 구역 하나로 짓는 값(v ≥ 0)의 글. 엑셀은 15자리 십진 값을 반올림한다(이진 값을 곱해 toFixed 하면 0.285 가 28.499… 라 "28%" 였다).
 * % 하나마다 100 을 곱하고, 마지막 자리 뒤 쉼표 하나마다 1000 으로 나눈다. 자리 사이 쉼표는 천 단위. 정수 자리는 오른쪽부터 채우고
 * 넘치는 숫자는 첫 자리 앞에, 모자라면 0 은 "0", # 은 없음, ? 는 빈칸. 소수 끝 0 은 # 이면 지우고 ? 면 빈칸(소수점은 남는다).
 * 자리 사이 글자는 그 자리에, 자리 없는 구역은 그 글만("-"). 보일 글이 비면 값을 지우지 않게 null. 날짜·지수·분수 꼴도 null(원래 값)
 */
function sectionText(v: number, section: FmtSection): string | null {
  const ts = section.tokens, all = chars(section)
  const shown = (list: FmtToken[]) => list.map(t => t.lit || t.s !== "," ? t.s : "").join("")
  const isPh = (t: FmtToken) => !t.lit && /^[0#?]$/.test(t.s)
  const lastPh = (end: number) => { while (--end >= 0 && !isPh(ts[end])); return end }
  if (/[yYmMdDhHsSeE]/.test(all)) return null
  const first = ts.findIndex(isPh)
  if (first < 0) return shown(ts).trim() || null
  const last = lastPh(ts.length)
  if (ts.slice(first, last).some(t => !t.lit && t.s === "/")) return null
  const dot = ts.findIndex((t, i) => !t.lit && t.s === "." && i < last)
  const intEnd = dot >= 0 ? dot : last + 1, start = dot >= 0 && dot < first ? dot : first
  const intPh = ts.slice(start, intEnd).filter(isPh), fracPh = dot >= 0 ? ts.slice(dot + 1, last + 1).filter(isPh).slice(0, 30) : []
  const lastInt = lastPh(intEnd)
  const group = ts.some((t, i) => !t.lit && t.s === "," && i > first && i < lastInt)
  const scale = ts.slice(last + 1).filter(t => !t.lit && t.s === ",").length
  const [mantissa, exp] = v.toExponential(14).split("e")
  const sig = BigInt(mantissa.replace(".", "")), shift = Number(exp) - 14 + 2 * (all.match(/%/g)?.length ?? 0) - 3 * scale + fracPh.length
  const scaled = shift >= 0 ? sig * 10n ** BigInt(shift) : (sig + 5n * 10n ** BigInt(-shift - 1)) / 10n ** BigInt(-shift)
  const text = scaled.toString().padStart(fracPh.length + 1, "0"), point = text.length - fracPh.length
  const intDigits = text.slice(0, point).replace(/^0+/, ""), frac = [...text.slice(point)]
  for (let j = frac.length - 1; j >= 0 && frac[j] === "0" && fracPh[j].s !== "0"; j--) frac[j] = fracPh[j].s === "?" ? " " : ""
  const over = intDigits.slice(0, Math.max(0, intDigits.length - intPh.length))
  const slots = intPh.map((t, k) => intDigits[intDigits.length - intPh.length + k] ?? (t.s === "0" ? "0" : t.s === "?" ? " " : ""))
  const total = over.length + slots.join("").replace(/\D/g, "").length
  let seen = 0
  const put = (s: string) => s.replace(/\d/g, d => {
    const sep = group && seen > 0 && (total - seen) % 3 === 0 ? "," : ""
    seen++
    return sep + d
  })
  let out = shown(ts.slice(0, start)) + (intPh.length ? "" : put(over))
  for (let i = start, k = 0, j = 0; i <= last; i++) {
    const t = ts[i]
    if (i === dot) out += "."
    else if (isPh(t)) out += i < intEnd ? put((k === 0 ? over : "") + slots[k++]) : frac[j++] ?? ""
    else if (t.lit || t.s !== ",") out += t.s
  }
  return (out + shown(ts.slice(last + 1))).trim()
}

/**
 * 백분율 칸 값: 엑셀 화면처럼(0.25 → "25%"). 숫자가 아니거나 화면 글을 지을 수 없으면 null(원래 값).
 * 구역 앞뒤·사이 글자는 그대로 찍고, 음수 구역이 따로 있으면 부호는 그 구역 글자가 맡는다(0.0%;△0.0% 의 -0.056 은 "△5.6%").
 * 1구역 서식의 음수는 맨 앞에 "-". 앞뒤 줄맞춤 빈칸은 걷는다
 */
export function percentText(raw: string, digits: PercentDigits): string | null {
  const n = Number(raw.trim())
  if (!raw.trim() || !Number.isFinite(n)) return null
  const sections = "sections" in digits ? digits.sections
    : formatSections(`0${digits.max ? "." + "0".repeat(digits.min) + "#".repeat(digits.max - digits.min) : ""}%`)
  const pick = pickSection(n, sections)
  const text = pick && sectionText(Math.abs(n), pick.section)
  return text == null ? null : `${n < 0 && pick!.sign ? "-" : ""}${text}`
}
