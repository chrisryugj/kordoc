/**
 * PDF·HTML(renderHtml)의 각주. HWPX 생성은 `[^이름]` 을 각주 개체로 만드는데 여기서는 표시와 정의 줄이 글자로 찍혔고, 주소만 적은 정의는
 * 링크 정의로 읽혀 글이 사라졌다. 브라우저는 쪽 아래 각주를 조판하지 못하므로 문서 끝에 번호 순서로 모은다
 */

import type MarkdownIt from "markdown-it"
import { extractFootnoteDefs } from "../shared/md-footnotes.js"

/** defs = 이름 → 글, order = 본문에 나온 순서의 이름 */
export interface Notes { defs: Map<string, string>; order: string[] }
type NoteEnv = { notes?: Notes }

const REF_AT = /\[\^([^[\]\s]+)\]/y

export const NOTE_CSS = `
    .notes { margin-top: 2em; padding-top: 0.4em; border-top: 1px solid #999; font-size: 0.85em; }
    .notes p { text-indent: 0; }
    a.note { color: inherit; text-decoration: none; }`

/** 본문의 표시. 같은 각주를 다시 부르면 같은 번호를 쓴다 */
function noteRef(notes: Notes, id: string): string {
  const seen = notes.order.indexOf(id), n = seen < 0 ? notes.order.push(id) : seen + 1
  return `<sup${seen < 0 ? ` id="ref${n}"` : ""}><a class="note" href="#note${n}">${n})</a></sup>`
}

/** HTML 표 칸의 표시. 태그 속성 안의 글은 건드리지 않는다 */
export function noteRefsInHtml(html: string, notes: Notes | undefined): string {
  return notes ? html.replace(/<[^>]*>|\[\^([^[\]\s]+)\]/g, (m, id?: string) => id !== undefined && notes.defs.has(id) ? noteRef(notes, id) : m) : html
}

/** 문서 끝의 주석 목록. 본문에 표시가 없는 정의도 뒤에 적는다: 글이 말없이 사라지지 않게 */
export function noteList(md: MarkdownIt, env: NoteEnv): string {
  const notes = env.notes
  if (!notes) return ""
  const cited = notes.order.length, ids = [...notes.order, ...[...notes.defs.keys()].filter(id => !notes.order.includes(id))]
  return `<section class="notes">\n${ids.map((id, k) =>
    `<p id="note${k + 1}">${k < cited ? `<a class="note" href="#ref${k + 1}">${k + 1})</a>` : `${k + 1})`} ${md.renderInline(notes.defs.get(id)!, { ...env, notes: undefined })}</p>\n`).join("")}</section>\n`
}

export function useNotes(md: MarkdownIt): void {
  md.core.ruler.before("block", "note_defs", state => {
    if (state.inlineMode || !state.src.includes("]:")) return
    const { md: src, defs } = extractFootnoteDefs(state.src, false)
    if (!defs.size) return
    state.src = src
    ;(state.env as NoteEnv).notes = { defs, order: [] }
  })
  md.inline.ruler.before("link", "note_ref", (state, silent) => {
    const { notes } = state.env as NoteEnv
    if (!notes || state.src.charCodeAt(state.pos) !== 0x5b) return false
    REF_AT.lastIndex = state.pos
    const m = REF_AT.exec(state.src)
    if (!m || !notes.defs.has(m[1])) return false
    if (!silent) state.push("note_ref", "", 0).content = m[1]
    state.pos += m[0].length
    return true
  })
  md.renderer.rules.note_ref = (tokens, idx, _options, env: NoteEnv) => noteRef(env.notes!, tokens[idx].content)
}
