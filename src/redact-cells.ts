/**
 * 표 칸 글에서 문단·글 한 단위로는 안 보이는 번호 찾기: 칸을 넘는 번호(crossCellPii)와 한 칸 안에서 줄이 바뀐 번호(brokenPii).
 * HWPX·HWP 파일 수술, 미리보기 글, 결과 마크다운, 재검사가 같은 함수를 쓴다.
 */
import { normalizeForDetect, type RedactHit, type RedactRule } from "./redact.js"
import { findPii, type ScrubCtx } from "./redact-scrub.js"

/** 번호 종류 라벨. 칸을 넘는 번호를 받으려면 그 행에 있어야 한다 (이름·주소·이메일은 칸을 이어 찾지 않는다) */
const ROW_LABELS: Partial<Record<RedactRule, RegExp>> = {
  rrn: /주민|외국인|등록\s*번호/, phone: /전화|휴대\s*(?:폰|번호)|핸드폰|연락처|팩스|tel|phone|mobile|fax/i,
  account: /계좌|은행|입금|account/i, card: /카드|card/i, brn: /사업자/, crn: /법인/,
  passport: /여권|passport/i, driver: /면허|driver/i,
}

/** 표 칸 하나. gaps: text 안의 가상 구분자(문단 사이·강제 줄바꿈 등 원문에 없는 한 글자) 자리 */
export interface RowCell { text: string; gaps?: readonly number[] }

/**
 * 표 한 행의 칸 글을 공백 하나로 이어(cells.join(" ")) 칸 경계를 넘는 번호만 찾는다. 양식은 주민등록번호 앞·뒤, 전화
 * 국번·번호를 칸을 나눠 받아("| 주민등록번호 | 900101 | - | 1234567 |") 칸마다 보면 번호 모양이 아니다. 숫자 칸이
 * 이어진 표(예산서 "○ 휴대용무전기 | 1600 | 1600") 오탐을 막으려고 번호 종류 라벨이 번호 밖의 짧은 칸(라벨 칸)이거나
 * 번호 첫 칸의 번호 앞 글일 때만 받는다. index 는 이어 붙인 글 기준
 */
export function crossCellPii(cells: readonly string[], ctx: ScrubCtx): RedactHit[] {
  if (cells.length < 2) return []
  const starts: number[] = []
  let text = ""
  for (const c of cells) { if (starts.length) text += " "; starts.push(text.length); text += c }
  const cellOf = (i: number): number => { let k = starts.length - 1; while (starts[k] > i) k--; return k }
  const numeric = ctx.rules.filter((r) => ROW_LABELS[r])
  if (!numeric.length) return []
  return findPii(text, { ...ctx, rules: numeric, literals: [], found: undefined }).filter((h) => {
    const first = cellOf(h.index), last = cellOf(h.index + h.length - 1)
    if (first === last) return false
    const label = ROW_LABELS[h.rule]!
    return label.test(text.slice(starts[first], h.index)) ||
      cells.some((c, i) => (i < first || i > last) && c.trim().length <= 15 && label.test(c))
  })
}

/** 줄 끝·줄 머리가 전자우편 한가운데 ("hong.⏎gildong@", "gildong@korea⏎.kr") */
const MAIL_JOINT_RE = /[._%+\-@]$/
const MAIL_LABEL_RE = /(?:tel|fax|mail|mobile|hp)\.$/i

/**
 * 한 칸(또는 한 문단) 안에서 줄이 바뀐 번호. 좁은 칸에 Enter 나 강제 줄바꿈으로 나눠 적은 "900101-⏎1234568"·"gildong@⏎korea.kr" 은
 * 문단마다 보면 번호가 아니고, 이어 보고도 한 칸 안이라는 까닭으로 버려서 그대로 남았다.
 * 1) 가상 구분자를 빈칸으로 본 글에서 구분자를 넘는 것: 한 줄에 적은 "900101- 1234568" 과 같은 기준이라 라벨 조건이 없다
 * 2) 구분자를 뺀 글("010-23⏎45-6789"): 이름표가 있거나 하이픈·@ 가 든 값일 때만. 줄마다 따로 적은 숫자가 붙어 번호로 보이지 않게
 * left 는 왼쪽 칸 글(라벨), index 는 cell.text 기준
 */
export function brokenPii(cell: RowCell, left: string, ctx: ScrubCtx): RedactHit[] {
  const gaps = cell.gaps
  if (!gaps?.length || !/\d|@/.test(normalizeForDetect(cell.text))) return []
  const rules = ctx.rules.filter((r) => ROW_LABELS[r] || r === "email")
  if (!rules.length) return []
  const unit: ScrubCtx = { ...ctx, rules, literals: [], found: undefined }
  const head = left ? `${left.slice(-40)} | ` : ""
  /** 앞말을 붙여 찾고 자리를 cell.text 로 되돌린다 (at: 찾은 글 자리 → cell.text 자리) */
  const look = (text: string, at?: readonly number[]): RedactHit[] => findPii(head + text, unit).filter((h) => h.index >= head.length).map((h) => {
    const s = h.index - head.length
    if (!at) return { ...h, index: s }
    const start = at[s], end = at[s + h.length - 1] + 1
    const chars = cell.text.slice(start, end).split("")
    for (let k = 0; k < h.length; k++) if (h.masked[k] !== text[s + k]) chars[at[s + k] - start] = ctx.maskChar
    return { rule: h.rule, masked: chars.join(""), index: start, length: end - start }
  })
  const crossing = (h: RedactHit): number | undefined => gaps.find((g) => g >= h.index && g < h.index + h.length)
  const spaced = look(cell.text)
  const out = spaced.filter((h) => crossing(h) !== undefined)
  const drop = new Set(gaps)
  const at: number[] = []
  for (let i = 0; i < cell.text.length; i++) if (!drop.has(i)) at.push(i)
  for (const h of look(at.map((i) => cell.text[i]).join(""), at)) {
    const g = crossing(h)
    if (g === undefined) continue
    const value = normalizeForDetect(cell.text.slice(h.index, h.index + h.length))
    const overlap = spaced.filter((o) => h.index < o.index + o.length && o.index < h.index + h.length)
    if (overlap.length > 0) {
      // 한 줄 안에서 이미 찾은 전자우편은 앞줄이 그 주소의 앞부분일 때만 늘린다 ("E-mail⏎hong@…" 의 앞줄은 이름표)
      const before = cell.text.slice(Math.max(0, g - 8), g)
      if (h.rule !== "email" || overlap.some((o) => crossing(o) !== undefined) || !MAIL_JOINT_RE.test(before) || MAIL_LABEL_RE.test(before)) continue
    } else if (!(h.rule !== "account" && /[-@]/.test(value)) && !ROW_LABELS[h.rule]?.test(`${left} ${cell.text.slice(0, h.index)}`)) continue
    out.push(h)
  }
  return out.sort((a, b) => a.index - b.index)
}
