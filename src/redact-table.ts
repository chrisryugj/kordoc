/**
 * 가리기의 표 문맥: 칸마다 "그 열 위쪽의 머리 글"을 정한다. redact.ts(마크다운 탐지)·redact-doc.ts(칸에 나눠 적은 번호)와
 * 파일 수술(redact-hwpx.ts·redact-hwp5.ts)이 같은 기준을 쓴다.
 *
 * 종전엔 표 첫 행만 머리로 보고 세로 병합을 세지 않았다. 부서 칸을 세로로 병합한 명단은 묶음의 첫 사람만, 맨 위에 제목 행이 있거나
 * 머리가 두 줄이거나 칸 안 표인 명단은 열 머리로만 걸리는 값(붙여 쓴 주민등록번호·계좌·여권·이름)이 하나도 가려지지 않았다
 * (코퍼스에서 이름·번호 열 머리가 있는 병합 표 541개 중 462개가 이 꼴).
 */
import { NAME_HEADER_RE, SIGN_TITLE, SIGNER_HEAD_RE, SIGNER_TITLE_RE, SIGNOFF_HEADER, SIGNOFF_LINE, SIGNOFF_NEAR } from "./redact-name-address.js"
import { labelsIn } from "./redact-rules.js"

/** 격자 위의 칸 하나 (down: 세로로 덮는 행 수) */
export interface GridCell { col: number; span: number; down?: number; text: string }

/** 번호 종류 이름으로 끝나는 짧은 글: 어느 행에 있든 그 열의 머리로 본다 ("주민등록번호(앞)", "환급계좌", "은행·계좌번호") */
const ID_NOUN_RE = /(?:주민(?:등록)?(?:번호)?|외국인(?:등록)?번호|거소신고번호|계좌(?:번호)?|여권(?:번호)?|면허(?:번호)?|카드(?:번호)?|전화(?:번호)?|연락처|휴대(?:전화|폰)(?:번호)?|핸드폰(?:번호)?|팩스(?:번호)?|사업자(?:등록)?번호|고유번호|법인(?:등록)?번호|fax|tel|phone|mobile|h\.?p|passport(?:no)?)\.?$/i
/** 번호가 아닌 열 머리에 흔한 꼬리. 이런 칸이 반을 넘는 행은 새 열 머리 행이다 */
const HEAD_NOUN_RE = /(?:번호|코드|금액|액|수량|개수|건수|일자|일시|날짜|기간|시간|부서|소속|기관|직위|직급|직책|[성명]명|이름|성함|주소|소재지|비고|구분|분류|내용|항목|단위|합계|소계|계|연번|순번|순위|no\.?|여부|사유|목적|제목|은행|예금주|담당자|서명|나이|연령|성별|금리|비율|율|과목|전자우편|이메일|e-?mail)$/i
const HEAD_MAX = 30

/** 글자(한글·영문)가 없는 칸은 머리가 아니다: 숫자뿐인 통계표에서 칸마다 아래 정규식을 돌리지 않는다 */
const LETTER_RE = /[A-Za-z가-힣]/

/** 칸 글이 값(다섯 자리 넘는 숫자 묶음·전자우편)을 담고 있나: 머리 칸이 아니다 */
const VALUE_RE = /\d[\d\-.\s]{3,}\d|@/

/** 괄호·가름표로 나눈 머리 글 마디 ("주민등록번호(앞)" → 주민등록번호, 앞) */
const headParts = (text: string): string[] => text.replace(/\s+/g, "").split(/[()（）[\]/·,ㆍ]+/).filter(Boolean)

/** 번호 종류를 이름으로 가리키는 머리 칸인가 */
export function isIdHead(text: string): boolean {
  return text.length <= HEAD_MAX && LETTER_RE.test(text) && !VALUE_RE.test(text) && headParts(text).some((p) => ID_NOUN_RE.test(p))
}
const isPlainHead = (text: string): boolean =>
  text.length <= HEAD_MAX && LETTER_RE.test(text) && !VALUE_RE.test(text) && (NAME_HEADER_RE.test(text) || headParts(text).some((p) => HEAD_NOUN_RE.test(p)))

/**
 * 표를 위에서부터 한 행씩 넣으면 칸마다 머리 글을 낸다 (행 수에 비례).
 * - 머리 행: 제목 행(글이 한 칸에만 있고 머리 낱말이 아님)을 건너뛴 첫 행, 그 아래에서는 칸의 반 넘게 머리 낱말인 행
 * - 이름·번호 종류를 말하는 머리 아래에 머리 낱말이 아닌 글이 있으면 자료 행이다: "홍길동 | 국민은행 | 일시" 도 칸의 반 넘게 머리 낱말로
 *   끝나 새 머리 행으로 보였고, 그 뒤 행의 이름·계좌가 열 머리를 잃고 남았다
 * - 번호 종류 이름만 적힌 칸은 머리 행이 아니어도 그 열의 머리가 된다 (이름 열에 낀 "대표전화" 는 빼고)
 * - 두 줄 머리에서 아래 줄이 종류를 말하지 않으면("계좌" 아래 "번호") 윗줄 글과 잇는다
 * - 열 머리가 종류를 말하지 않으면 같은 행 왼쪽에서 가장 가까운 머리 칸(위에서 세로로 병합해 내려온 칸 포함)의 번호 종류를 쓴다
 *   ("계좌번호 | 국민은행 | 홍길동 | 110…")
 * 첫 머리 행과 그 위는 undefined
 */
export function headingTracker(): (row: readonly GridCell[]) => Array<string | undefined> {
  /** 열 번호 → 머리 글과, 그 글이 종류를 말하는지(말하지 않으면 왼쪽 머리 칸을 찾는다) */
  const heads: string[] = []
  const known: boolean[] = []
  const named: boolean[] = [] // 이름·번호 종류를 말하는 머리인가
  let started = false
  let prevHeadRow = false
  let carried: Array<{ col: number; left: number; text: string }> = [] // 세로 병합으로 아래 행까지 내려오는 머리 칸
  return (row) => {
    const texts = row.map((c) => (LETTER_RE.test(c.text) ? c.text.replace(/\s+/g, " ").trim() : c.text))
    const filled = texts.filter((t) => t.trim() !== "")
    const ids = texts.map(isIdHead)
    const plain = texts.map((t, i) => ids[i] || isPlainHead(t))
    let last = -1 // 왼쪽에서 가장 가까운 머리 칸
    const out = row.map((c, i): string | undefined => {
      const near = last
      if (plain[i]) last = i
      if (!started) return undefined
      const head = heads[c.col]
      if (known[c.col]) return head
      let label = near >= 0 ? { col: row[near].col, text: texts[near] } : undefined
      for (const h of carried) if (h.col < c.col && (!label || h.col > label.col)) label = h
      return label && isIdHead(label.text) ? label.text : head
    })
    carried = carried.filter((h) => --h.left > 0)
    row.forEach((c, i) => { if (plain[i] && (c.down ?? 1) > 1) carried.push({ col: c.col, left: c.down! - 1, text: texts[i] }) })
    const width = row.reduce((n, c) => Math.max(n, c.col + c.span), 0)
    const heading = started
      ? filled.length > 1 && plain.filter(Boolean).length * 2 > filled.length && !texts.some((t) => VALUE_RE.test(t))
        && !row.some((c, i) => named[c.col] && texts[i].trim() !== "" && (!plain[i] || /율$/.test(texts[i]))) // 이름도 "율" 로 끝난다(하율)
      : filled.length > 1 || (filled.length === 1 && (width === 1 || row.some((c, i) => ids[i] || (plain[i] && c.span === 1))))
    for (let i = 0; i < row.length; i++) {
      const t = texts[i]
      if (started && !ids[i] && !(heading && t.trim())) continue
      if (!heading && !ids[i]) continue
      for (let c = row[i].col; c < row[i].col + Math.min(row[i].span, 1000); c++) {
        if (!heading && named[c] && NAME_HEADER_RE.test(heads[c])) continue
        const above = started && prevHeadRow ? heads[c] : undefined
        const join = above && !NAME_HEADER_RE.test(t) && labelsIn(t).size === 0 && labelsIn(above).size > 0 && (/번호$/.test(t) || !plain[i])
        heads[c] = join ? `${above} ${t}` : t
        known[c] = join || plain[i] || labelsIn(t).size > 0
        named[c] = NAME_HEADER_RE.test(heads[c]) || isIdHead(heads[c])
      }
    }
    if (heading) started = true
    prevHeadRow = heading
    return out
  }
}

/** 마크다운 표의 칸: 글 조각(문단. <br> 과 칸 안 표에서 끊는다)의 [시작, 끝) 과 그 열 머리 글 */
export interface MdCell { parts: Array<[number, number]>; header?: string }

/** GFM 행의 셀 경계(이스케이프 안 된 파이프) 위치 */
function pipePositions(line: string): number[] {
  const out: number[] = []
  for (let i = 0; i < line.length; i++) if (line[i] === "|" && line[i - 1] !== "\\") out.push(i)
  return out
}
const GFM_SEP_RE = /^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/
const BR_RE = /<br\s*\/?>/gi

/** [a, b) 를 <br> 에서 나눈 조각 (양끝 공백 빼고. 빈 조각은 뺀다) */
function brParts(md: string, a: number, b: number): Array<[number, number]> {
  const out: Array<[number, number]> = []
  let from = a
  const text = md.slice(a, b)
  if (text.includes("<")) for (const m of text.matchAll(BR_RE)) { addPart(md, out, from, a + m.index); from = a + m.index + m[0].length }
  addPart(md, out, from, b)
  return out
}
function addPart(md: string, out: Array<[number, number]>, s: number, e: number): void {
  while (s < e && md[s] === " ") s++
  while (e > s && md[e - 1] === " ") e--
  if (s < e) out.push([s, e])
}
const COLSPAN_RE = /colspan="?(\d+)/i
const ROWSPAN_RE = /rowspan="?(\d+)/i
const spanOf = (attrs: string, re: RegExp): number => (attrs ? Math.min(1000, Math.max(1, Number(re.exec(attrs)?.[1] ?? 1))) : 1)

/** 마크다운의 모든 표 행: GFM 줄("| a | b |", 구분 줄 제외)과 HTML <tr>(칸 안 표는 따로, 병합을 센 실제 열 번호로) */
export function markdownTableRows(markdown: string): MdCell[][] {
  const rows: MdCell[][] = []
  let offset = 0
  const lines = markdown.split("\n")
  let track: ReturnType<typeof headingTracker> | null = null
  lines.forEach((line, i) => {
    const at = offset
    offset += line.length + 1
    if (!/^\s*\|/.test(line)) { track = null; return }
    if (GFM_SEP_RE.test(line)) return
    if (i + 1 < lines.length && GFM_SEP_RE.test(lines[i + 1])) track = headingTracker()
    const p = pipePositions(line)
    // 닫는 파이프가 없는 줄은 끝까지가 마지막 칸
    if (line.slice(p[p.length - 1] + 1).trim()) p.push(line.length)
    const cells = p.slice(0, -1).map((s, k): MdCell => ({ parts: brParts(markdown, at + s + 1, at + p[k + 1]) }))
    if (track) {
      const heads = track(cells.map((c, col) => ({ col, span: 1, text: c.parts.map(([a, b]) => markdown.slice(a, b)).join(" ") })))
      cells.forEach((c, k) => { c.header = heads[k] })
    }
    rows.push(cells)
  })
  if (!markdown.includes("<table")) return rows
  interface Open { track: ReturnType<typeof headingTracker>; busy: number[]; row: MdCell[]; grid: GridCell[]; col: number; cell: MdCell | null; from: number }
  const stack: Open[] = []
  const close = (t: Open | undefined, end: number): void => { if (t?.cell) t.cell.parts.push(...brParts(markdown, t.from, end)) }
  for (const m of markdown.matchAll(/<(\/?)(table|tr|td|th)\b([^>]*)>/gi)) {
    if (m[3].endsWith("/")) continue // 관계 표지 <!-- <table id … /> -->
    const at = m.index, end = at + m[0].length
    const tag = m[2].toLowerCase(), open = m[1] === ""
    const t = stack[stack.length - 1]
    if (tag === "table") {
      if (open) { close(t, at); stack.push({ track: headingTracker(), busy: [], row: [], grid: [], col: 0, cell: null, from: 0 }) }
      else { stack.pop(); const up = stack[stack.length - 1]; if (up) up.from = end }
    } else if (!t) continue
    else if (tag === "tr") {
      if (open) { t.row = []; t.grid = []; t.col = 0; t.cell = null; continue }
      // 이 행이 새로 덮은 칸과 위에서 내려온 칸을 한 행 줄인다
      t.busy.forEach((n, c) => { if (n > 0) t.busy[c] = n - 1 })
      const heads = t.track(t.grid)
      t.row.forEach((c, k) => { c.header = heads[k] })
      if (t.row.length) rows.push(t.row)
    } else if (open) {
      const span = spanOf(m[3], COLSPAN_RE), down = spanOf(m[3], ROWSPAN_RE)
      while (t.busy[t.col] > 0) t.col++
      for (let c = t.col; c < t.col + span; c++) t.busy[c] = down
      t.cell = { parts: [] }
      t.from = end
      t.row.push(t.cell)
      t.grid.push({ col: t.col, span, down, text: "" })
      t.col += span
    } else if (t.cell) {
      close(t, at)
      const p = t.cell.parts
      const text = p.length === 1 ? markdown.slice(p[0][0], p[0][1]) : p.map(([a, b]) => markdown.slice(a, b)).join(" ")
      t.grid[t.grid.length - 1].text = text.includes("<") ? text.replace(/<[^>]*>/g, " ") : text
      t.cell = null
    }
  }
  return rows
}

/** 결재했다는 표지 — 날짜("07/31"·"6. 25."·"2026-12-24". "1.5" 같은 수는 아님)·전결·대결·代 */
const SIGNED_RE = /(?<!\d)20\d\d-[01]\d-[0-3]\d(?!\d)|(?<![\d/])(?:0?[1-9]|1[0-2])(?:\s?\/\s?(?:0?[1-9]|[12]\d|3[01])(?![\d/])|\.\s?(?:0?[1-9]|[12]\d|3[01])\.)|[전대후]\s?결|代/
/** 머리가 모두 직함인 행인가 (머리 칸이 빈 열은 넘긴다) */
const isSignerRow = (row: readonly MdCell[]): boolean =>
  row.every((c) => c.header !== undefined && (c.header.trim() === "" || SIGNER_HEAD_RE.test(c.header))) && row.some((c) => SIGNER_TITLE_RE.test(c.header!))
/**
 * 행마다 결재란의 이름 행인지 — 머리가 모두 직함이고("주무관 | 시설관리팀장 | 시설관리과장") 그 행에 결재 날짜나 전결·대결 표지가 있다("강가온 |
 * 김가람 | 07/31"). 날짜가 바로 위아래 행에 있으면 SIGNOFF_NEAR(마지막 결재자는 날짜 아래 행에 온다). 직함뿐인 머리("주무관"·"과장")는
 * 위임전결·점검표에도 흔해("전결"·"이상무"·"조치함") 열 머리만으로는 이름 자리로 보지 않는다
 */
function signoffRows(markdown: string, rows: ReadonlyArray<readonly MdCell[]>): Array<string | undefined> {
  const signer = rows.map(isSignerRow)
  const signed = rows.map((r, i) => signer[i] && r.some((c) => c.parts.some(([a, b]) => b - a <= 20 && SIGNED_RE.test(markdown.slice(a, b)))))
  return rows.map((r, i) => {
    if (!signer[i]) return undefined
    if (signed[i] && r.length > 1) return SIGNOFF_HEADER
    return signed[i] || signed[i - 1] || signed[i + 1] ? SIGNOFF_NEAR : undefined
  })
}

const SIGN_END_RE = new RegExp(`${SIGN_TITLE}\\s+(?:[전대후]\\s?결\\s?)?\\d{1,2}[/.]\\s?\\d{1,2}\\.?$`)
/** 결재 날짜로 끝나는 결재선("… 예방팀장 이서준 예방과장 12/31") 다음의 짧은 줄. 이름은 redact-name-address 가 본다 */
export const SIGN_NEXT_RE = new RegExp(`(?=\\d)(?<=${SIGN_TITLE}[ \\t]+(?:[전대후]\\s?결\\s?)?)\\d{1,2}[/.]\\s?\\d{1,2}\\.?[ \\t]*\\r?\\n(?:[ \\t]*\\r?\\n){0,3}(?<line>[^\\n|<]{2,16})(?=\\n|$)`, "dg")

/** 마크다운 자리 → 그 칸의 열 머리 글 (표 밖·머리 행은 undefined. 결재선 다음 줄은 SIGNOFF_LINE). 결재란의 이름 행은 머리 글 대신 SIGNOFF_HEADER·SIGNOFF_NEAR (이름 열인 "담당" 은 그대로) */
export function headerLookup(markdown: string): (at: number) => string | undefined {
  const segs: Array<[number, number, string]> = []
  if (markdown.includes("|") || markdown.includes("<table")) {
    const rows = markdownTableRows(markdown)
    const signoff = signoffRows(markdown, rows)
    const cellText = (c: MdCell | undefined): string => c ? c.parts.map(([a, b]) => markdown.slice(a, b)).join(" ").trim() : ""
    rows.forEach((row, i) => {
      // 결재선이 표로 온 결문의 마지막 결재자: "예방과장 | 12/31" 행 다음 행에 이름 칸 하나만 있다
      const filled = row.filter((c) => cellText(c) !== ""), last = rows[i - 1]?.filter((c) => cellText(c) !== "").slice(-2).map(cellText).join(" ") ?? ""
      if (filled.length === 1 && SIGN_END_RE.test(last)) { for (const [a, b] of filled[0].parts) segs.push([a, b, SIGNOFF_LINE]); return }
      for (const c of row) if (c.header !== undefined) for (const [a, b] of c.parts) segs.push([a, b, signoff[i] && c.header.trim() && !NAME_HEADER_RE.test(c.header) ? signoff[i]! : c.header])
    })
  }
  for (const m of markdown.matchAll(SIGN_NEXT_RE)) { const [a, b] = m.indices!.groups!.line; segs.push([a, b, SIGNOFF_LINE]) }
  segs.sort((x, y) => x[0] - y[0])
  return (at) => {
    let lo = 0, hi = segs.length - 1, k = -1
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (segs[mid][0] <= at) { k = mid; lo = mid + 1 } else hi = mid - 1 }
    return k >= 0 && at < segs[k][1] ? segs[k][2] : undefined
  }
}
