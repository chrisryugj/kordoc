/**
 * 명단 일괄 채우기 — 엑셀(XLSX·XLS)·CSV 명단의 한 줄마다 같은 서식을 채워 사람마다 HWPX 하나씩 만든다(편지 병합).
 * 첫 행은 열 이름(= 서식 칸 이름), 그 아래 행이 한 사람. 빈 칸 값은 넘기지 않아 서식 칸이 비어 남는다.
 * 채우기 자체는 fillHwpx(원본 서식 보존)를 행마다 부른다.
 */

import { parse } from "../parse.js"
import { KordocError, unescapeLinkLabel } from "../utils.js"
import { decodeText } from "../shared/input-file.js"
import { fillHwpx } from "./fill-hwpx.js"
import type { HwpxFillResult } from "./filler-hwpx.js"
import type { FillInput } from "./match.js"
import { SUB, SUP } from "../render/equation-text.js"
import { plainScripts } from "../script-tags.js"
import type { IRBlock } from "../types.js"

export interface Roster {
  /** 열 이름(첫 행) */
  columns: string[]
  /** 한 사람씩 — columns 와 같은 길이 */
  rows: string[][]
}

/** 명단 행 상한 — 한 번에 만드는 파일 수 */
export const MAX_ROSTER_ROWS = 2000

/** CSV(RFC 4180: 큰따옴표 묶음·"" 이스케이프·묶음 안 줄바꿈) → 행 배열. UTF-8 BOM 은 걷는다 */
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^﻿/, "")
  const rows: string[][] = []
  let row: string[] = [], cell = "", quoted = false
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"' && cell === "") quoted = true
    else if (ch === ",") { row.push(cell); cell = "" }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++
      row.push(cell); rows.push(row); row = []; cell = ""
    } else cell += ch
  }
  if (cell !== "" || row.length > 0) { row.push(cell); rows.push(row) }
  return rows
}

/** 칸 전체가 링크 하나인 글 "[글](주소)" (xlsx/sheet-links 가 입히는 꼴, 주소는 sanitizeHref 를 거친 것) */
const CELL_LINK = /^\[([^[\]]*)\]\((?:https?:|mailto:|tel:|#)[^()\s<>"'`]*\)$/i

/** 파서가 넣은 첨자 표지. 앞뒤 글자는 걷었을 때 수가 이어지는지 보려고 읽는다 */
const SCRIPT_TAG = /(?<!\\)<(sup|sub)>([^<\n]*)<\/\1>/g

/**
 * 첨자 표지 → 첨자 문자("10m<sup>2</sup>" → "10m²", "CO<sub>2</sub>" → "CO₂"). 첨자 문자가 없는 글은 태그만 걷고("1<sup>st</sup>" → "1st"),
 * 걷으면 옆의 수와 이어지는 것은 ^ 로 가른다("1,172<sup>50%</sup>" → "1,172^(50%)"). 종전엔 태그가 글자로 찍혔다
 */
function shownScripts(text: string): string {
  return text.replace(SCRIPT_TAG, (tag, kind: string, body: string, at: number) => {
    const map = kind === "sup" ? SUP : SUB
    const chars = [...body.replace(/[−–]/g, "-")].map(c => map[c])
    if (chars.every(Boolean)) return chars.join("")
    const joins = /\d$/.test(text.slice(0, at)) && /^[-−–]?\d/.test(body) || /\d$/.test(body) && /^\d/.test(text.slice(at + tag.length))
    return joins ? plainScripts(tag) : body
  })
}

/**
 * 파서의 칸 글 → 엑셀에 보이는 글: 링크는 글만, 첨자는 첨자 문자로, \$ 는 $, \<sub> 는 <sub>. 파서가 넣은 표기만 되돌린다. unescapeGfm 은 사람이 적은
 * 역슬래시("C:\_자료")까지 지운다. 종전엔 이메일이 "[주소](mailto:주소)" 로, $1,000 이 "\$1,000" 으로 채워졌다
 */
function shownText(text: string): string {
  const link = CELL_LINK.exec(text)
  return shownScripts(link ? unescapeLinkLabel(link[1]) : text).replace(/\\(?=\$|<\/?(?:u|sup|sub)>)/g, "")
}

/** 첫 표(2행 이상) — 시트 제목 문단 등은 건너뛴다 */
function firstTable(blocks: IRBlock[]): string[][] | undefined {
  for (const b of blocks) {
    if (b.type === "table" && b.table && b.table.rows >= 2) return b.table.cells.map(r => r.map(c => shownText(c.text)))
  }
  return undefined
}

/** 명단 파일 → 열 이름 + 행. 확장자로 CSV 를 가르고, 나머지(XLSX·XLS)는 kordoc 파서의 첫 표를 쓴다 */
export async function readRoster(buffer: ArrayBuffer, ext: string): Promise<Roster> {
  let grid: string[][] | undefined
  if (ext.toLowerCase() === ".csv") grid = parseCsv(decodeText(new Uint8Array(buffer)))
  else {
    const r = await parse(buffer, { reflowPages: false })
    if (!r.success) throw new KordocError(`명단 파일을 읽지 못했습니다: ${r.error}`)
    grid = firstTable(r.blocks)
  }
  if (!grid || grid.length < 2) throw new KordocError("명단에서 표를 찾지 못했습니다: 첫 행은 열 이름, 그 아래로 한 사람씩 적어 주세요")
  const columns = grid[0].map(c => c.trim())
  if (columns.every(c => !c)) throw new KordocError("명단 첫 행(열 이름)이 비어 있습니다")
  const rows = grid.slice(1)
    .map(r => columns.map((_, i) => (r[i] ?? "").trim()))
    .filter(r => r.some(v => v !== ""))
  if (rows.length === 0) throw new KordocError("명단에 사람 행이 없습니다")
  if (rows.length > MAX_ROSTER_ROWS) throw new KordocError(`명단이 ${rows.length}행입니다: 한 번에 ${MAX_ROSTER_ROWS}행까지 만듭니다`)
  return { columns, rows }
}

const BAD_NAME = /[\\/:*?"<>|\u0000-\u001f]/g

/**
 * 행마다 파일 이름(확장자 없음). template 의 {열 이름} 을 그 행 값으로 바꾼다. template 이 없으면 이름 열(성명·이름·성 명)을,
 * 그것도 없으면 첫 열을 쓴다. 쓸 수 없는 글자는 _ 로, 빈 이름은 순번으로, 겹치면 뒤에 _2·_3 을 붙인다
 */
export function rosterFileNames(roster: Roster, template?: string): string[] {
  const nameCol = roster.columns.findIndex(c => /^(성\s*명|이\s*름|성명\(한글\))$/.test(c))
  const fallback = nameCol >= 0 ? nameCol : 0
  // 대소문자·자모 표기만 다른 이름은 맥·윈도우에서 같은 파일이라 겹친 것으로 본다(뒤 사람 파일이 앞 사람 파일을 덮었다)
  const used = new Set<string>()
  const key = (s: string): string => s.normalize("NFC").toLowerCase()
  return roster.rows.map((row, i) => {
    let name = template !== undefined
      ? template.replace(/\{([^{}]+)\}/g, (m, col: string) => { const k = roster.columns.indexOf(col.trim()); return k >= 0 ? row[k] : m })
      : row[fallback]
    name = name.replace(BAD_NAME, "_").replace(/\s+/g, " ").trim().replace(/^\.+/, "").slice(0, 120)
    if (!name) name = String(i + 1).padStart(3, "0")
    let out = name
    for (let n = 2; used.has(key(out)); n++) out = `${name}_${n}`
    used.add(key(out))
    return out
  })
}

export interface BatchRowResult {
  /** 파일 이름(확장자 없음) */
  name: string
  result: HwpxFillResult
}

/**
 * 명단 한 줄마다 서식을 채운다. inputs(열 이름 → 값)는 formats 를 붙여 fillHwpx 에 넘긴다. 행마다 원본 버퍼 사본을 쓴다
 * (fillHwpx 는 입력을 바꾸지 않지만 행 사이에 상태를 나누지 않게). onRow 로 한 장씩 넘겨 호출자가 바로 저장한다(메모리에 다 쌓지 않음)
 */
export async function fillRoster(
  form: ArrayBuffer,
  roster: Roster,
  opts: { formats?: Record<string, string>; fileName?: string; signal?: AbortSignal },
  onRow: (row: BatchRowResult, index: number) => Promise<void>,
): Promise<void> {
  const names = rosterFileNames(roster, opts.fileName)
  for (let i = 0; i < roster.rows.length; i++) {
    opts.signal?.throwIfAborted()
    const inputs: Record<string, FillInput> = {}
    roster.columns.forEach((col, k) => {
      const v = roster.rows[i][k]
      if (!col || v === "") return
      const format = opts.formats?.[col]
      inputs[col] = format ? { value: v, format } : v
    })
    const result = await fillHwpx(form.slice(0), inputs)
    await onRow({ name: names[i], result }, i)
  }
}
