/**
 * PDF·HTML(renderHtml)의 줄 판정을 HWPX 생성(parseMarkdownToBlocks)에 맞춘다. CommonMark 그대로 읽으면
 * - "2027. 1. 1. 시행" 이 2027 번 목록 안의 1번 목록 안의 1번 항목이 되고
 * - "사업을 추진한다.⏎---" 의 문장이 제목이 되고(여러 줄이면 문단이 통째로)
 * - ">= 90점" 이 인용이 되고
 * - "<br>" 만 있는 줄 아래의 글이 빈 줄까지 원시 HTML 이 되어 "**굵게**" 가 글자로 찍히고
 * - 아무 데서도 부르지 않은 "[2]: https://…" 줄이 사라진다
 */

import MarkdownIt from "markdown-it"
import type { RuleBlock } from "markdown-it/lib/parser_block.mjs"
import type Token from "markdown-it/lib/token.mjs"
import type StateBlock from "markdown-it/lib/rules_block/state_block.mjs"
import { NOT_TITLE_RE, splitAlign, type LineAlign } from "../shared/md-marks.js"
import { isDateLine } from "../shared/numbering.js"
import type { Notes } from "./footnotes.js"

/** markdown-it 의 블록 규칙 하나 */
function builtin(name: string): RuleBlock {
  const { ruler } = new MarkdownIt().block
  ruler.enableOnly([name])
  return ruler.getRules("")[0]
}

/** 줄 하나를 문단으로 */
function pushLine(state: StateBlock, line: number, text: string): Token {
  const open = state.push("paragraph_open", "p", 1), inline = state.push("inline", "", 0)
  open.map = inline.map = [line, line + 1]
  inline.content = text
  inline.children = []
  state.push("paragraph_close", "p", -1)
  state.line = line + 1
  return open
}

const lineAt = (state: StateBlock, n: number): string => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n])
const alignStyle = (align: LineAlign): string => `text-align:${align};text-indent:0`

/** 글 속의 "[이름]" 과 뒤따르는 쌍점. 줄 머리의 "[이름]:" 은 정의라 부른 것으로 세지 않는다 */
const LABEL_RE = /(?:^[ \t>]*)?\[((?:\\.|[^[\]\\])+)\](:)?/gm

export function useLineRules(md: MarkdownIt): void {
  const { ruler } = md.block
  const list = builtin("list"), quote = builtin("blockquote"), lheading = builtin("lheading"), reference = builtin("reference"), html = builtin("html_block")

  ruler.at("list", (state, line, end, silent) => !isDateLine(lineAt(state, line)) && list(state, line, end, silent), { alt: ["paragraph", "reference", "blockquote"] })
  // 목록 규칙은 다음 항목을 스스로 찾는다. 날짜 줄이 "1. 가" 의 다음 항목이 되지 않게 목록을 끝낸다
  ruler.before("list", "date_line", (state, line, _end, silent) => silent && isDateLine(lineAt(state, line)), { alt: ["list"] })
  ruler.at("blockquote", (state, line, end, silent) => !lineAt(state, line).startsWith(">=") && quote(state, line, end, silent), { alt: ["paragraph", "reference", "blockquote", "list"] })

  ruler.at("lheading", (state, line, end, silent) => {
    const at = state.tokens.length, { line: from } = state
    if (!lheading(state, line, end, silent)) return false
    if (!lineAt(state, state.line - 1).startsWith("---") || (state.line === line + 2 && !NOT_TITLE_RE.test(lineAt(state, line).trim()))) return true
    state.tokens.length = at
    state.line = from
    return false
  })

  ruler.at("reference", (state, line, end, silent) => {
    const label = /^\[((?:\\.|[^[\]\\])+)\]:/.exec(lineAt(state, line))
    if (label) {
      const env = state.env as { labels?: Set<string>; notes?: Notes }
      if (!env.labels) {
        const text = [state.src, ...env.notes?.defs.values() ?? []].join("\n")
        env.labels = new Set(Array.from(text.matchAll(LABEL_RE)).filter(m => !m[2] || (m.index > 0 && text[m.index - 1] !== "\n")).map(m => md.utils.normalizeReference(m[1])))
      }
      if (!env.labels.has(md.utils.normalizeReference(label[1]))) {
        if (!reference(state, line, end, true)) return false
        // 줄마다 따로 둔다: 문단으로 이으면 바로 아래의 정의 줄까지 글이 된다
        if (!silent) pushLine(state, line, lineAt(state, line))
        return true
      }
    }
    return reference(state, line, end, silent)
  })

  // 표 말고는 원시 HTML 블록으로 받을 것이 없다: 다른 태그는 foldHtmlTags 가 풀었거나 글자다
  ruler.at("html_block", (state, line, end, silent) => /^<\/?(?:table|thead|tbody|tfoot|tr|t[dh])[\s>]/i.test(lineAt(state, line)) && html(state, line, end, silent), { alt: ["paragraph", "reference", "blockquote"] })

  // "<center>글</center>"·"# <center>제목</center>" (foldHtmlTags 가 내는 꼴)
  ruler.before("html_block", "aligned_line", (state, line, _end, silent) => {
    if (state.sCount[line] - state.blkIndent >= 4) return false
    const { text, align } = splitAlign(lineAt(state, line))
    if (!align) return false
    if (silent) return true
    pushLine(state, line, text).attrSet("style", alignStyle(align))
    return true
  }, { alt: ["paragraph", "reference", "blockquote", "list"] })
  md.core.ruler.after("block", "aligned_heading", ({ tokens }) => {
    for (let i = 1; i < tokens.length; i++) {
      if (tokens[i - 1].type !== "heading_open") continue
      const { text, align } = splitAlign(tokens[i].content)
      if (!align) continue
      tokens[i].content = text
      tokens[i - 1].attrSet("style", alignStyle(align))
    }
  })
}
