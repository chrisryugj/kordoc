/**
 * 칸 글과 칸 문단 글이 다른 표 칸(글상자·링크·중첩 표·자동 번호가 섞인 칸)에서 줄 수가 그대로인 편집. HWPX·HWP 공용.
 *
 * 칸 글 전체가 같아야 고치던 것이라, 손대지 않은 줄에 링크 하나만 있어도 칸 전체의 편집을 건너뛰었다. 바뀐 줄마다 글이 같은 문단이
 * 칸에 하나뿐이면 그 문단만 고친다
 */

import { extractCellTokens, cellLineRestyled, cellStyledLines } from "./table-patch.js"
import { normForMatch } from "./markdown-units.js"
import { CELL_BR, hasNonTextMarkup } from "../table/md-escape.js"

/** 바뀐 줄만 남긴 편집과 그 줄들의 문단 번호 (texts 는 칸 문단의 글). 한 줄이라도 짝을 정할 수 없으면 null */
export function loneLines(before: string, after: string, texts: string[]): { before: string; after: string; newLines: string[]; at: number[] } | null {
  const rows = (md: string) => md.replace(CELL_BR, "\n").split("\n").filter(l => cellStyledLines(l).length || extractCellTokens(l))
  const was = rows(before), now = rows(after)
  if (was.length !== now.length) return null
  const plain = (l: string) => normForMatch(cellStyledLines(l)[0]?.plain ?? "")
  const olds = was.map(plain), news = now.map(plain), keys = texts.map(normForMatch)
  const edits: Array<{ line: number; at: number }> = []
  for (const [line, old] of olds.entries()) {
    // 그림·중첩 표 자리는 그대로여야 한다
    if (extractCellTokens(was[line]) !== extractCellTokens(now[line])) return null
    if (old === news[line]) {
      if (cellLineRestyled(cellStyledLines(was[line])[0], cellStyledLines(now[line])[0])) return null
      continue
    }
    // 새로 쓴 링크는 글로 넣을 수 없다
    if (!old || !news[line] || extractCellTokens(was[line]) || hasNonTextMarkup(now[line])) return null
    // 같은 글이 여럿이면 어느 문단인지 모른다. 모두 같은 글로 바꾼 편집은 차례가 상관없다
    const twins = olds.flatMap((o, i) => (o === old ? [i] : [])), paras = keys.flatMap((k, i) => (k === old ? [i] : []))
    if (twins.length !== paras.length || twins.some(i => news[i] !== news[line])) return null
    edits.push({ line, at: paras[twins.indexOf(line)] })
  }
  if (!edits.length) return null
  edits.sort((a, b) => a.at - b.at)
  const pick = (lines: string[]) => edits.map(e => lines[e.line]).join("<br>")
  return { before: pick(was), after: pick(now), newLines: edits.map(e => cellStyledLines(now[e.line])[0].plain.trim()), at: edits.map(e => e.at) }
}
