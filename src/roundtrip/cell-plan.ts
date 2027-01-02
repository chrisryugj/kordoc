/**
 * 줄과 문단이 1:1 이 아닌 표 칸(그림·중첩 표나 강제 줄바꿈이 든 칸)의 줄 맞대기. HWPX·HWP patch 공용.
 *
 * 파서는 칸을 문단 차례로 내고, 문단마다 글 줄 다음에 그 문단의 그림·표(개체)를 낸다. patch 는 개체를 옮기지 않으므로 k 번째 개체끼리
 * 고정하고 개체 사이 글 줄만 맞댄다. 글만 모아 맞대면 개체 앞에 쓴 줄과 뒤에 쓴 줄을 가릴 수 없어, 새 줄이 늘 앞 글 줄 바로 뒤에 들어갔다.
 * 병합 표 칸(HTML)의 <img> 와 중첩 표도 부르는 쪽이 토큰으로 바꿔 넘긴다(cellMarkdown)
 */

import type { PatchSkip } from "../types.js"
import { CELL_TABLE, alignUnits, normForMatch, summarize, type AlignedPair } from "./markdown-units.js"
import { styledInline } from "./inline-edit.js"
import { CELL_BR } from "../table/md-escape.js"

/** 칸 마크다운의 그림 토큰과 중첩 표 자리(CELL_TABLE) */
export const CELL_TOKEN_RE = /!\[image\]\([^)]*\)|\[이미지: [^\]]*\]|\u0002/g
const OBJECT_MOVE_SKIP = "칸 안 그림·표의 자리 변경은 미지원: 원래 자리에 두며, 글과의 차례가 마크다운과 다를 수 있음"
export const PICTURE = "\u0001"
const isObject = (row: string | undefined): boolean => row === PICTURE || row === CELL_TABLE

/** 칸 문단의 글 줄(강제 줄바꿈으로 나눈 것)과 그 문단에 든 개체(PICTURE·CELL_TABLE). 개체 안의 개체는 뺀다 */
export interface CellPara { lines: string[]; objects: string[] }

/** owner 는 문단 번호, line 은 칸 전체 줄 번호, to 는 편집 마크다운의 글 줄 번호(빈 줄과 개체는 빼고) */
export type CellStep =
  /** 문서의 줄 line 을 새 줄 to 로. to 가 null 이면 뺀다 */
  | { kind: "text"; owner: number; line: number; to: number | null }
  /** 그대로 두는 자리: 빈 줄(line 있음)이나 개체 */
  | { kind: "hold"; owner: number; line?: number }
  /** 새 줄 to 를 문단 owner 안에(그 문단의 개체보다 앞), owner 가 없으면 앞 단계의 문단 뒤(앞 단계가 없으면 첫 문단 앞)에 새 문단으로 */
  | { kind: "add"; to: number; owner?: number }

export interface CellPlan {
  steps: CellStep[]
  /** 옛·새 글 줄의 마크다운 (빈 줄과 개체는 빼고) */
  before: string[]
  after: string[]
  /** 줄을 더하거나 빼는가 */
  changed: boolean
  /** 글이 없는 칸의 첫 문단에 한 줄을 쓰는 것뿐인가 */
  fill: boolean
  /** 새 줄이 모두 마크다운과 같은 자리에 들어가는가. 한 문단에 든 개체와 개체 사이에는 못 넣고 그 문단 뒤에 넣는다 */
  exact: boolean
  /** 그렇게 넣은 결과가 고치기 전과 같은가(한 문단에 든 개체 사이로 옮긴 글) */
  noop: boolean
  /** 문단마다 개체 수 */
  objects: number[]
}

/** 칸 마크다운의 글 줄과 개체. 빈 줄은 뺀다 */
const cellRows = (md: string): string[] =>
  md.replace(CELL_TOKEN_RE, t => `\n${t === CELL_TABLE ? t : PICTURE}\n`).replace(CELL_BR, "\n").split("\n").map(l => l.trim()).filter(l => isObject(l) || normForMatch(styledInline(l).plain) !== "")
const rowKey = (row: string): string => (isObject(row) ? row : normForMatch(styledInline(row).plain))
const emphasized = (row: string): boolean => styledInline(row).flags.some(Boolean)

/** 개체를 경계로 나눈 묶음 */
const between = <T>(rows: T[], key: (row: T) => string): T[][] =>
  rows.reduce<T[][]>((g, r) => { if (isObject(key(r))) g.push([]); else g[g.length - 1].push(r); return g }, [[]])

/** 글 줄 짝: 같은 줄 사이에 남은 옛 줄과 새 줄은 차례대로 고침으로 짝짓는다 */
export function alignLines(olds: string[], news: string[]): AlignedPair[] {
  const out: AlignedPair[] = []
  let dels: number[] = [], adds: number[] = []
  const flush = () => {
    for (let k = 0; k < Math.max(dels.length, adds.length); k++) out.push([dels[k] ?? null, adds[k] ?? null])
    dels = []; adds = []
  }
  for (const [a, b] of alignUnits(olds, news)) {
    if (a !== null && b !== null) { flush(); out.push([a, b]) } else if (a !== null) dels.push(a)
    else adds.push(b!)
  }
  flush()
  return out
}

/** 개체나 강제 줄바꿈이 든 칸의 편집 계획. 그 밖의 칸, 문서의 글·개체 차례가 마크다운과 다른 칸, 개체의 수나 차례가 달라진 편집은 undefined */
export function planCellEdit(paras: CellPara[], before: string, after: string): CellPlan | undefined {
  if (!paras.some(p => p.objects.length || p.lines.filter(l => normForMatch(l)).length > 1)) return undefined
  const was = cellRows(before), next = cellRows(after)
  const rows: Array<{ owner: number; line: number; key: string }> = []
  /** 빈 줄과 그 뒤에 오는 rows 자리 */
  const blanks: Array<{ owner: number; line: number; at: number }> = []
  let line = 0
  paras.forEach((p, owner) => {
    for (const text of p.lines) {
      if (normForMatch(text)) rows.push({ owner, line, key: normForMatch(text) })
      else blanks.push({ owner, line, at: rows.length })
      line++
    }
    for (const key of p.objects) rows.push({ owner, line: -1, key })
  })
  if (rows.length !== was.length || rows.some((r, i) => r.key !== rowKey(was[i]))) return undefined

  let n = 0
  if (was.filter(isObject).join("") !== next.filter(isObject).join("")) return undefined
  const olds = between(rows, r => r.key)
  const news = between(next.map(row => ({ row, key: rowKey(row), to: isObject(row) ? -1 : n++ })), r => r.key)

  const steps: CellStep[] = []
  /** 문단에 든 개체가 다 나온 뒤에 놓을 새 줄 */
  let late: CellStep[] = []
  const hollow = rows.every(r => isObject(r.key))
  let seen = 0, blank = 0, exact = true
  /** 앞 단계의 문단과, 그 단계가 개체인지, 그 문단에 강조가 보이는지 */
  let cur: { owner: number; object: boolean; bold: boolean } | undefined
  const at = (owner: number, object: boolean, bold: boolean) => { cur = { owner, object, bold: bold || (cur?.owner === owner && cur.bold) } }
  /** rows 의 upto 번째 앞에 선 빈 줄까지 낸다. 새 줄은 앞 글 바로 뒤, 빈 줄보다 앞에 온다 */
  const holdBlanks = (upto: number) => { for (; blank < blanks.length && blanks[blank].at <= upto; blank++) steps.push({ kind: "hold", owner: blanks[blank].owner, line: blanks[blank].line }) }
  const take = (to: number | null, bold = false) => {
    holdBlanks(seen)
    const r = rows[seen++]
    steps.push(isObject(r.key) ? { kind: "hold", owner: r.owner } : { kind: "text", owner: r.owner, line: r.line, to })
    at(r.owner, isObject(r.key), to !== null && bold)
    if (rows[seen]?.owner !== r.owner) { steps.push(...late); late = [] }
  }
  olds.forEach((old, g) => {
    if (g > 0) take(null)
    for (const [a, b] of alignLines(old.map(r => r.key), news[g].map(r => r.key))) {
      const bold = b !== null && emphasized(news[g][b].row)
      if (a !== null) { take(b === null ? null : news[g][b].to, bold); continue }
      const to = news[g][b!].to
      // 글 없는 칸은 그 자리의 빈 줄(빈 문단, 그림 문단의 글 자리)을 먼저 채운다. 표가 든 문단은 글이 표 옆에 놓이므로 새 문단으로
      if (hollow && blanks[blank]?.at === seen && !paras[blanks[blank].owner].objects.includes(CELL_TABLE)) {
        const { owner, line } = blanks[blank++]
        steps.push({ kind: "text", owner, line, to })
        at(owner, false, bold)
        continue
      }
      // 한 문단에 든 줄과 줄 사이, 글과 개체 사이는 그 문단의 강제 줄바꿈 줄로. 강제 줄바꿈이 든 문단은 파서가 강조를 내지 않아, 강조가
      // 보이던 문단이나 강조를 쓴 줄은 개체 뒤 새 문단으로 두고 알린다
      const inside = cur && rows[seen]?.owner === cur.owner
      const inline = inside && !cur!.object && !(isObject(rows[seen]?.key) && (bold || cur!.bold))
      if (inside && !inline) { exact = false; late.push({ kind: "add", to }) }
      else steps.push(inline ? { kind: "add", to, owner: cur!.owner } : { kind: "add", to })
    }
  })
  holdBlanks(rows.length)
  const adds = steps.filter(s => s.kind === "add").length, texts = (r: string[]) => r.filter(l => !isObject(l))
  const keys = texts(next).map(rowKey), held = rows.filter(r => isObject(r.key))
  const result = steps.flatMap(s => (s.kind === "hold" ? (s.line === undefined ? [held.shift()!.key] : []) : s.to === null ? [] : [keys[s.to]]))
  return {
    steps, exact, before: texts(was), after: texts(next),
    noop: !exact && result.join("\n") === rows.map(r => r.key).join("\n"),
    changed: hollow ? n > 0 : steps.some(s => s.kind === "add" || (s.kind === "text" && s.to === null)),
    fill: hollow && n === 1 && adds === 0 && news[0].length === 1,
    objects: paras.map(p => p.objects.length),
  }
}

/** 개체와 글 줄의 차례가 마크다운과 다르게 남는 칸 편집을 알린다: 글을 고쳤으면(applied) 부분 적용, 아니면 건너뜀 */
export function skipObjectMove(skipped: PatchSkip[], applied: number, before: string, after: string): void {
  skipped.push({ reasonCode: "CELL_OBJECT_MOVE", reason: OBJECT_MOVE_SKIP, before: summarize(before), after: summarize(after), ...(applied > 0 && { partial: true }) })
}

/**
 * planCellEdit 로 맞대지 못한 칸(글상자가 든 칸 등 문서 차례를 모르는 칸)에서 개체와 글 줄의 차례를 바꾼 편집을 알린다. 종전엔 그림만 옮긴
 * 편집을 말없이 버리고, 그림이 든 HWPX 칸은 맞게 고쳤어도 늘 부분 적용으로 알렸다. 개체 사이에서 줄이 빠지기만 한 편집은 차례가 그대로다.
 * 이미 다른 이유로 알린 칸(notes 뒤로 늘어남)에는 더하지 않는다
 */
export function noteObjectMove(skipped: PatchSkip[], applied: number, notes: number, before: string, after: string): void {
  if (applied === 0 && skipped.length > notes) return
  const was = cellRows(before), next = cellRows(after)
  const objects = (rows: string[]) => rows.filter(isObject).join("")
  if (!objects(was) || objects(was).length !== objects(next).length) return
  const b = between(was, r => r).map(g => g.length), a = between(next, r => r).map(g => g.length)
  if (objects(was) !== objects(next) || a.some((n, i) => n > b[i])) skipObjectMove(skipped, applied, before, after)
}
