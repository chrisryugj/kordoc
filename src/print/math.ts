/**
 * PDF 에 수식(LaTeX)을 그린다. 마크다운의 "$$…$$" 블록과 글 안의 "$…$" 를 HWPX 생성과 같은 길로 한글 수식 스크립트로 바꾸고,
 * 쪽 렌더러의 수식 조판으로 그린 SVG 를 글 사이에 놓는다. 그리지 못하는 식은 적힌 글 그대로다.
 *
 * "$…$" 는 옵션이다: 가격("$5 ~ $10")을 수식으로 읽지 않게 여는 $ 뒤와 닫는 $ 앞은 빈칸이 아니고 닫는 $ 뒤는 숫자가 아니어야 한다
 */

import type MarkdownIt from "markdown-it"
import { latexLikeToEqEdit } from "../hwpx/equation-generate.js"
import { equationFigure } from "../render/equation-svg.js"
import { escapeHtml, unescapeHtml } from "../utils.js"

/** 문서 하나에 그리는 수식 글자 수의 합과 식 하나의 상한. 조판한 그림은 식의 수십 배다 */
const MAX_CHARS = 64 * 1024 * 1024, MAX_ONE = 256 * 1024
/** 그리지 못한 식의 한 글자를 그림 몇 글자로 세는가 */
const FAILED_COST = 32
/** 수식 꼴의 정규식 본문: 잡기 묶음 1 = "$$…$$" 의 식, 2 = "$…$" 의 식. not 은 식이 품지 못하는 글자를 더한다 */
const mathSource = (not = ""): string =>
  String.raw`\$\$((?:\\[^\n${not}]|[^\\$\n${not}]|\$(?!\$))+)\$\$|\$(?![\s$])((?:\\[^\n${not}]|[^\\$\n${not}])*)(?<![\s$])\$(?![\d$])`
const MATH_AT = new RegExp(mathSource(), "y")
/**
 * 원시 HTML(병합 칸이 있는 표)의 태그 하나, 또는 글 안의 수식. 칸 글의 `<` 는 `&lt;` 로 적혀 있어 식에 `<` 가 없다:
 * 품게 두면 식에 낀 태그가 거르기를 피한다
 */
const TAG_OR_MATH = new RegExp(String.raw`<[^>]*>|<|\\\$|(?<![\\$])(?:${mathSource("<")})`, "g")

export type DrawMath = (latex: string) => string | undefined

/** LaTeX → 글 사이에 놓는 SVG. 크기를 em 으로 적어 제목·표의 글자 크기를 따른다 */
export function mathDrawer(max = MAX_CHARS): DrawMath {
  const made = new Map<string, string | undefined>()
  let left = max
  return latex => {
    let svg = made.get(latex)
    if (!made.has(latex)) {
      if (left <= 0) return undefined
      const fig = equationFigure(latexLikeToEqEdit(latex), Math.min(MAX_ONE, left))
      const em = (n: number): string => `${Math.round(n * 1000) / 1000}em`
      if (fig) svg = `<svg role="img" aria-label="${escapeHtml(latex, true)}" style="width:${em(fig.w)};height:auto;max-width:100%;vertical-align:${em(-fig.dn)}"${fig.svg.slice("<svg".length)}`
      // 그리지 못한 식도 읽고 조판한 만큼 센다: 서로 다른 못 그리는 식이 많아도 하는 일에 끝이 있다
      else left -= latex.length * FAILED_COST
      made.set(latex, svg)
    }
    if (!svg) return undefined
    if (svg.length > left) {
      left = 0
      made.set(latex, undefined)
      return undefined
    }
    left -= svg.length
    return svg
  }
}

/** 원시 HTML 을 태그와 글로 갈라 글 안의 수식을 그린다. 파서가 수식이 아니라고 막아 적은 "\\$" 는 "$" 로 푼다. tag 는 태그 하나를 거르는 함수 */
export function mathInHtml(raw: string, draw: DrawMath, tag: (t: string) => string): string {
  return raw.replace(TAG_OR_MATH, (m, display?: string, inline?: string) => m[0] === "<" ? tag(m) : m === "\\$" ? "$" : draw(unescapeHtml(display ?? inline ?? "")) ?? m)
}

/** 역슬래시로 막지 않은 "$$" 의 자리. 없으면 글의 길이 */
function closing(s: string): number {
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\") i++
    else if (s[i] === "$" && s[i + 1] === "$") return i
  }
  return s.length
}

/** 규칙을 단다. env.math 가 있으면 글 안의 "$…$" 도 그리고, 블록 "$$…$$" 는 늘 env.draw 로 그린다 */
export function useMath(md: MarkdownIt): void {
  md.block.ruler.before("fence", "math_block", (state, start, end, silent) => {
    if (state.sCount[start] - state.blkIndent >= 4) return false
    const line = (n: number): string => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n])
    let text = line(start)
    if (!text.startsWith("$$")) return false
    text = text.slice(2)
    // 빈 줄이나 코드 표지를 만날 때까지 닫는 표지가 없으면 수식이 아니다
    const parts: string[] = []
    let next = start + 1, close = closing(text)
    while (close >= text.length) {
      parts.push(text)
      if (next >= end || state.isEmpty(next) || state.sCount[next] < state.blkIndent || /^(?:`{3}|~{3})/.test(line(next))) return false
      text = line(next++)
      close = closing(text)
    }
    parts.push(text.slice(0, close))
    const latex = parts.join("\n").trim(), rest = text.slice(close + 2).trim()
    if (!latex) return false
    if (silent) return true
    const token = state.push("math_block", "", 0)
    token.content = latex
    token.map = [start, next]
    if (rest) {
      state.push("paragraph_open", "p", 1)
      const inline = state.push("inline", "", 0)
      inline.content = rest
      inline.children = []
      state.push("paragraph_close", "p", -1)
    }
    state.line = next
    return true
  }, { alt: ["paragraph", "blockquote", "list"] })
  md.inline.ruler.before("escape", "math_inline", (state, silent) => {
    if (!(state.env as { math?: boolean }).math || state.src.charCodeAt(state.pos) !== 0x24) return false
    MATH_AT.lastIndex = state.pos
    const m = MATH_AT.exec(state.src)
    if (!m || state.pos + m[0].length > state.posMax) return false
    if (!silent) {
      const token = state.push("math_inline", "", 0)
      token.content = m[1] ?? m[2]
      token.markup = m[0]
    }
    state.pos += m[0].length
    return true
  })
  md.renderer.rules.math_block = (tokens, idx, _options, env: { draw: DrawMath }) => {
    const { content } = tokens[idx], svg = env.draw(content)
    return svg ? `<p style="text-align:center;text-indent:0">${svg}</p>\n` : `<p>$$${escapeHtml(content)}$$</p>\n`
  }
  md.renderer.rules.math_inline = (tokens, idx, _options, env: { draw: DrawMath }) => env.draw(tokens[idx].content) ?? escapeHtml(tokens[idx].markup)
}
