/**
 * DOCX OMML (Office Math ML) → LaTeX
 *
 * OMML 루트 엘리먼트(`<m:oMath>`, `<m:oMathPara>`) 를 재귀적으로 훑어 LaTeX
 * 문자열을 생성한다. `<m:r>/<m:t>` 텍스트, 분수/근호/첨자/행렬/괄호/함수
 * /적분 등 실무에서 가장 흔한 OMML 18종 태그를 지원.
 *
 * 레퍼런스:
 *   - Microsoft OMML2MML.xsl (Office 공식 XSLT 매핑)
 *   - Pandoc texmath (Text.TeXMath.Readers.OMML)
 * 매핑 테이블은 CLAUDE plan `.claude/plans/auto-update-and-math.md` 참조.
 *
 * Entry points:
 *   - ommlElementToLatex(el)  — 하나의 <m:oMath> 또는 <m:oMathPara> 엘리먼트를
 *     LaTeX 로 변환 (delim 은 호출자가 씌움).
 *   - isOmmlRoot(el)         — 엘리먼트가 OMML 최상위인지 판별.
 */

// XML DOM 헬퍼는 shared/xml.ts 공용 — lname/kids/firstKid/eachChild 별칭으로 사용
import {
  localName as lname,
  childrenByLocalName as kids,
  findChildByLocalName as firstKid,
  elementChildren as eachChild,
  markDepthCut,
} from "../shared/xml.js"
import { nameTable } from "../shared/name-table.js"

/** <m:r> 내부 <m:t> 텍스트 집계. 원문 글자는 LaTeX 문법이 아니라 글자다 */
function runToLatex(r: Element): string {
  let out = ""
  for (const t of kids(r, "t")) out += t.textContent ?? ""
  return literalLatex(out)
}

/** 수식 배열 안 & 의 뜻: 여러 줄 배열에서는 Word 정렬 표지(keep), 한 줄 배열에서는 맞출 줄이 없어 뺀다(drop), 그 밖은 글자(escape) */
let amp: "escape" | "keep" | "drop" = "escape"
function withAmp<T>(mode: typeof amp, fn: () => T): T {
  const prev = amp
  amp = mode
  try { return fn() } finally { amp = prev }
}

/** 원문 글자 → LaTeX 글자. `#`·`%` 는 매개변수·주석(#106), `{`·`}` 는 묶음, `\` 는 명령 시작, `&` 는 칸 나눔이라 이스케이프.
 *  그대로 두면 "A\B" 가 없는 명령 \B, 짝 없는 "{" 가 수식 전체를 깨뜨렸다 */
export function literalLatex(s: string): string {
  return s.replace(/[#%{}&\\]/g, c => c === "\\" ? "\\backslash " : c === "&" ? (amp === "keep" ? "&" : amp === "drop" ? "" : "\\&") : "\\" + c)
}

/** 이어 붙이기 — 글자로 끝나는 명령(`\langle`) 뒤에 글자가 오면 한 칸 띄운다. `\langlex` 는 없는 명령 (#106) */
function join(a: string, b: string): string {
  return /\\[A-Za-z]+$/.test(a) && /^[A-Za-z]/.test(b) ? a + " " + b : a + b
}

const isLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122)

/** 이어 붙인 글 끝의 꼴: 명령(`\` + 영문자)·역슬래시·그 밖 */
type Tail = "cmd" | "slash" | "other"

/** 앞 글 끝 꼴이 prev 일 때 s(빈 글 아님)를 붙인 뒤의 끝 꼴. s 의 끝 영문자만 거슬러 본다 */
function tailAfter(prev: Tail, s: string): Tail {
  let i = s.length - 1
  while (i >= 0 && isLetter(s.charCodeAt(i))) i--
  if (i < 0) return prev === "other" ? "other" : "cmd"
  if (i < s.length - 1) return s.charCodeAt(i) === 0x5c ? "cmd" : "other"
  return s.charCodeAt(i) === 0x5c ? "slash" : "other"
}

/** Word 수식 번호 "식#(43)" — 수식 배열 줄 끝의 `#` 와 괄호 번호 (runToLatex 가 `#` 를 `\#` 로 바꾼 뒤) */
const EQ_NUMBER_RE = /\s*\\#\s*(?:\\left\((.+)\\right\)|\(([^()]*)\))\s*$/

/** 함수 이름(sin/cos/log/ln/exp/tan/…) → `\sin` 식 매핑 (ODT MathML 변환도 쓴다) */
export const FUNC_NAMES = new Set([
  "sin", "cos", "tan", "cot", "sec", "csc",
  "sinh", "cosh", "tanh", "coth",
  "arcsin", "arccos", "arctan",
  "log", "ln", "lg", "exp",
  "det", "dim", "gcd", "inf", "sup", "lim", "max", "min",
  "Pr", "arg",
])

/** acc/char → LaTeX accent */
export const ACCENT_MAP: Record<string, string> = nameTable({
  "̂": "\\hat",           // U+0302 COMBINING CIRCUMFLEX
  "̃": "\\tilde",         // U+0303
  "̄": "\\bar",           // U+0304
  "̇": "\\dot",           // U+0307
  "̈": "\\ddot",          // U+0308
  "́": "\\acute",         // U+0301
  "̀": "\\grave",         // U+0300
  "̆": "\\breve",         // U+0306
  "̌": "\\check",         // U+030C
  "⃗": "\\vec",           // U+20D7 COMBINING RIGHT ARROW ABOVE
  "→": "\\vec",
})

/** n-ary 연산자 (m:nary) chr → LaTeX */
export const NARY_MAP: Record<string, string> = nameTable({
  "∑": "\\sum",
  "∏": "\\prod",
  "∐": "\\coprod",
  "∫": "\\int",
  "∬": "\\iint",
  "∭": "\\iiint",
  "∮": "\\oint",
  "∯": "\\oiint",
  "∰": "\\oiiint",
  "⋃": "\\bigcup",
  "⋂": "\\bigcap",
  "⨁": "\\bigoplus",
  "⨂": "\\bigotimes",
  "⨀": "\\bigodot",
})

/** 한 글자 속성(ST_Char: m:begChr·m:endChr·m:sepChr·m:chr 의 m:val): 첫 글자만 쓴다. 속성이 없으면 null.
 *  긴 글을 그대로 쓰면 구분자가 항목마다 되풀이돼 1.7KB DOCX 가 990만 자, 2.6KB 가 3GB 를 넘었다 */
function charVal(el: Element | null): string | null {
  if (!el) return null
  const v = el.getAttribute("m:val") ?? el.getAttribute("val")
  if (v === null) return null
  const cp = v.codePointAt(0)
  return cp === undefined ? "" : String.fromCodePoint(cp)
}

/** OOXML on/off 값 — "0"/"false"/"off"는 false, 그 외(속성 생략 포함)는 true */
function onOffVal(v: string | null): boolean {
  return v !== "0" && v !== "false" && v !== "off"
}

/** 괄호 문자 → LaTeX (좌/우) */
export function mapDelim(ch: string, isLeft: boolean): string {
  const l: Record<string, string> = {
    "(": "(", "[": "[", "{": "\\{", "⟨": "\\langle",
    "|": "|", "‖": "\\|", "⌊": "\\lfloor", "⌈": "\\lceil",
    "\\": "\\backslash", "": ".",
  }
  const r: Record<string, string> = {
    ")": ")", "]": "]", "}": "\\}", "⟩": "\\rangle",
    "|": "|", "‖": "\\|", "⌋": "\\rfloor", "⌉": "\\rceil",
    "\\": "\\backslash", "": ".",
  }
  const map = isLeft ? l : r
  return map[ch] ?? ch
}

/** 첫 `{`가 마지막 `}`와 밸런스 짝인지 — `{x}^{2}` 같은 다중 그룹 오판 방지 */
function isBalancedWrap(s: string): boolean {
  let depth = 0
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === "{" && s[i - 1] !== "\\") depth++
    else if (ch === "}" && s[i - 1] !== "\\") {
      depth--
      if (depth === 0) return i === s.length - 1
      if (depth < 0) return false
    }
  }
  return false
}

/** 내용이 단일 문자거나 단순 원자면 `{}` 없이, 아니면 감싸서 반환 */
function grp(body: string): string {
  const s = body.trim()
  if (s.length === 0) return "{}"
  // 이미 `{...}` 로 통짜 감싸진 경우만 그대로 (첫 `{`와 마지막 `}`가 짝일 때)
  if (s.startsWith("{") && s.endsWith("}") && isBalancedWrap(s)) return s
  return "{" + s + "}"
}

/** 엘리먼트 리스트를 연결한 LaTeX 문자열로 변환 */
function childrenToLatex(parent: Element): string {
  // 깊이 상한: 더 안쪽은 읽지 않고 문서에 표시한다(파서가 경고). 분수 1,000겹이 호출 스택을 넘겨 문서 전체가 실패했다
  if (depth >= MAX_OMML_DEPTH) {
    if (eachChild(parent).length) markDepthCut(parent)
    return ""
  }
  depth++
  try {
    // join 과 같은 띄움을 조각 배열로: 앞 글 전체를 조각마다 정규식으로 훑으면 m:r 10만 개 수식이 60초였다(제곱)
    const parts: string[] = []
    let tail: Tail = "other"
    for (const ch of eachChild(parent)) {
      // 변경 추적으로 지운 수식 글(w:del)·옮기기 전 자리(w:moveFrom)는 본문 글처럼 내지 않는다. 넣은 글(w:ins)은 아래 기본 갈래가 펼친다
      const tag = lname(ch)
      if (tag === "del" || tag === "moveFrom") continue
      const s = nodeToLatex(ch)
      if (!s) continue
      if (tail === "cmd" && isLetter(s.charCodeAt(0))) { parts.push(" "); tail = "other" }
      parts.push(s)
      tail = tailAfter(tail, s)
    }
    return parts.join("")
  } finally {
    depth--
  }
}

/** 수식 요소 깊이 상한(childrenToLatex 겹). 분수 하나가 두 겹(m:f·m:num)이라 분수 약 30겹 */
const MAX_OMML_DEPTH = 64
/** 지금 변환 중인 겹. 변환은 동기라 모듈 변수로 센다 */
let depth = 0

/** 노드(Element) 하나 → LaTeX */
function nodeToLatex(el: Element): string {
  const tag = lname(el)
  switch (tag) {
    case "r": return runToLatex(el)

    case "e":  // generic container (인자로 쓰임) — 자식 연결
    case "num":
    case "den":
    case "sub":
    case "sup":
    case "deg":
    case "lim":
    case "fName":
      return childrenToLatex(el)

    // 분수
    case "f": {
      const n = firstKid(el, "num")
      const d = firstKid(el, "den")
      const num = n ? childrenToLatex(n) : ""
      const den = d ? childrenToLatex(d) : ""
      return "\\frac" + grp(num) + grp(den)
    }

    // 첨자
    case "sSup": {
      const e = firstKid(el, "e")
      const sup = firstKid(el, "sup")
      return grp(e ? childrenToLatex(e) : "") + "^" + grp(sup ? childrenToLatex(sup) : "")
    }
    case "sSub": {
      const e = firstKid(el, "e")
      const sub = firstKid(el, "sub")
      return grp(e ? childrenToLatex(e) : "") + "_" + grp(sub ? childrenToLatex(sub) : "")
    }
    case "sSubSup": {
      const e = firstKid(el, "e")
      const sub = firstKid(el, "sub")
      const sup = firstKid(el, "sup")
      return grp(e ? childrenToLatex(e) : "") +
        "_" + grp(sub ? childrenToLatex(sub) : "") +
        "^" + grp(sup ? childrenToLatex(sup) : "")
    }
    case "sPre": {
      // pre-superscript/subscript
      const sub = firstKid(el, "sub")
      const sup = firstKid(el, "sup")
      const e = firstKid(el, "e")
      const preSub = sub ? grp(childrenToLatex(sub)) : "{}"
      const preSup = sup ? grp(childrenToLatex(sup)) : "{}"
      const body = e ? childrenToLatex(e) : ""
      return "{}_" + preSub + "^" + preSup + grp(body)
    }

    // 근호
    case "rad": {
      const deg = firstKid(el, "deg")
      const e = firstKid(el, "e")
      const body = e ? childrenToLatex(e) : ""
      // degHide 속성이 있으면 degree 생략
      const radPr = firstKid(el, "radPr")
      let hide = false
      if (radPr) {
        const degHide = firstKid(radPr, "degHide")
        if (degHide) {
          const val = degHide.getAttribute("m:val") ?? degHide.getAttribute("val")
          hide = val === "1" || val === "on" || val === "true"
        }
      }
      const degStr = (!hide && deg) ? childrenToLatex(deg).trim() : ""
      return degStr ? "\\sqrt[" + degStr + "]" + grp(body) : "\\sqrt" + grp(body)
    }

    // n-ary 연산자 (sum, prod, int, …)
    case "nary": {
      const naryPr = firstKid(el, "naryPr")
      let op = "\\int"
      let subHide = false
      let supHide = false
      let limLoc = ""
      if (naryPr) {
        const chr = firstKid(naryPr, "chr")
        if (chr) {
          const v = charVal(chr) ?? ""
          if (v && NARY_MAP[v]) op = NARY_MAP[v]
          else if (v) op = literalLatex(v)
        } else {
          // chr 생략 시 기본값은 integral (OMML 스펙)
          op = "\\int"
        }
        const sh = firstKid(naryPr, "subHide")
        const ph = firstKid(naryPr, "supHide")
        if (sh) subHide = onOffVal(sh.getAttribute("m:val") ?? sh.getAttribute("val"))
        if (ph) supHide = onOffVal(ph.getAttribute("m:val") ?? ph.getAttribute("val"))
        const ll = firstKid(naryPr, "limLoc")
        if (ll) limLoc = ll.getAttribute("m:val") ?? ll.getAttribute("val") ?? ""
      }
      const sub = firstKid(el, "sub")
      const sup = firstKid(el, "sup")
      const e = firstKid(el, "e")
      const subStr = (!subHide && sub) ? childrenToLatex(sub) : ""
      const supStr = (!supHide && sup) ? childrenToLatex(sup) : ""
      const body = e ? childrenToLatex(e) : ""

      let head = op
      if (limLoc === "undOvr") {
        // limit 위치를 연산자 아래/위 (sum/prod 기본)
        if (subStr) head += "_" + grp(subStr)
        if (supStr) head += "^" + grp(supStr)
      } else {
        if (subStr) head += "_" + grp(subStr)
        if (supStr) head += "^" + grp(supStr)
      }
      return head + " " + body
    }

    // 괄호 (delimiter)
    case "d": {
      const dPr = firstKid(el, "dPr")
      let beg = "("
      let end = ")"
      let sep = ","
      if (dPr) {
        const begChr = firstKid(dPr, "begChr")
        const endChr = firstKid(dPr, "endChr")
        const sepChr = firstKid(dPr, "sepChr")
        beg = charVal(begChr) ?? beg
        end = charVal(endChr) ?? end
        sep = charVal(sepChr) ?? sep
      }
      const items = kids(el, "e").map(childrenToLatex)
      const body = items.join(withAmp("escape", () => literalLatex(sep)))
      return join("\\left" + mapDelim(beg, true), body) + "\\right" + mapDelim(end, false)
    }

    // 행렬
    case "m": {
      const rows: string[] = []
      for (const mr of kids(el, "mr")) {
        const cells = withAmp("escape", () => kids(mr, "e").map(childrenToLatex))
        rows.push(cells.join(" & "))
      }
      return "\\begin{matrix}" + rows.join(" \\\\ ") + "\\end{matrix}"
    }

    // 상자/박스 (acc 와 유사하지만 bar 가 아닌 box)
    case "box":
      return childrenToLatex(el)

    // 함수 적용 (sin, cos, log …)
    case "func": {
      const fn = firstKid(el, "fName")
      const e = firstKid(el, "e")
      const fnStr = fn ? childrenToLatex(fn).trim() : ""
      const body = e ? childrenToLatex(e) : ""
      const fnLatex = FUNC_NAMES.has(fnStr) ? "\\" + fnStr : fnStr
      return fnLatex + grp(body)
    }

    // 악센트 (hat/bar/vec/…)
    case "acc": {
      const accPr = firstKid(el, "accPr")
      let chr = ""
      if (accPr) {
        const chrEl = firstKid(accPr, "chr")
        if (chrEl) chr = chrEl.getAttribute("m:val") ?? chrEl.getAttribute("val") ?? ""
      }
      // default accent = U+0302 (circumflex)
      if (!chr) chr = "̂"
      const e = firstKid(el, "e")
      const body = e ? childrenToLatex(e) : ""
      const cmd = ACCENT_MAP[chr] ?? "\\hat"
      return cmd + grp(body)
    }

    // bar (위/아래 줄)
    case "bar": {
      const barPr = firstKid(el, "barPr")
      let pos = "top"
      if (barPr) {
        const posEl = firstKid(barPr, "pos")
        if (posEl) pos = posEl.getAttribute("m:val") ?? posEl.getAttribute("val") ?? pos
      }
      const e = firstKid(el, "e")
      const body = e ? childrenToLatex(e) : ""
      return (pos === "bot" ? "\\underline" : "\\overline") + grp(body)
    }

    // lim 위/아래
    case "limLow": {
      const e = firstKid(el, "e")
      const lim = firstKid(el, "lim")
      const base = e ? childrenToLatex(e).trim() : ""
      const below = lim ? childrenToLatex(lim) : ""
      // 만약 base 가 "lim"/"max"/"min" 이면 \lim_{...} 식으로
      if (FUNC_NAMES.has(base)) return "\\" + base + "_" + grp(below)
      return base + "_" + grp(below)
    }
    case "limUpp": {
      const e = firstKid(el, "e")
      const lim = firstKid(el, "lim")
      const base = e ? childrenToLatex(e).trim() : ""
      const above = lim ? childrenToLatex(lim) : ""
      if (FUNC_NAMES.has(base)) return "\\" + base + "^" + grp(above)
      return base + "^" + grp(above)
    }

    // group character (over/underset 비슷)
    case "groupChr":
      return childrenToLatex(firstKid(el, "e") ?? el)

    // 수식 배열: 한 줄짜리 끝의 수식 번호 `#(43)` 는 \tag{43} (#106).
    // 여러 줄은 줄마다 `\\` 로 나눈다(이어 붙이면 "x=1" 과 "y=2" 가 x=1y=2 가 됐다). Word 정렬 표지 & 가 있으면 aligned, 없으면 가운데 맞춤 gathered
    case "eqArr": {
      const rows = kids(el, "e")
      if (rows.length > 1) {
        const lines = withAmp("keep", () => rows.map(childrenToLatex))
        const env = lines.some(l => /(^|[^\\])&/.test(l)) ? "aligned" : "gathered"
        return "\\begin{" + env + "}" + lines.join(" \\\\ ") + "\\end{" + env + "}"
      }
      if (rows.length === 0) return childrenToLatex(el)
      const one = withAmp("drop", () => childrenToLatex(rows[0]))
      const m = one.match(EQ_NUMBER_RE)
      return m ? one.slice(0, m.index) + " \\tag{" + (m[1] ?? m[2]).trim() + "}" : one
    }

    // box/borderBox/phantom/… 는 자식 본문만 유지
    case "borderBox":
    case "phant":
      return childrenToLatex(el)

    // 최상위 컨테이너
    case "oMath":
    case "oMathPara":
      return childrenToLatex(el)

    // 메타 — 속성만 들어있으므로 출력 제외
    case "rPr":
    case "fPr":
    case "sSubPr":
    case "sSupPr":
    case "sSubSupPr":
    case "radPr":
    case "naryPr":
    case "dPr":
    case "accPr":
    case "barPr":
    case "funcPr":
    case "mPr":
    case "ctrlPr":
      return ""

    default:
      // 자식 연결로 폴백 (모르면 재귀)
      return childrenToLatex(el)
  }
}

/** 최상위 OMML 엘리먼트인지 */
export function isOmmlRoot(el: Element): boolean {
  const t = lname(el)
  return t === "oMath" || t === "oMathPara"
}

/**
 * OMML 엘리먼트(`<m:oMath>` 또는 `<m:oMathPara>`) 를 LaTeX 로 변환.
 * 공백은 정규화(중복 제거 + trim)만 하고 delim($/$$)은 호출자가 추가.
 */
export function ommlElementToLatex(el: Element): string {
  if (!isOmmlRoot(el)) return ""
  const raw = childrenToLatex(el)
  return raw.replace(/\s+/g, " ").trim()
}

/** `<m:oMathPara>` 는 display mode */
export function isDisplayMath(el: Element): boolean {
  return lname(el) === "oMathPara"
}
