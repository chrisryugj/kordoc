/**
 * kordoc 생성기가 제목 틀·장 띠·요약 상자·목차의 칸에 남긴 이름(`__kordoc_…`) 판정. 파서(section-walker)와 편집(roundtrip/source-map)이
 * 같은 함수를 쓴다: 둘의 답이 다르면 편집이 다른 표를 고친다.
 *
 * 칸 이름은 문서를 만든 쪽이 적는 글이라 이름만 보고 표를 빼지 않는다. 표를 제목·인용문으로 바꿔 내거나 빼는 것은 글이 하나도 사라지지
 * 않을 때만이다: 생성기가 만드는 꼴(글만 든 표에 이름 있는 칸 하나)이어야 하고, 목차와 제목 사본은 모든 줄이 본문 제목에 따로 있어야 한다.
 * 아니면 보통 표로 읽는다.
 */

/** 칸 하나: 이름과 문단마다의 날 글(hp:t 글, 지운 글 제외) */
export interface FrameCell {
  name?: string
  lines: string[]
}

export type KordocFrame<C> =
  /** 제목 틀·장 띠. label 은 제목 앞에 붙일 글("1. "·"별첨 ")이고 side 가 그 글이 적힌 앞 칸, rest 는 제목 아래 담당자·날짜 칸 */
  | { kind: "heading"; level: number; mark: C; label: string; side?: C; rest: C[] }
  /** 요약 상자 */
  | { kind: "quote"; mark: C }
  /** 목차·표지 제목처럼 본문 제목을 한 번 더 적은 표. 정말 사본인지는 문서를 다 읽은 뒤 isFrameCopy 로 정한다 */
  | { kind: "copy"; mark: C }

const MARK = /^__kordoc_(?:h([1-6])(n)?|(toc|skip)|summary)$/
/** 생성기가 만드는 틀은 칸이 많아야 일곱(목차 머리 띠)이다 */
const MAX_CELLS = 12
const NUMBER = "(?:[Ⅰ-Ⅻ]+|\\d{1,2}|[가나다라마바사아자차카타파하])"
const NUMBER_CELL = new RegExp(`^${NUMBER}\\.?$`)
const HEADS = new RegExp(`^(?:\\s*(?:\\[[^\\]]{1,10}\\]|${NUMBER}[.)]))*\\s*`)

/** 글만 든 표의 요소. 그림·안쪽 표·수식·각주·누름틀처럼 제목 글로 옮길 수 없는 것이 하나라도 있으면 보통 표다 (fieldBegin 은 종류까지) */
const TEXT_ONLY = new Set(("tbl sz pos outMargin inMargin shapeComment metaTag cellzoneList cellzone tr tc cellAddr cellSpan cellSz cellMargin subList p run t linesegarray lineseg " +
  "tab lineBreak nbSpace fwSpace hyphen titleMark markpenBegin markpenEnd insertBegin insertEnd deleteBegin deleteEnd " +
  "ctrl fieldBegin:HYPERLINK fieldBegin:BOOKMARK fieldEnd bookmark parameters stringParam integerParam booleanParam listParam").split(" "))

/** 이름 있는 칸이 든 표인가 (판정은 readFrame) */
export const hasFrameMark = (cells: Iterable<{ name?: string }>): boolean => [...cells].some(c => c.name?.startsWith("__kordoc_"))

/** 표의 칸(행마다, 빈 행 제외)과 표 안 요소 이름들로 틀을 읽는다. 생성기가 만드는 꼴이 아니면 null */
export function readFrame<C extends FrameCell>(rows: C[][], tags: Iterable<string>): KordocFrame<C> | null {
  const cells = rows.flat()
  const marks = cells.filter(c => c.name?.startsWith("__kordoc_"))
  const m = marks.length === 1 && cells.length <= MAX_CELLS ? MARK.exec(marks[0].name!) : null
  if (!m) return null
  for (const tag of tags) if (!TEXT_ONLY.has(tag)) return null
  const mark = marks[0], written = (c: C) => c.lines.some(l => l.trim())
  const row = rows.findIndex(r => r.includes(mark))
  const beside = rows[row].filter(c => c !== mark && written(c)), others = rows.filter((_, i) => i !== row).flat().filter(written)
  // 글이 없는 틀은 잃을 것이 없다
  if (!written(mark)) return beside.length || others.length ? null : { kind: "copy", mark }
  if (!m[1]) return beside.length || others.length ? null : { kind: m[3] ? "copy" : "quote", mark }
  // 숫자 번호를 제목에 남기는 것은 작성자가 적은 번호일 때다: 개조식 절(h3n)과 네모 장(h2). 나머지 번호는 만들 때 다시 매긴다
  const label = !beside.length ? "" : beside.length === 1 && rows[row].indexOf(beside[0]) < rows[row].indexOf(mark) ? labelOf(beside[0], !!m[2] || m[1] === "2") : null
  if (label === null) return null
  // 제목 아래 글은 문서 제목(h1) 바로 아래 끝 행의 담당자·날짜 칸뿐이다
  if (others.length && !(m[1] === "1" && !m[2] && others.length <= 2 && row === rows.length - 2 && others.every(c => rows[row + 1].includes(c)))) return null
  return { kind: "heading", level: Number(m[1]), mark, label, side: label ? beside[0] : undefined, rest: others }
}

/** 제목 앞 칸의 글 → 제목 앞에 붙일 글(번호를 남기지 않으면 ""). 번호도 짧은 낱말("별 첨")도 아니면 null */
function labelOf(cell: FrameCell, numbered: boolean): string | null {
  const s = cell.lines.join("").replace(/\s+/g, "")
  if (NUMBER_CELL.test(s)) return numbered && !/^[Ⅰ-Ⅻ]/.test(s) ? s.replace(/\.?$/, ". ") : ""
  return s.length <= 10 ? s + " " : null
}

/** 제목을 고친 글에서 앞 칸 몫을 가른다: [앞 칸에 쓸 글, 남은 제목]. cell 은 앞 칸의 지금 글, title 은 앞 칸 글을 뺀 지금 제목. 가를 수 없으면 null */
export function splitLabel(cell: string, title: string, edited: string): [string, string] | null {
  const own = cell.replace(/\s+/g, "")
  if (NUMBER_CELL.test(edited.trim())) return null
  if (NUMBER_CELL.test(own)) {
    const m = /^(\d{1,2}|[가나다라마바사아자차카타파하])[.)]\s+(?=\S)/.exec(edited)
    return m ? [m[1] + (own.endsWith(".") ? "." : ""), edited.slice(m[0].length)] : /^[Ⅰ-Ⅻ]/.test(edited) ? null : ["", edited]
  }
  if (edited.startsWith(own) && /^\s/.test(edited.slice(own.length))) return [cell, edited.slice(own.length + 1)]
  // 낱말 표시("별 첨")는 표시로 쓰는 말이거나 제목이 그대로일 때만 가를 수 있다
  const word = /^(?:별첨|붙임|첨부|참고|부록|별지|별표)\s(?=\S)/.exec(edited)?.[0] ?? (edited.endsWith(title) ? edited.slice(0, -title.length) : null)
  if (word === null || (word && !/^\S{1,10}\s$/.test(word)) || NUMBER_CELL.test(word.trim())) return null
  return [/\S\s/.test(cell.trim()) ? [...word.trim()].join(" ") : word.trim(), edited.slice(word.length)]
}

/** 줄 앞의 번호("Ⅰ. "·"1. ")와 "[별첨] " */
export const frameHead = (line: string): string => line.match(HEADS)![0]

/** 본문 제목과 목차 줄을 맞대는 열쇠: 앞 번호를 떼고 글자와 숫자만 남긴다 */
export const frameKey = (line: string): string => line.normalize("NFC").replace(HEADS, "").replace(/[^\p{L}\p{N}]/gu, "")

/** 제목 틀의 글이 만드는 열쇠들: 줄마다, 그리고 줄을 이은 것 */
export const titleKeys = (mark: FrameCell): string[] => [...mark.lines, mark.lines.join("")].map(frameKey).filter(Boolean)

/** 사본 표의 모든 줄이 본문 제목에 있는가 ("목 차" 는 뺀다). 한 제목을 여러 줄로 나눠 적은 사본은 이어서 본다 */
export const isFrameCopy = (mark: FrameCell, titles: ReadonlySet<string>): boolean =>
  mark.lines.every(l => !l.trim() || /^목\s*차$/.test(l.trim()) || titles.has(frameKey(l))) || titles.has(frameKey(mark.lines.join("")))
