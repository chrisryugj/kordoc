/**
 * OCR 인식 문자열 후처리 — 한국 공문서 표기 관행 복원.
 *
 * PP-OCRv5 korean 인식기의 사전(11,945자)에는 공문서 글머리·표기 기호 일부가 없다
 * (○ U+25CB·△ U+25B3·◎·■·「」·【】 — 사전 실측). 모델은 사전 안의 닮은 글자로
 * 읽는다: ○ → 라틴 O(코퍼스 박스 단위 실측 145회)·o, △ → 증가 기호 ∆(29회).
 * 공문서에서 쓰이지 않는 쪽만 되돌린다 — 모호한 것(ㅇ 글머리는 실제 자모, 0 은
 * "0원" 같은 숫자)은 건드리지 않는다.
 *
 * 따옴표: 모델은 ‘ ’ 를 곧은 ' 로 읽는다(114회). 공문서 텍스트층은 둥근 따옴표가 압도적
 * (코퍼스 GT ‘’ 129 : ' 7 — 한컴 자동 고침) → 여닫음 문맥으로 둥근 따옴표를 복원한다.
 */

import type { Box } from "./crop.js"

/** 박스 텍스트 한 줄 후처리 (위치 독립 규칙) */
export function restoreSymbols(text: string, ringDecided = false): string {
  const korean = /[가-힣]/.test(text)
  let s = text
  // ○ 글머리: 줄 머리 O/o + (공백) + 한글 — 줄 머리 고리를 픽셀로 이미 정했으면(glyph-restore ring) 건너뛴다
  if (!ringDecided) s = s.replace(/^[Oo](?=\s?[가-힣])/, "○")
  // ○○ 자리표시(○○시·○○○ 과장): 라틴 글자와 붙지 않은 O 2개 이상이 한글과 (공백 하나 사이로) 이웃
  s = s.replace(/(?<![A-Za-z])O{2,}(?![A-Za-z])(?:(?<=[가-힣]\s?O+)|(?=\s?[가-힣]))/g, m => "○".repeat(m.length))
  // △ 감액 표시: 사전 밖 → ∆(U+2206)·그리스 Δ(U+0394) 로 읽힘
  s = s.replace(/[\u2206\u0394]/g, "△")
  // "(cid:NN)" 은 PDF 텍스트 추출기가 유니코드 없는 글리프에 쓰는 표기 — 인식기가 학습 자료에서 배워 티끌·가는
  // 막대 박스에 낸다(pcccr·rda-planfarm·yeosu 실측, 박스 5~16px). 인쇄된 글자일 수 없으니 지운다
  s = s.replace(/\(cid:\d*\)/g, "")
  // 직함 앞 "전(前)·현(現)" — 인식 사전에 前·現 이 없어 괄호만 남는다("트리셰 전()유럽중앙은행 총재", 금융안정 콘퍼런스 보도자료).
  // 낱말 머리에 홀로 선 전·현 뒤 빈 괄호만 채운다(속기록 "생기()되는" 같은 다른 한자 자리는 무엇인지 모르니 둔다)
  s = s.replace(/(^|[^가-힣])(전|현)\(\s?\)(?=\S)/g, (_, before: string, title: string) => `${before}${title}(${title === "전" ? "前" : "現"})`)
  // 리터 ℓ — 사전 밖이라 라틴 l 로 읽는다("200l*12월" → "200ℓ*12월", 고흥 예산서). 한글 줄의 숫자 바로 뒤 홑 l 만(코퍼스 텍스트층
  // 숫자 뒤 ℓ 70 : l 0)
  if (korean) s = s.replace(/(?<=\d)l(?![A-Za-z])/g, "ℓ")
  // 전화 기호 ☎ — 인식 사전 밖이라 라틴 글자 하나로 나온다("홍길동 과장(a750-2730)", 방통위 보도자료). 여는 괄호 바로 뒤 홑 라틴 글자에
  // 붙임표 든 전화번호가 이어질 때만("(G20)" 같은 괄호 속 낱말은 붙임표 번호가 아니다)
  // 붙여 쓴다(코퍼스 텍스트층 ☎ 뒤 숫자 292 : 공백 12)
  s = s.replace(/(?<=[(（])\s?[A-Za-z@&]\s?(?=(?:0\d{1,2}-)?\d{3,4}-\d{4}\b)/g, "☎")
  // 네모 친 번호를 "[②" 로 읽은 줄 머리 — 상자 왼 변을 여는 대괄호로 읽었다(농진청 성과계획 목차, 텍스트층은 ①②). 닫는 "]" 가 없는
  // 줄의 머리 "[" 바로 뒤가 원문자일 때만 지운다
  s = s.replace(/^\[(?=[①-⑳][^\]]*$)/, "")
  // 천분율 ‰ 은 사전 밖이라 "%。" 로 갈라 읽는다("(단위: 천분율‰)", 통계 간행물). 한글·숫자 바로 뒤 전각 마침표 。 는 마침표다(손글씨
  // 줄 "카드를。한"). 줄 머리 。 는 작은 원 글머리 자리라 둔다(고흥 예산서 "。사무실운영", 텍스트층 "ㅇ")
  s = s.replace(/%。/g, "‰")
  if (korean) s = s.replace(/(?<=[가-힣\d)])。/g, ".")
  return smartQuotes(dateDots(dateCommas(joinDigitGroups(maskedNumberDashes(s)))))
}

/**
 * 가린 번호(카드번호 "6784-13**-****-3068")의 붙임표를 밑줄로 읽은 것 — 별표 줄 사이 붙임표가 아래로 내려앉아 보여 "13**_****_3068"
 * 이 됐다(합성 영수증 12장 중 8장). 숫자·별표 무리 셋 이상이 밑줄·붙임표로 이어지고 별표가 든 무리만 고친다
 */
export function maskedNumberDashes(s: string): string {
  return s.replace(/(?<![\w*])[\d*]{2,}(?:[_-][\d*]{2,}){2,}(?![\w*])/g, m => (m.includes("*") ? m.replace(/_/g, "-") : m))
}

const MONTH = String.raw`(?:1[0-2]|0?[1-9])`, DAY = String.raw`(?:3[01]|[12]\d|0?[1-9])`
const pattern = (source: string) => new RegExp(source, "g")

const COMMA_DATE = pattern(String.raw`(?<![\d,.])((?:19|20)\d{2})(?!\s?\.\s?${MONTH}\s?\.)(\s?)[,.](\s?${MONTH})(\s?)[,.](?=\s?${DAY}(?![\d,]))`)
/**
 * 날짜 마침표를 쉼표로 읽은 것 — "2021, 12, 9" → "2021. 12. 9"(선거 사례집). 네 자리 연도 뒤 한두 자리 월·일만 —
 * 천 단위 쉼표는 늘 세 자리씩 끊기니("2,021") 숫자와 섞이지 않는다
 */
export function dateCommas(s: string): string {
  return s.replace(COMMA_DATE, "$1.$2$3.$4")
}

const TERM_DATE = String.raw`(?:[’‘']\d{2}|(?:19|20)\d{2})\. ?${MONTH}(?:\. ?${DAY})?`
const TERM_START = pattern(String.raw`(?<![\d.])${TERM_DATE}(?= ?[~∼～] ?${TERM_DATE}\.(?! ?\d))`)
const WEEKDAY_DATE = pattern(String.raw`(?<![\d,.])((?:19|20)\d{2})( ?\. ?| )(${MONTH} ?\. ?${DAY})\.?( ?)(?=\([월화수목금토일]\))`)
/**
 * 요일 붙은 날짜에서 빠진 마침표 — "2022. 3.3(목)" → "2022. 3.3.(목)", "2022 1.8.(토)" → "2022. 1.8.(토)"(선거 사례집).
 * 작은 마침표가 숫자·괄호에 붙어 사라진다. 공문서는 요일 앞 일자 뒤에 마침표를 찍는다(PDF 코퍼스 텍스트층 1,110 : 21)
 */
export function dateDots(s: string): string {
  // 물결 기간 앞 날짜의 빠진 끝점 — "’26.4~’26.12." → "’26.4.~’26.12.". 끝 날짜에 점이 있으면 앞 날짜도 찍는다(OCR 코퍼스 정답 물결 기간
  // 11 : 0, 작은 점이 물결에 붙어 사라진다). 붙임표 기간("2020.04.13 - 2020.11.30.")은 정답도 앞 점이 없어 그대로
  return s.replace(TERM_START, "$&.")
    .replace(WEEKDAY_DATE, (_, year: string, dot: string, day: string, space: string) => `${year}${dot === " " ? ". " : dot}${day}.${space}`)
}

/**
 * 천 단위 숫자 안의 끼어든 공백 제거 — 모델이 쉼표 뒤에 공백을 넣는다("385, 426"·"4,802, 164",
 * 예산서 표에서 수십 회 실측). 쉼표 앞이 1~3자리, 뒤가 정확히 3자리인 무리만 잇는다
 * ("1, 2, 3" 같은 목록·"10, 20명"은 뒤가 3자리가 아니라 그대로).
 */
export function joinDigitGroups(s: string): string {
  return s.replace(/(?<![\d,])\d{1,3}(?:, ?\d{3})+(?!\d)/g, m => m.replace(/ /g, ""))
}

/**
 * 곧은 따옴표 → 둥근 따옴표. 한 줄 안의 따옴표를 짝으로 보고 여닫음을 번갈아 준다 —
 * OCR 띄어쓰기가 불안정해("내에서'기록관리시스템'") 앞 글자가 공백인지로는 여는 자리를
 * 가를 수 없다. 개수가 홀수면(줄바꿈에 걸친 인용) 첫 따옴표가 여는 자리(줄 머리·공백·
 * 여는 괄호 뒤)가 아닐 때 닫는 것부터. 연도 생략 '24 는 짝에서 빼고 ’.
 */
export function smartQuotes(s: string): string {
  let out = s.replace(/(?<![\p{L}\p{N}])'(?=\d{2}(?!\d))/gu, "’")
  for (const [quote, open, close] of ["'‘’", '"“”']) {
    const parts = out.split(quote)
    const first = parts.length % 2 || /(?:^|[\s([{<「『【〈《‘“·,:])$/.test(parts[0]) ? 1 : 0
    out = parts.reduce((left, right, i) => left + (i % 2 === first ? open : close) + right)
  }
  return out
}

/** 점류만으로 된 조각 — 목차 리더·잡티(".", "..", "…", "·"). 단독으로는 뜻이 없다 */
export function isDotFragment(text: string): boolean {
  return /^[\s.\u00b7\u2024\u2025\u2026\u2027\u2219\u22c5\u318d]+$/.test(text)
}

type Placed = Box & { text: string; confidence: number }

/** 두 상자가 가로·세로로 겹친 길이 — 떨어져 있으면 0 이하 */
export const shareX = (a: Box, b: Box): number => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)
export const shareY = (a: Box, b: Box): number => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)
/** 두 상자를 감싼 상자 */
export function union(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y)
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y }
}
/** a 가 b 안에 통째로 드는가 */
export const inside = (a: Box, b: Box, slack = 2): boolean =>
  a.x >= b.x - slack && a.x + a.w <= b.x + b.w + slack && a.y >= b.y - slack && a.y + a.h <= b.y + b.h + slack
/** 같은 줄인가 — 세로 중심 차가 큰 쪽 높이의 절반 이하 */
export const sameLine = (a: Box, b: Box): boolean => Math.abs(2 * a.y + a.h - 2 * b.y - b.h) <= Math.max(a.h, b.h)
/** 리더 가장자리에 따로 검출된 점·쌍점 잡티 박스("행정지원국 [:] [… 419]") */
export const isLeaderJunk = (o: { text: string }): boolean => /^[\s.:·•…]+$/.test(o.text)
/** 가장 왼쪽 아이템 */
export const leftmost = <T extends Box>(items: T[]): T | undefined => [...items].sort((a, b) => a.x - b.x)[0]

/** 같은 줄에서 it 에 가장 가까운 왼쪽(또는 오른쪽) 이웃. 상자끼리 slack 까지 겹쳐도 이웃이고, 지운 것과 잡티는 건너뛴다 */
export function neighbor<T extends Placed>(items: T[], gone: Set<T>, it: T, toLeft: boolean, slack: (o: T) => number = () => 2): T | undefined {
  const gap = (o: T) => (toLeft ? it.x - o.x - o.w : o.x - it.x - it.w)
  return items.filter(o => o !== it && !gone.has(o) && sameLine(o, it) && !isLeaderJunk(o) && gap(o) >= -slack(o)).sort((a, b) => gap(a) - gap(b))[0]
}

/** 오른쪽 아이템의 자리와 신뢰도를 왼쪽 아이템에 합친다. x = 합친 왼쪽 끝 */
export function absorb(left: Placed, right: Placed, text: string, x: number): void {
  const box = union(left, right)
  Object.assign(left, box, { text, x, w: box.x + box.w - x, confidence: Math.min(left.confidence, right.confidence) })
}

/**
 * 목차 한 줄 잇기. 텍스트층은 목차 줄을 리더 글자까지 한 아이템("제목 ······ 12")으로 주는데, 검출기는 리더
 * 가운데를 비워 [제목 ···] [··· 12] 두 박스로 낸다. 그러면 줄마다 큰 틈이 생겨 클러스터 표 감지가 목차·머리
 * 영역을 표로 잡고, 그 뒤 2단 본문을 줄 단위로 섞어 읽었다(assembly-minutes-1179 1면 — 목차 쪽번호 하나를 더
 * 제대로 읽자 표 감지가 발화). 엔진이 박스 끝에서 확인한 리더 점(ends: lead = 박스가 점으로 시작, trail = 점으로
 * 끝남)이 마주 보는 같은 줄 가장 가까운 이웃과 "제목 … 12" 한 아이템으로 합친다.
 */
export function joinLeaderItems<T extends Placed>(items: T[], ends: Map<T, { lead: boolean; trail: boolean }>): T[] {
  const gone = new Set<T>()
  /** it 을 한쪽 이웃과 잇고 그 사이 잡티를 지운다. 이웃이 toc 에 든 줄이면 그대로 둔다 */
  const join = (it: T, toLeft: boolean, toc: T[] = []) => {
    // Detection boxes include padding. Adjacent words can overlap by a fraction
    // of a line height even when their text does not overlap.
    const pageNumber = toLeft && ends.get(it)?.lead && /^…\s*\d{1,4}$/.test(it.text)
    const other = neighbor(items, gone, it, toLeft, o => (pageNumber ? Math.max(2, Math.min(o.h, it.h, o.w / 2, it.w / 2) * 0.5) : 2))
    if (!other || toc.includes(other)) return
    const [left, right] = toLeft ? [other, it] : [it, other]
    for (const o of items) {
      const mid = o.x + o.w / 2
      if (isLeaderJunk(o) && sameLine(o, left) && mid >= left.x + left.w - left.h && mid <= right.x + right.h) gone.add(o)
    }
    // 리더 가장자리에 걸친 점·쌍점 조각은 리더의 일부다("행정지원국 : … 419", "보건소·• … 561")
    absorb(left, right, `${left.text.replace(/[\s.:·•…]+$/, "")} … ${right.text.replace(/^[\s.:·•…]+/, "")}`, Math.min(left.x, right.x))
    gone.add(right)
    // 이은 줄의 오른쪽 끝은 이제 right 의 끝이다. 거기가 리더일 때만 더 잇는다 — 두 단 목차에서 쪽번호 뒤 옆 단 글까지 붙었다
    const trail = !!ends.get(right)?.trail
    if (toLeft) ends.set(left, { lead: !!ends.get(left)?.lead, trail })
    else if (trail) join(left, false)
  }
  // 오른쪽부터 — 쪽번호 쪽("… 12")을 왼쪽 이웃에 붙이고, 제목 쪽("제목 …")은 오른쪽 이웃을 당겨 붙인다
  for (const it of [...items].sort((a, b) => b.x - a.x)) if (!gone.has(it) && ends.get(it)?.lead) join(it, true)
  for (const it of [...items].sort((a, b) => a.x - b.x)) if (!gone.has(it) && ends.get(it)?.trail) join(it, false)
  // 리더 점을 못 찾은 목차 줄 — 잡음·흐림에 점이 덜 잡히면 몇 줄만 [제목][쪽번호] 두 아이템으로 남고, 이어진 줄들 사이의
  // 그 두 줄이 클러스터 표를 불러 목차 전체를 칸에 섞었다(archives-record-duty 잡음 σ12: 29줄 중 3줄). 같은 쪽에서 리더로
  // 이은 줄 둘 이상과 오른쪽 끝(쪽번호 열)이 맞는 숫자 아이템은 쪽번호로 보고 같은 줄 왼쪽 이웃과 잇는다
  const toc = items.filter(it => !gone.has(it) && /\s…\s\d{1,4}$/.test(it.text))
  for (const it of items) {
    if (gone.has(it) || toc.includes(it) || !/^[\s.:·…]*\d{1,4}$/.test(it.text)) continue
    if (toc.filter(t => Math.abs(t.x + t.w - it.x - it.w) <= Math.max(t.h, it.h)).length > 1) join(it, true, toc)
  }
  return items.filter(it => !gone.has(it))
}

/**
 * 남의 박스 안에 통째로 든 작은 조각 — 검출기가 이미 읽은 글자의 획 하나를 따로 잡아 읽은 것("업" 아래 ㅂ → "D", "여건" 안 점 → "‘",
 * 함평 목차). 박스가 다른 박스 안에(2px 여유) 들고 높이가 그 박스의 60% 이하이며 신뢰도가 더 낮으면 버린다
 */
export function dropNestedFragments<T extends Box & { confidence: number }>(items: T[], above = (a: number, b: number) => a > b): T[] {
  return items.filter(a => !items.some(b => a.h <= b.h * 0.6 && inside(a, b) && above(b.confidence, a.confidence)))
}

/**
 * 이웃 인지 ○ 복원 — 글머리 ○ 가 제 박스로 떨어져 "O" 한 글자로 읽힌 경우,
 * 같은 줄 바로 오른쪽(글자 높이 3배 이내) 박스가 한글로 시작하면 ○.
 */
export function restoreBulletItems<T extends Box & { text: string }>(items: T[]): void {
  for (const it of items) {
    if (!/^[Oo]$/.test(it.text)) continue
    const next = leftmost(items.filter(o => o !== it && o.x >= it.x + it.w * 0.5 && o.x - it.x - it.w <= it.h * 3 && sameLine(o, it)))
    if (next && /^\s*[가-힣]/.test(next.text)) it.text = "○"
  }
}
