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
 */
function replaceFrac(eqString: string): string {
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

/** `root {1} of {2}` → `\sqrt[1]{2}` */
function replaceRootOf(eqString: string): string {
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
    eqString = replaceMatrix(eqString, matKey, matElem)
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
    eqString = replaceBar(eqString, barKey, barElem)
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
    eqString = replaceBrace(eqString, braceKey, braceElem)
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

/** i 에서 시작하는 원자(중괄호 묶음·\left…\right·앞 연산자+인자·토큰 하나)의 끝. 없으면 -1 */
function atomEnd(t: string[], i: number): number {
  const tok = t[i]
  if (tok === "{") return matchForward(t, i)
  if (tok === "root") {
    // "root {5}" 또는 "root {3} of {x}" — 근호도 한 항목("2 over root5" = 2/√5)
    const e = atomEnd(t, i + 1)
    return e >= 0 && t[e + 1] === "of" ? atomEnd(t, e + 2) : e
  }
  if (tok === undefined || NOT_ATOM.test(tok)) return -1
  if (tok === "\\left") {
    for (let d = 0, k = i; k < t.length; k++) {
      if (t[k] === "\\left") d++
      else if (t[k] === "\\right" && --d === 0) return k + 1 < t.length ? k + 1 : -1
    }
    return -1
  }
  if (PREFIX_OPS.has(tok)) return atomEnd(t, i + 1)
  return i
}
/** j 에서 끝나는 원자의 시작. 없으면 -1 */
function atomStart(t: string[], j: number): number {
  const tok = t[j]
  if (tok === undefined) return -1
  if (tok === "}") {
    const s = matchBackward(t, j)
    if (s > 0 && (PREFIX_OPS.has(t[s - 1]) || t[s - 1] === "root")) return s - 1
    if (s > 1 && t[s - 1] === "of" && t[s - 2] === "}") {
      const g = matchBackward(t, s - 2)
      if (g > 0 && t[g - 1] === "root") return g - 1
    }
    return s
  }
  if (j > 0 && t[j - 1] === "\\right") {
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
function elemEnd(t: string[], i: number): number {
  let e = atomEnd(t, i)
  while (e >= 0) {
    const k = t[e + 1] === "^" || t[e + 1] === "_" ? e + 2 : endsWithScript(t[e]) ? e + 1 : -1
    const e2 = k < 0 ? -1 : atomEnd(t, k)
    if (e2 < 0) break
    e = e2
  }
  return e
}
/** j 에서 끝나는 항목의 시작 */
function elemStart(t: string[], j: number): number {
  let s = atomStart(t, j)
  while (s > 0) {
    const p = t[s - 1]
    if (p === "^" || p === "_") {
      const s2 = s >= 2 ? atomStart(t, s - 2) : -1
      if (s2 < 0) break
      s = s2
    } else if (endsWithScript(p) && !NOT_ATOM.test(p)) s = s - 1
    else break
  }
  return s
}
const isGroup = (t: string[], s: number, e: number) => t[s] === "{" && matchForward(t, s) === e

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
  const quoted = (k: number) => inQuote[k]
  const wrap = (s: number, e: number) => {
    t.splice(e + 1, 0, "}"); t.splice(s, 0, "{")
    inQuote.splice(e + 1, 0, false); inQuote.splice(s, 0, false)
  }
  for (let i = 0; i < t.length; i++) {
    if (quoted(i)) continue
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
  for (let k = t.length - 1; k > 0; k--) {
    if (t[k] !== "over" || quoted(k)) continue
    const e = elemEnd(t, k + 1)
    if (e >= 0 && !isGroup(t, k + 1, e)) wrap(k + 1, e)
    const s = elemStart(t, k - 1)
    if (s >= 0 && !isGroup(t, s, k - 1)) wrap(s, k - 1)
  }
  return t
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
  tokens = braceBareOperands(replaceBracket(tokens))

  let out = tokens.join(" ")
  out = replaceFrac(out)
  out = replaceRootOf(out)
  out = replaceAllMatrix(out)
  out = replaceAllBar(out)
  out = replaceAllBrace(out)

  return out
}
