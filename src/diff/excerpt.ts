/** 비교 결과를 글로 보일 때 바뀐 자리가 보이게 하는 도우미 (CLI compare·MCP compare_documents 공용) */

import type { BlockDiff, CellDiff } from "../types.js"
import { cutIndex } from "../utils.js"

/** 바뀐 자리 앞에 함께 보일 글자 수 */
const LEAD = 40
/** 칸 하나에 보일 글자 수, 표 하나에 보일 줄 수 */
const CELL_CHARS = 80
const CELL_LINES = 40

const flat = (s: string | undefined): string => (s ?? "").replace(/\s+/g, " ").trim()

/** 보이는 글이 같은데 바뀐 블록에 붙이는 말 (CLI·MCP 같이) */
export const sameTextNote = ({ source }: BlockDiff): string => source === "memo"
  ? "(메모 글은 같고 붙은 자리가 바뀜)"
  : "(글은 같고 그림이나 단계·링크·각주·강조·합친 칸 같은 꾸밈이 바뀜)"

/** 이전·이후 글을 max 자로 줄이되 처음 달라지는 자리가 들게 한다. 앞에서만 자르면 긴 문단의 뒤쪽 변경이 두 글에서 같아 보였다 */
export function changedExcerpts(before: string, after: string, max: number): [string, string] {
  let same = 0
  while (same < before.length && same < after.length && before[same] === after[same]) same++
  const from = Math.max(before.length, after.length) > max && same + LEAD > max ? cutIndex(after, Math.max(0, same - LEAD)) : 0
  const cut = (s: string): string => {
    const end = cutIndex(s, from + max)
    return `${from ? "…" : ""}${s.slice(from, end)}${end < s.length ? "…" : ""}`
  }
  return [cut(before), cut(after)]
}

/** 바뀐 표의 칸마다 한 줄("2행 3열: 이전 → 이후"), 넣거나 뺀 행은 행째. 행·열은 1부터, 지운 행만 바뀌기 전 표의 번호다 */
export function cellChangeLines(rows: CellDiff[][]): string[] {
  const out: string[] = []
  let ra = 0, rb = 0
  for (const row of rows) {
    const inA = row.some(c => c.before !== undefined), inB = row.some(c => c.after !== undefined)
    if (inA) ra++
    if (inB) rb++
    if (!inA || !inB) {
      const text = row.map(c => flat(c.before ?? c.after)).join(" | ")
      out.push(`${inB ? `${rb}행 추가` : `${ra}행 삭제`}: ${changedExcerpts(text, text, CELL_CHARS * 2)[0]}`)
      continue
    }
    row.forEach((c, i) => {
      const [x, y] = changedExcerpts(flat(c.before), flat(c.after), CELL_CHARS)
      if (c.type === "modified" && c.before === c.after) out.push(`${rb}행 ${i + 1}열: 그림이 바뀜`)
      else if (c.type !== "unchanged" && x !== y) out.push(`${rb}행 ${i + 1}열: ${x || "(빈칸)"} → ${y || "(빈칸)"}`)
    })
  }
  return out.length > CELL_LINES ? [...out.slice(0, CELL_LINES), `… 외 ${out.length - CELL_LINES}곳`] : out
}
