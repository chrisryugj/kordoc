/**
 * HWPX/HWP equation script → LaTeX
 *
 * Ported from hml-equation-parser (Python, Apache 2.0)
 *   https://github.com/OpenBapul/hml-equation-parser
 *   Copyright 2018 Open Bapul
 *   See THIRD_PARTY/hml-equation-parser.txt for the full license.
 *
 * Entry point: `hmlToLatex(script)`.
 *
 * Notes:
 * - The input is the raw text of <hp:script> inside <hp:equation>, i.e.
 *   Hancom's mini equation language ("HULK-style"). Example:
 *     x = { -b +- SQRT { b^2 -4ac } } over {2a}
 *   is converted to:
 *     x = \frac { -b +- \sqrt { b^2 -4ac } }{2a}
 * - The algorithm is a direct port of hulkEqParser.py / hulkReplaceMethod.py
 *   with the same 5-pass rewrite (frac → rootOf → matrix → bar → brace).
 */

import { replaceBarScan, replaceBraceScan, replaceFracScan, replaceMatrixScan, replaceRootScan } from "./equation-scan.js"

interface MatrixMapping {
  begin: string
  end: string
  removeOutterBrackets: boolean
}

// ─── convertMap (from convertMap.json) ────────────────────────────────────
// Single-token replacements (applied to each whitespace-delimited token).
// Exported for equation-generate.ts: 예약어 도출 + 전 토큰 왕복 테스트 (PR #39).
export const CONVERT_MAP: Record<string, string> = {
  TIMES: "\\times", times: "\\times",
  LEFT: "\\left", RIGHT: "\\right",
  under: "\\underline",
  SMALLSUM: "\\sum", sum: "\\sum",
  SMALLPROD: "\\prod", prod: "\\prod",
  SMALLINTER: "\\cap",
  CUP: "\\cup",
  OPLUS: "\\oplus", OMINUS: "\\ominus", OTIMES: "\\otimes", ODIV: "\\oslash", ODOT: "\\odot",
  LOR: "\\lor", LAND: "\\land",
  SUBSET: "\\subset", SUPERSET: "\\supset", SUBSETEQ: "\\subseteq", SUPSETEQ: "\\supseteq",
  IN: "\\in", OWNS: "\\owns", NOTIN: "\\notin",
  LEQ: "\\leq", GEQ: "\\geq",
  "<<": "\\ll", ">>": "\\gg", "<<<": "\\lll", ">>>": "\\ggg",
  PREC: "\\prec", SUCC: "\\succ",
  UPLUS: "\\uplus",
  "±": "\\pm", "+-": "\\pm", "-+": "\\mp", "÷": "\\div",
  cdot: "\\cdot",
  CIRC: "\\circ", BULLET: "\\bullet", DEG: " ^\\circ",
  AST: "\\ast", STAR: "\\bigstar", BIGCIRC: "\\bigcirc",
  EMPTYSET: "\\emptyset",
  THEREFORE: "\\therefore", BECAUSE: "\\because", EXIST: "\\exists",
  // 한글 수식 편집기는 소문자 therefore·because 도 같은 기호로 그린다(#148) — 생성 쪽 정준형은 대문자(equation-generate COMMAND_MAP)
  therefore: "\\therefore", because: "\\because",
  "!=": "\\neq",
  SMCOPROD: "\\coprod", coprod: "\\coprod",
  SQCAP: "\\sqcap", SQCUP: "\\sqcup",
  SQSUBSET: "\\sqsubset", SQSUBSETEQ: "\\sqsubseteq",
  BIGSQCUP: "\\bigsqcup",
  BIGOPLUS: "\\bigoplus", BIGOTIMES: "\\bigotimes", BIGODOT: "\\bigodot", BIGUPLUS: "\\biguplus",
  inter: "\\bigcap", union: "\\bigcup",
  BIGOMINUS: "{\\Large\\ominus}", BIGODIV: "{\\Large\\oslash}",
  UNDEROVER: "",
  SIM: "\\sim", APPROX: "\\approx", SIMEQ: "\\simeq", CONG: "\\cong",
  "==": "\\equiv",
  DIAMOND: "\\diamond", FORALL: "\\forall",
  prime: "'", Partial: "\\partial", INF: "\\infty", PROPTO: "\\propto",
  lim: "\\lim", Lim: "\\lim",
  larrow: "\\leftarrow", "->": "\\rightarrow",
  uparrow: "\\uparrow", downarrow: "\\downarrow",
  LARROW: "\\Leftarrow", RARROW: "\\Rightarrow",
  UPARROW: "\\Uparrow", DOWNARROW: "\\Downarrow",
  udarrow: "\\updownarrow",
  "<->": "\\leftrightarrow",
  UDARROW: "\\Updownarrow", LRARROW: "\\Leftrightarrow",
  NWARROW: "\\nwarrow", SEARROW: "\\searrow", NEARROW: "\\nearrow", SWARROW: "\\swarrow",
  HOOKLEFT: "\\hookleftarrow", HOOKRIGHT: "\\hookrightarrow",
  PVER: "\\|", MAPSTO: "\\mapsto",
  CDOTS: "\\cdots", LDOTS: "\\ldots", VDOTS: "\\vdots", DDOTS: "\\ddots",
  DAGGER: "\\dagger", DDAGGER: "\\ddagger", DOTEQ: "\\doteq",
  image: "\\fallingdotseq", REIMAGE: "\\risingdotseq",
  ASYMP: "\\asymp", ISO: "\\Bumpeq",
  DSUM: "\\dotplus", XOR: "\\veebar",
  TRIANGLE: "\\triangle", NABLA: "\\nabla",
  ANGLE: "\\angle", MSANGLE: "\\measuredangle", SANGLE: "\\sphericalangle",
  VDASH: "\\vdash", DASHV: "\\dashv",
  BOT: "\\bot", TOP: "\\top", MODELS: "\\models",
  LAPLACE: "\\mathcal{L}",
  CENTIGRADE: "^{\\circ}C", FAHRENHEIT: "^{\\circ}F",
  LSLANT: "\\diagup", RSLANT: "\\diagdown",

  sqrt: "\\sqrt",
  int: "\\int", dint: "\\iint", tint: "\\iiint", oint: "\\oint",

  alpha: "\\alpha", beta: "\\beta", gamma: "\\gamma", delta: "\\delta",
  epsilon: "\\epsilon", zeta: "\\zeta", eta: "\\eta", theta: "\\theta",
  iota: "\\iota", kappa: "\\kappa", lambda: "\\lambda", mu: "\\mu",
  nu: "\\nu", xi: "\\xi", omicron: "\\omicron", pi: "\\pi",
  rho: "\\rho", sigma: "\\sigma", tau: "\\tau", upsilon: "\\upsilon",
  phi: "\\phi", chi: "\\chi", psi: "\\psi", omega: "\\omega",
  ALPHA: "A", BETA: "B", GAMMA: "\\Gamma", DELTA: "\\Delta",
  EPSILON: "E", ZETA: "Z", ETA: "H", THETA: "\\Theta",
  IOTA: "I", KAPPA: "K", LAMBDA: "\\Lambda", MU: "M",
  NU: "N", XI: "\\Xi", OMICRON: "O", PI: "\\Pi",
  RHO: "P", SIGMA: "\\Sigma", TAU: "T", UPSILON: "\\Upsilon",
  PHI: "\\Phi", CHI: "X", PSI: "\\Psi", OMEGA: "\\Omega",

  "⌈": "\\lceil", "⌉": "\\rceil",
  // 네모 기호 — 글자 그대로 쓴다(HWP5 앞단 normalizeOperators 와 같은 뜻, 생성 \square 의 되읽기)
  "□": "\\square",
  "⌊": "\\lfloor", "⌋": "\\rfloor",
  "∥": "\\|",
  "⊐": "\\sqsupset", "⊒": "\\sqsupseteq",

  odint: "\\mathop ∯",
  otint: "\\mathop ∰",
  BIGSQCAP: "\\mathop ⨅",
  ATT: "\\mathop ※",
  HUND: "\\mathop ‰",
  THOU: "\\mathop ‱",
  IDENTICAL: "\\mathop ∷",
  RTANGLE: "\\mathop ⊾",
  BASE: "\\mathop ⌂",
  BENZENE: "\\mathop ⌬",
}

// Tokens rewritten to a HULK-prefixed marker, then expanded in second passes.
export const MIDDLE_CONVERT_MAP: Record<string, string> = {
  matrix: "HULKMATRIX",
  pmatrix: "HULKPMATRIX",
  bmatrix: "HULKBMATRIX",
  dmatrix: "HULKDMATRIX",
  eqalign: "HULKEQALIGN",
  cases: "HULKCASE",
  vec: "HULKVEC",
  dyad: "HULKDYAD",
  acute: "HULKACUTE",
  grave: "HULKGRAVE",
  dot: "HULKDOT",
  ddot: "HULKDDOT",
  bar: "HULKBAR",
  hat: "HULKHAT",
  check: "HULKCHECK",
  arch: "HULKARCH",
  tilde: "HULKTILDE",
  BOX: "HULKBOX",
  OVERBRACE: "HULKOVERBRACE",
  UNDERBRACE: "HULKUNDERBRACE",
}

const BAR_CONVERT_MAP: Record<string, string> = {
  HULKVEC: "\\overrightarrow",
  HULKDYAD: "\\overleftrightarrow",
  HULKACUTE: "\\acute",
  HULKGRAVE: "\\grave",
  HULKDOT: "\\dot",
  HULKDDOT: "\\ddot",
  HULKBAR: "\\overline",
  HULKHAT: "\\widehat",
  HULKCHECK: "\\check",
  HULKARCH: "\\overset{\\frown}",
  HULKTILDE: "\\widetilde",
  HULKBOX: "\\boxed",
}

const MATRIX_CONVERT_MAP: Record<string, MatrixMapping> = {
  HULKMATRIX: { begin: "\\begin{matrix}", end: "\\end{matrix}", removeOutterBrackets: true },
  HULKPMATRIX: { begin: "\\begin{pmatrix}", end: "\\end{pmatrix}", removeOutterBrackets: true },
  HULKBMATRIX: { begin: "\\begin{bmatrix}", end: "\\end{bmatrix}", removeOutterBrackets: true },
  HULKDMATRIX: { begin: "\\begin{vmatrix}", end: "\\end{vmatrix}", removeOutterBrackets: true },
  HULKCASE: { begin: "\\begin{cases}", end: "\\end{cases}", removeOutterBrackets: true },
  HULKEQALIGN: { begin: "\\eqalign{", end: "}", removeOutterBrackets: false },
}

const BRACE_CONVERT_MAP: Record<string, string> = {
  HULKOVERBRACE: "\\overbrace",
  HULKUNDERBRACE: "\\underbrace",
}

// ─── Bracket scanning helpers ─────────────────────────────────────────────

/**
 * Find a matching `{...}` pair at/after `startIdx`. Returns [start, end) such that eqString.slice(start, end)
 * is the full bracketed substring including the `{` and `}`.
 * Throws when no matching bracket exists.
 * (역방향 탐색은 replaceFrac 이 출력 배열 꼬리에서 직접 한다 — 문자열 전체를 뒤집던 방식이 over 마다 O(n))
 */
function findBrackets(eqString: string, startIdx: number): [number, number] {
  const startCur = eqString.indexOf("{", startIdx)
  if (startCur === -1) throw new Error("cannot find bracket")
  let bracketCount = 1
  for (let i = startCur + 1; i < eqString.length; i++) {
    const ch = eqString[i]
    if (ch === "{") bracketCount += 1
    else if (ch === "}") bracketCount -= 1
    if (bracketCount === 0) return [startCur, i + 1]
  }
  throw new Error("cannot find bracket")
}

/**
 * From a cursor inside a bracketed group, walk backward to the enclosing
 * `{` and return the outer `{...}` span.
 */
function findOutterBrackets(eqString: string, startIdx: number): [number, number] {
  const outer = findEnclosingBrackets(eqString, startIdx)
  if (!outer) throw new Error("cannot find bracket")
  return outer
}

/**
 * Find the nearest `{...}` group that actually encloses `startIdx`.
 * A previous closed group such as `_ { x } HULKBAR { y }` must not be
 * treated as the outer wrapper for `HULKBAR`.
 */
function findEnclosingBrackets(eqString: string, startIdx: number): [number, number] | null {
  let depth = 0
  for (let idx = startIdx - 1; idx >= 0; idx--) {
    const ch = eqString[idx]
    if (ch === "}") {
      depth += 1
    } else if (ch === "{") {
      if (depth > 0) {
        depth -= 1
        continue
      }
      try {
        const [start, end] = findBrackets(eqString, idx)
        if (start === idx && end > startIdx) return [start, end]
      } catch {
        return null
      }
      return null
    }
  }
  return null
}

// ─── Rewrite passes ───────────────────────────────────────────────────────

/**
 * "..." 리터럴과 \text{...} 스팬을 동일 길이 필러로 가린 사본 — 예약어(over/root/of)
 * 검색이 리터럴 내부 부분문자열을 연산자로 오인하지 않게 한다 (인덱스 정렬 보존).
 * 따옴표 홀수(비페어)면 해당 구간은 못 가리고 기존 동작으로 남는다.
 */
function maskLiteralSpans(eqString: string): string {
  return eqString
    .replace(/"[^"]*"/g, (m) => "￿".repeat(m.length))
    .replace(/\\text\{[^}]*\}/g, (m) => "￿".repeat(m.length))
}

/** 공백 경계의 독립 토큰으로만 예약어 검색 (리터럴 스팬 마스킹). 없으면 -1 */
function findKeywordToken(eqString: string, word: string, from = 0): number {
  const masked = maskLiteralSpans(eqString)
  for (let i = masked.indexOf(word, from); i !== -1; i = masked.indexOf(word, i + 1)) {
    const okL = i === 0 || /\s/.test(masked[i - 1])
    const okR = i + word.length === masked.length || /\s/.test(masked[i + word.length])
    if (okL && okR) return i
  }
  return -1
}

/**
 * `{1} over {2}` → `\frac{1}{2}`. over 토큰을 왼쪽부터 한 번 훑으며 출력 배열 꼬리에서 분자를 바꾼다.
 * 종전엔 over 하나마다 식 전체를 다시 가리고(maskLiteralSpans)·뒤집고(findBrackets 역방향)·이어 붙여
 * over n 개에 O(n²)였다(×2000 1.25초, ×4000 5.3초). 가림은 입력에서 한 번만 한다 — hmlToLatex 토큰화 뒤라
 * 치환이 따옴표를 더하거나 빼지 않고, \text{…} 안은 공백이 없어 over 토큰이 생기지 않으므로 매번 가린 것과 같다.
 * 원소는 한 글자(치환이 넣는 "\\frac" 만 한 원소 — 중괄호·공백이 없어 역방향 훑기에 글자열과 같다).
 * 지금은 equation-scan 의 연결 목록 판(겹친 묶음에서도 한 번 훑기)이 먼저고, 이 배열 판은 그것이 못 맡는 입력에만 쓴다.
 */
function replaceFrac(eqString: string): string {
  if (!eqString.includes("over")) return eqString
  return scanOr(eqString, replaceFracScan(eqString, maskLiteralSpans(eqString)), replaceFracSlow)
}

function replaceFracSlow(eqString: string): string {
  const hmlFrac = "over"
  const masked = maskLiteralSpans(eqString)
  const out: string[] = []
  let pos = 0 // eqString 에서 out 으로 옮긴 끝
  for (let cursor = masked.indexOf(hmlFrac); cursor !== -1; cursor = masked.indexOf(hmlFrac, cursor + 1)) {
    const okL = cursor === 0 || /\s/.test(masked[cursor - 1])
    const okR = cursor + hmlFrac.length === masked.length || /\s/.test(masked[cursor + hmlFrac.length])
    if (!okL || !okR) continue
    for (; pos < cursor; pos++) out.push(eqString[pos])
    // 분자는 over 바로 앞(공백 스킵)의 인접 토큰 — 왼쪽 가장 가까운 } 그룹을 잡아
    // 그 사이 콘텐츠를 무음 삭제하던 것 방지 (sqrt {x} + 1 over 2 에서 " + 1 " 증발)
    let end = out.length
    // 공백류 클래스를 findKeywordToken 경계(/\s/)와 일치시켜 다중줄 스크립트의 분자 무음
    // 유실 방지 — over 앞뒤가 \n·\t·nbsp 여도 분자 경계를 옳게 잡는다 (eqrt-3/eqrt-2 정합)
    while (end > 0 && /\s/.test(out[end - 1])) end--
    let numStart = end
    if (end > 0 && out[end - 1] === "}") {
      // 짝 { 까지 거꾸로 (없으면 종전 findBrackets 예외와 같이 여기서 멈춘다)
      let depth = 0
      for (numStart = end - 1; numStart >= 0; numStart--) {
        if (out[numStart] === "}") depth++
        else if (out[numStart] === "{" && --depth === 0) break
      }
      if (numStart < 0) break
      out.length = end
      out.splice(numStart, 0, "\\frac")
    } else {
      while (numStart > 0 && !/\s/.test(out[numStart - 1])) numStart--
      if (numStart === end) break // 빈 분자
      out.length = end
      out.splice(numStart, 0, "\\frac", "{")
      out.push("}")
    }
    pos = cursor + hmlFrac.length
  }
  return out.join("") + eqString.slice(pos)
}

/**
 * 한 번 훑기(equation-scan)가 못 맡는 입력(괄호 짝이 어긋남, 지우는 글에 닫는 괄호·따옴표)은 아래 종전 단계로. 종전 단계는 자리 수 × 글 길이라
 * 이 길이를 넘으면 그 단계를 건너뛴다. 한컴 수식 글은 길어야 수백 자다(코퍼스 가장 긴 수식 352자)
 */
const SLOW_PASS_MAX = 20_000
const scanOr = (s: string, scanned: string | null, slow: (s: string) => string): string =>
  scanned ?? (s.length <= SLOW_PASS_MAX ? slow(s) : s)

/** `root {1} of {2}` → `\sqrt[1]{2}` */
function replaceRootOf(eqString: string): string {
  if (!eqString.includes("root")) return eqString
  return scanOr(eqString, replaceRootScan(eqString, maskLiteralSpans(eqString)), replaceRootOfSlow)
}

function replaceRootOfSlow(eqString: string): string {
  while (true) {
    const rootCursor = findKeywordToken(eqString, "root")
    if (rootCursor === -1) break
    try {
      const elem1 = findBrackets(eqString, rootCursor)
      const e1 = eqString.slice(elem1[0] + 1, elem1[1] - 1)
      // of는 root의 지수 그룹 바로 뒤에서만 유효 — 전역 첫 매치는 리터럴/선행 텍스트를 오인한다.
      // of 없는 root 는 제곱근이다(한컴 PDF: "3 root5" → 3√5, "(2a,~ root3 )" → (2a,√3))
      const ofCursor = findKeywordToken(eqString, "of", elem1[1])
      if (ofCursor === -1 || eqString.slice(elem1[1], ofCursor).trim()) {
        eqString = eqString.slice(0, rootCursor) + "\\sqrt" + "{" + e1 + "}" + eqString.slice(elem1[1])
        continue
      }
      const elem2 = findBrackets(eqString, ofCursor)
      const e2 = eqString.slice(elem2[0] + 1, elem2[1] - 1)
      eqString =
        eqString.slice(0, rootCursor) +
        "\\sqrt" +
        "[" + e1 + "]" +
        "{" + e2 + "}" +
        eqString.slice(elem2[1] + 1)
    } catch {
      return eqString
    }
  }
  return eqString
}

/** matrix/pmatrix/bmatrix/dmatrix/cases/eqalign expansion. */
function replaceAllMatrix(eqString: string): string {
  const replaceElements = (bracketStr: string): string => {
    let inner = bracketStr.slice(1, -1) // strip outer `{` `}`
    inner = inner.replace(/#/g, " \\\\ ")
    inner = inner.replace(/&amp;/g, "&")
    return inner
  }

  const replaceMatrix = (input: string, matStr: string, matElem: MatrixMapping): string => {
    while (true) {
      const cursor = input.indexOf(matStr)
      if (cursor === -1) break
      try {
        const [eStart, eEnd] = findBrackets(input, cursor)
        const elem = replaceElements(input.slice(eStart, eEnd))
        let beforeMat: string
        let afterMat: string
        const outer = matElem.removeOutterBrackets ? findEnclosingBrackets(input, cursor) : null
        if (outer && outer[1] >= eEnd) {
          const [bStart, bEnd] = outer
          beforeMat = input.slice(0, bStart)
          afterMat = input.slice(bEnd)
        } else {
          beforeMat = input.slice(0, cursor)
          afterMat = input.slice(eEnd)
        }
        input = beforeMat + matElem.begin + elem + matElem.end + afterMat
      } catch {
        return input
      }
    }
    return input
  }

  for (const [matKey, matElem] of Object.entries(MATRIX_CONVERT_MAP)) {
    if (!eqString.includes(matKey)) continue
    eqString = scanOr(eqString, replaceMatrixScan(eqString, matKey, matElem.begin, matElem.end, matElem.removeOutterBrackets),
      s => replaceMatrix(s, matKey, matElem))
  }
  return eqString
}

/** vec/hat/bar/dot/ddot/tilde/… (HULK-prefixed) → LaTeX accent. */
function replaceAllBar(eqString: string): string {
  const replaceBar = (input: string, barStr: string, barElem: string): string => {
    while (true) {
      const cursor = input.indexOf(barStr)
      if (cursor === -1) break
      try {
        const [eStart, eEnd] = findBrackets(input, cursor)
        const elem = input.slice(eStart, eEnd)
        const outer = findEnclosingBrackets(input, cursor)
        // 바깥 묶음은 막대와 그 인자만 담고, 분수·첨자·근호의 인자 자리가 아닐 때만 벗긴다 — 분자 "{bar{AB}} over {t}" 를 벗기면
        // \frac\overline{AB}{t}(분수 인자가 명령 하나), "{bar{AH} - bar{CH}}" 를 벗기면 "- bar{CH}" 가 사라졌다
        const pure = outer && outer[1] >= eEnd && !input.slice(outer[0] + 1, cursor).trim() && !input.slice(eEnd, outer[1] - 1).trim() &&
          !/(?:\\frac|\\sqrt|[}\]^_])\s*$/.test(input.slice(0, outer[0]))
        const [replaceStart, replaceEnd] = pure ? outer : [cursor, eEnd]
        const beforeBar = input.slice(0, replaceStart)
        const afterBar = input.slice(replaceEnd)
        input = beforeBar + barElem + elem + afterBar
      } catch {
        return input
      }
    }
    return input
  }

  for (const [barKey, barElem] of Object.entries(BAR_CONVERT_MAP)) {
    if (!eqString.includes(barKey)) continue
    eqString = scanOr(eqString, replaceBarScan(eqString, barKey, barElem), s => replaceBar(s, barKey, barElem))
  }
  return eqString
}

/** overbrace/underbrace: `BRACE {body} {label}` → `\overbrace{body}^{label}` */
function replaceAllBrace(eqString: string): string {
  const replaceBrace = (input: string, braceStr: string, braceElem: string): string => {
    while (true) {
      const cursor = input.indexOf(braceStr)
      if (cursor === -1) break
      try {
        const [eStart1, eEnd1] = findBrackets(input, cursor)
        const [eStart2, eEnd2] = findBrackets(input, eEnd1)
        const elem1 = input.slice(eStart1, eEnd1)
        const elem2 = input.slice(eStart2, eEnd2)
        const beforeBrace = input.slice(0, cursor)
        const afterBrace = input.slice(eEnd2)
        input = beforeBrace + braceElem + elem1 + "^" + elem2 + afterBrace
      } catch {
        return input
      }
    }
    return input
  }

  for (const [braceKey, braceElem] of Object.entries(BRACE_CONVERT_MAP)) {
    if (!eqString.includes(braceKey)) continue
    eqString = scanOr(eqString, replaceBraceScan(eqString, braceKey, braceElem), s => replaceBrace(s, braceKey, braceElem))
  }
  return eqString
}

// ─── 붙여 쓴 명령·맨 항목 (한컴 수식 편집기 읽기) ─────────────────────────────

/** 함수 이름 — CONVERT_MAP 에 없지만 한컴이 명령으로 읽어 붙여 써도 떼어 그린다("costheta" → cos θ) */
const FUNCTION_WORDS = ["sin", "cos", "tan", "cot", "sec", "csc", "log", "ln", "exp"]
/** 글꼴 지시(로만체·이탤릭) — 글자가 아니라 서식이라 LaTeX 에선 뺀다(hwp5 경로도 같다) */
const FONT_WORDS = new Set(["rm", "it"])
const GLUE_WORDS = new Set(
  [...Object.keys(CONVERT_MAP), ...Object.keys(MIDDLE_CONVERT_MAP), "over", "root", "of", ...FUNCTION_WORDS, ...FONT_WORDS]
    .filter(w => /^[A-Za-z]{2,}$/.test(w)),
)

/** 아직 LaTeX 로 옮기지 않는 한컴 예약어 — 쪼개면 다른 명령이 된다("pile" → pi·le = π ≤) */
const KEEP_WORDS = new Set(["pile", "lpile", "rpile"])

/** 사전 낱말 가운데 가장 긴 것의 길이. 쪼개기 후보 끝을 여기까지만 본다 */
const maxWordLength = (words: Iterable<string>) => { let m = 0; for (const w of words) if (w.length > m) m = w.length; return m }
const GLUE_MAX = maxWordLength(GLUE_WORDS)

/**
 * 글자 덩어리를 명령들로만 쪼갠다("costheta" → cos·theta, "timesrmbar" → times·rm·bar). 안 되면 null.
 * 앞에서부터 긴 낱말을 먼저 고르되 남은 뒤가 쪼개지는 것만 고른다. 뒤에서 앞으로 채우는 표 한 벌로 같은 답을 낸다.
 * 후보 끝은 사전 최장 낱말 길이까지만 봐서 덩어리 길이에 비례한다(종전 재귀는 세제곱 시간·긴 덩어리에서 호출 스택 넘침).
 */
function splitIntoWords(w: string, has: (w: string) => boolean, maxLen: number): string[] | null {
  const n = w.length
  const next = new Int32Array(n + 1).fill(-1) // next[i]: i 에서 시작한 낱말의 끝, -1 이면 i 부터는 못 쪼갬
  next[n] = n
  for (let i = n - 1; i >= 0; i--) {
    for (let j = Math.min(n, i + maxLen); j > i + 1; j--) {
      if (next[j] >= 0 && has(w.slice(i, j))) { next[i] = j; break }
    }
  }
  if (next[0] < 0) return null
  const parts: string[] = []
  for (let i = 0; i < n; i = next[i]) parts.push(w.slice(i, next[i]))
  return parts
}

/**
 * 붙여 쓴 명령을 떼어 낸다 — 한컴은 "4times2"·"over13"·"(sqrt"·"prime(x)"·"=LEFT"·"costheta" 의 명령을 그대로 읽는다(3-09월 교육 통합
 * 시험지: 한컴 PDF 가 "12 over13" 을 12/13, "costheta" 를 cos θ 로 그림). 공백 단위 토큰화는 이걸 글자로 흘렸다.
 * 덩어리가 명령 하나이거나 명령들로만 쪼개질 때만 떼고(뒤에 대문자 점 이름이 붙은 "rmAB" 는 rm·AB), 따옴표 글·백슬래시 명령은 그대로 둔다.
 */
export function splitGluedWords(s: string, extra?: ReadonlySet<string>): string {
  const has = (w: string) => GLUE_WORDS.has(w) || !!extra?.has(w)
  const maxLen = extra ? Math.max(GLUE_MAX, maxWordLength(extra)) : GLUE_MAX
  return s.replace(/"[^"]*"|(?<![\\A-Za-z])[A-Za-z]+/g, w => {
    if (w[0] === '"' || KEEP_WORDS.has(w)) return w
    if (has(w)) return ` ${w} `
    // 소문자 명령 뒤 대문자 점 이름("rmAB"·"barAR"·"itE")은 명령과 이름으로
    const tail = /^([a-z]+)([A-Z]+)$/.exec(w)
    const head = tail ? splitIntoWords(tail[1], has, maxLen) : null
    const parts = splitIntoWords(w, has, maxLen) ?? (head ? [...head, tail![2]] : null)
    return parts ? ` ${parts.join(" ")} ` : w
  })
}

/** 인자 하나를 받는 앞 연산자 — 맨 인자("sqrt 17"·"bar AB")를 감싸야 뒤 단계가 그 항목만 본다 */
const PREFIX_OPS = new Set(["\\sqrt", ...Object.keys(BAR_CONVERT_MAP)])

function matchForward(t: string[], i: number): number {
  for (let d = 0, k = i; k < t.length; k++) {
    if (t[k] === "{") d++
    else if (t[k] === "}" && --d === 0) return k
  }
  return -1
}
function matchBackward(t: string[], j: number): number {
  for (let d = 0, k = j; k >= 0; k--) {
    if (t[k] === "}") d++
    else if (t[k] === "{" && --d === 0) return k
  }
  return -1
}
/** 항목이 될 수 없는 토큰 — 구조 예약어·괄호·첨자 기호·행렬 구분 */
const NOT_ATOM = /^(?:over|root|of|[{}^_&#]|\\right)$/
const endsWithScript = (tok: string) => tok.length > 1 && /[\^_]$/.test(tok)

/**
 * i 에서 시작하는 원자(중괄호 묶음·\left…\right·앞 연산자+인자·토큰 하나)의 끝. 없으면 -1.
 * 앞 연산자·root 사슬("sqrt sqrt … x"·"root root … x")은 재귀 대신 반복문으로 푼다. 종전 재귀는 사슬 길이만큼 호출 스택을 쌓아
 * "sqrt " 1만 3천 번(65KB)에서 넘쳤다. 끝은 재귀와 같다: 안쪽 root 부터 첫 인자 뒤에 of 가 오면 of 뒤 원자의 끝이 그 root 의 끝
 */
function atomEnd(t: string[], i: number): number {
  let roots = 0 // 첫 인자를 읽는 중인 root 수
  for (;;) {
    const tok = t[i]
    let e: number
    if (tok === "{") e = matchForward(t, i)
    else if (tok === "root") { roots++; i++; continue } // "root {5}" 또는 "root {3} of {x}": 근호도 한 항목("2 over root5" = 2/√5)
    else if (tok === undefined || NOT_ATOM.test(tok)) e = -1
    else if (tok === "\\left") {
      e = -1
      for (let d = 0, k = i; k < t.length; k++) {
        if (t[k] === "\\left") d++
        else if (t[k] === "\\right" && --d === 0) { e = k + 1 < t.length ? k + 1 : -1; break }
      }
    } else if (PREFIX_OPS.has(tok)) { i++; continue }
    else e = i
    while (roots > 0 && e >= 0 && t[e + 1] !== "of") roots--
    if (roots === 0 || e < 0) return e
    roots-- // 첫 인자 뒤 of: of 뒤 원자를 읽어 그 끝이 이 root 의 끝
    i = e + 2
  }
}
/**
 * 짝 표(중괄호 짝·\left \right 짝, 짝 없으면 -1)와 원자 끝 표(atomEnd 와 같은 값, 뒤에서 앞으로 한 번에). 표가 있으면 아래 함수들이
 * 자리마다 다시 걷지 않는다. 종전엔 "sqrt sqrt … x"·"bar bar … x"·"root root … x" 사슬에서 자리마다 사슬 끝까지 걸어 제곱이었다
 */
interface Tables { pair: Int32Array; end: Int32Array }
function tokenTables(t: string[]): Tables {
  const n = t.length
  const pair = new Int32Array(n).fill(-1)
  const braces: number[] = [], lefts: number[] = []
  for (let i = 0; i < n; i++) {
    const tok = t[i]
    if (tok === "{") braces.push(i)
    else if (tok === "\\left") lefts.push(i)
    else if (tok === "}" || tok === "\\right") {
      const st = tok === "}" ? braces : lefts
      if (st.length) { const o = st.pop()!; pair[o] = i; pair[i] = o }
    }
  }
  const end = new Int32Array(n + 2).fill(-1)
  for (let i = n - 1; i >= 0; i--) {
    const tok = t[i]
    if (tok === "{") end[i] = pair[i]
    else if (tok === "root") { const e = end[i + 1]; end[i] = e >= 0 && t[e + 1] === "of" ? end[e + 2] : e }
    else if (NOT_ATOM.test(tok)) end[i] = -1
    else if (tok === "\\left") end[i] = pair[i] >= 0 && pair[i] + 1 < n ? pair[i] + 1 : -1
    else if (PREFIX_OPS.has(tok)) end[i] = end[i + 1]
    else end[i] = i
  }
  return { pair, end }
}

/** j 에서 끝나는 원자의 시작. 없으면 -1 */
function atomStart(t: string[], j: number, tb?: Tables): number {
  const tok = t[j]
  if (tok === undefined) return -1
  if (tok === "}") {
    const s = tb ? tb.pair[j] : matchBackward(t, j)
    if (s > 0 && (PREFIX_OPS.has(t[s - 1]) || t[s - 1] === "root")) return s - 1
    if (s > 1 && t[s - 1] === "of" && t[s - 2] === "}") {
      const g = tb ? tb.pair[s - 2] : matchBackward(t, s - 2)
      if (g > 0 && t[g - 1] === "root") return g - 1
    }
    return s
  }
  if (j > 0 && t[j - 1] === "\\right") {
    if (tb) return tb.pair[j - 1]
    for (let d = 0, k = j - 1; k >= 0; k--) {
      if (t[k] === "\\right") d++
      else if (t[k] === "\\left" && --d === 0) return k
    }
    return -1
  }
  if (NOT_ATOM.test(tok) || tok === "\\left" || PREFIX_OPS.has(tok)) return -1
  return j
}
/** i 에서 시작하는 항목(원자 + 위·아래 첨자 사슬)의 끝 — 첨자는 over 보다 단단히 붙는다(x^2 over a^2 = x²/a²) */
function elemEnd(t: string[], i: number, tb?: Tables): number {
  let e = tb ? tb.end[i] : atomEnd(t, i)
  while (e >= 0) {
    const k = t[e + 1] === "^" || t[e + 1] === "_" ? e + 2 : endsWithScript(t[e]) ? e + 1 : -1
    const e2 = k < 0 ? -1 : tb ? tb.end[k] : atomEnd(t, k)
    if (e2 < 0) break
    e = e2
  }
  return e
}
/** j 에서 끝나는 항목의 시작 */
function elemStart(t: string[], j: number, tb?: Tables): number {
  let s = atomStart(t, j, tb)
  while (s > 0) {
    const p = t[s - 1]
    if (p === "^" || p === "_") {
      const s2 = s >= 2 ? atomStart(t, s - 2, tb) : -1
      if (s2 < 0) break
      s = s2
    } else if (endsWithScript(p) && !NOT_ATOM.test(p)) s = s - 1
    else break
  }
  return s
}
const isGroup = (t: string[], s: number, e: number, tb?: Tables) => t[s] === "{" && (tb ? tb.pair[s] : matchForward(t, s)) === e

/** 감쌀 자리 개수(open: 그 토큰 앞 {, close: 그 토큰 뒤 })를 펼친다. 넣은 괄호는 따옴표 밖 */
function spread(t: string[], quoted: boolean[], open: Int32Array, close: Int32Array): [string[], boolean[]] {
  const a: string[] = [], q: boolean[] = []
  for (let i = 0; i < t.length; i++) {
    for (let k = open[i]; k > 0; k--) { a.push("{"); q.push(false) }
    a.push(t[i]); q.push(quoted[i])
    for (let k = close[i]; k > 0; k--) { a.push("}"); q.push(false) }
  }
  return [a, q]
}

/**
 * 맨 항목을 중괄호로 감싼다 — 한컴은 over 앞뒤·sqrt·막대(bar 등)·root…of 의 인자를 중괄호 없이도 한 항목으로 읽는데
 * 뒤 단계는 {…} 묶음만 찾는다. "5 over 13" 이 \frac{5} 13(LaTeX 로는 5/1 다음 3), "bar AB" 가 HULKBAR 표지째 새던 것.
 */
function braceBareOperands(t: string[]): string[] {
  // 공백 있는 따옴표 글("sum over items")은 여러 토큰에 걸친다 — 그 안 over·root 는 글자다(replaceFrac 의 maskLiteralSpans 와 같은 뜻)
  const inQuote: boolean[] = []
  for (let i = 0, open = false; i < t.length; i++) {
    inQuote.push(open)
    if ((t[i].match(/"/g) ?? []).length % 2) open = !open
  }
  // \left…\right 원자는 \right 뒤 토큰까지라(구분 기호 자리) 그 끝이 앞 연산자·여는 괄호일 수도 있다. 그 끝 뒤에 넣은 } 가
  // 뒤 원자를 바꾸므로 표로 셀 수 없다: 짧으면 종전 차례(splice)로. 길면(제곱이라) 표로 세며, 그런 꼴의 식만 감싸기가 종전과 다를 수 있다
  if (t.length <= SLOW_TOKENS && t.includes("\\left")) return overOperandsSlow(prefixOperandsSlow(t, inQuote), inQuote)
  // 1) 앞 연산자·root 의 인자. 감쌀 자리는 개수로 적었다가 한 번에 편다(종전엔 감쌀 때마다 splice 로 배열을 밀었다). 감싼 묶음은
  //    원자 하나를 덮어 그 끝을 바꾸지 않고, 뒤에서 읽는 자리 앞에는 묶음이 새로 생기지 않으므로 원래 토큰의 표로 센 값이 종전과 같다
  const tb = tokenTables(t)
  const open = new Int32Array(t.length), close = new Int32Array(t.length)
  for (let i = 0; i < t.length; i++) {
    if (inQuote[i]) continue
    if (PREFIX_OPS.has(t[i]) && t[i + 1] !== "{") {
      const e = tb.end[i + 1]
      if (e >= 0) { open[i + 1]++; close[e]++ }
    } else if (t[i] === "root") {
      const e = tb.end[i + 1]
      if (e >= 0 && t[i + 1] !== "{") { open[i + 1]++; close[e]++ }
      if (e >= 0 && t[e + 1] === "of") {
        const e2 = tb.end[e + 2]
        if (e2 >= 0 && t[e + 2] !== "{") { open[e + 2]++; close[e2]++ }
      }
    }
  }
  const [a, q] = spread(t, inQuote, open, close)
  // 2) over 앞뒤 항목. 표로 셀 수 없는 입력(오른쪽 over 의 감싼 인자까지 걸치는 항목)은 종전 splice 차례로
  return overOperands(a, q) ?? (a.length <= SLOW_TOKENS ? overOperandsSlow(a, q) : a)
}

/** over 감싸기를 종전 차례(splice)로 할 토큰 수 상한(종전 차례는 자리 수 × 토큰 수다) */
const SLOW_TOKENS = 5_000

/**
 * over 앞뒤 맨 항목을 오른쪽 over 부터 감싼다(개수로 적고 한 번에 편다). 왼쪽 항목은 이 over 앞이라 앞서 감싼 자리가 없고,
 * 오른쪽 항목이 바로 뒤 over 의 감싼 왼쪽 인자면 묶음이라 그대로 둔다. 오른쪽 항목이 그보다 뒤까지 걸치면 null
 */
function overOperands(a: string[], q: boolean[]): string[] | null {
  if (!a.includes("over")) return a
  const tb = tokenTables(a)
  const open = new Int32Array(a.length + 1), close = new Int32Array(a.length)
  let left = a.length // 앞서 감싼 왼쪽 인자 가운데 가장 왼쪽 시작
  for (let k = a.length - 1; k > 0; k--) {
    if (a[k] !== "over" || q[k]) continue
    if (!open[k + 1]) {
      const e = elemEnd(a, k + 1, tb)
      if (e >= left) return null
      if (e >= 0 && !isGroup(a, k + 1, e, tb)) { open[k + 1]++; close[e]++ }
    }
    const s = elemStart(a, k - 1, tb)
    if (s >= 0 && !isGroup(a, s, k - 1, tb)) { open[s]++; close[k - 1]++; left = s }
  }
  return spread(a, q, open, close)[0]
}

/** 종전 차례: 감쌀 때마다 괄호를 끼워 넣고(splice) 그 배열에서 다시 센다 */
function spliceWrap(t: string[], inQuote: boolean[], s: number, e: number): void {
  t.splice(e + 1, 0, "}"); t.splice(s, 0, "{")
  inQuote.splice(e + 1, 0, false); inQuote.splice(s, 0, false)
}

function prefixOperandsSlow(t: string[], inQuote: boolean[]): string[] {
  const wrap = (s: number, e: number) => spliceWrap(t, inQuote, s, e)
  for (let i = 0; i < t.length; i++) {
    if (inQuote[i]) continue
    if (PREFIX_OPS.has(t[i]) && t[i + 1] !== "{") {
      const e = atomEnd(t, i + 1)
      if (e >= 0) wrap(i + 1, e)
    } else if (t[i] === "root") {
      let e = atomEnd(t, i + 1)
      if (e >= 0 && !isGroup(t, i + 1, e)) { wrap(i + 1, e); e += 2 }
      if (e >= 0 && t[e + 1] === "of") {
        const e2 = atomEnd(t, e + 2)
        if (e2 >= 0 && !isGroup(t, e + 2, e2)) wrap(e + 2, e2)
      }
    }
  }
  return t
}

function overOperandsSlow(t: string[], inQuote: boolean[]): string[] {
  const wrap = (s: number, e: number) => spliceWrap(t, inQuote, s, e)
  for (let k = t.length - 1; k > 0; k--) {
    if (t[k] !== "over" || inQuote[k]) continue
    const e = elemEnd(t, k + 1)
    if (e >= 0 && !isGroup(t, k + 1, e)) wrap(k + 1, e)
    const s = elemStart(t, k - 1)
    if (s >= 0 && !isGroup(t, s, k - 1)) wrap(s, k - 1)
  }
  return t
}

/**
 * 왼쪽 첨자 LSUB·LSUP — "앞 항목 LSUB 인자" 는 인자를 앞 항목의 왼쪽 아래(위)에 단다: "P LSUB {3} _{2}" → {}_{3}P_{2}(₃P₂),
 * "{C_1} LSUB {3}" → {}_{3}{C_1}, "a {} LSUB {1}" → a{}_{1}. 앞 항목은 바로 앞 토큰이나 중괄호 묶음, 인자는 바로 뒤 토큰이나 묶음
 */
function replaceLeftScripts(t: string[]): string[] {
  if (!t.some(tok => /^ls(?:ub|up)$/i.test(tok))) return t
  // 앞 항목은 옮기지 않고 그 앞에 넣을 글을 적어 두었다가 끝에 한 번에 편다(묶음을 옮기거나 거꾸로 걸으면 LSUB 사슬에서 제곱이다)
  const pair = matchPairs(t)
  const out: string[] = [], openAt: number[] = [], opens: number[] = []
  const inserts = new Map<number, string[]>()
  for (let i = 0; i < t.length; i++) {
    const kind = /^ls(ub|up)$/i.exec(t[i])?.[1].toLowerCase()
    if (!kind) {
      openAt.push(t[i] === "}" && opens.length ? opens.pop()! : -1)
      if (t[i] === "{") opens.push(out.length)
      out.push(t[i])
      continue
    }
    // 앞 항목: 지금까지 낸 것의 끝 토큰 하나 또는 } 로 끝나는 묶음. 없으면 빈 묶음 자리(맨 앞)
    const last = out.length - 1
    const s = last >= 0 && out[last] === "}" && openAt[last] >= 0 ? openAt[last] : Math.max(last, 0)
    // 인자: 바로 뒤 토큰 하나 또는 { 로 여는 묶음(안쪽만)
    let arg: string[] = []
    if (t[i + 1] === "{" && pair[i + 1] > i + 1) { arg = t.slice(i + 2, pair[i + 1]); i = pair[i + 1] }
    else if (i + 1 < t.length && t[i + 1] !== "{") { arg = [t[i + 1]]; i++ }
    const ins = ["{", "}", kind === "ub" ? "_" : "^", "{", ...arg, "}"]
    const at = last >= 0 ? s : out.length
    inserts.set(at, [...(inserts.get(at) ?? []), ...ins])
  }
  if (!inserts.size) return out
  const res: string[] = []
  for (let k = 0; k <= out.length; k++) {
    const ins = inserts.get(k)
    if (ins) for (const tok of ins) res.push(tok)
    if (k < out.length) res.push(out[k])
  }
  return res
}

/** 중괄호 짝 표 — 여는 자리에 닫는 자리(짝 없으면 -1) */
function matchPairs(t: string[]): Int32Array {
  const pair = new Int32Array(t.length).fill(-1), st: number[] = []
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "{") st.push(i)
    else if (t[i] === "}" && st.length) pair[st.pop()!] = i
  }
  return pair
}

/** After single-token pass, fix `\left {` → `\left \{` and `\right }` → `\right \}`. */
function replaceBracket(strList: string[]): string[] {
  for (let i = 0; i < strList.length; i++) {
    if (strList[i] === "{" && i > 0 && strList[i - 1] === "\\left") strList[i] = "\\{"
    if (strList[i] === "}" && i > 0 && strList[i - 1] === "\\right") strList[i] = "\\}"
  }
  return strList
}

/**
 * Convert an HWPX equation script (mini Hancom equation language) to LaTeX.
 * Returns the converted LaTeX body (without `$` delimiters).
 */
export function hmlToLatex(hmlEqStr: string): string {
  if (!hmlEqStr) return ""

  // 스크립트 안 줄바꿈·탭은 공백 — HULK 행 구분은 `#` 이고 개행은 서식일 뿐이다. 남기면 토큰에
  // 붙어 LaTeX 로 새고(`5x+a \\ ⏎ }`), 인라인 수식 `$…$` 이 줄을 넘어 수식으로 인식되지 않는다 (math-001 cases)
  let s = splitGluedWords(hmlEqStr.replace(/[\r\n\t]+/g, " ").replace(/`/g, " "))
  s = s.replace(/\{/g, " { ").replace(/\}/g, " } ").replace(/&/g, " & ")

  let tokens = s.split(" ")
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    // hasOwn 필수 — `in`은 Object.prototype 키(constructor·toString 등)에도 걸려
    // 수식 토큰이 그 이름이면 함수가 치환값이 된다 (출력에 native code 주입/무음 삭제)
    if (FONT_WORDS.has(t)) tokens[i] = ""
    else if (Object.hasOwn(CONVERT_MAP, t)) tokens[i] = CONVERT_MAP[t]
    else if (Object.hasOwn(MIDDLE_CONVERT_MAP, t)) tokens[i] = MIDDLE_CONVERT_MAP[t]
    else {
      // EqEdit 리터럴 따옴표("int" 등 — 명령 해석 차단용) → \text{...}로 복원.
      // 생성기(equation-generate.ts)의 \text→"..." 출력과 고정점을 이룬다.
      // 공백 포함 다중 토큰 인용은 기존대로 통과 (토큰 단위라 식별 불가).
      const quoted = /^"(.+)"$/.exec(t)
      if (quoted) tokens[i] = `\\text{${quoted[1]}}`
    }
  }
  tokens = tokens.filter(tok => tok.length !== 0)
  tokens = braceBareOperands(replaceBracket(replaceLeftScripts(tokens)))

  let out = tokens.join(" ")
  out = replaceFrac(out)
  out = replaceRootOf(out)
  out = replaceAllMatrix(out)
  out = replaceAllBar(out)
  out = replaceAllBrace(out)

  return out
}
