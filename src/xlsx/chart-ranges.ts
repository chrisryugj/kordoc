/**
 * 값이 저장되지 않은 차트가 가리키는 시트 칸 읽기. 엑셀은 확장 차트(폭포·히스토그램·상자 수염 등)의 값을 XLSX 에 저장하지 않고 숨긴 이름
 * (_xlchart.v1.N)으로 시트 범위만 적는다. 프로그램이 만든 통합 문서에는 막대·꺾은선 차트도 수식(c:f)만 적은 것이 있다
 */
import { MAX_CHART_POINTS, type ChartCells } from "../shared/chart-render-xml.js"
import { MAX_SHEET_TEXT, type SheetTextBudget } from "./sheet-blocks.js"

/** 시트(소문자 이름)의 칸 글: 행 번호 → 열별 글. last 행 뒤는 읽지 않아도 된다. 그런 시트가 없으면 undefined */
export type ReadSheet = (sheet: string, last: number) => Promise<Map<number, string[]> | undefined>

/** 시트 범위(0부터, 끝 행·열은 빼고). sheet 는 소문자 이름: 엑셀은 시트 이름의 대소문자를 가리지 않는다 */
interface Area { sheet: string; r1: number; c1: number; r2: number; c2: number }

/** 항목의 단 수(범위의 짧은 쪽), 수식 하나의 영역 수, 이름이 이름을 가리키는 겹 수, 수식 글자 수(엑셀과 같다)의 상한 */
const MAX_LEVELS = 16
const MAX_AREAS = 256
const MAX_NAME_DEPTH = 5
const MAX_FORMULA = 8_192

const CORNER = /^(?:\$?([A-Z]{1,3}))?(?:\$?(\d{1,7}))?$/i
const AREA = /^(?:'((?:[^']|'')+)'|([^'!,()[\]]+))!([$A-Z\d]+)(?::([$A-Z\d]+))?$/i
/** 쉼표로 이은 영역들. 따옴표 친 시트 이름 안의 쉼표에서는 나누지 않는다 */
const PARTS = /(?:'(?:[^']|'')*'|[^',])+/g

const colIndex = (letters: string): number => [...letters.toUpperCase()].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1

/** "'시트 이름'!$A$2:$A$9" → 범위. 열 전체(A:A)·행 전체(2:2)도 받는다. 다른 통합 문서([1]…)·#REF!·함수는 못 푼다 */
function areaOf(text: string): Area | undefined {
  const [, quoted, bare, from, to = from] = AREA.exec(text) ?? []
  const a = from && CORNER.exec(from), b = to && CORNER.exec(to)
  if (!a || !b || quoted?.includes("[")) return undefined
  const [, ca, ra] = a, [, cb, rb] = b
  if (!ca !== !cb || !ra !== !rb) return undefined
  const rows = ra ? [Number(ra), Number(rb)] : [1, Infinity], cols = ca ? [colIndex(ca), colIndex(cb)] : [0, Infinity]
  const r1 = Math.min(...rows) - 1, c1 = Math.min(...cols), height = Math.max(...rows) - r1, width = Math.max(...cols) + 1 - c1
  // 상한보다 하나 더 읽어 점이 더 있는지 안다
  const tall = height >= width
  return {
    sheet: (quoted?.replace(/''/g, "'") ?? bare).toLowerCase(), r1: Math.max(0, r1), c1,
    r2: r1 + Math.min(height, tall ? MAX_CHART_POINTS + 1 : MAX_LEVELS),
    c2: c1 + Math.min(width, tall ? MAX_LEVELS : MAX_CHART_POINTS + 1),
  }
}

/** 칸 글(IR 표기)을 원문 글로: 첨자 태그를 걷고 \$·\<sub> 의 역슬래시를 푼다. 차트 글은 표로 낼 때 한꺼번에 이스케이프한다 */
const plain = (text: string): string =>
  (/[\\<]/.test(text) ? text.replace(/(?<!\\)<\/?su[bp]>/g, "").replace(/\\(?=\$|<\/?(?:u|sup|sub)>)/g, "") : text).replace(/\s+/g, " ").trim()

export class ChartRanges {
  private readonly names = new Map<string, string>()
  private readonly parsed = new Map<string, Area[] | undefined>()
  private readonly sheets = new Map<string, { rows?: Map<number, string[]>; last: number; height: number; width: number }>()

  /** names: 통합 문서에 정의된 이름과 수식. 한 시트에서만 쓰는 이름은 "시트 이름!이름" 으로 준다 */
  constructor(names: Iterable<[string, string]>, private readonly read: ReadSheet, private readonly budget: SheetTextBudget) {
    for (const [name, formula] of names) this.names.set(name.toLowerCase(), formula)
  }

  /** 차트 하나가 물은 수식들의 시트를 읽어 두고, 그 칸의 글을 답하는 함수를 준다 */
  async cells(formulas: Iterable<string>): Promise<ChartCells> {
    const last = new Map<string, number>()
    for (const f of formulas) for (const { sheet, r2 } of this.areas(f) ?? []) last.set(sheet, Math.max(last.get(sheet) ?? 0, r2 - 1))
    for (const [sheet, row] of last) await this.load(sheet, row)
    // 항목은 계열마다 묻지만 표에는 한 번 나오므로 글자 예산에도 한 번만 센다
    const categories = new Map<string, string[][] | undefined>()
    return (formula, along) => {
      if (along === undefined) return this.take(formula)
      if (!categories.has(formula)) categories.set(formula, this.take(formula, along))
      return categories.get(formula)
    }
  }

  /** 수식 → 영역들. 이름은 그 이름의 수식으로 푼다. 하나라도 못 풀면 undefined */
  private areas(formula: string, depth = 0): Area[] | undefined {
    if (formula.length > MAX_FORMULA || depth > MAX_NAME_DEPTH) return undefined
    if (this.parsed.has(formula)) return this.parsed.get(formula)
    // [0] 은 이 통합 문서, [1] 부터는 다른 통합 문서다
    const text = formula.trim().replace(/^=/, "").replace(/^\(([\s\S]*)\)$/, "$1").trim().replace(/^\[0\]!/, "")
    const key = text.toLowerCase().replace(/^'((?:[^']|'')*)'!/, (_, sheet: string) => `${sheet.replace(/''/g, "'")}!`)
    const named = this.names.get(key) ?? (key.includes("[") ? undefined : this.names.get(key.slice(key.lastIndexOf("!") + 1)))
    let out: Area[] | undefined
    if (named !== undefined) out = this.areas(named, depth + 1)
    else {
      const parts = (text.match(PARTS) ?? []).map(part => areaOf(part.trim()))
      if (parts.length && parts.length <= MAX_AREAS && parts.every(a => a !== undefined)) out = parts as Area[]
    }
    this.parsed.set(formula, out)
    return out
  }

  /** 처음에는 필요한 행까지만 읽고, 더 아래를 가리키는 차트가 또 나오면 끝까지 읽는다(차트마다 처음부터 다시 읽지 않게) */
  private async load(sheet: string, last: number): Promise<void> {
    const known = this.sheets.get(sheet)
    if (known && known.last >= last) return
    const upTo = known ? Infinity : last
    const rows = await this.read(sheet, upTo).catch(() => undefined) // 못 읽는 시트는 시트 표 쪽에서 알린다
    let height = 0, width = 0
    for (const [r, row] of rows ?? []) { height = Math.max(height, r + 1); width = Math.max(width, row.length) }
    this.sheets.set(sheet, { rows, last: rows ? upTo : Infinity, height, width })
  }

  /** 수식이 가리키는 칸 글을 단마다 점 글로. 칸 수와 글자 수를 예산에서 뺀다: 긴 공유 문자열 하나를 계열마다 다시 가리키면 입력은 작아도
   *  글이 계열 수만큼 는다 */
  private take(formula: string, along?: string): string[][] | undefined {
    const areas = this.areas(formula)
    if (!areas) return undefined
    const budget = this.budget, lines: string[][] = []
    budget.chartLeft ??= MAX_SHEET_TEXT
    for (const { sheet, r1, c1, r2, c2 } of areas) {
      const known = this.sheets.get(sheet)
      if (!known?.rows) return undefined
      const height = Math.max(0, Math.min(r2, known.height) - r1), width = Math.max(0, Math.min(c2, known.width) - c1)
      for (let r = 0; r < height; r++) {
        const row = known.rows.get(r1 + r), line: string[] = []
        for (let c = 0; c < width; c++) {
          const text = row?.[c1 + c] ?? ""
          if ((budget.chartLeft -= text.length + 1) < 0) return undefined
          line.push(plain(text))
        }
        lines.push(line)
      }
    }
    // 값과 이름은 한 단이고, 떨어진 영역 여럿은 차례대로 이은 점들이다
    if (along === undefined || areas.length > 1) return trimmed([lines.flat().slice(0, MAX_CHART_POINTS + 1)])
    // 항목의 점은 값의 점 수와 맞는 쪽으로 늘어서고 다른 쪽이 단이다. 두 쪽이 다 맞으면 값과 같은 방향, 다 안 맞으면 긴 쪽
    const [{ r1, c1, r2, c2 }] = areas, value = this.areas(along)?.[0]
    const rows = r2 - r1, cols = c2 - c1, points = value ? Math.max(value.r2 - value.r1, value.c2 - value.c1) : 0
    const down = rows === points && cols <= MAX_LEVELS, side = cols === points && rows <= MAX_LEVELS
    const across = down !== side ? side : down ? value!.r2 - value!.r1 === 1 : cols > rows
    if (across) return trimmed(lines.reverse())
    const width = lines[0]?.length ?? 0
    return trimmed(Array.from({ length: width }, (_, i) => lines.map(line => line[width - 1 - i])))
  }
}

/** 어느 단에도 글이 없는 끝의 점들을 뺀다: 열 전체나 넉넉히 잡은 범위의 빈칸이 표 칸 예산을 쓰지 않게 */
function trimmed(levels: string[][]): string[][] {
  let n = levels[0]?.length ?? 0
  while (n && !levels.some(level => level[n - 1])) n--
  return levels.map(level => level.slice(0, n))
}
