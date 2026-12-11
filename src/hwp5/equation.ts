/**
 * HWP5 수식 레코드(EQEDIT) 스크립트 → LaTeX.
 *
 * HWP5의 EQEDIT 레코드도 HWPX <hp:script>와 같은 한컴 EqEdit 언어라
 * 구조 변환(분수·근호·행렬·액센트·토큰 매핑)은 hwpx/equation.ts(hmlToLatex)를
 * 정본으로 재사용한다. 이 모듈은 HWP5 실문서에서 관측되는 표기 편차
 * (소문자 예약어·붙여쓴 첨자·유니코드 연산자·글꼴 지시자)를 정본 토크나이저가
 * 인식할 수 있는 형태로 정규화하는 호환 프리패스만 담당한다.
 */

import { CONVERT_MAP, MIDDLE_CONVERT_MAP, hmlToLatex, splitGluedWords } from "../hwpx/equation.js"

/**
 * 정본 CONVERT_MAP에 (해당 표기로는) 없는 hwp5 지원 어휘 → LaTeX 직접 치환.
 * 키는 소문자 — 대소문자 무관 매칭(구 hwp5 동작 보존). 정본에 정확히 있는
 * 토큰(IN, GEQ, ALPHA 등)이 우선이라 여기까지 오지 않는다.
 */
const WORD_ALIASES: Record<string, string> = {
  // 삼각/로그 함수 — 정본 맵 부재
  sin: "\\sin", cos: "\\cos", tan: "\\tan", sec: "\\sec", csc: "\\csc", cot: "\\cot",
  log: "\\log", ln: "\\ln",
  // 연산자·관계 기호 (정본은 대문자 키만 보유)
  divide: "\\div", div: "\\div",
  le: "\\leq", ge: "\\geq", geq: "\\geq", deg: "^\\circ",
  rarrow: "\\rightarrow", lrarrow: "\\leftrightarrow",
  rightarrow: "\\rightarrow", leftarrow: "\\leftarrow",
  in: "\\in", notin: "\\notin", emptyset: "\\emptyset",
  subset: "\\subset", nsubset: "\\nsubseteq",
  cup: "\\cup", cap: "\\cap", smallinter: "\\cap", smallsum: "\\sum",
  sim: "\\sim", circ: "\\circ", bot: "\\perp",
  partial: "\\partial", nabla: "\\nabla",
  angle: "\\angle", triangle: "\\triangle",
  inf: "\\infty",
  left: "\\left", right: "\\right",
  // 글꼴 지시자 — 제거
  rm: "", it: "",
}

/** 구조 예약어 — hmlToLatex가 소문자만 인식하므로 대소문자 무관 입력을 접는다. of 는 root 지수 묶음 바로 뒤에서만 예약어라
 *  여기서 접지 않는다(foldRootOf). 점 이름 "OF"(한컴 PDF 3-09월 교육 통합 2022 "OE OF")를 of 로 접으면 막대 표지가 샜다 */
const STRUCTURAL_FOLD = new Set(["over", "root"])

/**
 * 대소문자를 가리지 않는 명령 — 한컴 수식 편집기는 정본 표에 대문자로만 있는 명령도 소문자로 읽는다(한컴 PDF: 3-11월 실전 통합 2022
 * "a leq m leqb" → "a ≤ m ≤ b", 3-09월 교육 통합 2023 "cdots" → "⋯"). 대소문자가 뜻을 가르는 명령(그리스 문자 alpha·ALPHA, 화살표
 * larrow·LARROW)과 별칭이 따로 있는 명령(rarrow·inf 등)은 두 꼴이 이미 표에 있어 빠진다. 키는 소문자, 값은 정본 키
 */
const CASELESS: ReadonlyMap<string, string> = new Map(
  [...Object.keys(CONVERT_MAP), ...Object.keys(MIDDLE_CONVERT_MAP)]
    .filter(k => /^[A-Z]{2,}$/.test(k))
    .map(k => [k.toLowerCase(), k] as const)
    .filter(([w]) => !Object.hasOwn(CONVERT_MAP, w) && !Object.hasOwn(MIDDLE_CONVERT_MAP, w) && !Object.hasOwn(WORD_ALIASES, w) && !STRUCTURAL_FOLD.has(w) && w !== "of"),
)

/** 붙여 쓴 별칭도 뗀다("lnx" 는 아님 — 명령으로만 쪼개질 때만) — 별칭 치환보다 먼저여야 "costheta" 의 cos 도 \cos 가 된다.
 *  소문자로 쓴 대문자 명령("cdotscdots")과 대문자 구조 예약어("{ ROOT7}" 은 √7: 숫자 앞 명령은 "over13" 처럼 뗀다)도 같다 */
const ALIAS_WORDS: ReadonlySet<string> = new Set([...Object.keys(WORD_ALIASES), ...CASELESS.keys(), ...[...STRUCTURAL_FOLD].map(w => w.toUpperCase())]
  .filter(w => w.length >= 2))

/**
 * 명령 머리 뒤에 변수를 붙여 쓴 덩어리 — 한컴 PDF 짝(3-11월 실전 통합 2022)에서 명령과 변수로 그린 것을 확인한 머리만 뗀다:
 * "x^2 overa^2" → x²/a²(분수로 쌓임), "LEQm"·"leqb" → ≤ m·≤ b, "RMN" → 로만체 N, "BARX" → 막대 X 한 글자 폭, "tanx"·"sinx"·"cosx" →
 * 로만체 함수 이름과 x. 소문자 명령 + 대문자 점 이름("rmAB")은 splitGluedWords 가 맡는다.
 * 확인하지 못한 머리(ln·log·pi·it 등)는 종전대로 쪼개지 않는다("lnx"). 함수 뒤 h 는 쌍곡 함수(sinh·cosh·tanh)라 떼지 않는다
 */
const HEAD_VARIABLE = /^(?:(over)([a-z]{1,2})|([Ll][Ee][Qq])([a-z])|([Rr][Mm]|[Bb][Aa][Rr])([A-Z]{1,3})|(tan|sin|cos)([a-gi-z]))$/

function splitHeadVariable(s: string): string {
  return s.replace(/"[^"]*"|(?<![\\A-Za-z])[A-Za-z]+(?![A-Za-z])/g, w => {
    const m = w[0] === '"' ? null : HEAD_VARIABLE.exec(w)
    if (!m) return w
    const [head, rest] = m.slice(1).filter(Boolean)
    return ` ${head} ${rest} `
  })
}

/** 어절 단위 사전 정규화 — 정본 키 우선, 없으면 소문자 별칭/정본 키로 폴드 */
function normalizeWords(input: string): string {
  return input.replace(/(?<![\\A-Za-z0-9])([A-Za-z][A-Za-z0-9]*)(?![A-Za-z0-9])/g, word => {
    // hasOwn 필수 — `in`은 Object.prototype 키에도 걸린다 (hwpx/equation.ts 동일 주석 참조)
    if (Object.hasOwn(CONVERT_MAP, word) || Object.hasOwn(MIDDLE_CONVERT_MAP, word)) return word
    const lower = word.toLowerCase()
    if (STRUCTURAL_FOLD.has(lower)) return lower
    if (lower === "of") return word
    if (Object.hasOwn(WORD_ALIASES, lower)) return WORD_ALIASES[lower]
    if (lower !== word && (Object.hasOwn(CONVERT_MAP, lower) || Object.hasOwn(MIDDLE_CONVERT_MAP, lower))) return lower
    return CASELESS.get(lower) ?? word
  })
}

/** root 지수 묶음 바로 뒤의 of(대소문자 무관)만 예약어 of 로 접는다 — "root {3} OF {x}" 는 세제곱근, "bar OF" 의 OF 는 점 이름 */
function foldRootOf(s: string): string {
  if (!/(?<![A-Za-z])(?!of)[oO][fF](?![A-Za-z0-9])/.test(s) || !s.includes("root")) return s
  // 짝 } 자리를 한 번에 — root 사슬마다 묶음 끝까지 걸으면 제곱이다
  const close = new Int32Array(s.length).fill(-1), open: number[] = []
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "{") open.push(i)
    else if (s[i] === "}" && open.length) close[open.pop()!] = i
  }
  const folds: number[] = []
  for (const m of s.matchAll(/(?<![\\A-Za-z])root\s*\{/g)) {
    const e = close[m.index + m[0].length - 1]
    const of = e < 0 ? null : /^\s*(of)(?![A-Za-z0-9])/i.exec(s.slice(e + 1, e + 17))
    if (of && of[1] !== "of") folds.push(e + 1 + of[0].length - 2)
  }
  if (!folds.length) return s
  folds.sort((a, b) => a - b)
  let out = "", at = 0
  for (const p of folds) { out += s.slice(at, p) + "of"; at = p + 2 }
  return out + s.slice(at)
}

/** 첨자 정규화 — 공백 제거 후 미괄호 인자를 중괄호로 감싸고, 정본 토큰화용으로 분리 */
function normalizeScripts(input: string): string {
  return input
    .replace(/\s*\^\s*/g, "^")
    .replace(/\s*_\s*/g, "_")
    .replace(/\^(?!\{)([^\s{}_^]+)/g, "^{$1}")
    .replace(/_(?!\{)([^\s{}_^]+)/g, "_{$1}")
    // "sum_{k}"가 통짜 토큰으로 남지 않게 ^/_를 독립 토큰으로 분리 (LaTeX 의미 동일)
    .replace(/([_^])/g, " $1 ")
}

/** 붙여쓴/유니코드 연산자 → LaTeX (정본 토큰 맵은 공백 분리 토큰만 인식) */
function normalizeOperators(input: string): string {
  return input
    .replace(/\+-/g, " \\pm ")
    .replace(/-\+/g, " \\mp ")
    .replace(/\/\//g, " \\parallel ")
    .replace(/!=/g, " \\neq ")
    .replace(/<=/g, " \\leq ")
    .replace(/>=/g, " \\geq ")
    .replace(/==/g, " \\equiv ")
    .replace(/△/g, " \\triangle ")
    .replace(/□/g, " \\square ")
    .replace(/‧/g, " \\cdot ")
}

export function hwpEquationToLatex(equation: string): string {
  let s = equation.replace(/\0/g, "").replace(/\s+/g, " ").trim()
  if (!s) return ""

  s = splitGluedWords(splitHeadVariable(s.replace(/`/g, " ")), ALIAS_WORDS).replace(/\s+/g, " ").trim()
  // over 앞뒤 항목에 붙은 괄호는 떼어 둔다 — "LEFT (x over y RIGHT )" 의 "(x" 를 한 항목으로 감싸면 \left 뒤에 \frac 이 와 깨진다(한컴은 괄호를 따로 읽는다)
  s = s.replace(/([(\[])([^\s()[\]{}]+)(?=\s+(?:over|OVER)(?![A-Za-z]))/g, "$1 $2").replace(/((?<![A-Za-z])(?:over|OVER)\s+[^\s()[\]{}]+)([)\]])/g, "$1 $2")
  s = normalizeScripts(s)
  s = normalizeOperators(s)
  s = foldRootOf(normalizeWords(s))
  // 미괄호 근호 지수("root n of {x}") — 정본 replaceRootOf는 중괄호 그룹만 인식
  s = s.replace(/\broot\s+(?!\{)(\S+)\s+of(?![A-Za-z0-9])/gi, "root { $1 } of")

  return dropUnpairedLeftRight(hmlToLatex(s)).replace(/\s+/g, " ").trim()
}

/**
 * 짝 없는 \left·\right 를 뺀다 — KaTeX 는 짝이 하나라도 없으면 수식 전체를 못 그린다("left(2,~6)", 두 수식으로 갈라 쓴 "LEFT ( …"·"… RIGHT )").
 * 같은 중괄호 깊이의 가장 가까운 것끼리만 짝이다. 괄호 글자는 남기고(보통 크기 괄호), 빈 구분 기호 "." 는 같이 뺀다
 */
function dropUnpairedLeftRight(s: string): string {
  if (!/\\(?:left|right)(?![A-Za-z])/.test(s)) return s
  const open: Array<{ at: number; end: number; depth: number }> = []
  const drop: Array<[number, number]> = []
  let depth = 0
  for (const m of s.matchAll(/\\\\|\\[{}]|[{}]|\\(left|right)(?![A-Za-z])(\s*\.(?![0-9]))?/g)) {
    if (m[0] === "{") depth++
    else if (m[0] === "}") {
      depth--
      while (open.length && open[open.length - 1].depth > depth) { const l = open.pop()!; drop.push([l.at, l.end]) }
    } else if (m[1] === "left") open.push({ at: m.index, end: m.index + m[0].length, depth })
    else if (m[1] === "right") {
      if (open.length && open[open.length - 1].depth === depth) open.pop()
      else drop.push([m.index, m.index + m[0].length])
    }
  }
  for (const l of open) drop.push([l.at, l.end])
  if (!drop.length) return s
  drop.sort((a, b) => a[0] - b[0])
  let out = "", at = 0
  for (const [a, b] of drop) { out += s.slice(at, a) + " "; at = b }
  return out + s.slice(at)
}
