/**
 * 마크다운 글의 줄바꿈 <br> 다루기 (patch·생성기 공용).
 *
 * - markBreaks: 문단 글의 <br> 를 표식 글자로 바꿔 두고, 글을 쓸 때 줄바꿈으로 되돌린다.
 * - closeAtBreaks: 줄을 넘는 강조를 줄마다 닫고 다시 연다. 표 칸의 <br> 한 구간은 문단 하나라 줄마다 따로 읽는데 "**가<br>나**" 는 표지가
 *   양쪽 줄에서 짝을 잃어 별표가 글자로 찍혔다.
 */
import { CELL_BR } from "./md-escape.js"
import { isMaskStars, opensEmphasis } from "../hwpx/md-emphasis.js"

/** <br> 자리 표식 (비문자) */
export const BR_MARK = "\uFDD4"

/**
 * 문단 글의 <br> 를 표식으로: 앞뒤 빈칸은 걷고 이어진 <br> 는 하나로 접는다(빈 줄로 적으면 다시 읽을 때 한 문단이 둘로 갈려 그 뒤로 고칠 수
 * 없다). 원문 글자 "<br>"(\<br>)는 줄바꿈이 아니라서, 이스케이프를 풀기 전에 바꿔 둔다
 */
export function markBreaks(raw: string): string {
  const parts = raw.replace(CELL_BR, BR_MARK).split(BR_MARK)
  if (parts.length === 1) return raw
  return [parts[0].trimEnd(), ...parts.slice(1, -1).map(p => p.trim()).filter(Boolean), parts[parts.length - 1].trimStart()].join(BR_MARK)
}

/** 표식을 줄바꿈 글자로 */
export const breaksToLines = (text: string): string => text.replaceAll(BR_MARK, "\n")

/** 강제 줄바꿈을 <br> 로 적었든 줄로 적었든(파서가 내는 꼴) 같은 글인가 */
export const sameLines = (a: string, b: string): boolean => markBreaks(a.replaceAll("\n", BR_MARK)) === markBreaks(b.replaceAll("\n", BR_MARK))

const TOKEN = /\\[^\n]|`(?:(?!<br)[^`\n])+`|<br\s*\/?>|\n|\*+|~+|<\/?(?:u|sup|sub)>/gi
/** 여는 표지 바로 뒤에 올 수 있는 것: 빈칸·줄바꿈이 아닌 글자 */
const OPENABLE = /(?!<br\s*\/?>)\S/iy

interface Mark { kind: string; at: number; end: number; line: number }

/**
 * 줄(<br>·줄바꿈)을 넘어 짝이 맞는 **·***·~~·<u>·<sup>·<sub> 를 줄마다 닫고 다시 연다: "**가<br>나**" → "**가**<br>**나**".
 * 별 하나는 각주 표시("*주1<br>*주2")가 흔해 건드리지 않는다. 고칠 것이 없거나 옆 글자와 표지가 섞이면 원래 글 그대로
 */
export function closeAtBreaks(text: string): string {
  if (!/\*\*|~~|<(?:u|sup|sub)>/i.test(text) || !/<br|\n/i.test(text)) return text
  const lines: Array<[number, number]> = [], stack: Mark[] = [], waiting = new Map<string, number>()
  const pairs: Array<{ open: Mark; close: Mark }> = []
  let start = 0
  for (const m of text.matchAll(TOKEN)) {
    const t = m[0], at = m.index!, end = at + t.length
    if (t === "\n" || /^<br/i.test(t)) { lines.push([start, at]); start = end; continue }
    if (t[0] === "\\" || t[0] === "`" || t === "*" || t.length > 3 && t[0] !== "<" || t[0] === "~" && t.length !== 2 || isMaskStars(text, at, end) && t[0] === "*") continue
    const tag = t[0] === "<", kind = tag ? t.toLowerCase().replace("/", "") : t
    const mark: Mark = { kind, at, end, line: lines.length }
    if ((tag ? t[1] === "/" : at > start && !/\s/.test(text[at - 1])) && waiting.get(kind)) {
      for (let open = stack.pop(); open; open = stack.pop()) {
        waiting.set(open.kind, waiting.get(open.kind)! - 1)
        if (open.kind !== kind) continue
        if (open.line < mark.line) pairs.push({ open, close: mark })
        break
      }
      continue
    }
    OPENABLE.lastIndex = end
    if (tag ? t[1] !== "/" : OPENABLE.test(text) && (t[0] !== "*" || opensEmphasis(text, at, end))) { stack.push(mark); waiting.set(kind, (waiting.get(kind) ?? 0) + 1) }
  }
  if (!pairs.length) return text
  lines.push([start, text.length])

  // 줄마다: 이 줄에서 닫히는 짝(before)·열리는 짝(after)·지나가는 짝의 종류(through)
  const rows = lines.map(() => ({ before: [] as Mark[], after: [] as Mark[], cut: [] as Mark[], through: [] as string[] }))
  const covered = new Map<string, number>()
  for (const { open, close } of pairs.sort((a, b) => a.open.at - b.open.at)) {
    rows[close.line].before.push(open)
    rows[close.line].cut.push(close)
    rows[open.line].after.push(open)
    rows[open.line].cut.push(open)
    for (let k = Math.max(open.line, covered.get(open.kind) ?? 0) + 1; k < close.line; k++) rows[k].through.push(open.kind)
    covered.set(open.kind, Math.max(close.line - 1, covered.get(open.kind) ?? 0))
  }
  const closer = (kind: string): string => kind.replace("<", "</")
  let out = "", prev = 0
  for (let k = 0; k < lines.length; k++) {
    const [s, e] = lines[k], { before, after, cut, through } = rows[k]
    out += text.slice(prev, s)
    prev = e
    const body = text.slice(s, e)
    let bare = "", from = s
    for (const c of cut.sort((a, b) => a.at - b.at)) { bare += text.slice(from, c.at); from = c.end }
    bare += text.slice(from, e)
    if (!bare.trim()) { out += bare; continue }  // 표지만 있는 줄은 표지를 뺀다
    const head = [...through, ...before.map(p => p.kind)].join(""), tail = [...through, ...after.map(p => p.kind)].reverse().map(closer).join("")
    const core = body.trim()
    if (/[*~]$/.test(head) && /^[*~]/.test(core) || /^[*~]/.test(tail) && /(?:[*~]|(?<!\\)(?:\\\\)*\\)$/.test(core)) return text
    const at = body.indexOf(core)
    out += body.slice(0, at) + head + core + tail + body.slice(at + core.length)
  }
  return out + text.slice(prev)
}
