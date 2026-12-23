/**
 * 수식 스팬 감싸기 공용: 파서가 IR 글에 넣는 `$…$`(display 는 `$$…$$`)는 모두 여기서 만든다
 * (HWPX·HWP5·HWP3·DOCX·PPTX·PDF 수식 글꼴·분수 막대·수식 OCR·이미지 수식 OCR·보이지 않는 틀 표 분수).
 *
 * 마크다운 이스케이프(table/builder escapeGfm)는 KaTeX 문법을 지키려고 수식 스팬을 통째로 건너뛴다. 그래서 스팬 안 글이
 * 마크다운·HTML 로 읽히지 않게, 스팬이 제자리에서 닫히게 여기서 막는다. 바꾸는 것은 수식 렌더(KaTeX·MathJax)가 같게 그리는 범위다
 * (수식 안 빈칸은 그림에 나타나지 않는다).
 * - `$` 는 `\$`: 앞 역슬래시가 짝수 개(0 포함)인 `$` 만. 그대로 두면 스팬이 거기서 닫히고 뒤 글이 이스케이프 없이 나간다
 * - 끝 역슬래시가 홀수 개면 뒤에 빈칸: 닫는 `$` 가 `\$` 로 읽혀 스팬이 닫히지 않고 뒤 본문까지 수식 안으로 들어갔다
 * - HTML 로 읽히는 `<`(뒤가 영문자·`/`·`!`·`?`) 뒤에 빈칸: 원시 태그·주석·자동 링크가 되지 않게. 본문 글의 `\<` 와 같은 글자 범위다
 *   (HTML 은 `<` 바로 뒤가 이 글자일 때만 태그를 연다). 태그 끝은 스팬 밖까지 이어질 수 있어 여는 자리에서 끊는다
 * - `](` 사이에 빈칸: 링크·그림 문법이 되지 않게
 */

/** HTML 태그·주석·자동 링크를 여는 `<` (escapeGfm 본문 규칙과 같은 글자 범위) */
const HTML_OPEN = /<(?=[A-Za-z/!?])/g

/** 수식 글(LaTeX)에서 마크다운·HTML 로 읽히는 자리를 끊는다. 이미 끊은 글에 다시 걸어도 그대로다 */
export function breakMathMarkup(body: string): string {
  return body.replace(HTML_OPEN, "< ").replace(/\]\(/g, "] (")
}

/** 앞 역슬래시가 짝수 개인 `$` 를 `\$` 로. 역슬래시 줄을 정규식으로 세면 긴 줄에서 제곱으로 되짚어 한 번 훑는다 */
function escapeDollars(s: string): string {
  if (!s.includes("$")) return s
  let out = "", from = 0, slashes = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c === 0x5c) { slashes++; continue }
    if (c === 0x24 && slashes % 2 === 0) { out += s.slice(from, i) + "\\"; from = i }
    slashes = 0
  }
  return out + s.slice(from)
}

/** 패치가 문단 글에서 수식 개체 하나를 나타내는 글자 (XML·마크다운에 쓰이지 않는 비문자) */
export const MATH_MARK = "\uFDDA"
/** 마크다운 글의 수식 스팬. 글자 $ 는 파서가 \$ 로 내므로 걸리지 않는다 */
export const MATH_SPANS = /(?<!\\)(?:\$\$(?:\\[\s\S]|[^\\$])+\$\$|\$(?:\\[^\n]|[^\\$\n])+\$)/g
const MATH_TIGHT = new RegExp(`(?<=[^\\s*>])(?=${MATH_MARK})|(?<=${MATH_MARK})(?=[^\\s*<])`, "g")

/**
 * 마크다운·IR 글의 수식 스팬을 MATH_MARK 로 바꾼 글과 스팬 목록.
 * 파서는 수식 앞뒤에 늘 빈칸을 두므로 글에 바로 맞닿은 수식도 한 칸 띄운다(강조 표지와는 띄우지 않는다)
 */
export function maskMath(text: string): { text: string; maths: string[] } {
  const maths: string[] = []
  if (!text.includes("$")) return { text, maths }
  const masked = text.replace(MATH_SPANS, m => { maths.push(m); return MATH_MARK })
  return { text: masked.replace(MATH_TIGHT, " "), maths }
}

/** 고치기 전후의 수식 스팬이 같은 차례로 같은가 (수식 안 빈칸은 보지 않는다) */
export function sameMaths(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((m, i) => m.replace(/\s+/g, "") === b[i].replace(/\s+/g, ""))
}

/** LaTeX 를 마크다운 수식 스팬으로. 빈 글은 빈 문자열 */
export function mathSpan(latex: string, display = false): string {
  if (!latex) return ""
  let body = escapeDollars(latex)
  let tail = 0
  while (tail < body.length && body.charCodeAt(body.length - 1 - tail) === 0x5c) tail++
  if (tail % 2) body += " "
  const fence = display ? "$$" : "$"
  return fence + breakMathMarkup(body) + fence
}
