/** 양식 서식 필드 값 채우기 — IRBlock[] 기반 in-place 교체 */

import type { IRBlock, IRCell, IRTable, FormField } from "../types.js"
import { isLabelCell, isChoiceText, isSubLabelBeside, isNameSubLabel, isDatePlaceholder, columnHeaderMap, isUnitLabelBeside, singleColumnHeads, isInCellLabelRow, inCellLabel, gridTexts, coveredGrid, joinedText, IMAGE_ONLY_RE } from "./recognize.js"
import { processChartMap } from "./process-chart.js"
import { cellTextBlocks, setBlockText, writeCellBlocks } from "./ir-text.js"
import { bodyEnd, canFillInLabel, isBesideName, isGivenName, isGroupName, isTallHead, isDivider, isEndLead, isHangulSlot, isHangulValue, isHeadOverSlot, nameLine, keepReason, isBlankBelow, isBlankSlot, isGroupHeadBelow, isStackedHead, isPairOverBody, notUnderHead, isHeadPair, rowShapes, BlankPicker, settleKept, noteReplaced, type Kept, type Placed } from "./keep.js"
import { applyEdits, checkMarks, fillInCellPatterns } from "./cell-patterns.js"
import { parenBlanks, blankNames, blankFill, withoutParenBlanks, isBlankOnly, beforeBlank, insideBlank } from "./paren-blank.js"
import { normalizeLabel, labelNames, notePattern, findMatchingKey, normalizeValues, resolveUnmatched, isForeignLabel, isExplainedLabel, isOthersSign, isPrintedName, isNextSigner, ANNOTATION_BLANK_RE, ANNOTATION_ONLY_RE, scanInlineSegments, matchInlineSegment, clampSegmentEnd, signSlot, signKey, namedCells, CELL_COLON_RE, padInsertion, printedUnit, cellValueSlot, besideBlankSlot, inCellSlot, numberSlot, bareNumber, isAllLabelRow, isFilledPairs, pairValueCells, settleOverwrites, settleLeftover, ValueCursor, type FillInput, type Overwrite, type PatternFilled, type ValueSlot } from "./match.js"
import { escapeLiteralTags } from "../script-tags.js"
import { escapeLiteralDollar } from "../table/builder.js"

/** 값을 IR 글 규약으로: 원문 글자 "<u>"·"<sup>" 는 \<u>, "$" 는 \$ (파서와 같은 규약). 종전엔 값 "<u>밑</u>" 이 밑줄 표지로 읽혀
 *  출력에서 글 "<u>" 가 사라졌다. 보고하는 값(FormField.value)은 입력 그대로 */
const irText = (value: string): string => escapeLiteralTags(escapeLiteralDollar(value))
/** IR 글 → 문서에 보이는 글: 밑줄·첨자 표지를 빼고(밑줄 그은 빈칸은 빈칸이다) 원문 글자 표기(\$·\<sub>)를 되돌린다 */
const plainText = (text: string): string => text.replace(/(?<!\\)<\/?(?:u|su[bp])>/g, "").replace(/\\(?=\$|<\/?(?:u|su[bp])>)/g, "")

/** 값 칸 쓰기 (전략 1·2·2b). prepend: 인셀 패턴이 처리된 칸은 값을 앞에 넣는다(어노테이션 보존) */
type WriteCell = (cell: IRCell, value: string, record: FormField, prepend: boolean, inside?: (line: string) => ValueSlot | null) => void

/** 칸의 괄호 빈칸에 적을 값을 고른다 (BlankPicker). head: 열 머리 행의 칸 */
type FillBlanks = (cell: IRCell, target: { table: number; row: number; col: number }, head: boolean, beside: IRCell | undefined, below: IRCell | undefined) => void

/** 골라 둔 값을 칸의 괄호 빈칸에 나온 차례로 적는다. 그동안 앞 이름의 값도 적혔으니 괄호 빈칸을 다시 찾아 뒤에서부터 맞춘다 */
function writeBlanks(cell: IRCell, values: Array<string | undefined>): void {
  const blocks = cellTextBlocks(cell), texts = (blocks?.map(b => b.text ?? "") ?? [cell.text]).map(text => ({ text, items: parenBlanks(text).flatMap(b => b.items) }))
  let k = values.length - texts.reduce((n, t) => n + t.items.length, 0), at = 0
  for (const [n, { text, items }] of texts.entries()) {
    let next = "", from = 0
    for (const item of items) {
      const v = values[k++]
      if (v === undefined) continue
      next += text.slice(from, item.at) + blankFill(item, irText(v))
      from = item.end
    }
    next += text.slice(from)
    if (!blocks) { cell.text = next; return }
    if (next !== text) setBlockText(blocks[n], next, true)
    const own = text.trim(), i = cell.text.indexOf(own, at)
    if (i < 0) continue
    cell.text = cell.text.slice(0, i) + next.trim() + cell.text.slice(i + own.length)
    at = i + next.trim().length
  }
}

/** 글 있는 줄이 하나고 값 자리(날인·단위 앞)가 있으면 그 자리만, 아니면 글 전체를 값으로. "(전화번호: )" 줄은 제 이름의 값 자리라 세지 않고 둔다
 *  (filler-hwpx writeCell 과 같다). inside: 이름표 칸 안에 적을 자리를 첫 줄(nameLine)에서 찾는 함수. old: 값으로 바뀐 줄 */
function writeSlot(text: string, v: string, inside?: (line: string) => ValueSlot | null): { text: string; old: string[] } {
  const lines = text.split("\n")
  const all = lines.flatMap((l, i) => (l.trim() ? [i] : [])), own = all.filter(i => !isBlankOnly(lines[i])), live = own.length && !inside ? own : (own.length ? own : all).slice(0, 1)
  const slot = live.length === 1 ? (inside ?? cellValueSlot)(lines[live[0]]) ?? besideBlankSlot(lines[live[0]], own.length < all.length) : null
  if (!slot) return { text: v, old: own.map(i => lines[i]) }
  const line = lines[live[0]]
  lines[live[0]] = line.slice(0, slot.start) + slot.fill(v) + line.slice(slot.end)
  return { text: lines.join("\n"), old: [line.slice(slot.start, slot.end)] }
}

/** 앞서 쓴 칸을 다시 쓰면 앞 기록은 덮이므로 overwrites 로 옮긴다(filler-hwpx 와 같은 규칙). 칸 끝 날인·단위와 칸 안 이름표는 두고
 *  값 자리만 바꾼다 (cellValueSlot) */
function makeWriteCell(filled: FormField[], overwrites: Overwrite[], written: Map<IRCell, FormField[]>): WriteCell {
  const before = new Map<IRCell, string[]>() // 처음 쓸 때 바꾼 글: 같은 칸을 다시 쓰면 지금 글은 앞 값이다
  return (cell, value, record, prepend, inside) => {
    const v = irText(value)
    const records = written.get(cell) ?? []
    // 그림만 든 칸은 그림을 두고 그 앞에 적는다 (filler-hwpx 와 같다)
    if (prepend || IMAGE_ONLY_RE.test(cell.text.trim())) {
      prepend = true
      cell.text = v + " " + cell.text
    } else {
      for (const prev of records.splice(0)) overwrites.push({ prev, by: record })
      const { text, old } = writeSlot(cell.text, v, inside)
      cell.text = text
      if (!before.has(cell)) before.set(cell, old.map(plainText))
      noteReplaced(record, before.get(cell)!)
    }
    writeCellBlocks(cell, v, prepend, text => writeSlot(text, v, inside).text, !!inside)
    records.push(record)
    written.set(cell, records)
    filled.push(record)
  }
}

/** 필드 채우기 결과 */
export interface FillResult {
  /** 값이 교체된 IRBlock[] */
  blocks: IRBlock[]
  /** 실제 채워진 필드 목록 */
  filled: FormField[]
  /** 매칭 실패한 라벨 (입력에는 있지만 서식에서 못 찾은 것) */
  unmatched: string[]
  /** 비치명 경고 (입력 라벨 정규화 충돌 등) — 없으면 생략 */
  warnings?: string[]
}

/**
 * IRBlock[]에서 양식 필드를 찾아 값을 교체.
 *
 * @param blocks 원본 IRBlock[] (변경하지 않음 — deep clone)
 * @param values 채울 값 맵 (라벨 → 새 값). 라벨은 접두사 매칭 지원.
 *   값이 배열이면 같은 라벨의 등장 순서대로 하나씩 소진(반복 양식·명부형 표),
 *   문자열이면 모든 등장에 동일값.
 * @returns FillResult
 *
 * @example
 * ```ts
 * const result = await parse("신청서.hwp")
 * if (!result.success) throw new Error(result.error)
 * const { blocks, filled } = fillFormFields(result.blocks, {
 *   "성명": "홍길동",
 *   "전화번호": "010-1234-5678",
 *   "주소": "서울시 강남구",
 * })
 * ```
 */
export function fillFormFields(
  blocks: IRBlock[],
  values: Record<string, FillInput>,
  /** require_unique 2차에서 거부된 라벨 셀 차단 (sfill-2) — hwpx 경로와 동일 계약 */
  blockedLabels?: Set<string>,
): FillResult {
  // deep clone — 원본 불변
  const cloned = structuredClone(blocks)
  const filled: FormField[] = []
  const matchedLabels = new Set<string>()
  const warnings: string[] = []

  const normalizedValues = normalizeValues(values, warnings)
  const cursor = new ValueCursor(normalizedValues)

  // 표 수집 — 중첩표 포함 DFS (hwpx 경로 collectTables와 동일하게 depth 16)
  const allTables = collectIRTables(cloned, 0)
  // 문서에 이름이 꼭 같은 칸이 있는 키는 앞부분 맞춤을 하지 않는다 (52차, filler-hwpx 와 같다)
  for (const table of allTables) for (const row of table.cells) cursor.addDocLabels(row.flatMap(cell => (cell ? [cell.text, withoutParenBlanks(cell.text), ...cell.text.split("\n").flatMap(inlineLabels), ...blankNames(cell.text)] : [])))
  for (const block of cloned) if (block.type === "paragraph" && block.text) cursor.addDocLabels(inlineLabels(block.text))
  const process = processChartMap(cloned)
  // 제 칸(표 이름표 칸·인라인 "라벨:")이 따로 있는 스칼라 키는 어노테이션 빈칸 "(전화번호: )" 으로 채우지 않는다 (filler-hwpx 와 같다). 종전엔 이 경로만
  // 몰라 HWP 착공신고서에서 신고인 전화번호가 설계자·시공자 칸에도 들어갔다
  const annotationSkip = new Set<string>()
  const own = (key: string | undefined): void => { if (key !== undefined && !cursor.isArray(key)) annotationSkip.add(key) }
  for (const table of allTables) for (const row of table.cells) for (const cell of row) {
    const t = withoutParenBlanks(joinedText(cell))
    if (isLabelCell(t) && !ANNOTATION_BLANK_RE.test(t)) own(findMatchingKey(normalizeLabel(t), cursor, t))
  }
  for (const block of cloned) if (block.type === "paragraph" && block.text) for (const seg of scanInlineSegments(block.text)) own(matchInlineSegment(seg, cursor, blockedLabels)?.key)
  const kept: Kept[] = []

  // 1) 인셀 패턴 (체크박스, 괄호 빈칸): 표의 행마다 그 행의 이름표보다 먼저 — 전략 2가 덮어쓰기 전에
  const patternFilledCells: PatternFilled<IRCell> = new Map()
  const fillPatterns = (table: IRTable, ti: number, r: number): void => {
    for (let c = 0; c < table.cols; c++) {
      const cell = table.cells[r]?.[c]
      if (!cell || written.has(cell)) continue
      // 블록이 든 칸은 문단마다: 중첩 표 글은 그 안쪽 칸이 맡는다 (filler-hwpx 와 같다)
      for (const b of cellTextBlocks(cell) ?? [undefined]) {
        const text = b ? b.text ?? "" : cell.text
        const result = fillInCellPatterns(text, cursor, matchedLabels, blockedLabels, irText)
        if (!result) continue
        if (b) setBlockText(b, result.text, true)
        cell.text = b ? cell.text.replace(text.trim(), () => result.text.trim()) : result.text
        notePattern(patternFilledCells, cell, result.matches.map(m => m.key))
        for (const m of result.matches) {
          filled.push({ label: m.label, value: m.value, row: r, col: c, key: m.key, target: { table: ti, row: r, col: c } })
        }
      }
    }
  }

  // 2) 테이블 기반 필드 교체 (라벨-값 셀 패턴)
  const overwrites: Overwrite[] = []
  const written = new Map<IRCell, FormField[]>()
  const writeCell = makeWriteCell(filled, overwrites, written)
  /** 칸마다 괄호 빈칸에 적을 값(나온 차례, 비워 둘 자리는 undefined). 값은 표의 행 차례로 고르고 글에는 맨 나중에 적는다: 그동안 칸 판정은 채우기 전 글로 한다 */
  const blankValues = new Map<IRCell, Array<string | undefined>>(), blanks = new BlankPicker(cursor, matchedLabels, annotationSkip, blockedLabels)
  const fillBlanks: FillBlanks = (cell, target, head, beside, below) => {
    const items = (cellTextBlocks(cell)?.map(b => b.text ?? "") ?? [cell.text]).flatMap(t => parenBlanks(t)).flatMap(b => b.items)
    if (!items.length) return
    const chosen = new Array<string | undefined>(items.length)
    blankValues.set(cell, chosen)
    blanks.pick({ own: withoutParenBlanks(joinedText(cell)), head, beside: beside?.text.split("\n"), below: below?.text.split("\n") }, items, (i, key, value) => {
      chosen[i] = value
      filled.push({ label: items[i].name, value, row: target.row, col: target.col, key, target })
    })
  }
  for (const [ti, table] of allTables.entries()) {
    fillTable(table, ti, cursor, matchedLabels, writeCell, fillBlanks, r => fillPatterns(table, ti, r), patternFilledCells, blockedLabels, process.get(table), kept, written)
  }
  blanks.finish()

  // 3) 인라인 "라벨: 값" 패턴 교체 — 한 칸짜리 표(서약서 상자)의 줄도 본문처럼, 문서 순서대로 (filler-hwpx 전략 3 과 같은 범위, #146)
  const named = namedCells([...filled, ...kept])
  for (const block of cloned) {
    if (block.type === "table" && block.table) {
      if (!fillBoxLines(block.table, allTables.indexOf(block.table), cursor, filled, matchedLabels, kept, blockedLabels)) {
        for (const t of collectIRTables([block], 0)) fillCellLines(t, allTables.indexOf(t), cursor, filled, matchedLabels, kept, named, blockedLabels)
      }
      continue
    }
    if (block.type !== "paragraph" || !block.text) continue
    // 표 밖 고르기 줄("□ 동의함 □ 동의하지 않음")의 표지. 표 칸의 표지는 1) 이 골랐다
    const marks = isChoiceText(block.text) ? checkMarks(block.text, cursor, matchedLabels) : { matches: [], edits: [] }
    for (const m of marks.matches) filled.push({ label: m.label, value: m.value, row: -1, col: -1, key: m.key })
    const newText = fillInlineFields(applyEdits(block.text, marks.edits), cursor, filled, matchedLabels, kept, blockedLabels)
    if (newText !== block.text) setBlockText(block, newText)
  }
  for (const [cell, v] of blankValues) writeBlanks(cell, v)

  const lost = new Set(overwrites.map(o => o.prev))
  const live = lost.size > 0 ? filled.filter(f => !lost.has(f)) : filled
  settleOverwrites(overwrites, live, cursor, matchedLabels, values, warnings)
  settleKept(kept, matchedLabels, values, warnings)
  settleLeftover(cursor, values, warnings)
  const unmatched = resolveUnmatched(normalizedValues, matchedLabels, values)
  // 채운 목록 이름표는 글로: IR 칸 글의 첨자 태그를 걷는다("성명<sup>1)</sup>" → "성명1)", hwpx-preserve 와 같다)
  for (const f of live) f.label = f.label.replace(/(?<!\\)<\/?su[bp]>/g, "")
  return { blocks: cloned, filled: live, unmatched, ...(warnings.length > 0 ? { warnings } : {}) }
}

/** 여러 칸 표의 칸 안 서명란 줄("신청인 (서명 또는 인)")과 오른쪽 끝 칸의 이름표 줄("주 소 :", CELL_COLON_RE)에 적는다 (filler-hwpx 전략 3 과
 *  같은 규칙). 종전엔 이 경로만 이름표 줄을 못 채웠다 */
function fillCellLines(
  table: IRTable, tableIndex: number, cursor: ValueCursor, filled: FormField[], matchedLabels: Set<string>, kept: Kept[], named: Map<number, Set<string>>, blockedLabels?: Set<string>,
): void {
  const covered = coveredPositions(table)
  for (const [row, cells] of table.cells.entries()) for (const [col, cell] of cells.entries()) {
    if (!cell?.text || !/[)）:：]/.test(cell.text) || covered.has(`${row},${col}`) || named.get(tableIndex)?.has(normalizeLabel(cell.text))) continue
    const target = { table: tableIndex, row, col }, last = col + cell.colSpan === table.cols && !cell.blocks?.some(b => b.type === "table")
    const fill = (l: string): string => last && CELL_COLON_RE.test(withoutParenBlanks(l))
      ? fillInlineFields(l, cursor, filled, matchedLabels, kept, blockedLabels, target, true)
      : fillSignLine(l, cursor, filled, matchedLabels, blockedLabels, target) ?? l
    const blocks = cellTextBlocks(cell)
    if (!blocks) {
      cell.text = cell.text.split("\n").map(fill).join("\n")
      continue
    }
    for (const b of blocks) {
      const old = b.text ?? "", next = fill(old)
      if (next === old) continue
      setBlockText(b, next)
      cell.text = cell.text.replace(old.trim(), () => next.trim())
    }
  }
}

/** 서명란 줄 하나(signSlot): 이름표와 날인 표시 사이에 값을 적은 글. 서명란 줄이 아니거나 맞는 키가 없으면 undefined */
function fillSignLine(text: string, values: ValueCursor, filled: FormField[], matchedLabels: Set<string>, blockedLabels?: Set<string>, target?: FormField["target"]): string | undefined {
  const sign = signSlot(text), key = sign && signKey(text, sign.label, values, blockedLabels)
  if (!sign || !key || isNextSigner(key, values, filled, target)) return undefined
  const value = values.consume(key)
  if (value === undefined) return undefined
  values.markFirst(key, "")
  matchedLabels.add(key)
  filled.push({ label: sign.label, value, row: -1, col: -1, key, ...(target ? { target } : {}) })
  return text.slice(0, sign.end) + irText(value) + " " + text.slice(sign.end)
}

/** 한 칸짜리 표의 "업 체 명 :" 줄 채우기 (#146). 칸 문단에 그림·각주·안내문이 있으면 건드리지 않는다. 강조가 있으면 렌더가 칸 글 대신 문단 블록을
 *  쓰므로 강조 조각도 줄마다 함께 바꾼다.
 *  이 규칙이 맡는 표면 true */
function fillBoxLines(table: IRTable, tableIndex: number, cursor: ValueCursor, filled: FormField[], matchedLabels: Set<string>, kept: Kept[], blockedLabels?: Set<string>): boolean {
  if (table.rows !== 1 || table.cols !== 1) return false
  const cell = table.cells[0]?.[0]
  if (!cell?.text || cell.blocks?.some(b => b.type !== "paragraph" || b.spans?.some(s => s.placeholder) || b.footnoteText)) return false
  const lines = cell.text.split("\n")
  const next = lines.map(l => fillInlineFields(l, cursor, filled, matchedLabels, kept, blockedLabels, { table: tableIndex, row: 0, col: 0 }))
  if (next.every((l, i) => l === lines[i])) return true
  cell.text = next.join("\n")
  if (cell.blocks) {
    const changed = new Map(lines.map((l, i) => [l.trim(), next[i]] as const).filter(([l, n]) => l !== n.trim()))
    for (const b of cell.blocks) {
      const own = b.text?.split("\n") ?? []
      own.forEach((l, i) => {
        const to = changed.get(l.trim())
        if (to === undefined) return
        own[i] = to
        setBlockText(b, own.join("\n"))
      })
    }
  }
  return true
}

/** 글의 인라인 이름표("성명:"·확장 "신청인 성명:") */
function inlineLabels(text: string): string[] {
  return scanInlineSegments(text).flatMap(seg => (seg.extLabel !== undefined ? [seg.label, seg.extLabel] : [seg.label]))
}

/** 중첩표 포함 표 수집 — 문서 순서 DFS (hwpx 경로 collectTables와 동일 규칙) */
function collectIRTables(blocks: IRBlock[], depth: number): IRTable[] {
  if (depth > 16) return []
  const out: IRTable[] = []
  for (const block of blocks) {
    if (block.type !== "table" || !block.table) continue
    out.push(block.table)
    for (const row of block.table.cells) {
      for (const cell of row) {
        if (cell?.blocks?.length) out.push(...collectIRTables(cell.blocks, depth + 1))
      }
    }
  }
  return out
}

/**
 * 병합으로 덮인 격자 좌표("r,c") — 앵커가 아닌 플레이스홀더 위치.
 * builder 렌더는 이 칸을 그리지 않으므로 여기 쓴 값은 조용히 사라진다.
 */
function coveredPositions(table: IRTable): Set<string> {
  const covered = new Set<string>()
  for (let r = 0; r < table.rows; r++) {
    for (let c = 0; c < table.cols; c++) {
      if (covered.has(`${r},${c}`)) continue
      const cell = table.cells[r]?.[c]
      if (!cell) continue
      for (let dr = 0; dr < cell.rowSpan; dr++) {
        for (let dc = 0; dc < cell.colSpan; dc++) {
          if (dr === 0 && dc === 0) continue
          if (r + dr < table.rows && c + dc < table.cols) covered.add(`${r + dr},${c + dc}`)
        }
      }
      c += cell.colSpan - 1
    }
  }
  return covered
}

/** 첫 행이 전부 이름표인가. 병합에 덮인 자리는 칸이 아니다: 종전엔 덮인 자리의 빈 글 때문에 2단 머리 표("부서명 | 설치 실적(3칸)")를 머리로 못 읽었다 */
function isLabelHeadRow(table: IRTable, covered: Set<string>): boolean {
  const [anchors, second] = [0, 1].map(r => table.cells[r]?.filter((cell, c) => cell && !covered.has(`${r},${c}`)) ?? [])
  const spans = (cells: IRCell[]) => cells.map(cell => ({ text: joinedText(cell), colSpan: cell.colSpan }))
  if (isPairOverBody(spans(anchors), spans(second))) return false
  return table.rows >= 2 && anchors.length > 0 && anchors.every(cell => {
    const t = joinedText(cell).trim()
    return t.length > 0 && t.length <= 20 && isLabelCell(t)
  })
}

/**
 * 헤더+데이터 표 판별 — 첫 행이 전부 라벨이고 둘째 행 첫 앵커 셀이 라벨이 아니면
 * 첫 행은 열 헤더(전략 2 대상)다. 둘째 행도 라벨로 시작하면 라벨-값 서식
 * (플레이스홀더 "미기재"류 포함)으로 보고 전략 1이 기존대로 채운다.
 */
function isHeaderDataTable(table: IRTable, covered: Set<string>): boolean {
  if (!isLabelHeadRow(table, covered)) return false
  for (let c = 0; c < table.cols; c++) {
    if (covered.has(`1,${c}`)) continue
    const cell = table.cells[1]?.[c]
    if (!cell) break
    return !isLabelCell(joinedText(cell)) || isDatePlaceholder(joinedText(cell)) // "년 월 - 년 월" 자리표시는 값 칸 (#146)
  }
  return true
}

/** 테이블 셀에서 라벨-값 패턴을 찾아 값 교체 */
function fillTable(
  table: IRTable,
  /** 문서 순서 표 번호 (FormField.target) */
  tableIndex: number,
  values: ValueCursor,
  matchedLabels: Set<string>,
  writeCell: WriteCell,
  fillBlanks: FillBlanks,
  /** 행 r 의 인셀 패턴 */
  fillPatterns: (r: number) => void,
  patternFilledCells?: PatternFilled<IRCell>,
  blockedLabels?: Set<string>,
  /** 처리 절차 그림 행(processChartRows): 이름표로도 값 칸으로도 쓰지 않는다 */
  process: Set<number> = new Set(),
  /** 덮지 않아 넣지 못한 자리 (keepReason) */
  kept: Kept[] = [],
  /** 값을 쓴 칸 */
  written: Map<IRCell, FormField[]> = new Map(),
): void {
  const covered = coveredPositions(table)
  const skipHeaderRow = isHeaderDataTable(table, covered)
  /** 행 r 에서 열 c 오른쪽으로 처음 나오는 칸의 열 */
  const nextCol = (r: number, c: number): number => { while (c < table.cols && covered.has(`${r},${c}`)) c++; return c }
  const blanksAt = (r: number, c: number, head = false): void => {
    const cell = covered.has(`${r},${c}`) ? undefined : table.cells[r]?.[c]
    if (cell) fillBlanks(cell, { table: tableIndex, row: r, col: c }, head, table.cells[r][nextCol(r, c + cell.colSpan)], covered.has(`${r + cell.rowSpan},${c}`) ? undefined : table.cells[r + cell.rowSpan]?.[c])
  }
  if (table.cols < 2) {
    for (let r = 0; r < table.rows; r++) { fillPatterns(r); blanksAt(r, 0, r === 0 && skipHeaderRow) }
    fillSingleColumn(table, tableIndex, values, matchedLabels, writeCell, blockedLabels, process, kept)
    return
  }

  // 전략 1: 인접 라벨-값 셀 패턴 — 값 셀은 라벨 span 뒤 같은 행의 다음 앵커
  // (hwpx 경로의 '다음 tc'와 동일. 병합 플레이스홀더에 쓰면 렌더에서 사라짐)
  // 헤더+데이터 표의 헤더 행(skipHeaderRow)은 제외 — 헤더 이웃 셀("품명"→"규격")을 값으로 덮는 오염 방지
  // 열 머리 행(표 가운데 구역마다 다시 나오는 머리 포함)과 2단 머리의 위 행도 옆 칸 채우기에서 뺀다 — 옆 칸은 다음 머리 (filler-hwpx 와 같은 규칙, #146).
  // 첫 행이 전부 라벨인 표(legacyHead)도 뺀다: 종전엔 둘째 행이 라벨로 시작하면("합계") 머리 행 "종전" 값이 옆 머리 "변경" 칸을 덮었다
  // (filler-hwpx 는 열 머리 행을 늘 뺐다). 칸이 모두 이름표인 행도 옆 칸이 다음 머리다(isAllLabelRow)
  const { heads, tops, names } = columnHeaderMap(table)
  const legacyHead = isLabelHeadRow(table, covered) && !table.cells[0].some(cell => names.has(cell))
  // 이름표·값·이름표·값 꼴 표의 값 열 칸은 이름표가 아니다 (pairValueCells, 인식과 같은 규칙)
  const grid = gridTexts(table, coveredGrid(table)), pairValues = pairValueCells(grid), filledPairs = isFilledPairs(grid, pairValues)
  /** 행 r 에서 열 c 부터 폭 w 안에 시작하는 칸 글. fit: 그 폭 안에서 끝나는 칸만 */
  const startsIn = (r: number, c: number, w: number, fit = false): string[] =>
    Array.from({ length: w }, (_, k) => k).filter(k => !covered.has(`${r},${c + k}`) && table.cells[r]?.[c + k] && !(fit && k + table.cells[r][c + k].colSpan > w)).map(k => joinedText(table.cells[r][c + k]))
  /** 행마다 바로 앞 행에서 끝나는 칸과 그 행에서 시작하는 칸 (isHeadOverSlot). 값을 쓰기 전 글로 본다 */
  const edges = Array.from({ length: table.rows + 1 }, () => ({ over: [] as Placed[], under: [] as Placed[] }))
  for (let y = 0; y < table.rows; y++) for (let x = 0; x < table.cols; x++) {
    const cell = covered.has(`${y},${x}`) ? undefined : table.cells[y]?.[x]
    if (!cell) continue
    const placed = { col: x, colSpan: cell.colSpan, lines: cell.text.split("\n") }
    edges[y].under.push(placed)
    edges[Math.min(y + cell.rowSpan, table.rows)].over.push(placed)
  }
  /** 열 머리 이름마다 처음 나온 머리 행 (headedAbove) */
  const firstHeads = new Map<string, number>()
  for (const [h, cols] of heads) for (const [c, hr] of cols) {
    const key = normalizeLabel(withoutParenBlanks(joinedText(table.cells[hr]?.[c])))
    firstHeads.set(key, Math.min(h, firstHeads.get(key) ?? h))
  }
  /** 위쪽 열 머리 행에 같은 이름이 있으면 그 아래 칸이 값 자리다(전략 2): 표 가운데 이름표 행의 칸 안에 먼저 적지 않는다 (filler-hwpx 와 같다) */
  const headedAbove = (key: string, r: number): boolean => (firstHeads.get(key) ?? r) < r
  const headEnds = rowHeadEnds(table), shapes = rowShapes(table.rows, table.cells.flatMap((row, r) => row.flatMap((cell, c) => cell && !covered.has(`${r},${c}`) ? [{ row: r, col: c, rowSpan: cell.rowSpan }] : [])))
  /** "성 명" 옆 "한글" 칸 → 윗이름의 키 (isHangulSlot) */
  const hangul = new Map<IRCell, string>()
  /** 같은 이름의 대장 줄 아래에 쌓은 이름 칸: 대장 줄을 채운 뒤에 적는다 (filler-hwpx 와 같다) */
  const afterHeads: Array<() => boolean> = []
  for (let r = 0; r < table.rows; r++) {
    fillPatterns(r)
    const blanksOnly = (head: boolean): void => { for (let c = 0; c < table.cols; c++) blanksAt(r, c, head) }
    const headRow = (r === 0 && skipHeaderRow) || heads.has(r) || tops.has(r)
    if (headRow || process.has(r)) { blanksOnly(headRow); continue }
    const anchors = (table.cells[r] ?? []).filter((cell, c) => cell && !covered.has(`${r},${c}`))
    // 칸마다 제 이름표와 쌍점이 있는 줄("성명: | 생년월일:")은 칸 안 쌍점 뒤가 값 자리다. 옆 칸에 쓰지 않는다 (인식과 같은 규칙)
    if (isInCellLabelRow(anchors.map(cell => cell.text))) {
      fillInCellLabels(anchors, r, table, tableIndex, values, matchedLabels, writeCell, blockedLabels, kept)
      blanksOnly(false)
      continue
    }
    // 칸이 모두 이름표인 행: 첫 행이면 열 머리라 아래 전략 2 가 맡고, 표 가운데 행이면 칸 안 이름표 채우기만 한다 (filler-hwpx 와 같다)
    const allLabels = !(filledPairs && r > 0) && isAllLabelRow(anchors.map(joinedText), (anchors[0]?.rowSpan ?? 1) > 1)
    const top = allLabels && r === 0 && legacyHead
    if (top && anchors[0].rowSpan < 2) { blanksOnly(true); continue }
    for (let c = 0; c < table.cols; c++) {
      blanksAt(r, c)
      if (covered.has(`${r},${c}`) || pairValues.has(c)) continue
      const labelCell = table.cells[r]?.[c]
      if (!labelCell) continue

      const vc = nextCol(r, c + labelCell.colSpan), valueCell: IRCell | undefined = table.cells[r][vc], ac = nextCol(r, vc + (valueCell?.colSpan ?? 1))
      // 괄호 빈칸을 뺀 글로 이름표를 본다 (filler-hwpx 와 같다)
      const rawLabel = joinedText(labelCell), labelText = withoutParenBlanks(rawLabel), valueText = joinedText(valueCell), after = table.cells[r][ac] && joinedText(table.cells[r][ac])
      // 단위 괄호 이름표("면적(㎡)")는 옆 칸이 값 꼴일 때만 이름표다 (isUnitLabelBeside)
      if (!hangul.has(labelCell) && !names.has(labelCell) && !isLabelCell(labelText) && !(valueCell && isUnitLabelBeside(labelText, valueText, after)) && !isGivenName(rawLabel, values, valueCell?.text.split("\n"))) continue

      if (ANNOTATION_ONLY_RE.test(labelText.trim())) continue // "(생년월일: )" 칸은 이름표가 아니라 값 자리다
      const normalizedCellLabel = normalizeLabel(labelText)
      if (!normalizedCellLabel) continue
      if (blockedLabels?.has(normalizedCellLabel)) continue

      const upper = hangul.get(labelCell), matchKey = upper ?? findMatchingKey(normalizedCellLabel, values, rawLabel)
      if (matchKey === undefined || patternFilledCells?.get(labelCell)?.has(matchKey)) continue
      if (valueCell && isHangulSlot(labelCell, valueCell, valueCell.text.split("\n"), after) && labelNames(rawLabel).includes(matchKey) && !values.has(normalizeLabel(valueText))) { hangul.set(valueCell, matchKey); continue }

      // 이름표 칸 안에 적는 자리 둘: 「증 제   호」 의 번호 자리와, 옆 칸이 다른 이름표인 칸("성명 | 주민등록번호")의 이름 뒤. 종전엔 이 경로만
      // 몰라 HWP 신청서의 이름·주소 칸이 비고, 「제  호」 값은 옆 칸에 들어갔다
      const inLabel = (slotOf: (line: string) => ValueSlot | null, bare = (v: string): string => v): boolean => {
        if ((!values.isArray(matchKey) && matchedLabels.has(matchKey)) || written.has(labelCell) || patternFilledCells?.has(labelCell)) return false
        const taken = values.consume(matchKey)
        if (taken === undefined) return false
        const value = bare(taken)
        values.markFirst(matchKey, labelText)
        matchedLabels.add(matchKey)
        writeCell(labelCell, value, { label: labelText.trim().replace(/[:：]\s*$/, ""), value, row: r, col: c, key: matchKey, target: { table: tableIndex, row: r, col: c } }, false, slotOf)
        return true
      }
      /** 대장·명단의 열 머리 아래 빈 칸에 쓴다 (isHeadOverSlot, filler-hwpx fillUnderHead 와 같다). tall: 옆 칸보다 높은 이름표. 쓴 자리가 있으면 true */
      const underHead = (tall = false): boolean => {
        let rr = Math.min(r + labelCell.rowSpan, table.rows), wrote = false
        const { over, under } = edges[rr]
        if ((!values.isArray(matchKey) && matchedLabels.has(matchKey)) || !isHeadOverSlot(c, over, under) || (tall && (top || !isTallHead(over)))) return false
        for (let cell = table.cells[rr]?.[c]; cell && !covered.has(`${rr},${c}`) && cell.colSpan === labelCell.colSpan && !cell.blocks?.some(b => b.type === "table") && isBlankBelow(cell.text.split("\n")) && values.available(matchKey); cell = table.cells[rr]?.[c]) {
          const value = values.consume(matchKey)!
          values.markFirst(matchKey, "")
          matchedLabels.add(matchKey)
          writeCell(cell, value, { label: labelText.trim().replace(/[:：]\s*$/, ""), value, row: rr, col: c, key: matchKey, target: { table: tableIndex, row: rr, col: c } }, false)
          wrote = true
          if (!values.isArray(matchKey)) break
          rr += cell.rowSpan
        }
        return wrote
      }
      const live = labelCell.blocks?.some(b => b.type === "table") ? [] : labelCell.text.split("\n").filter(l => l.trim() && !isBlankOnly(l))
      if (live.length === 1 && matchKey === normalizedCellLabel && numberSlot(live[0])) { inLabel(numberSlot, bareNumber); continue }
      if (valueCell && !names.has(labelCell) && upper === undefined && isSubLabelBeside(labelCell.rowSpan, valueText, after)) { // 하위 라벨 칸 "성 명" (#145)
        if (underHead(true)) continue
        if (labelCell.rowSpan > valueCell.rowSpan && matchKey === normalizedCellLabel) values.groupNames.add(matchKey)
        continue
      }
      const named = upper !== undefined || labelNames(rawLabel).includes(matchKey), explained = named && (isExplainedLabel(valueText, values) || isOthersSign(labelText, valueText) || isPrintedName(labelText, valueText))
      const groupName = named && !!valueCell && isGroupName(labelCell, c === 0, valueCell) && (allLabels || explained || isForeignLabel(valueText, values))
      if (explained || groupName) kept.push({ key: matchKey, label: labelCell.text, text: valueCell.text, reason: "head", where: "옆", target: { table: tableIndex, row: r, col: vc } })
      if (groupName) { if (!underHead(true)) values.groupNames.add(matchKey); continue }
      const roomy = named && !!valueCell && isBlankOnly(valueText) && labelCell.colSpan >= valueCell.colSpan + 2 // 이름표 칸이 옆 "(전화번호: )" 칸보다 훨씬 넓다
      const stacked = names.has(labelCell)
      // 남의 라벨 칸 — filler-hwpx 와 같은 규칙. "한글" 칸은 옆이 제 값 칸이 아닐 때만
      if (!valueCell || (upper !== undefined ? !isHangulValue(valueCell.text.split("\n")) : stacked || allLabels || isForeignLabel(valueText, values) || explained || roomy || isDivider(valueText, after))) {
        const under = top && !covered.has(`${anchors[0].rowSpan},${c}`) ? table.cells[anchors[0].rowSpan]?.[c] : undefined, next = under && { colSpan: under.colSpan, text: joinedText(under) }
        /** 쌓은 이름 칸이거나, 넓은 칸이거나, 행 머리 옆 오른쪽 끝 칸만 */
        const roomInside = stacked || labelCell.colSpan > 1 || upper !== undefined || (c === table.cols - 1 && headEnds[r] >= r + labelCell.rowSpan)
        const inside = (): boolean => inLabel(line => {
          const gap = beforeBlank(line) // "주소 (전화번호 )": 이름과 괄호 사이
          return { start: gap?.start ?? line.trimEnd().length, end: gap?.end ?? line.length, fill: v => " " + v + (gap?.beside ? " " : "") }
        })
        if (stacked && headedAbove(matchKey, r)) { if (named && nameLine(live) !== undefined) afterHeads.push(inside); continue }
        if (named && !stacked && !top && upper === undefined && !headedAbove(matchKey, r) && underHead()) continue
        if (named && nameLine(live) !== undefined && roomInside
          && (stacked || (canFillInLabel(labelCell, startsIn(r + labelCell.rowSpan, c, labelCell.colSpan, true), r > 0 && (covered.has(`${r},0`) || anchors[0].rowSpan > 1 || rawLabel !== labelText), top, next, anchors) && !headedAbove(matchKey, r)))
          && inside()) continue
        if (!roomy) continue
      }
      if (isNameSubLabel(labelCell.rowSpan, valueText)) continue
      if (!values.laterOk(matchKey, valueCell.text) || (values.groupNames.has(matchKey) && !isBlankSlot(valueCell.text.split("\n")))) continue // 스칼라 두 번째 등장은 빈 칸·같은 견본 글만 (서명란·수신자 명단 보호)
      // 덮지 않을 자리: 이름이 앞부분만 같은 칸의 글, 아래가 값 자리인 이름표 옆 머리, 묶음 머리 (52차, filler-hwpx 와 같다)
      const below = covered.has(`${r + labelCell.rowSpan},${c}`) ? undefined : table.cells[r + labelCell.rowSpan]?.[c]
      const subTexts = valueCell.rowSpan < labelCell.rowSpan ? startsIn(r + valueCell.rowSpan, vc, valueCell.colSpan) : []
      const pairs: Array<[string, string | undefined]> = [[valueText, after]]
      for (let rr = r + valueCell.rowSpan; rr < Math.min(r + labelCell.rowSpan, table.rows); rr++) {
        if (covered.has(`${rr},${vc}`)) continue
        const next = startsIn(rr, vc + (table.cells[rr]?.[vc]?.colSpan ?? 1), 1)[0]
        pairs.push([joinedText(table.cells[rr]?.[vc]), next])
      }
      const reason = keepReason(valueCell.text.split("\n"), !named, !!below && below.colSpan === labelCell.colSpan && (IMAGE_ONLY_RE.test(below.text.trim()) || isBlankBelow(below.text.split("\n"))), isGroupHeadBelow(subTexts) || isHeadPair(labelText, valueText) || (!values.isArray(matchKey) && isStackedHead(pairs)))
      if (reason) {
        if (!named || !underHead()) kept.push({ key: matchKey, label: labelCell.text, text: valueCell.text, reason, where: "옆", target: { table: tableIndex, row: r, col: vc } })
        continue
      }

      const newValue = values.consume(matchKey)
      if (newValue === undefined) continue // 배열 값 소진 — 이후 등장은 채우지 않음
      values.markFirst(matchKey, valueCell.text)
      matchedLabels.add(matchKey)
      // 이미 인셀 패턴이 처리된 셀이면 앞에 삽입 (어노테이션 보존)
      writeCell(valueCell, newValue, {
        label: labelText.trim().replace(/[:：]\s*$/, ""),
        value: newValue,
        row: r,
        col: c,
        key: matchKey,
        target: { table: tableIndex, row: r, col: vc },
      }, patternFilledCells?.has(valueCell) ?? false)
      // 여러 행에 걸친 이름표(「유효기간」 옆 「년 월 일부터」/「년 월 일까지」): 배열의 남은 값은 걸친 다음 행의 같은 열 빈 값 칸에 차례로 (filler-hwpx 와 같다)
      for (let rr = r + valueCell.rowSpan; values.isArray(matchKey) && rr < Math.min(r + labelCell.rowSpan, table.rows) && values.available(matchKey); rr++) {
        const next = covered.has(`${rr},${vc}`) ? undefined : table.cells[rr]?.[vc]
        if (!next || !isBlankSlot(next.text.split("\n"))) break
        const v = values.consume(matchKey)!
        writeCell(next, v, { label: labelText.trim().replace(/[:：]\s*$/, ""), value: v, row: rr, col: c, key: matchKey, target: { table: tableIndex, row: rr, col: vc } }, false)
      }
    }
  }

  /** 같은 행에서 바로 왼쪽에 놓인 칸의 글 */
  const leftOf = (r: number, c: number): string => {
    let k = c - 1
    while (k > 0 && covered.has(`${r},${k}`)) k--
    const left = table.cells[r][k]
    return left && k + left.colSpan === c ? joinedText(left) : ""
  }
  /** 머리 행 h 의 첫 자료 줄에서 빈 칸인 열 (bodyEnd) */
  const opensBlank = (h: number): Set<number> => new Set(edges[h + 1].under.filter(p => isBlankSlot(p.lines)).map(p => p.col))
  // 전략 2: 헤더+데이터 행 패턴 (첫 행이 전부 라벨이면)
  // 전략 1에서 이미 채운 필드는 스킵 (matchedLabels 검사)
  if (table.cols >= 2 && legacyHead) {
    const headerRow = table.cells[0]
    /** 스칼라가 이미 첫 데이터 칸을 본 열: 못 썼어도 아래 행으로 내려가지 않는다 (filler-hwpx 와 같다) */
    const scalarSeen = new Set<number>()
    const exactHeads = new Set(headerRow.map(cell => normalizeLabel(withoutParenBlanks(joinedText(cell)))))

    const end = bodyEnd(shapes, 0, y => heads.has(y)), opens = opensBlank(0)
    for (let r = 1; r < table.rows && !heads.has(r); r++) {
      if (process.has(0) || process.has(r)) continue
      for (let c = 0; c < table.cols; c++) {
        // 병합 플레이스홀더에 쓰면 사라지고 값만 소진됨 — 앵커만 채움
        if (covered.has(`${r},${c}`) || (r >= end && opens.has(c))) continue
        const headerCell = headerRow[c]
        const valueCell = table.cells[r]?.[c]
        if (!headerCell || !valueCell || names.has(valueCell) || isBesideName(headerCell.colSpan, valueCell.colSpan, () => leftOf(r, c))) continue
        const rawHead = joinedText(headerCell), headerLabel = normalizeLabel(withoutParenBlanks(rawHead))
        if (!headerLabel || blockedLabels?.has(headerLabel)) continue
        const matchKey = findMatchingKey(headerLabel, values, rawHead)
        if (matchKey === undefined || (matchKey !== headerLabel && exactHeads.has(matchKey))) continue
        // 스칼라: 첫 데이터 행만(기존 동작). 배열: 행마다 다음 값 소진(명부형 표)
        if (!values.isArray(matchKey) && (matchedLabels.has(matchKey) || scalarSeen.has(c))) continue
        if (!values.isArray(matchKey)) scalarSeen.add(c)
        if (isForeignLabel(joinedText(valueCell), values)) continue
        const why = notUnderHead(headerCell.colSpan, valueCell.colSpan, valueCell.text.split("\n"))
          ?? keepReason(valueCell.text.split("\n"), !labelNames(rawHead).includes(matchKey))
        if (why) { kept.push({ key: matchKey, label: headerCell.text, text: valueCell.text, reason: why, where: "아래", target: { table: tableIndex, row: r, col: c } }); continue }

        const newValue = values.consume(matchKey)
        if (newValue === undefined) continue // 배열 값 소진
        values.markFirst(matchKey, valueCell.text)
        matchedLabels.add(matchKey)
        // 전략 0(인셀 패턴)이 편집한 셀은 폐기하지 않고 앞에 삽입 (전략 1과 동일 계약)
        writeCell(valueCell, newValue, {
          label: withoutParenBlanks(headerCell.text).trim(),
          value: newValue,
          row: r,
          col: c,
          key: matchKey,
          target: { table: tableIndex, row: r, col: c },
        }, patternFilledCells?.has(valueCell) ?? false)
      }
    }
  }

  // 전략 2b: 열 머리 지도(표 가운데 머리 행·2단 머리) — 머리 아래 데이터 칸을 열로 맞춘다. 배열은 다음 머리 행 전까지 행마다, 스칼라는
  // 첫 데이터 행만 (filler-hwpx 전략 2 와 같은 규칙). 첫 행이 전부 라벨인 표의 첫 행은 위의 전략 2 가 맡는다.
  // 전략 2 뒤에 둬야 같은 머리가 아래에 또 나오는 표에서 배열이 문서 차례로 들어간다: 종전엔 둘째 구역부터 채웠다
  for (const [h, cols] of heads) {
    if (legacyHead && h === 0) continue
    const scalarSeen = new Set<number>()
    /** 값 이름과 꼭 맞는 머리가 있으면 앞부분만 같은 머리("위원" 값의 "위원장")에는 쓰지 않는다 (filler-hwpx 와 같다) */
    const exactHeads = new Set([...cols].map(([c, hr]) => normalizeLabel(withoutParenBlanks(joinedText(table.cells[hr]?.[c])))))
    const end = bodyEnd(shapes, h, y => heads.has(y)), opens = opensBlank(h)
    for (let r = h + 1; r < table.rows && !heads.has(r); r++) {
      if (process.has(h) || process.has(r)) continue
      for (const [c, hr] of cols) {
        if (covered.has(`${r},${c}`) || (r >= end && opens.has(c))) continue
        const valueCell = table.cells[r]?.[c]
        const headerCell = table.cells[hr]?.[c]
        if (!valueCell || !headerCell || names.has(valueCell) || isBesideName(headerCell.colSpan, valueCell.colSpan, () => leftOf(r, c))) continue
        const rawHead = joinedText(headerCell), headerLabel = normalizeLabel(withoutParenBlanks(rawHead))
        if (!headerLabel || blockedLabels?.has(headerLabel)) continue
        const matchKey = findMatchingKey(headerLabel, values, rawHead)
        if (matchKey === undefined || (matchKey !== headerLabel && exactHeads.has(matchKey))) continue
        if (!values.isArray(matchKey) && (matchedLabels.has(matchKey) || scalarSeen.has(c))) continue
        if (!values.isArray(matchKey)) scalarSeen.add(c)
        if (isForeignLabel(joinedText(valueCell), values)) continue
        const why = notUnderHead(headerCell.colSpan, valueCell.colSpan, valueCell.text.split("\n"))
          ?? keepReason(valueCell.text.split("\n"), !labelNames(rawHead).includes(matchKey))
        if (why) { kept.push({ key: matchKey, label: headerCell.text, text: valueCell.text, reason: why, where: "아래", target: { table: tableIndex, row: r, col: c } }); continue }
        const newValue = values.consume(matchKey)
        if (newValue === undefined) continue // 배열 값 소진
        values.markFirst(matchKey, valueCell.text)
        matchedLabels.add(matchKey)
        writeCell(valueCell, newValue, { label: withoutParenBlanks(headerCell.text).trim(), value: newValue, row: r, col: c, key: matchKey, target: { table: tableIndex, row: r, col: c } },
          patternFilledCells?.has(valueCell) ?? false)
      }
    }
  }
  for (const write of afterHeads) write()
}

/** 행마다 오른쪽 끝 칸 바로 왼쪽을 덮은 행 머리나 빗금 칸(isEndLead)이 끝나는 행 (filler-hwpx hasRowHead 와 같은 규칙, 「인적사항」 · 「설치자」).
 *  종전엔 행마다 위로 거슬러 찾아 32,000행에 걸친 행 머리 옆을 채우는 데 8초가 걸렸다 */
function rowHeadEnds(table: IRTable): number[] {
  const ends = new Array<number>(table.rows).fill(0)
  for (const [r, row] of table.cells.entries()) for (const [c, cell] of row.entries()) {
    // 덮인 자리의 빈 칸은 병합 너비가 1이라 들지 않는다
    if (cell && c + cell.colSpan === table.cols - 1 && isEndLead(cell, joinedText(cell))) ends.fill(isChoiceText(cell.text) ? table.rows : r + cell.rowSpan, r, r + cell.rowSpan)
  }
  return ends
}

/** 1열 표: 이름표 아래 빈 행에 값을 쓴다 (singleColumnHeads, 인식·filler-hwpx 와 같은 규칙). 배열은 다음 이름표 행 전까지 빈 행마다 */
function fillSingleColumn(
  table: IRTable, tableIndex: number, values: ValueCursor, matchedLabels: Set<string>, writeCell: WriteCell,
  blockedLabels: Set<string> | undefined, process: Set<number>, kept: Kept[],
): void {
  if (table.cols !== 1) return
  const texts = Array.from({ length: table.rows }, (_, r) => table.cells[r]?.[0]?.text ?? "")
  const heads = new Set(singleColumnHeads(texts))
  for (const h of heads) {
    const headCell = table.cells[h]?.[0]
    if (!headCell || process.has(h)) continue
    const headText = withoutParenBlanks(headCell.text), label = normalizeLabel(headText)
    if (!label || blockedLabels?.has(label)) continue
    const matchKey = findMatchingKey(label, values, headCell.text)
    if (matchKey === undefined) continue
    for (let r = h + 1; r < table.rows && !heads.has(r) && !process.has(r); r++) {
      const cell = table.cells[r]?.[0]
      if (!cell || (!values.isArray(matchKey) && matchedLabels.has(matchKey))) break
      const why = keepReason(cell.text.split("\n"), !labelNames(headCell.text).includes(matchKey))
      if (why) { kept.push({ key: matchKey, label: headCell.text, text: cell.text, reason: why, where: "아래", target: { table: tableIndex, row: r, col: 0 } }); break }
      if (!isBlankSlot(cell.text.split("\n"))) break
      const v = values.consume(matchKey)
      if (v === undefined) break
      values.markFirst(matchKey, cell.text)
      matchedLabels.add(matchKey)
      writeCell(cell, v, { label: headText.trim().replace(/[:：]\s*$/, ""), value: v, row: r, col: 0, key: matchKey, target: { table: tableIndex, row: r, col: 0 } }, false)
    }
  }
}

/** 칸 안 이름표 줄("성명: | 생년월일:"): 이름이 키와 꼭 같은 칸의 쌍점 뒤에 값을 쓴다(이미 든 값은 바꾼다). 스칼라는 첫 등장만 (filler-hwpx
 *  fillInCellColon 과 같은 규칙) */
function fillInCellLabels(
  cells: IRCell[], row: number, table: IRTable, tableIndex: number, values: ValueCursor, matchedLabels: Set<string>, writeCell: WriteCell,
  blockedLabels: Set<string> | undefined, kept: Kept[],
): void {
  for (const cell of cells) {
    const name = inCellLabel(cell.text)
    const key = name === undefined ? "" : normalizeLabel(name)
    if (!key || blockedLabels?.has(key) || !values.has(key) || (!values.isArray(key) && matchedLabels.has(key))) continue
    const col = table.cells[row].indexOf(cell), target = { table: tableIndex, row, col }
    const { start, end } = inCellSlot(cell.text), current = cell.text.slice(start, end), why = keepReason([current], false)
    if (why) { kept.push({ key, label: name!, text: current, reason: why, where: "뒤", target }); continue } // 고르기 칸("성별: □ 남 □ 여")
    const v = values.consume(key)
    if (v === undefined) continue
    values.markFirst(key, current)
    matchedLabels.add(key)
    writeCell(cell, v, { label: name!, value: v, row, col, key, target }, false, inCellSlot)
  }
}

/** 인라인 "라벨: 값" 패턴 교체 — 한 줄 다중 라벨은 세그먼트 단위로 처리 */
function fillInlineFields(
  text: string,
  values: ValueCursor,
  filled: FormField[],
  matchedLabels: Set<string>,
  kept: Kept[],
  blockedLabels?: Set<string>,
  /** 상자 칸 줄이면 그 칸 (FormField.target) */
  target?: FormField["target"],
  /** 이름이 키와 꼭 같고 아직 안 쓴 스칼라만 */
  once = false,
): string {
  const segments = scanInlineSegments(text)
  if (segments.length === 0) return fillSignLine(text, values, filled, matchedLabels, blockedLabels, target) ?? text

  // 확장 라벨("신청인 성명") 정확 매칭 우선 — "성명" 붕괴 방지 (blockedLabels 포함 판정).
  // 매칭을 선계산해 다음 세그먼트가 확장 매칭이면 이전 값 끝을 그 어절 앞으로 당긴다.
  const matches = segments.map(seg => matchInlineSegment(seg, values, blockedLabels))
  const inBlank = target ? insideBlank(text) : () => false // 표 안 괄호 빈칸은 fillBlanks 가 맡는다

  let out = ""
  let pos = 0
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    const matched = matches[i]
    if (matched === undefined || inBlank(seg.labelStart)) continue
    const matchKey = matched.key
    if (once && ((!matched.viaExt && matchKey !== normalizeLabel(seg.label)) || (!values.isArray(matchKey) && matchedLabels.has(matchKey)))) continue
    const ve = clampSegmentEnd(text, seg, segments[i + 1], matches[i + 1]?.viaExt ?? false)
    if (!values.laterOk(matchKey, text.slice(seg.valueStart, ve))) continue // filler-hwpx 와 같은 규칙
    const why = keepReason([text.slice(seg.valueStart, ve)], !matched.viaExt && matchKey !== normalizeLabel(seg.label))
    if (why) { kept.push({ key: matchKey, label: matched.label, text: text.slice(seg.valueStart, ve), reason: why, where: "뒤", ...(target ? { target } : {}) }); continue }

    const newValue = values.consume(matchKey)
    if (newValue === undefined) continue // 배열 값 소진
    values.markFirst(matchKey, text.slice(seg.valueStart, ve))
    matchedLabels.add(matchKey)
    filled.push(noteReplaced({ label: matched.label.trim(), value: newValue, row: -1, col: -1, key: matchKey, ...(target ? { target } : {}) }, [plainText(text.slice(seg.valueStart, ve))]))
    out += text.slice(pos, seg.valueStart)
    // 빈 자리 삽입은 콜론·다음 라벨과 붙지 않게 공백 부착
    const printed = printedUnit(text.slice(seg.valueStart, ve), newValue)
    out += seg.valueStart === ve
      ? padInsertion(text, seg.valueStart, irText(newValue))
      : printed ? irText(printed.bare) + printed.unit : irText(newValue)
    pos = ve
  }
  out += text.slice(pos)
  return out
}
