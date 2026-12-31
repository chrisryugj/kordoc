/**
 * 표 칸 글에서 문단·글 한 단위로는 안 보이는 번호 찾기: 칸을 넘는 번호(crossCellPii)와 한 칸 안에서 줄이 바뀐 번호(brokenPii).
 * HWPX·HWP 파일 수술, 미리보기 글, 결과 마크다운, 재검사가 같은 함수를 쓴다.
 */
import { normalizeForDetect, type RedactHit, type RedactRule } from "./redact.js"
import { isIdHead } from "./redact-table.js"
import { addLiterals, findPii, type ScrubCtx } from "./redact-scrub.js"

/** 번호 종류 라벨. 칸을 넘는 번호를 받으려면 그 행에 있어야 한다 (이름·주소·이메일은 칸을 이어 찾지 않는다) */
const ROW_LABELS: Partial<Record<RedactRule, RegExp>> = {
  rrn: /주민|외국인|등록\s*번호/, phone: /전화|휴대\s*(?:폰|번호)|핸드폰|연락처|팩스|tel|phone|mobile|fax/i,
  account: /계좌|은행|입금|account/i, card: /카드|card/i, brn: /사업자/, crn: /법인/,
  passport: /여권|passport/i, driver: /면허|driver/i,
}

/** 번호를 둘로 나눈 열의 머리("뒷자리"·"(앞)"). 번호 이름이 든 머리 옆이면 그 번호의 나머지다. 주민번호는 생년월일을 맞춰 보므로 "앞자리 | 뒷자리" 만으로도 받는다.
 *  종전엔 "주민등록번호 | 뒷자리" 로 열을 나눈 명단의 뒷자리가 그대로 남았다 */
const PART_HEAD_RE = /^\s*[(（]?\s*(?:앞|뒤|뒷)\s*(?:자리|번호)?\s*[)）]?\s*$/

/** 표 칸 하나. gaps: text 안의 가상 구분자(문단 사이·강제 줄바꿈 등 원문에 없는 한 글자) 자리, header: 열 머리 글(redact-table.ts) */
export interface RowCell { text: string; gaps?: readonly number[]; header?: string }

/** 한 글자 칸이 이만큼 이어지면 번호를 한 칸에 한 글자씩 적는 서식으로 본다 (주민등록번호 14칸·사업자등록번호 12칸) */
const BOX_RUN = 5

/**
 * 표 한 행의 칸 글을 공백 하나로 이어(cells.join(" ")) 칸 경계를 넘는 번호만 찾는다. 양식은 주민등록번호 앞·뒤, 전화
 * 국번·번호를 칸을 나눠 받아("| 주민등록번호 | 900101 | - | 1234567 |") 칸마다 보면 번호 모양이 아니다. 숫자 칸이
 * 이어진 표(예산서 "○ 휴대용무전기 | 1600 | 1600") 오탐을 막으려고 번호 종류 라벨이 번호 밖의 짧은 칸(라벨 칸)이거나
 * 번호 첫 칸의 번호 앞 글일 때, 또는 번호가 걸친 열의 머리가 그 종류일 때만 받는다("주민등록번호(앞) | 주민등록번호(뒤)").
 * 한 글자짜리 칸이 이어진 구간("9 | 0 | 0 | 1 | …")은 빈칸 없이 잇는다. index 는 공백 하나로 이은 글 기준.
 * 한 글자 칸과 "-" 칸은 통계표와 모양이 같다: 빈 값을 "-" 로 적은 "농협은행 | 1523 | - | 2045 | - | 3312" 와 달마다 한 자리 건수
 * 열두 칸이 계좌로 지워졌다. 생년월일을 맞춰 보는 주민번호 말고는 번호 이름으로 끝나는 칸·머리만 라벨로 본다. 지역번호 없는 전화("345-6789")는
 * 칸을 넘어 찾지 않는다: "전화 | 3 | 2 | 1 | 5 | - | 2 | 9 | 8 | 4" 와 갈리지 않는다
 */
export function crossCellPii(row: ReadonlyArray<string | RowCell>, ctx: ScrubCtx): RedactHit[] {
  if (row.length < 2) return []
  const cells = row.map((c) => (typeof c === "string" ? c : c.text))
  const headers = row.map((c) => (typeof c === "string" ? undefined : c.header))
  // 라벨이 행에도 열 머리에도 없는 종류는 찾아도 버린다: 숫자뿐인 통계표 행은 탐지를 돌리지 않는다
  const numeric = ctx.rules.filter((r) => ROW_LABELS[r] && (cells.some((c) => ROW_LABELS[r]!.test(c)) || headers.some((h) => h && (ROW_LABELS[r]!.test(h) || (r === "rrn" && PART_HEAD_RE.test(h))))))
  if (!numeric.length) return []
  const starts: number[] = []
  let text = ""
  for (const c of cells) { if (starts.length) text += " "; starts.push(text.length); text += c }
  const cellOf = (i: number): number => { let k = starts.length - 1; while (starts[k] > i) k--; return k }
  // 한 글자 칸 구간은 칸 사이 공백을 뺀 글로 본다 (at: 그 글 자리 → text 자리)
  const box = cells.map((c) => c.trim().length <= 1)
  let view = text
  let at: number[] | null = null
  for (let i = 0; i < cells.length; i++) {
    let j = i
    while (j < cells.length && box[j]) j++
    if (j - i >= BOX_RUN) {
      at ??= Array.from(text, () => 1)
      for (let k = starts[i]; k < starts[j - 1] + cells[j - 1].length; k++) if (text[k] === " ") at[k] = 0
    }
    if (j > i) i = j
  }
  if (at) {
    const on = at
    at = []
    for (let k = 0; k < text.length; k++) if (on[k]) at.push(k)
    view = at.map((k) => text[k]).join("")
  }
  const back = (k: number): number => (at ? at[k] : k)
  const unit: ScrubCtx = { ...ctx, rules: numeric, literals: [], found: undefined }
  const hits = findPii(view, unit, headers.some(Boolean) ? (k) => headers[cellOf(back(k))] : undefined)
  return hits.flatMap((h) => {
    const start = back(h.index), end = back(h.index + h.length - 1) + 1
    const first = cellOf(start), last = cellOf(end - 1)
    if (first === last || (h.rule === "phone" && /^[2-9]/.test(normalizeForDetect(text[start])))) return []
    const boxed = end - start > h.length && h.rule !== "rrn"
    const dashed = (h.rule === "account" || h.rule === "card" || h.rule === "driver") && text.slice(start, end).includes("-")
    const label = { test: (t: string): boolean => ROW_LABELS[h.rule]!.test(t) && (!(boxed || dashed) || (isIdHead(t) && (!boxed || h.rule === "phone" || /번\s*호|no\.?$/i.test(t)))) }
    const heads = headers.slice(first, last + 1).filter(Boolean) as string[]
    if (!label.test(text.slice(starts[first], start).replace(/[\s:：]+$/, ""))
      && !cells.some((c, i) => (i < first || i > last) && c.trim().length <= 15 && label.test(c))
      && !(heads.length > 0 && heads.every((t) => t.length <= 40 && (label.test(t) || PART_HEAD_RE.test(t))) && (h.rule === "rrn" || heads.some((t) => label.test(t))))) return []
    if (!at) return [h]
    const chars = text.slice(start, end).split("")
    for (let k = 0; k < h.length; k++) if (h.masked[k] !== view[h.index + k]) chars[back(h.index + k) - start] = ctx.maskChar
    return [{ rule: h.rule, masked: chars.join(""), index: start, length: end - start }]
  })
}

/** 줄 끝·줄 머리가 전자우편 한가운데 ("hong.⏎gildong@", "gildong@korea⏎.kr") */
const MAIL_JOINT_RE = /[._%+\-@]$/
const MAIL_LABEL_RE = /(?:tel|fax|mail|mobile|hp)\.$/i

/**
 * 한 칸(또는 한 문단) 안에서 줄이 바뀐 번호. 좁은 칸에 Enter 나 강제 줄바꿈으로 나눠 적은 "900101-⏎1234568"·"gildong@⏎korea.kr" 은
 * 문단마다 보면 번호가 아니고, 이어 보고도 한 칸 안이라는 까닭으로 버려서 그대로 남았다.
 * 1) 가상 구분자를 빈칸으로 본 글에서 구분자를 넘는 것: 한 줄에 적은 "900101- 1234568" 과 같은 기준이다. 하이픈 없이 줄만 바뀐 주민번호·카드
 *    모양은 이름표가 있을 때만: 연도 네 줄("2010⏎2011⏎2012⏎2013")이 열에 하나꼴로 카드 검사식을 통과하고, 금액 두 줄도 생년월일 꼴이 된다
 * 2) 구분자를 뺀 글("010-23⏎45-6789"): 이름표가 있거나 하이픈·@ 가 든 값일 때만. 줄마다 따로 적은 숫자가 붙어 번호로 보이지 않게.
 *    은행·입금은 번호 이름이 아니다("국민은행 | 12345⏎67890" 은 두 줄로 적은 건수)
 * 3) 열 머리가 번호 종류를 말하는 칸은 줄이 바뀌지 않았어도 머리 문맥으로 다시 본다. 본문 마크다운에 안 나오는 표(머리말·숨은 설명)의
 *    값은 리터럴로 오지 않는다
 * 4) 본문에서 찾은 값이 줄을 넘은 것(brokenLiterals)
 * left 는 왼쪽 칸 글(라벨), index 는 cell.text 기준
 */
export function brokenPii(cell: RowCell, left: string, ctx: ScrubCtx): RedactHit[] {
  const gaps = cell.gaps ?? []
  const header = cell.header
  const headed = header !== undefined && isIdHead(header)
  const lits = brokenLiterals(cell.text, gaps, ctx)
  if ((!gaps.length && !headed) || !/\d|@/.test(normalizeForDetect(cell.text))) return lits
  const rules = ctx.rules.filter((r) => ROW_LABELS[r] || r === "email")
  if (!rules.length) return lits
  const unit: ScrubCtx = { ...ctx, rules, literals: [], found: undefined }
  const head = left ? `${left.slice(-40)} | ` : ""
  /** 앞말을 붙여 찾고 자리를 cell.text 로 되돌린다 (at: 찾은 글 자리 → cell.text 자리) */
  const look = (text: string, at?: readonly number[]): RedactHit[] => findPii(head + text, unit, header ? () => header : undefined).filter((h) => h.index >= head.length).map((h) => {
    const s = h.index - head.length
    if (!at) return { ...h, index: s }
    const start = at[s], end = at[s + h.length - 1] + 1
    const chars = cell.text.slice(start, end).split("")
    for (let k = 0; k < h.length; k++) if (h.masked[k] !== text[s + k]) chars[at[s + k] - start] = ctx.maskChar
    return { rule: h.rule, masked: chars.join(""), index: start, length: end - start }
  })
  const crossing = (h: RedactHit): number | undefined => gaps.find((g) => g >= h.index && g < h.index + h.length)
  const valueOf = (h: RedactHit): string => normalizeForDetect(cell.text.slice(h.index, h.index + h.length))
  /** 열 머리·왼쪽 칸이 그 번호의 이름이거나 같은 칸 앞말에 이름표가 있나 */
  const labelled = (h: RedactHit): boolean => {
    const label = h.rule === "account" ? /계\s*좌|account/i : ROW_LABELS[h.rule]
    return !!label && ([header ?? "", left].some((t) => label.test(t) && (h.rule === "rrn" || isIdHead(t))) || label.test(cell.text.slice(0, h.index)))
  }
  const spaced = look(cell.text).filter((h) => (h.rule !== "card" && h.rule !== "rrn") || crossing(h) === undefined || valueOf(h).includes("-") || labelled(h))
  const out = spaced.filter((h) => headed || crossing(h) !== undefined)
  if (!gaps.length) return out
  const drop = new Set(gaps)
  const at: number[] = []
  for (let i = 0; i < cell.text.length; i++) if (!drop.has(i)) at.push(i)
  for (const h of look(at.map((i) => cell.text[i]).join(""), at)) {
    const g = crossing(h)
    if (g === undefined) continue
    const overlap = spaced.filter((o) => h.index < o.index + o.length && o.index < h.index + h.length)
    if (overlap.length > 0) {
      // 한 줄 안에서 이미 찾은 전자우편은 앞줄이 그 주소의 앞부분일 때만 늘린다 ("E-mail⏎hong@…" 의 앞줄은 이름표)
      const before = cell.text.slice(Math.max(0, g - 8), g)
      if (h.rule !== "email" || overlap.some((o) => crossing(o) !== undefined) || !MAIL_JOINT_RE.test(before) || MAIL_LABEL_RE.test(before)) continue
    } else if (!(h.rule !== "account" && /[-@]/.test(valueOf(h))) && !labelled(h)) continue
    out.push(h)
  }
  return [...out, ...lits].sort((a, b) => a.index - b.index)
}

/**
 * 줄이 갈린 자리(gaps: text 안의 빈칸으로 적은 문단 사이·강제 줄바꿈)를 넘는, 본문에서 찾은 값. "서울 광진구 자양로⏎117" 처럼 어느 줄도 혼자서는
 * 주소가 아니어서 문단마다 보면 남는다. 본문 값은 줄을 이은 꼴로도 온다(literalsFromMarkdown)
 */
export function brokenLiterals(text: string, gaps: readonly number[], ctx: ScrubCtx): RedactHit[] {
  if (!gaps.length) return []
  return addLiterals(text, [], ctx).filter((h) => gaps.some((g) => g >= h.index && g < h.index + h.length))
}
