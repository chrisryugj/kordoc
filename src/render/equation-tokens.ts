/** 한글 수식 스크립트를 토막으로 자른다. 붙여 쓴 낱말(rmAB, over20, tantheta)도 한글처럼 명령과 글자로 나눈다 */

import { bigOperator, decoration, equationSymbol, isFunctionName } from "./equation-symbols.js"
import { puaDisplay } from "./pua-display.js"

/** t 는 갈래(w 낱말, n 수, s 기호, x 글)이거나 구두 글자 자신, sp 는 앞에 빈칸이 있었는지 */
export interface Tok { t: string; v: string; sp: boolean }
export const EOF: Tok = { t: "", v: "", sp: true }

const PAIRS: Record<string, string> = { "+-": "±", "-+": "∓", "->": "→", "<-": "←", "<=": "≤", ">=": "≥", "!=": "≠", "==": "≡", "<<": "≪", ">>": "≫" }
const TRIPLES: Record<string, string> = { "<<<": "⋘", ">>>": "⋙", "<->": "↔" }
const STRUCT = new Set("OVER ATOP CHOOSE BINOM SQRT ROOT OF LEFT RIGHT MATRIX PMATRIX BMATRIX DMATRIX PILE LPILE RPILE COL LCOL RCOL CASES EQALIGN LADDER SLADDER LONGDIV REL BUILDREL BIGG COLOR SCALE NOT PHANTOM SUB SUP LSUB LSUP RM IT BOLD FROM TO".split(" "))
/** 뒤에 글자가 붙어 있어도 명령으로 떼는 이름 */
const GLUED = new Set("root sqrt sinh cosh tanh coth sech csch sin cos tan sec csc cot ln log min bar vec dyad hat tilde dot ddot acute grave check leq geq neq triangle angle cap cup cdots ldots vdots ddots times sim prime in".split(" "))
/** 그리스 글자 하나인가 */
export const isGreek = (s: string | undefined): boolean => {
  const c = s?.length === 1 ? s.charCodeAt(0) : 0
  return c >= 0x370 && c <= 0x3ff
}

/** 명령 이름은 모두 대문자, 모두 소문자, 첫 글자만 대문자일 때 읽는다 */
export const fold = (w: string): string => (/^(?:[A-Z]?[a-z]+|[A-Z]+)$/.test(w) ? w.toUpperCase() : "")
const isCommand = (w: string): boolean => {
  const up = fold(w)
  return up !== "" && (STRUCT.has(up) || equationSymbol(w) !== undefined || bigOperator(w) !== undefined || decoration(w) !== undefined) || isFunctionName(w)
}

/** 붙여 쓴 낱말에서 첫 토막의 길이(rmAB 는 rm, over20 은 over, tantheta 는 tan) */
function headLength(w: string): number {
  const over = /^(?:OVERLINE|UNDERLINE|OVER|UNDER|ATOP|overline|underline|over|under|atop)/.exec(w)
  if (over) return over[0].length
  if (w.length <= 14 && isCommand(w)) return w.length
  const font = /^(?:rm|it|bold|[lr]?col(?!or))(?=.)/i.exec(w) ?? /^(?:root|sqrt|geq?|leq?|cdot|ROOT|SQRT|GEQ?|LEQ?|CDOT)(?=\d)/.exec(w)
  if (font) return font[0].length
  for (let k = Math.min(w.length - 1, 14); k >= 2; k--) {
    const h = w.slice(0, k)
    if (fold(h) && (GLUED.has(h.toLowerCase()) || isGreek(equationSymbol(h)))) return k
  }
  return w.length
}

export function tokenize(s: string): Tok[] {
  const out: Tok[] = []
  let i = 0, sp = false
  const push = (t: string, v: string): void => { out.push({ t, v, sp }); sp = false }
  const take = (re: RegExp): string => { re.lastIndex = i; return re.exec(s)?.[0] ?? "" }
  while (i < s.length) {
    const c = s[i]
    if (/\s/.test(c)) { i++; sp = true; continue }
    if ("{}()[]_^~`#&".includes(c)) { push(c, c); i++; continue }
    if (c === "\"") {
      const end = s.indexOf("\"", i + 1), v = s.slice(i + 1, end < 0 ? s.length : end)
      push("x", v)
      i += v.length + 2
      continue
    }
    if (/[0-9]/.test(c)) { const v = take(/[0-9]+(?:\.[0-9]+)?/y); push("n", v); i += v.length; continue }
    if (/[A-Za-z]/.test(c)) {
      const run = take(/[A-Za-z0-9]+/y)
      for (let k = 0; k < run.length;) {
        const rest = run.slice(k), digits = /^[0-9]+/.exec(rest)
        const n = digits ? digits[0].length : headLength(rest)
        push(digits ? "n" : "w", rest.slice(0, n))
        k += n
      }
      i += run.length
      continue
    }
    if (c === "\\") {
      // 백슬래시 뒤 낱말은 명령이 아니라 로만체 글자다
      const v = take(/\\[A-Za-z]*/y)
      if (v.length > 1) push("x", v.slice(1))
      i += v.length
      continue
    }
    const three = TRIPLES[s.slice(i, i + 3)], pair = PAIRS[s.slice(i, i + 2)], code = s.codePointAt(i)!
    if (three) { push("s", three); i += 3; continue }
    if (pair) { push("s", pair); i += 2; continue }
    const ch = String.fromCodePoint(code)
    // 0xe04d 는 수식 글꼴의 세로줄. 나머지 사적 영역 글자는 본문 글과 같은 표시 글자로
    push("s", ch === "-" ? "−" : ch === "'" ? "′" : code === 0xe04d ? "|" : code >= 0xe000 ? puaDisplay(code)?.text ?? ch : ch)
    i += ch.length
  }
  return out
}
