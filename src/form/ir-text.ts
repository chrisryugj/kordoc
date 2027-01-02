/** IR 글 바꾸기 (마크다운 채우기 공용): 강조 조각이 든 문단은 렌더가 text 대신 spans 를, 그림·강조·중첩 표가 든 칸은 text 대신 blocks 를 쓴다 */

import type { IRBlock, IRCell } from "../types.js"
import { isBlankOnly } from "./paren-blank.js"

/**
 * 문단 글을 바꾸고 강조 조각을 맞춘다. 앞뒤 같은 글의 조각은 두고, 바뀐 글은 그 자리 첫 조각의 서식을 받는다(서식 보존 채우기가 첫 run 에 쓰는 것과
 * 같다). 값은 낱말 단위로 갈아 한 낱말의 앞 글자만 굵게 남지 않고, exact(고르기 표지)는 바뀐 글자만 간다
 */
export function setBlockText(b: IRBlock, text: string, exact = false): void {
  const old = b.text ?? ""
  b.text = text
  if (!b.spans?.length || old === text) return
  // 조각 글은 text 와 앞뒤 공백이 다를 수 있다(" " + "(서명 또는 인)")
  const joined = b.spans.map(s => s.text).join(""), lead = old ? joined.indexOf(old) : -1
  if (lead < 0) { delete b.spans; return }
  const most = Math.min(old.length, text.length)
  let p = 0, s = 0
  while (p < most && old[p] === text[p]) p++
  while (!exact && p > 0 && !/[\s:：]/.test(old[p - 1])) p--
  while (s < most - p && old[old.length - 1 - s] === text[text.length - 1 - s]) s++
  while (!exact && s > 0 && !/[\s(（]/.test(old[old.length - s])) s--
  const from = lead + p, to = lead + old.length - s
  let at = 0, put: string | undefined = text.slice(p, text.length - s)
  b.spans = b.spans.flatMap(span => {
    const a = at, len = span.text.length
    at += len
    const head = span.text.slice(0, Math.max(0, from - a)), tail = span.text.slice(Math.min(len, Math.max(0, to - a)))
    if (put === undefined || (from === to ? from > a + len : from >= a + len)) return [{ ...span, text: head + (from >= a + len ? "" : tail) }]
    const value = put
    put = undefined
    // 안내문·코드 조각에 쓴 값은 그 표시를 물려받지 않는다
    return span.placeholder || span.code
      ? [{ ...span, text: head }, { text: value }, { ...span, text: tail }] : [{ ...span, text: head + value + tail }]
  }).filter(x => x.text)
}

/** 칸의 글 블록 (그림·중첩 표·구분선 빼고). blocks 없는 칸은 undefined */
export function cellTextBlocks(cell: IRCell): IRBlock[] | undefined {
  return cell.blocks?.filter(b => b.type !== "table" && b.type !== "image" && b.type !== "separator")
}

/** 칸 블록에 값을 쓴다 (칸 글 cell.text 는 호출자가 바꾼다). edit 는 글 있는 문단이 하나일 때 그 글을 바꾸는 함수: 여럿이면 첫 문단에 값만 남긴다.
 *  "(전화번호:    )" 문단은 제 이름의 값 자리라 세지 않고 둔다. 그런 문단뿐이면 첫 문단이 값 자리다. inside(이름표 칸 안에 적기)면 첫 문단만 바꾸고 나머지는 둔다 */
export function writeCellBlocks(cell: IRCell, value: string, prepend: boolean, edit: (text: string) => string, inside = false): void {
  const paras = cellTextBlocks(cell)
  if (!paras || !cell.blocks) return
  const all = paras.filter(b => b.text?.trim()), own = all.filter(b => !isBlankOnly(b.text!)), live = own.length && !inside ? own : (own.length ? own : all).slice(0, 1)
  const target = live[0] ?? paras[0]
  if (!target) { cell.blocks.unshift({ type: "paragraph", text: value }); return }
  if (prepend) { setBlockText(target, value + " " + (target.text ?? "")); return }
  setBlockText(target, live.length === 1 ? edit(target.text!) : value)
  for (const b of live.slice(1)) setBlockText(b, "")
  // 비운 문단은 각주가 달렸을 때만 남긴다
  cell.blocks = cell.blocks.filter(b => !live.includes(b) || b === target || b.footnoteText)
}
