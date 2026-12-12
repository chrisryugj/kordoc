/**
 * 쪽 넘김 표 조각 잇기의 글 이어짐 판정(table-parts.ts 에서 나눔): 칸 끝줄이 오른끝까지 찼는지·내어쓰기 이어짐·
 * 목록 번호 다음 차례·절 끝맺음·수량 이어짐, 칸 글 붙이기(`appendCell`). 다른 조각 잇기 코드를 부르지 않는 판정만 둔다
 */

import type { IRBlock, IRCell } from "../types.js"
import { CELL_LINES, IMAGE_CELLS, type LineBox } from "./table-meta.js"
import { itemMark } from "./split-row-pattern.js"
import { softWrapPair, startsNewItem, wrapJoiner, type WrapLexicon } from "./line-wrap.js"
import { joinCellEdges } from "./cell-edges.js"
import { CELL_SOFT_WRAPS, carrySoftWraps, cellParagraphs } from "../table/layout-frames.js"
import type { Anchor } from "./part-join.js"

/** 글 이어짐은 표시 서식이 아니라 실제 글로 판정한다. 출력 칸의 밑줄·취소선은 그대로 둔다. */
export const flowText = (text: string): string => text.replace(/<\/?u>|~~/g, "")

/** 칸 끝줄이 글자 여섯 개 폭 이상 — 좁은 칸에서 끝줄이 칸을 채운 짧은 낱말("시정⏎명령" / 다음 쪽 "업무⏎정지 1개월")은 글 이어짐 증거가 아니다 */
export function longLastLine(c: IRCell): boolean {
  const L = CELL_LINES.get(c), l = L?.[L.length - 1]
  return !!l && l.r - l.l >= 6 * (l.h || 10)
}

/**
 * 위에서부터 흐른 칸 글이 앞 조각 바닥까지 찼다 — 끝줄 아래 남은 자리가 줄 간격(글줄 사이 기준선 거리)에 글자 크기
 * FILL_SLACK 배를 더한 것보다 작아 다음 줄이 들어갈 수 없었다. 가운데 정렬 병합 칸(바닥 반 줄 안, STRADDLE_BOTTOM)과 달리
 * 위 정렬 칸은 글이 여러 줄이어도 끝줄이 바닥에 붙지 않는다 (출입국관리법 과태료 "차. …준용하는" 끝줄 기준선이 밑변 위 25pt,
 * 줄 간격 22pt·12pt 글자)
 */
export function filledToBottom(U: ReadonlyArray<{ y: number; h: number }>, bottom: number): boolean {
  if (U.length < 2) return false
  const lu = U[U.length - 1]
  return lu.y - bottom < (U[0].y - lu.y) / (U.length - 1) + FILL_SLACK * (lu.h || 10)
}

/** 끝줄이 칸 글 폭 오른끝에 이만큼(글자 크기 배) 안이면 꽉 찬 줄 */
const FULL_LINE_TOL = 1
/** 끝줄 폭이 칸 폭의 이 비율 이상이어야 꽉 찬 줄 (좁은 칸의 짧은 낱말 제외) */
const FULL_LINE_MIN_FRAC = 0.5
/** 앞 쪽 한 줄짜리 칸: 끝줄과 칸 오른끝 사이 최대 거리 — 셀 안쪽 여백(기본 1.8mm ≈ 5pt) + 여유(pt), 어절 하나 폭(글자 크기 배) */
const FULL_LINE_EDGE_MIN = 12
const SINGLE_LINE_WORD_GAP = 3.5
/** 왼쪽 정렬 증거 — 왼끝에서 시작해 오른끝보다 글자 크기의 이 배수 넘게 짧은 줄 */
const SHORT_LINE_GAP = 1.5
/** 쪽 경계에 걸친 세로 병합 칸 — 글 줄 수 상한, 끝줄 기준선이 앞 조각 밑변 위 글자 크기의 이 배수 안 */
export const STRADDLE_MAX_LINES = 3
export const STRADDLE_BOTTOM = 1.2
export const STRADDLE_BOTTOM_ONE_ROW = 0.55
/** 바닥까지 찬 글 — 줄 간격에 더하는 여유(글자 크기 배): 끝줄 아래 글자 내림(0.25배)과 칸 아래 여백 */
const FILL_SLACK = 0.5
/** 칸 조각 이어짐 증거로 보는 빈 자리 열의 최소 폭 (pt) — 클립 격자의 셀 최소 폭과 같다 */
export const CARRIED_MIN_COL_W = 4
/** 끝난 이름표 — 한 줄 칸 오른쪽에 남은 자리가 글자 크기의 이 배수 이상 (숫자 머리 "4." 한 어절이 들어간다) */
const LABEL_ROOM = 1.5
/** 내어쓰기 이어짐 — 앞 끝줄이 칸 글 왼끝보다 글자 크기의 이 배수 이상 들어가 있고, 뒤 첫 줄 왼끝이 이 거리(pt) 안에서 같다 */
const HANGING_MIN = 0.5
const HANGING_TOL = 1

/** 항목 머리 차례 — 한글 가나다(가~하, 거~허, 고~호 …)·숫자 */
const KO_ITEMS = "가나다라마바사아자차카타파하거너더러머버서어저처커터퍼허고노도로모보소오조초코토포호구누두루무부수우주추쿠투푸후"
const ITEM_MARK = /^\s*(?:([가-힣])[.)]|(\d{1,3})[.)]|\(([가-힣\d]{1,3})\))(?=\s)/

/** 뒤 글이 앞 글 첫머리 항목의 바로 다음 항목(같은 꼴)으로 시작하는가 — "커." 다음 "터.", "3." 다음 "4.", "(나)" 다음 "(다)" */
export function nextItemHead(prev: string, next: string): boolean {
  const a = ITEM_MARK.exec(prev), b = ITEM_MARK.exec(next)
  if (!a || !b) return false
  const succ = (x: string, y: string) => /^\d+$/.test(x) ? /^\d+$/.test(y) && Number(y) === Number(x) + 1
    : KO_ITEMS.indexOf(x) >= 0 && KO_ITEMS.indexOf(y) === KO_ITEMS.indexOf(x) + 1
  // "가." 다음 "나.", "가)" 다음 "나)" — 꼴(마침표·닫는 괄호)이 같아야 한다 (보안심사대행기관 처분기준 "가) 등록요건 중 일부…" / 다음 쪽 "나) …")
  if (a[1] && b[1]) return succ(a[1], b[1]) && prev.trimStart()[1] === next.trimStart()[1]
  if (a[2] && b[2]) return succ(a[2], b[2]) && prev.trimStart()[a[2].length] === next.trimStart()[b[2].length]
  if (a[3] && b[3]) return succ(a[3], b[3])
  return false
}

/**
 * 앞 쪽 칸(u)의 글이 뒤 쪽 칸(d)으로 이어지는지 — 앞 쪽 끝줄이 칸 글 폭 오른끝까지 차 있으면 문단 중간에서 끊긴 것이다
 * (줄은 다음 어절이 안 들어갈 때만 바뀐다). 가운데 정렬 칸은 끝줄이 가장 긴 줄일 뿐이어도 오른끝에 닿으므로, 왼끝에서
 * 시작해 오른끝에 못 미친 줄(문단 끝줄)이 두 조각 어딘가에 있는 칸만 본다.
 */
export function continuesAcross(u: IRCell, d: IRCell, x1: number, x2: number): boolean {
  const U = CELL_LINES.get(u), D = CELL_LINES.get(d)
  if (!U?.length || !D?.length) return false
  const last = U[U.length - 1]
  const fs = last.h || 10
  let minL = Infinity, maxR = -Infinity
  for (const l of U) { minL = Math.min(minL, l.l); maxR = Math.max(maxR, l.r) }
  for (const l of D) { minL = Math.min(minL, l.l); maxR = Math.max(maxR, l.r) }
  // 칸 글 오른끝 — 가장 긴 줄의 오른끝과 칸 오른끝(왼쪽 안쪽 여백을 오른쪽에도 둔) 가운데 먼 쪽. 줄이 모두 짧은 칸은 끝줄이 가장 긴
  // 줄이어도 꽉 찬 게 아니다 (편람 대비표 "제44조의2 [이동 …]" 두 줄이 다 334pt 에서 끝나는데 칸 글 오른끝은 371pt). 가운데 정렬 칸은
  // 가장 긴 줄의 좌우 여백이 같아 두 값이 같다
  maxR = Math.max(maxR, x2 - (minL - x1))
  if (maxR - last.r > FULL_LINE_TOL * fs) return false
  // 앞 쪽에 한 줄뿐이면 그 줄이 곧 가장 긴 줄이라 위 비교는 늘 참이다 — 그때는 칸 오른끝에서 어절 하나 폭 안까지 닿아야 한다
  // (오른쪽이 들쭉날쭉한 칸은 다음 어절이 안 들어가 그만큼 남기고 줄이 바뀐다: "…규범적 / 성격의 규제" 37pt, 13pt 글자)
  if (U.length === 1 && x2 - last.r > Math.max(FULL_LINE_EDGE_MIN, SINGLE_LINE_WORD_GAP * fs)) return false
  // 내어쓴 자리에서 시작한 끝줄은 그 자리부터 칸 오른끝까지가 줄 폭이다 (좁은 칸 "(나) 그 / 밖 의" 둘째 줄 31pt, 칸 75pt)
  const indented = last.l - minL >= HANGING_MIN * fs
  if (last.r - last.l < FULL_LINE_MIN_FRAC * (indented ? x2 - last.l : x2 - x1)) return false
  // 문단 끝줄은 칸 글 왼끝에서 시작하거나, 내어쓴 자리에서 시작하면 같은 자리의 다른 줄과 오른끝이 달라야 한다 — 가운데 정렬 줄은
  // 왼끝이 같으면 폭도 같다. 내어쓰기가 글자 하나보다 깊은 칸(10pt 글자에 13pt 내어쓰기, 안전인증기관 기준 "가. … / 1) …")은 끝줄이
  // 칸 글 왼끝에서 글자 하나 넘게 들어가 있다. 이 넓힌 증거와 아래 내어쓰기 첫 줄은 뒤 쪽 글이 새 항목 머리로 시작하면 쓰지 않는다 —
  // 앞 끝줄이 문단 끝인데 우연히 꽉 찬 것이다 (폐기물관리법 과태료 "…갱신하지 않은 경우" / 다음 쪽 새 행 "부. 법 제40조제8항에 …")
  const newItem = startsNewItem(u.text, d.text)
  const all = D.length ? U.concat(D) : U
  const leftAligned = (l: LineBox) => maxR - l.r > SHORT_LINE_GAP * fs
    && (l.l - minL <= fs || (!newItem && all.some(o => o !== l && Math.abs(o.l - l.l) <= HANGING_TOL && Math.abs(o.r - l.r) >= HANGING_MIN * fs)))
  // 양쪽 맞춤이라 모든 줄이 꽉 차 문단 끝줄이 없는 칸 — 앞 쪽 끝줄이 내어쓴 자리(문단 둘째 줄 이후)에서 시작하고 뒤 쪽 첫 줄이
  // 같은 자리에서 이어지면 같은 문단이다 (제약기업 인증 규정 별첨 대비표 "1. 다음 각 목의 … 해 / 당하는 … 받지 않거 / 나, 그 행정처분을…":
  // 93 → 104 → 104). 새 문단이면 뒤 첫 줄이 문단 머리 자리에서 시작한다 (물관리 제안요청서 "‧다국적 …" 다음 "‧수질오염 …")
  const hanging = U.length >= 2 && U.every(l => maxR - l.r <= FULL_LINE_TOL * fs)
    && indented && Math.abs(D[0].l - last.l) <= HANGING_TOL
  // 문단 머리 줄에서 끊긴 내어쓰기 — 앞 쪽 끝줄이 문단 머리 자리(내어쓰기 전)에서 꽉 차고, 뒤 쪽 줄이 모두 그보다 들어간 한 자리에서
  // 꽉 차게 이어진다 (석유사업법 과태료 "4) 법 제38조의" / 다음 쪽 "2제1항을 위반 / 하여 석유제품 / …" 66 → 75). 새 칸의 문단이면 뒤 첫 줄이
  // 머리 자리에서 시작하거나(내어쓰기) 둘째 줄이 첫 줄보다 나온다(들여쓰기)
  const hangingHead = !indented && D.length >= 2 && D[0].l - last.l >= HANGING_MIN * fs && maxR - D[0].r <= FULL_LINE_TOL * fs
    && D.every(l => Math.abs(l.l - D[0].l) <= HANGING_TOL)
  // 내어쓰기 첫 줄 — 앞 쪽에 문단 첫 줄 한 줄만 보이고 뒤 쪽 첫 줄이 그보다 들어간 자리(내어쓴 자리)에서 새 항목 머리 없이 이어진다
  // (도시정비법 과징금 "3) 건설업자 또는 등록사업자가" 75pt / 다음 쪽 "법 제132조제2항을 …" 86pt). 새 행이면 뒤 첫 줄은 항목 머리 자리에서
  // 시작한다. 가운데·오른쪽 정렬 칸도 짧은 뒷줄은 들어가 시작하므로, 뒤 첫 줄이 칸 폭 절반 넘게 차 오른끝을 같이 쓰거나(양쪽 맞춤 — 오른쪽
  // 정렬 짧은 글 "사무관" / "과장" 과 가른다) 오른끝이 짧게 끝나며 가운데가 어긋나야 한다(가운데 정렬은 두 줄 가운데가 같다)
  const d0 = D[0]
  // 뒤 쪽 둘째 줄부터가 첫 줄보다 나오면 첫 줄만 들여 쓴 새 문단이다 — 내어쓰기 이어짐이면 뒤 줄이 모두 그 자리 안쪽에 선다
  const hangStart = U.length === 1 && !newItem && d0.l - last.l >= HANGING_MIN * fs && D.every(l => l.l >= d0.l - HANGING_TOL)
    && ((Math.abs(d0.r - last.r) <= HANGING_TOL && d0.r - d0.l >= FULL_LINE_MIN_FRAC * (x2 - x1))
      || (last.r - d0.r > SHORT_LINE_GAP * fs && Math.abs(d0.l + d0.r - last.l - last.r) / 2 >= HANGING_MIN * fs))
  return U.some(leftAligned) || D.some(leftAligned) || hanging || hangingHead || hangStart
}

/** 개조식 절 제목 줄(□) */
const OUTLINE_HEAD = /^[□■]\s*\S/
/** 절 제목 아래 단계 항목 부호 */
const OUTLINE_ITEM = /^[ㅇ○◦\-‐–·․‧※*]\s*\S/

/**
 * 개조식 위계 이어짐 — 앞 쪽 칸 글이 □ 절 제목 아래 항목이고 뒤 쪽 칸 글이 그 아래 단계 부호(ㅇ·-·※)로 시작하면 절 안 목록이
 * 다음 쪽으로 넘어간 것이다 (새 칸이면 절 제목부터 시작한다). 칸 안 문단 경계에서 쪽이 넘어가 글 이어짐 증거가 없는 행을 잡는다
 * (과제 품목 명세서 "□ 개발내용 / ㅇ … / - … 주사제형화 기술 개발" / 다음 쪽 "ㅇ PFC 나노산소운반체의 …")
 */
function outlineContinues(u: IRCell, d: IRCell): boolean {
  const U = flowText(u.text).split("\n").map(l => l.trim()).filter(Boolean)
  const D = flowText(d.text).split("\n").map(l => l.trim()).filter(Boolean)
  return U.length >= 2 && D.length >= 1 && U.some(l => OUTLINE_HEAD.test(l)) && OUTLINE_ITEM.test(D[0])
}

/** 한 줄로 끝난 왼쪽 정렬 칸 — 오른쪽에 남은 자리(왼쪽 안쪽 여백만큼 뺀)가 글자 크기의 LABEL_ROOM 배 이상이라 다음 어절이 들어갈 수 있었다.
 *  다음 조각 첫 어절을 알면 그 폭(한글·한자 1em, 나머지 0.55em)도 들어가야 한다 — "…적용 되어야" 뒤 1.5em 남짓한 자리에 "하는"(2em)은
 *  안 들어가 줄이 바뀐 것이다(규제영향분석서 12.규제일몰제). 가운데 정렬 칸은 좌우 여백이 같아 해당하지 않는다 */
export function lineEnded(c: IRCell, x1: number, x2: number, next?: IRCell): boolean {
  const L = CELL_LINES.get(c)
  if (!L || L.length !== 1) return false
  const l = L[0], h = l.h || 10
  // 뒤 조각 첫 줄이 앞 줄보다 들어간 자리에서 시작하면 끝난 이름표 뒤의 새 이름표가 아니라 앞 문단의 아래 항목·내어쓴 줄이다
  // (군인연금법 유족 증명서류 "1. 가족관계증명서상 자녀인 경우" 168pt / 다음 쪽 "가. 군인등의 …" 180pt — 같은 칸 목록이 쪽을 넘었다)
  const d0 = next ? CELL_LINES.get(next)?.[0] : undefined
  if (d0 && d0.l - l.l >= HANGING_MIN * h) return false
  return (x2 - l.r) - (l.l - x1) >= Math.max(LABEL_ROOM, firstWordUnits(next?.text ?? "")) * h
}

/** 첫 어절 폭(글자 크기 배) — 한글·한자 1, 나머지 0.55. 여는 괄호 뒤 공백은 텍스트층이 끼운 것이라 다음 낱말과 한 어절로 본다
 *  (선관위 자격증 "( 자격증종류는 별표 12에 의함)") */
function firstWordUnits(text: string): number {
  const word = flowText(text).trim().replace(/^([(\[「『<〈])\s+/, "$1").split(/\s+/)[0] ?? ""
  let units = 0
  for (const ch of word) units += /[가-힣\u3400-\u9fff]/.test(ch) ? 1 : 0.55
  return units
}

/**
 * 칸 조각 b 를 a 뒤에 잇는다. 어느 한쪽이 블록(칸 안 표를 품은 틀 칸의 문단·표)을 가지면 블록으로 잇는다 — 렌더는 블록을 먼저
 * 보므로 글만 이으면 사라진다 (코드 예시 틀 칸이 쪽을 넘을 때 다음 쪽 코드가 통째로 빠졌다). 그림 칸 표시도 옮겨 후행 빈 행 정리에서 보존한다.
 * 블록 없는 쪽 글은 줄마다 문단으로
 */
/**
 * 쪽을 넘은 칸 글을 잇는다. 앞 쪽 끝줄이 칸을 채우고 넘어간 글(flows)이 어절 중간에서 꺾였으면 줄바꿈 없이 붙인다 — 칸 안 줄 잇기
 * (mergeCellTextLines)와 같은 판정이다(편람 "…해당하는 경" / 다음 쪽 "우에는 …"). 어절 경계·문단 경계는 종전대로 줄바꿈
 */
export function appendCell(a: IRCell, b: IRCell, flows = false, lex?: WrapLexicon): void {
  if (IMAGE_CELLS.has(b)) IMAGE_CELLS.add(a)
  if (a.blocks?.length || b.blocks?.length) {
    const asBlocks = (c: IRCell): IRBlock[] => c.blocks?.length ? c.blocks
      : cellParagraphs(c).map((text): IRBlock => ({ type: "paragraph", text }))
    a.blocks = [...asBlocks(a), ...asBlocks(b)]
  }
  if (b.text.trim() && a.text.trim() && flows && !midWordAcross(a.text, b.text, lex)) {
    // 칸을 채우고 쪽을 넘은 어절 경계 — 틀을 풀 때 한 문단으로 (CELL_SOFT_WRAPS)
    const prev = a.text.slice(a.text.lastIndexOf("\n") + 1).trim(), next = b.text.split("\n", 1)[0].trim()
    if (prev && next && softWrapPair(prev, next)) CELL_SOFT_WRAPS.set(a, new Set([...(CELL_SOFT_WRAPS.get(a) ?? []), prev + "\n" + next]))
  }
  if (b.text.trim()) a.text = a.text.trim() ? a.text + (flows && midWordAcross(a.text, b.text, lex) ? "" : "\n") + b.text : b.text
  carrySoftWraps(b, a)
  joinCellEdges(a, b)
}

/** 앞 칸 끝줄과 뒤 칸 첫 줄 사이가 어절 중간인가 */
function midWordAcross(upper: string, lower: string, lex?: WrapLexicon): boolean {
  const prev = upper.slice(upper.lastIndexOf("\n") + 1), next = lower.split("\n", 1)[0]
  return !!prev.trim() && !!next.trim() && !startsNewItem(prev, next) && wrapJoiner(prev, next, lex, false) === ""
}

/** 칸에 내용이 있나 — 글·블록·그림 (그림은 PDF 에서 칸 글과 따로 뽑혀 text 가 빈다) */
export const hasContent = (cell: IRCell): boolean => !!cell.text.trim() || !!cell.blocks?.length || IMAGE_CELLS.has(cell)

/**
 * 쪽 넘김으로 쪼개진 행 — 뒤 조각 첫 행을 앞 조각 마지막 행에 합친다. 한컴은 칸 단위로 나누지 않는 표의 긴 행을 글줄
 * 사이에서 끊어 두 쪽에 나눠 그리고, 쪽 끝 행은 쪼개졌든 아니든 본문 바닥까지 늘려 그리므로 기하로는 구별이 안 된다.
 * 두 행의 칸 짜임(열 범위)이 같고, 다음 증거 가운데 하나가 있을 때만 합친다.
 *  1) 글 이어짐 — 어느 한 열에서 글이 앞 쪽 끝줄을 꽉 채우고 뒤 쪽으로 이어지거나(continuesAcross) 문장 중간에서 끊겼다(clauseContinues),
 *     뒤 쪽 첫 줄 번호가 앞 쪽 칸 목록의 다음 차례다(listContinues).
 *  2) 칸 조각 이어짐 — 한컴은 칸의 첫 조각에는 글이 없어도 클립을 깐다(편람 대비표 빈 시행규칙 칸). 앞 쪽 끝 행에서 시작한
 *     칸(또는 앞 쪽에서도 클립이 없던 칸)이 다음 쪽에 클립이 없으면 그 칸은 다음 쪽 첫 행 띠까지 이어진 것이다. 글 있는 열 쌍이
 *     하나뿐이고 새 칸 증거(앞 쪽 빈 칸 뒤의 글)가 없으면 행이 쪼개진 것으로 본다. 칸 안 문단 경계에서 쪽이 넘어가 글 증거가 없는
 *     행(편람 대비표 "…제1항 / ② 중앙행정기관…")을 여기서 잡는다. 쪽 넘김 후보를 HWPX 로 같은 칸인지 확인한 대조: 표 GT 한컴
 *     407쌍에서 이 조건 42건이 전부 쪼개진 행, 따로 뗀 법령 서식·별표 4세트(rhwp 변환 HWPX)에서 121건 중 새 행 2건.
 *     글 있는 열 쌍이 둘 이상이면 세로 병합 칸만 이어지고 행은 새로 시작하는 경우(시험기준표 "플라이애시 / 시멘트")와
 *     섞여 쓰지 않는다(아래 carriedSplit 의 두 예외). 위에서 내려온 세로 병합 칸이 클립 없이 넘어간 것은 새 행에서도 똑같아 증거가 아니다
 *  3) 괘선 없는 쪽 경계 — 두 조각 모두 칸 밑변마다 괘선을 긋는데 쪽 경계만 앞 조각 밑변·뒤 조각 윗변 괘선이 없다(한컴은 쪽을 넘는 칸의
 *     잘린 변에 테두리를 긋지 않는다). 법령 별표 272건 쪽 넘김 후보에서 이 모양 40건이 모두 쪼개진 행, 새 행 0건
 *     (군인연금법 유족 증명서류 "바. 「군인 재해보 / 상법」 …" 옆 "1. … 자녀인 경우 / 가. 군인등의 …")
 */
/** 문장 중간에서 끊긴 끝 어절 — 받침에 맞는 목적격 조사(받침 뒤 "을"·모음 뒤 "를" — "마을" 은 아니다)나 관형형·연결 어미(뒤에 서술어가 와야 하는 -어야 포함) */
const CLAUSE_OPEN_ENDING = /(?:하는|되는|하고|하며|하여|되어|되고|되며|이며|으며|어야|아야|여야)$/
const batchim = (ch: string): boolean => { const k = ch.charCodeAt(0) - 0xac00; return k >= 0 && k < 11172 && k % 28 !== 0 }
/**
 * 글 이어짐(문장) — 앞 쪽 칸 글이 문장 중간에서 끊기고 뒤 쪽 칸이 새 항목 머리가 아닌 한글로 시작한다. 가운데 정렬 칸은 끝줄이 오른끝에
 * 닿는지(continuesAcross)로 못 가려(규제영향분석서 정성분석 "…폐기 사실을 / 입력하므로 제도 도입에 따른…") 말 자체로 본다
 */
export function clauseContinues(u: IRCell, d: IRCell): boolean {
  const tail = flowText(u.text).trim().split(/\s+/).pop() ?? "", head = flowText(d.text).trim()
  if (!/^[가-힣]{2,}$/.test(tail) || !/^[가-힣]/.test(head) || startsNewItem(u.text, head)) return false
  const last = tail[tail.length - 1], before = tail[tail.length - 2]
  return (last === "을" && batchim(before)) || (last === "를" && !batchim(before)) || CLAUSE_OPEN_ENDING.test(tail)
}

/**
 * 수량 이어짐 — 앞 쪽 칸 글이 수량(숫자·%·단위)으로 끝나고 뒤 쪽 칸이 수량에만 붙는 비교 의존 명사("미만"·"이상"·"이하"·"초과")로 연다.
 * 좁은 칸에 가운데 정렬한 짧은 머리 칸은 끝줄이 칸을 채우지 않아 글 이어짐(continuesAcross)으로 못 가른다(대기환경보전법 기본부과금
 * 부과계수 "30%" / 다음 쪽 "미만"). 법령 별표·표·글 정답지 1,016 PDF 쪽 넘김 행 거절 342건 가운데 이 꼴은 그 한 건뿐이다
 */
export function quantityContinues(u: IRCell, d: IRCell): boolean {
  return /\d[\d,.]*\s*(?:%|[가-힣]{1,2})?$/.test(flowText(u.text).trim()) && /^(?:미만|이상|이하|초과)(?![가-힣])/.test(flowText(d.text).trim())
}

/**
 * 줄 넘침 — 앞 쪽 끝줄에 뒤 쪽 첫 어절을 붙이면 칸 폭을 넘는다(가운데 정렬이어도 그 어절은 그 줄에 못 들어가 줄이 바뀌었다). 좁은 칸의
 * 짧은 글은 새 칸 글과도 곧잘 들어맞아 홀로는 증거가 못 되고, 칸 조각 이어짐(carried)과 함께 볼 때만 쓴다
 * (양곡가공업자 처분기준 "영업정지 / 3개월" 57pt 칸, 선관위 자격증 "방송 / 통신" 40pt 칸)
 */
export function wordOverflows(u: IRCell, d: IRCell, x1: number, x2: number): boolean {
  const U = CELL_LINES.get(u)
  if (!U?.length || startsNewItem(u.text, d.text)) return false
  const last = U[U.length - 1], units = firstWordUnits(d.text)
  return units > 0 && last.r - last.l + units * (last.h || 10) > x2 - x1
}

/**
 * 목록 이어짐 — 뒤 쪽 칸 첫 줄의 항목 번호가 앞 쪽 칸 목록의 다음 차례다(같은 꼴의 마지막 번호 + 1). 칸 안 문단 경계에서 쪽이 넘어가
 * 글 이어짐 증거가 없는 행(진단기관 지정기준 "가. … 바. …" / 다음 쪽 "사. …", 직무교육기관 장비 "1) … 8) …" / "9) …")을 잡는다.
 * 앞 쪽 칸 목록은 번호가 둘 이상이거나 칸 첫 줄이 아닌 자리에서 시작해야 한다 — 행마다 항목 하나를 둔 표는 칸 첫 줄이 번호이고
 * 다음 행이 다음 번호로 시작한다(과태료 부과기준 "다. …" 행 다음 "라. …" 행)
 */
export function listContinues(u: IRCell, d: IRCell, multi = false): boolean {
  const head = itemMark(d.text.trim())
  if (!head) return false
  const marks = u.text.split("\n").map(l => itemMark(l.trim()))
  let last = -1, count = 0
  marks.forEach((m, i) => { if (m?.style === head.style) { last = i; count++ } })
  return last >= 0 && marks[last]!.n + 1 === head.n && (count >= 2 || (!multi && last > 0))
}

/** 뒤 쪽 첫 행에 글 있는 칸이 하나뿐이고 그 칸이 개조식 위계로 이어진다 — 다른 열에 새 글(이름표)이 오면 새 행이다 */
export function outlineOnly(pairs: Array<[Anchor, Anchor]>, cell: (a: Anchor) => IRCell): boolean {
  const filled = pairs.filter(([, d]) => hasContent(d.cell))
  return filled.length === 1 && outlineContinues(cell(filled[0][0]), cell(filled[0][1]))
}
