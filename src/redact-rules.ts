/**
 * redact 룰 정의 — 룰별 정규식 변형·검증기(생년월일 세기·Luhn·사업자/법인 체크섬·전화 국번)·라벨 사전.
 * 엔진(정규화·겹침 처리·마스킹·마크다운 표 문맥)은 redact.ts. 룰별 근거·오탐 실측은 bench/redact-bench.mjs.
 */

import type { RedactRule } from "./redact.js"
import { localPhoneOk } from "./redact-local-phone.js"
import { ADDRESS_VARIANTS } from "./redact-address.js"
import { NAME_VARIANTS } from "./redact-name.js"

/**
 * 룰 우선순위 (앞이 높음). crn 을 rrn 앞에 — 법인 라벨이 붙은 6-7 번호는 법인번호로.
 * email 을 번호 룰들 앞에(로컬파트 숫자 오탐 방지), card·brn 을 phone·account 앞에,
 * driver 를 account 앞에(면허번호 12자리 4그룹이 계좌 패턴에 포섭됨).
 * 주소·인명(opt-in)은 번호 뒤 — 번호가 먼저 자리를 잡고, 도로명이 사람 이름("세종대로")과 겹치면 주소가 이긴다.
 */
export const RULE_PRIORITY: readonly RedactRule[] = [
  "crn", "rrn", "email", "card", "brn", "phone", "driver", "passport", "account", "ip", "address", "name",
]

// ─── 검증기 ───────────────────────────────────────────

/** Luhn 체크섬 (카드번호) */
function luhnValid(digits: string): boolean {
  let sum = 0
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48
    if (i % 2 === 1) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
  }
  return sum % 10 === 0
}

const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

/**
 * 주민·외국인등록번호 앞 6자리 생년월일 검증 — 성별 자리로 세기를 정한다
 * (1·2·5·6 → 1900년대, 3·4·7·8 → 2000년대). 2000년대생은 올해를 넘지 못한다.
 */
function birthdateValid(front6: string, genderDigit: string): boolean {
  const yy = Number(front6.slice(0, 2))
  const mm = Number(front6.slice(2, 4))
  const dd = Number(front6.slice(4, 6))
  if (mm < 1 || mm > 12 || dd < 1) return false
  const g = Number(genderDigit)
  const year = (g === 3 || g === 4 || g === 7 || g === 8 ? 2000 : 1900) + yy
  if (year > new Date().getFullYear()) return false
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const max = mm === 2 ? (leap ? 29 : 28) : DAYS_IN_MONTH[mm - 1]
  return dd <= max
}

/** 사업자등록번호 체크섬 (국세청 공개 가중치 1,3,7,1,3,7,1,3,5) */
function brnChecksumValid(d: string): boolean {
  const w = [1, 3, 7, 1, 3, 7, 1, 3, 5]
  let sum = 0
  for (let i = 0; i < 9; i++) sum += w[i] * (d.charCodeAt(i) - 48)
  sum += Math.floor(((d.charCodeAt(8) - 48) * 5) / 10)
  return (10 - (sum % 10)) % 10 === d.charCodeAt(9) - 48
}

/** 법인등록번호 체크섬 (가중치 1,2 반복, 모듈러 10) */
function crnChecksumValid(d: string): boolean {
  let sum = 0
  for (let i = 0; i < 12; i++) sum += (i % 2 === 0 ? 1 : 2) * (d.charCodeAt(i) - 48)
  return (10 - (sum % 10)) % 10 === d.charCodeAt(12) - 48
}

const digitsOf = (s: string): string => s.replace(/\D/g, "")
/** 같은 숫자 반복(0000…, 1111…) — 서식 예시·자리표시자 */
const allSameDigit = (d: string): boolean => d.length > 0 && /^(\d)\1*$/.test(d)

// ─── 라벨 문맥 ────────────────────────────────────────

export type Ctx = "rrn" | "crn" | "brn" | "account" | "card" | "phone" | "passport" | "driver" | "ip" | "other"

/**
 * 라벨 사전. 값 앞 창(현재 셀 + 왼쪽 셀, 태그 제거 후 40자, 앞선 값 뒤부터)에 있는 라벨 유형 **집합**이
 * 문맥이다. "주민등록번호(법인등록번호)"처럼 한 칸에 두 라벨이 붙은 서식은 둘 다 문맥이 된다 — 모호하면
 * 가리는 쪽(주민번호)으로 판정한다. "other" 는 PII 가 아닌 식별번호 라벨(출원번호·과제번호·ISBN·예산과목…).
 */
const LABELS: ReadonlyArray<readonly [Ctx, RegExp]> = [
  ["crn", /법\s*인\s*(?:등\s*록\s*)?번\s*호/g],
  ["rrn", /주\s*민\s*(?:등\s*록\s*)?번\s*호|주\s*민\s*등\s*록|외\s*국\s*인\s*(?:등\s*록\s*)?번\s*호|거\s*소\s*신\s*고\s*번\s*호|생\s*년\s*월\s*일|resident\s*registration|\bRRN\b/gi],
  ["brn", /사\s*업\s*자\s*(?:등\s*록\s*)?번\s*호|고\s*유\s*번\s*호|business\s*registration/gi],
  ["account", /계\s*좌|예\s*금\s*주|입\s*금|은\s*행|뱅\s*크|농\s*협|신\s*협|수\s*협|우\s*체\s*국|금\s*고|bank\s*account|account\s*(?:no|number)/gi],
  ["card", /카\s*드|credit\s*card|card\s*(?:no|number)/gi],
  ["phone", /전\s*화|연\s*락\s*처|휴\s*대|핸\s*드\s*폰|팩\s*스|☎|☏|콜\s*센\s*터|고\s*객\s*센\s*터|대\s*표\s*번\s*호|상\s*담|문\s*의|\b(?:tel|fax|mobile|phone|h\.?p|ARS)\b/gi],
  ["passport", /여\s*권|passport/gi],
  ["driver", /운\s*전\s*면\s*허|면\s*허\s*번\s*호|driver'?s?\s*licen[cs]e/gi],
  ["ip", /\bIP\b|아\s*이\s*피/g],
  ["other", /출\s*원\s*번\s*호|과\s*제\s*번\s*호|사\s*업\s*번\s*호|접\s*수\s*번\s*호|민\s*원\s*번\s*호|신\s*청\s*번\s*호|문\s*서\s*번\s*호|관\s*리\s*번\s*호|주\s*문\s*번\s*호|일\s*련\s*번\s*호|발\s*간\s*등\s*록|등\s*록\s*번\s*호\s*\(\s*기\s*록|ISBN|ISSN|예\s*산|과\s*목|코\s*드|모\s*델|제\s*품|부\s*품|시\s*리\s*얼|serial|model|\bS\/N\b|바\s*코\s*드|기\s*록\s*물|사\s*건\s*번\s*호/gi],
]

/** 셀 경계 — GFM 파이프(이스케이프 제외)와 HTML 셀 닫는 태그 */
const CELL_SEP_RE = /(?<!\\)\||<\/t[dh]>/gi
/** 앞선 값 — 창 안에서 이 뒤부터만 본다 (앞 값의 라벨이 뒤 값으로 번지지 않게) */
const PREV_VALUE_RE = /\d[\d\-.\s]{4,}\d/g

/** 텍스트 안 라벨 유형 집합 */
export function labelsIn(s: string): Set<Ctx> {
  const out = new Set<Ctx>()
  for (const [ctx, re] of LABELS) {
    re.lastIndex = 0
    if (re.test(s)) out.add(ctx)
  }
  return out
}

/** 매치 앞 문맥 라벨 집합 — 현재 셀 + 바로 왼쪽 셀, 태그 제거 후 40자, 앞선 값 뒤부터 */
export function labelsBefore(norm: string, start: number): Set<Ctx> {
  let win = norm.slice(Math.max(0, start - 120), start)
  const seps = [...win.matchAll(CELL_SEP_RE)]
  if (seps.length >= 2) {
    const s = seps[seps.length - 2]
    win = win.slice((s.index as number) + s[0].length)
  }
  win = win.replace(/<[^>]*>/g, " ").slice(-40)
  const prev = [...win.matchAll(PREV_VALUE_RE)].pop()
  if (prev) win = win.slice((prev.index as number) + prev[0].length)
  return labelsIn(win)
}

/** 값 바로 뒤 비개인 식별번호 명사 — "11-24-123456-01 (접수)", "S123A4567 부품" */
const OTHER_AFTER_RE = /^\s{0,2}[(\[]?\s{0,2}(?:접\s*수|신\s*청|주\s*문|사\s*건|과\s*제|문\s*서|관\s*리|부\s*품|제\s*품|모\s*델|코\s*드|시\s*리\s*얼|serial|model)/i

// ─── 룰 정의 ──────────────────────────────────────────

export interface Match {
  /** 정규화 텍스트 매치 (d 플래그 — 그룹 인덱스 포함) */
  m: RegExpMatchArray
  /** 라벨 문맥 집합 (인라인, 비었으면 표 머리글 — 지연 계산) */
  ctx: () => ReadonlySet<Ctx>
  /** 이 자리가 표 칸이면 그 열 머리글 원문 — 인명 룰의 "성명" 열 */
  header: () => string | undefined
  /** 이 매치 앞 여덟 글자 안에서 끝난 가장 가까운 탐지 — 인명 나열("A, B, C 등") 잇기 */
  prev: () => { rule: RedactRule; start: number; end: number } | undefined
  /** 이 자리에서 끝난 탐지의 룰 — 앞 번호에 이은 나열("02-353-1234, 352-1234")을 걸린 곳 수와 무관하게 찾는다 */
  endedAt: (pos: number) => RedactRule | undefined
}

export interface Variant {
  re: RegExp
  /** 이것이 없는 글은 훑지 않는다. 매치에 꼭 들어가는 글자를 적는다 (줄마다 도는 큰 정규식의 시간을 줄인다) */
  gate?: RegExp
  /** 이 유형 라벨이 문맥에 있을 때만 인정 (모호한 모양) */
  needs?: Ctx
  /** 추가 검증 — false면 스킵 */
  ok?: (x: Match) => boolean
  /** 마스킹할 이름 그룹 — 그 범위의 글자·숫자를 maskChar 로 (구분자·공백·기존 가림표는 유지) */
  mask: readonly string[]
  /** 그룹 안 글자를 구분자까지 전부 가린다 (이메일 로컬파트 — 이름 마디 길이도 숨김) */
  maskAll?: boolean
  /** 탐지 스팬이 되는 이름 그룹 — 문맥어("피고인 ")를 매치에 넣고 값만 스팬으로 (없으면 매치 전체) */
  span?: string
}

const g = (x: Match, name: string): string => x.m.groups?.[name] ?? ""
const has = (x: Match, c: Ctx): boolean => x.ctx().has(c)
/** 법인 라벨만 있고 주민 라벨은 없다 — 이때만 6-7 번호를 주민번호에서 뺀다 (모호하면 가린다) */
const crnOnly = (x: Match): boolean => has(x, "crn") && !has(x, "rrn")
/** 매치 뒤 원문 (정규화 텍스트) */
const after = (x: Match, n = 16): string => {
  const end = (x.m.index as number) + x.m[0].length
  return x.m.input!.slice(end, end + n)
}
const before = (x: Match, n = 2): string => {
  const start = x.m.index as number
  return x.m.input!.slice(Math.max(0, start - n), start)
}
/** 비개인 식별번호 라벨이 앞에 있거나(해당 PII 라벨 없이) 뒤에 "(접수)"류 명사가 붙은 값 */
const otherCtx = (x: Match, own: Ctx): boolean => (has(x, "other") && !has(x, own)) || OTHER_AFTER_RE.test(after(x))
/**
 * 값 바로 앞이 일련번호 라벨("S/N 0507-9978-0522", "바코드: 1588-…") — 전화 모양이어도 기기·상품 번호.
 * 전화는 "예산"·"과목" 같은 넓은 other 라벨로는 막지 않는다(예산담당관 044-… 실번호) — 바로 앞 좁은 라벨만
 */
const SERIAL_BEFORE_RE = /(?:\bS\/N|\bserial(?:\s*(?:no|number))?|시\s*리\s*얼(?:\s*번\s*호)?|일\s*련\s*번\s*호|바\s*코\s*드)\s*[:.]?\s*$/i
const serialBefore = (x: Match): boolean => SERIAL_BEFORE_RE.test(before(x, 20)) && !has(x, "phone")

/** 주민번호를 가리키는 "주민"("주민 9001011234567"·"주민번호"·열 머리 "주민"). "주민센터"·"주민자치" 같은 낱말은 아님 */
const RRN_WORD_RE = /주\s*민(?:\s*(?:등\s*록|번\s*호)|(?![가-힣]))/
/** 주민번호가 아닌 13자리 번호의 이름표. 라벨 사전(other·crn·brn·account·card)에 없는 짧은 말까지 */
const OTHER_NO_RE = /법\s*인|사\s*업\s*자|계\s*좌|예\s*금|은\s*행|카\s*드|문\s*서|접\s*수|관\s*리|일\s*련|고\s*유|코\s*드|주\s*문|송\s*장|운\s*송|등\s*기|과\s*제|사\s*건|등\s*록\s*번\s*호|자\s*산|물\s*품|발\s*간|ISBN|ISSN/i
/** 매치가 든 줄 (앞뒤 n자까지, 긴 문단 전체를 보지 않게) */
const lineAround = (x: Match, n: number): { before: string; line: string } => {
  const s = x.m.input!
  const start = x.m.index as number
  const end = start + x.m[0].length
  // 앞뒤 n자 안에서만 줄 끝을 찾는다: 줄바꿈 없는 긴 글에서 값마다 글 끝까지 훑지 않게
  const pre = s.slice(Math.max(0, start - n), start)
  const post = s.slice(end, end + n)
  const nl = post.indexOf("\n")
  const before = pre.slice(pre.lastIndexOf("\n") + 1)
  return { before, line: before + (nl < 0 ? post : post.slice(0, nl)) }
}

/**
 * 구분자 없는·빈칸 등으로 띄운 13자리를 주민번호로 볼지. 생년월일·성별 자리 검증은 따로(ok). 뒷자리 검증 숫자는 보지 않는다
 * (2020년 10월 뒤 발급 번호는 뒷자리가 임의 번호라 맞지 않을 수 있다).
 * 1) 앞 문맥(라벨 사전·나열·열 머리)에 주민 라벨이 있으면 가린다. 다른 번호 라벨이 가장 가까우면 아니다
 * 2) 같은 줄(앞뒤 200자)이나 열 머리에 "주민"이 있으면 가린다
 * 3) 이름표가 없어도 붙여 쓴 꼴·빈칸 한 칸 꼴은, 같은 숫자 반복이 아니고 같은 줄 앞 40자·열 머리에 다른 번호 이름표가 없으면 가린다
 */
function rrnLooseOk(x: Match): boolean {
  const ctx = x.ctx()
  if (ctx.has("rrn")) return true
  if (ctx.size > 0) return false
  const header = x.header() ?? ""
  const { before: near, line } = lineAround(x, 200)
  if (RRN_WORD_RE.test(line) || RRN_WORD_RE.test(header)) return true
  const sep = g(x, "sep")
  if (sep !== "" && sep !== " ") return false
  if (allSameDigit(g(x, "front") + g(x, "back"))) return false
  if (OTHER_NO_RE.test(near.slice(-40)) || OTHER_NO_RE.test(header)) return false
  // 같은 줄에 생년월일 꼴이 아닌 12자리 이상 숫자가 또 있으면 금액·통계 표다 (진료비 "1242198424460" 옆 칸의
  // 기금부담금 "1207221455110": 머리 칸이 표 첫 행이 아니라 열 머리 문맥이 없었다. 코퍼스 6,269문서에서 새로 걸린 유일한 곳)
  for (const m of line.matchAll(LONG_NO_RE)) {
    if (m[0].length !== 13 || !birthdateValid(m[0].slice(0, 6), m[0][6])) return false
  }
  return true
}
const LONG_NO_RE = /(?<!\d)\d{12,}(?!\d)/g
/** 붙여 쓴 16자리 바로 앞의 다른 번호 이름표 — 라벨 사전에 없는 말까지 ("송장번호"·"거래 ID"·"문서확인번호 :"·"접수증"·"측정값"·"해시") */
const LONG_ID_BEFORE_RE = /(?:번\s?호|코\s?드|주\s?문|송\s?장|거\s?래|승\s?인|접\s?수|납\s?부|등\s?기|증|값|키|해\s?시|(?<![A-Za-z])(?:ID|No|S\/N|key|hash|value))[^0-9A-Za-z가-힣\n]{0,6}$/i
/** 누리집 주소 안의 번호 ("https://…/posts/4532…"·"?fbid=4532…") */
const IN_URL_RE = /(?:\/\/|www\.)[^\s|<>"']*$|[?&]\w+=$/i
/** 잘못 적은 전화 꼴("82-2-…"·"O2-…")이 다른 번호인 자리 ("제82-2-949-2318"·"품번 O2-7863-1310"). "매일경제 82-2-…" 의 "제" 는 낱말의 끝이다 */
const PART_NO_BEFORE_RE = /(?:(?<![가-힣])제|품\s?번|규\s?격|도\s?면|문\s?서|형\s?식)[\s:：(]{0,3}$/

// 공통 경계 — 숫자·영문·@·하이픈에 붙은 번호(더 긴 코드의 일부)는 제외. 밑줄은 경계다: 기입란("연락처: ____010-…____")과 첨부 이름
// ("동의서_홍길동_010-….pdf")이 그렇다. 밑줄로 영숫자와 이은 구분자 없는 번호(NCS "0212340201_20v1")는 detect 가 이름표 있을 때만 받는다
const PHONE_PREFIX = "0(?:1[016789]|2|3[1-3]|4[1-4]|5[1-5]|6[1-4]|70|80|60|50[2-8])"
const PHONE_AREA = "0(?:1[016789]|2|3[1-3]|4[1-4]|5[1-5]|6[1-4]|70|80|50[2-8])"
/**
 * 전화번호 구분자 한 자리: 하이픈(앞뒤 공백 0~2칸: "02- 3668-1330", "031- 405 -8255"), 공백 1~3칸, 온점·가운뎃점·빗금·물결.
 * 두 자리는 따로 고르되 기호(온점·가운뎃점·빗금·물결)는 같은 기호끼리만(phoneSepsOk). "010.1234-5678" 혼합은 미탐 계약 유지
 */
const PHONE_SEP = "(?: {0,2}- {0,2}| {1,3}|[.·/~])"
/** 전화번호 끝 경계 — 영숫자·@·하이픈이 붙으면 더 긴 코드(예산과목 064-1100-1131-301-210) */
const PHONE_END = "(?![0-9A-Za-z@-])"

/**
 * 범위 꼬리가 붙은 끝 — "02-2345-7521-3"(7521~7523번), "(02)2345-7521-3". 하이픈 뒤 한두 자리에서 번호가 끝날 때만 받는다
 * (예산과목 "064-1100-1131-301-210" 은 마디가 더 이어진다). 꼬리 숫자는 걸림·가림 밖에 둔다(rangeTailOk)
 */
const PHONE_END_OR_TAIL = `(?:${PHONE_END}|(?=-\\d{1,2}(?![0-9A-Za-z@-])))`

/** 영문 전화 이름표에 바로 붙은 번호의 앞 경계 ("TEL02-450-1234", "H.P010-…") */
const PHONE_LABEL_BEFORE = "(?<=(?<![A-Za-z])(?:[Tt]el|TEL|[Ff]ax|FAX|[Hh]\\.?[Pp]|[Mm]obile|[Pp]hone)\\.?)"

/**
 * 두 구분자 조합: 둘 다 없거나 둘 다 있고, 기호(온점·가운뎃점·빗금·물결)는 같은 기호끼리. 기호 구분이면 뒤 "기호+숫자"(더 긴 코드) 거부.
 * 하나만 친 것("010-34567891", "010 45678912", "02-4501299")은 하이픈으로 나눈 휴대전화이거나 전화 이름표가 있을 때
 */
function phoneSepsOk(x: Match, s1: string, s2: string, mobile: boolean): boolean {
  if ((s1 === "") !== (s2 === "")) return has(x, "phone") || (mobile && (s1 + s2).trim() === "-")
  const sym = (s: string) => /^[.·/~]$/.test(s)
  if ((sym(s1) || sym(s2)) && s1 !== s2) return false
  return !sym(s1) || !(after(x, 2)[0] === s1 && /\d/.test(after(x, 2)[1] ?? ""))
}

/**
 * 전화번호 숫자 검증 — 가입자 번호 전부 0(010-0000-0000 자리표시자) 제외. 구분자 없는 지역번호는
 * 국번이 0으로 시작하면 코드로 본다(0202030201 NCS 능력단위 류) — 구분자가 있으면 형식을 믿는다
 * (실결재 결문 팩스 02-02xx-xxxx 실측). 02-123-4567·010-1234-5678 같은 관용 예시는 실번호처럼 가린다.
 */
function phoneDigitsOk(pre: string, mid: string, last: string, bare: boolean): boolean {
  if (/^0+$/.test(mid + last)) return false
  return !bare || !/^0(?:2|3[1-3]|4[1-4]|5[1-5]|6[1-4])$/.test(pre) || mid[0] !== "0"
}

/**
 * 하이픈 범위 꼬리("7521-3")를 받을지. 꼬리는 끝자리보다 커야 하고(7521~7523), 휴대전화(잇달은 번호가 없다)·붙여 쓴 번호·계좌 이름표나 은행 이름 뒤
 * ("농협 031-1234-5678-09")·다른 번호 이름표 뒤(예산과목·코드)는 종전대로 받지 않는다. 하이픈으로만 이은 꼴(dashed)은 계좌와 모양이 같아,
 * 이름표가 없으면 열 번호를 넘는 꼬리("031-1234-5612-34")를 계좌로 둔다(끝 마디만 남겨 더 많이 가린다)
 */
function rangeTailOk(x: Match, mobile: boolean, bare: boolean, dashed = false): boolean {
  const t = /^-(\d{1,2})/.exec(after(x, 3))
  if (!t) return true
  if (mobile || bare || has(x, "account") || BANK_BEFORE.test(before(x, 24)) || (has(x, "other") && !has(x, "phone"))) return false
  const run = Number(t[1]) - Number(g(x, "last").slice(-t[1].length))
  return run > 0 && (!dashed || run <= 10 || has(x, "phone"))
}

/** 손으로 친 하이픈 (앞뒤 빈칸 0~2칸). 주민번호·전화 규칙과 같은 폭 */
const HYPHEN = " {0,2}- {0,2}"
/** 띄운 하이픈 계좌 모양 안의 연-월-일 */
const SPACED_DATE_RE = /(?<!\d)(?:19|20)\d\d *- *(?:0?[1-9]|1[0-2]) *- *(?:0?[1-9]|[12]\d|3[01])(?!\d)/

/** 이메일 시작 경계 — 로컬파트 한가운데(gd.hong 의 hong)·이미 가린 로컬파트 꼬리(j*********5@…)에서는 시작하지
 *  않는다. 글머리·강조 가림표 뒤(*hong@…, ●hong@…)와 문장 부호 뒤(.hong@…)는 허용. 첫 글자가 영숫자인 자리에서만 뒤를 본다: 가림표가
 *  길게 이어진 글에서 별표 자리마다 앞쪽 별표를 다 되짚어 글자 수의 제곱이었다(별표 4만 자 3.7초). 로컬파트 길이(100자)도 같은 까닭의 상한 */
const EMAIL_START = "(?=[A-Za-z0-9])(?<![0-9A-Za-z%+])(?<![0-9A-Za-z][._\\-])(?<![A-Za-z0-9][*●○◯×#]+)"
/**
 * 도메인 마디 — 한글 도메인("hong@가온시.kr"·"hong@가온.한국")도. 최상위는 영문이거나 "한국" 이라 뒤에 붙은 조사("…kr로")는 넘지 않는다.
 * 한 마디는 영문·숫자이거나 한글·숫자다: 섞어 받으면 조사가 붙은 주소 뒤의 마침표를 넘어("hong@korea.kr입니다.pdf" 의 "kr입니다" 가 한 마디)
 * 파일 확장자 꼴 최상위로 읽혀 걸림이 통째로 빠졌다
 */
const EMAIL_LABEL = "(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?|[가-힣0-9](?:[가-힣0-9-]*[가-힣0-9])?)"
const EMAIL_DOMAIN = `(?<domain>${EMAIL_LABEL}(?:\\.${EMAIL_LABEL})*\\.(?<tld>[A-Za-z]{2,24}|한국))(?![0-9A-Za-z-])`
const FILE_EXT_TLD = /^(?:png|jpe?g|gif|bmp|svg|webp|tiff?|hwpx?|hwp|pdf|docx?|xlsx?|pptx?|txt|zip|csv|json|xml|html?|js|css|mp[34]|wav|avi|exe)$/i

/**
 * 번호 이름표가 값 바로 앞(칸 경계·괄호 설명 건너)이나 열 머리 끝에 있나. 라벨 사전은 "콜센터"·"상담"·"주민등록" 처럼 번호 이름이 아닌 말도 담아,
 * 이름표만 믿는 모양(앞 0 이 빠진 번호)에 쓰면 "콜센터 예산 | 1120000000" 같은 금액이 지워진다
 */
const namedBy = (x: Match, re: RegExp): boolean => [before(x, 80).replace(/<[^>]*>/g, " "), x.header() ?? ""]
  .some((t) => re.test(t) || re.test(t.replace(/\s*[(（][^()（）]*[)）][\s:：|]*$/, "")))
const PHONE_NO_RE = /(?:전\s*화(?:\s*번\s*호)?|연\s*락\s*처|(?:휴\s*대|핸\s*드)\s*폰(?:\s*번\s*호)?|휴\s*대\s*번\s*호|(?<![A-Za-z])(?:h\.?p|tel|mobile|phone))[^0-9A-Za-z가-힣]{0,8}$/i
const RRN_NO_RE = /(?:주\s*민(?:\s*등\s*록)?(?:\s*번\s*호)?|외\s*국\s*인(?:\s*등\s*록)?\s*번\s*호|거\s*소\s*신\s*고\s*번\s*호|생\s*년\s*월\s*일)[^0-9A-Za-z가-힣]{0,8}$/

/** 여권번호 이름표 (바로 앞 글 또는 열 머리 글 전체) */
const PASSPORT_NO_RE = /(?:여\s*권\s*번\s*호|passport\s*(?:no|number))[^0-9가-힣]{0,8}$/i
/** 여권을 말하는 글. 부서 이름("민원여권과 관리번호 AB1234567"·"여권팀")은 아니다 */
const PASSPORT_WORD_RE = /여\s*권(?!\s*(?:과|팀|계|민\s*원|업\s*무)(?![가-힣]))|passport/i

/** 빈칸 그룹 계좌번호 바로 앞 — 계좌 라벨 또는 은행 이름(뒤 "은행"·쌍점 허용) */
const BANK_BEFORE = /(?:계\s*좌(?:\s*번\s*호)?|입\s*금|은\s*행|뱅\s*크|신한|국민|우리|하나|기업|농협|수협|신협|새마을(?:\s*금고)?|우체국|SC\s*제일|씨티|산업|부산|대구|경남|광주|전북|제주|카카오|케이|토스)(?:\s*은\s*행)?\s*[:：]?\s*$/

export const RULES: Record<RedactRule, readonly Variant[]> = {
  // 주민·외국인등록번호 — 앞 6자리(생년월일) 유지, 뒤 7자리 마스크
  rrn: [
    { // 하이픈형 (앞뒤 공백 0~2칸, 유니코드 대시는 정규화로 흡수). 뒤에 "-글자"는 허용, "-숫자"는 더 긴 코드.
      // 법인 라벨만 있으면 제외
      re: /(?<![0-9A-Za-z-])(?<front>\d{6})(?<sep> {0,3}- {0,3})(?<back>[1-8]\d{6})(?![0-9A-Za-z])(?!-\d)/dg,
      ok: (x) => birthdateValid(g(x, "front"), g(x, "back")[0]) && !crnOnly(x),
      mask: ["back"],
    },
    { // 뒷자리 일부만 가린 형태 (900101-1******, 900101-1694***) — 남은 숫자를 가린다
      re: /(?<![0-9A-Za-z-])(?<front>\d{6})(?<sep> {0,2}- {0,2})(?<back>[1-8][0-9*●○◯×xX#]{6})(?![0-9A-Za-z*●○◯×#])(?!-\d)/dg,
      ok: (x) => /[*●○◯×xX#]/.test(g(x, "back")) && birthdateValid(g(x, "front"), g(x, "back")[0]) && !crnOnly(x),
      mask: ["back"],
    },
    { // 구분자 없음·공백/온점/가운뎃점/빗금/물결 구분: 주민 라벨·"주민"이 있거나, 이름표 없는 붙여 쓴·빈칸 꼴 (rrnLooseOk)
      re: /(?<![0-9A-Za-z@.-])(?<front>\d{6})(?<sep>[ .·/~]?)(?<back>[1-8]\d{6})(?![0-9A-Za-z@-])/dg,
      ok: (x) => birthdateValid(g(x, "front"), g(x, "back")[0]) && rrnLooseOk(x),
      mask: ["back"],
    },
    { // 엑셀 숫자 칸에서 앞 0 이 빠진 2000년대생 번호(0101013234567 → 101013234567, 2000년생은 셋까지). 주민번호 이름표가 있을 때만
      re: /(?<![0-9A-Za-z@.-])(?<front>\d{3,5})(?<back>[3478]\d{6})(?![0-9A-Za-z@-])/dg,
      needs: "rrn",
      ok: (x) => birthdateValid(g(x, "front").padStart(6, "0"), g(x, "back")[0]) && namedBy(x, RRN_NO_RE),
      mask: ["back"],
    },
    { // 뒷자리만 적은 것 ("주민번호 뒷자리 1234568"). 주민번호 라벨과 "뒷자리" 가 바로 앞에 있을 때만
      re: /(?<=뒷\s?(?:자리|번호)\s{0,2}[:：]?\s{0,2})(?<back>[1-8]\d{6})(?![0-9A-Za-z@-])/dg,
      needs: "rrn",
      ok: () => true,
      mask: ["back"],
    },
  ],
  // 법인등록번호 (opt-in) — 법인 라벨이 있거나, 뒷자리가 0으로 시작(주민번호 불가)하고 체크섬 유효
  crn: [
    {
      re: /(?<![0-9A-Za-z-])(?<front>\d{6})(?<sep> {0,2}- {0,2})(?<back>\d{7})(?![0-9A-Za-z-])/dg,
      ok: (x) => !allSameDigit(g(x, "front") + g(x, "back")) && (crnOnly(x)
        || (g(x, "back")[0] === "0" && crnChecksumValid(g(x, "front") + g(x, "back")))),
      mask: ["back"],
    },
    {
      re: /(?<![0-9A-Za-z@.-])(?<front>\d{6})(?<back>\d{7})(?![0-9A-Za-z@-])/dg,
      needs: "crn",
      ok: (x) => !allSameDigit(g(x, "front") + g(x, "back")) && !has(x, "rrn"),
      mask: ["back"],
    },
  ],
  // 이메일 — 로컬파트 첫 글자만 남기고 마스크, 도메인 유지. 파일명(image@2x.png)은 제외. @ 양옆 빈칸 한 칸(hong @ x.kr)도
  // 이미 가린 로컬파트(j*********5@…) 뒤꼬리에서 시작하지 않는다 — 가림표 바로 뒤 매치 금지
  email: [
    {
      re: new RegExp(`${EMAIL_START}(?<l1>[A-Za-z0-9])(?<lrest>[A-Za-z0-9._%+-]{1,100}) ?@ ?${EMAIL_DOMAIN}`, "dg"),
      ok: (x) => !FILE_EXT_TLD.test(g(x, "tld")),
      mask: ["lrest"],
      maskAll: true,
    },
    { // @ 를 말로 적은 것: "gaon.kim(at)example.go.kr" · "gaon.kim [at] example.go.kr" · "gaon.kim 골뱅이 example.go.kr"
      re: new RegExp(`${EMAIL_START}(?<l1>[A-Za-z0-9])(?<lrest>[A-Za-z0-9._%+-]{1,100}) ?(?:\\(at\\)|\\[at\\]|골뱅이) ?${EMAIL_DOMAIN}`, "dgi"),
      ok: (x) => !FILE_EXT_TLD.test(g(x, "tld")),
      mask: ["lrest"],
      maskAll: true,
    },
    { // 한 글자 로컬파트 — 첫 글자를 남기면 가린 게 없으므로 전부 가린다
      re: new RegExp(`${EMAIL_START}(?<l1>[A-Za-z0-9]) ?@ ?${EMAIL_DOMAIN}`, "dg"),
      ok: (x) => !FILE_EXT_TLD.test(g(x, "tld")),
      mask: ["l1"],
    },
  ],
  // 카드번호 — 가운데 마스크 + Luhn. 구분자 없는 15~16자리는 카드 라벨이 있을 때만
  card: [
    { // 4-4-4-4 (같은 구분자 강제)
      re: /(?<![0-9A-Za-z-])(?<g1>\d{4})(?<sep>[- ])(?<g2>\d{4})\k<sep>(?<g3>\d{4})\k<sep>(?<g4>\d{4})(?![0-9A-Za-z-])(?![- ]\d)/dg,
      ok: (x) => { const d = digitsOf(x.m[0]); return luhnValid(d) && !allSameDigit(d) },
      mask: ["g2", "g3"],
    },
    { // AMEX 4-6-5
      re: /(?<![0-9A-Za-z-])(?<g1>3[47]\d{2})(?<sep>[- ])(?<g2>\d{6})\k<sep>(?<g3a>\d)(?<g3b>\d{4})(?![0-9A-Za-z-])(?![- ]\d)/dg,
      ok: (x) => luhnValid(digitsOf(x.m[0])),
      mask: ["g2", "g3a"],
    },
    { // 하이픈 앞뒤를 띄운 것("5312 - 9275 - 9487 - 3511"). 범위·빼기 표기와 같은 모양이라 카드 라벨이 있을 때만 (아래 사업자·면허·계좌도)
      re: new RegExp(`(?<![0-9A-Za-z-])(?<g1>\\d{4})${HYPHEN}(?<mid>\\d{4}${HYPHEN}\\d{4}${HYPHEN}|\\d{6}${HYPHEN}\\d)(?<g4>\\d{4})(?![0-9A-Za-z-])(?! {0,2}- {0,2}\\d)`, "dg"),
      needs: "card",
      ok: (x) => { const d = digitsOf(x.m[0]); return luhnValid(d) && !allSameDigit(d) },
      mask: ["mid"],
    },
    { // 온점 구분 4.4.4.4 — 카드 라벨 필요 (버전·좌표 모양과 겹침)
      re: /(?<![0-9A-Za-z.-])(?<g1>\d{4})\.(?<g2>\d{4})\.(?<g3>\d{4})\.(?<g4>\d{4})(?![0-9A-Za-z-])(?!\.\d)/dg,
      needs: "card",
      ok: (x) => { const d = digitsOf(x.m[0]); return luhnValid(d) && !allSameDigit(d) },
      mask: ["g2", "g3"],
    },
    { // 무구분 15~16자리 — 카드 라벨 필요
      re: /(?<![0-9A-Za-z@.-])(?<g1>\d{4})(?<mid>\d{7,8})(?<g4>\d{4})(?![0-9A-Za-z@-])/dg,
      needs: "card",
      ok: (x) => { const d = digitsOf(x.m[0]); return luhnValid(d) && !allSameDigit(d) },
      mask: ["mid"],
    },
    { // 이름표 없는 붙여 쓴 16자리 — 룬 검사에 맞고 첫 자리가 카드 발급 머리(3·4·5·6·9)인 것. 아무 16자리나 열에 하나는 룬 검사에 맞으므로 좁게:
      // 앞에 다른 번호 이름표("송장번호"·"거래 ID")가 없고, 누리집 주소 안이 아니고, 칸 하나를 다 차지한 값(번호 열)이 아니고, 가까이에 카드 꼴이 아닌 긴 숫자가 없을 때만.
      // 코퍼스 한글 문서 3,913건의 맨 16자리는 4곳: 룬 검사에 맞는 3곳이 모두 카드번호(조회문 예시), 나머지 1곳은 같은 숫자 반복
      re: /(?<![0-9A-Za-z@.-])(?<!\d,)(?<g1>\d{4})(?<mid>\d{8})(?<g4>\d{4})(?![0-9A-Za-z@-])(?![.,]\d)/dg,
      ok: (x) => {
        const d = x.m[0]
        const near = before(x, 40), start = x.m.index as number
        // 이름표만 본다: 앞 값이 주민번호·전화였다는 것(ctx)은 16자리에 문맥이 아니다
        if (!/^[34569]/.test(d) || !luhnValid(d) || allSameDigit(d) || [...labelsBefore(x.m.input!, start)].some((c) => c !== "card") || (x.header() ?? "").trim() !== "") return false
        if ((LONG_ID_BEFORE_RE.test(near) && !/card|카\s?드/i.test(near.slice(-20))) || /(?:\||<t[dh][^>]*>)\s*$/.test(near) || OTHER_AFTER_RE.test(after(x)) || /^\s?(?:건|원|개|번|[A-Za-z])/.test(after(x, 2)) || IN_URL_RE.test(before(x, 200))) return false
        for (const m of x.m.input!.slice(Math.max(0, start - 200), start + 216).matchAll(LONG_NO_RE)) if (m[0].length !== 16 || !luhnValid(m[0])) return false
        return true
      },
      mask: ["mid"],
    },
  ],
  // 사업자등록번호 3-2-5 — 체크섬 유효 또는 사업자 라벨. 뒤 5자리(일련·검증번호) 마스크
  brn: [
    {
      re: /(?<![0-9A-Za-z-])(?<a>\d{3})-(?<b>\d{2})-(?<c>\d{5})(?![0-9A-Za-z-])/dg,
      ok: (x) => {
        const d = digitsOf(x.m[0])
        if (allSameDigit(d)) return false
        return has(x, "brn") || (brnChecksumValid(d) && !has(x, "account") && !otherCtx(x, "brn"))
      },
      mask: ["c"],
    },
    {
      re: new RegExp(`(?<![0-9A-Za-z-])(?<a>\\d{3})${HYPHEN}(?<b>\\d{2})${HYPHEN}(?<c>\\d{5})(?![0-9A-Za-z-])`, "dg"),
      needs: "brn",
      ok: (x) => !allSameDigit(digitsOf(x.m[0])),
      mask: ["c"],
    },
    {
      re: /(?<![0-9A-Za-z@.-])(?<a>\d{3})(?<b>\d{2})(?<c>\d{5})(?![0-9A-Za-z@-])/dg,
      needs: "brn",
      ok: (x) => !allSameDigit(digitsOf(x.m[0])),
      mask: ["c"],
    },
  ],
  // 전화번호 — 가운데 자리만 마스크 (대표번호는 뒤 4자리).
  // 뒤에 "-"가 붙으면 더 긴 코드(예산과목 064-1100-1131-301-210)의 일부라 제외.
  phone: [
    { // 국내 일반: 휴대폰·지역·070/080/060·050x 안심번호. 구분자 -·공백·온점(PHONE_SEP) 또는 무구분
      re: new RegExp(`(?:(?<![0-9A-Za-z@+-])|${PHONE_LABEL_BEFORE})(?<pre>${PHONE_PREFIX})(?<s1>${PHONE_SEP}?)(?<mid>\\d{3,4})(?<s2>${PHONE_SEP}?)(?<last>\\d{4})${PHONE_END_OR_TAIL}`, "dg"),
      ok: (x) => {
        const pre = g(x, "pre")
        const bare = g(x, "s1") === ""
        if (!rangeTailOk(x, pre.startsWith("01"), g(x, "s2") === "", true)) return false
        if (!phoneSepsOk(x, g(x, "s1"), g(x, "s2"), pre.startsWith("01"))) return false
        if (!phoneDigitsOk(pre, g(x, "mid"), g(x, "last"), bare)) return false
        if (serialBefore(x)) return false
        if (!bare) return true // 구분자 있는 번호는 쉼표·온점 목록 안에서도 번호 ("02-…,010-…")
        // 무구분 — 소수점 뒤(3.0212345678)는 아님, 휴대폰이 아닌 번호는 쉼표 숫자 목록 안의 코드(…,0507502002,…) 제외
        if (/\d\.$/.test(before(x))) return false
        if (pre.startsWith("01")) return true // 휴대폰 무구분 목록 "01023456789,01098765432"
        return !/\d,$/.test(before(x)) && !/^,\d/.test(after(x, 2))
      },
      mask: ["mid"],
    },
    { // 괄호 지역번호: (02) 123-4567, (042)481-6300
      re: new RegExp(`(?<![0-9A-Za-z@])\\((?<pre>${PHONE_AREA})\\) ?(?<mid>\\d{3,4})(?<s2>${PHONE_SEP}?)(?<last>\\d{4})${PHONE_END_OR_TAIL}`, "dg"),
      ok: (x) => phoneDigitsOk(g(x, "pre"), g(x, "mid"), g(x, "last"), false) && (g(x, "s2") !== "." || !/^\.\d/.test(after(x, 2)))
        && rangeTailOk(x, false, g(x, "s2") === ""),
      mask: ["mid"],
    },
    { // 지역번호 뒤 닫는 괄호: 02)450-1234
      re: new RegExp(`(?<![0-9A-Za-z@(+-])(?<!\\d\\.)(?<pre>${PHONE_AREA})\\) ?(?<mid>\\d{3,4})(?<s2>${PHONE_SEP})(?<last>\\d{4})${PHONE_END_OR_TAIL}`, "dg"),
      ok: (x) => phoneDigitsOk(g(x, "pre"), g(x, "mid"), g(x, "last"), false) && (g(x, "s2") !== "." || !/^\.\d/.test(after(x, 2)))
        && rangeTailOk(x, false, false),
      mask: ["mid"],
    },
    { // 국제 표기: +82 10-1234-5678, +82-2-123-4567, +82 (0)10 1234 5678, +821012345678, 지역번호를 괄호에 넣은 +82 (2) 345-3137
      re: new RegExp(`(?<![0-9A-Za-z@+])(?<cc>\\+82|\\(\\+82\\))(?<s0>[-. ]?)(?:\\(0\\) ?)?\\(?(?<pre>1[016789]|2|3[1-3]|4[1-4]|5[1-5]|6[1-4]|70|80)\\)?(?<s1>${PHONE_SEP}?)(?<mid>\\d{3,4})(?<s2>${PHONE_SEP}?)(?<last>\\d{4})${PHONE_END}`, "dg"),
      ok: (x) => phoneSepsOk(x, g(x, "s1"), g(x, "s2"), g(x, "pre")[0] === "1") && phoneDigitsOk("0" + g(x, "pre"), g(x, "mid"), g(x, "last"), g(x, "s1") === ""),
      mask: ["mid"],
    },
    { // + 없이 적은 국제 번호 — "82-2-3456-1060"(하이픈으로 이은 것), 전화 라벨이 있으면 "82 (2) 3456-1060" 도. 휴대전화는 계좌 모양이라 라벨이 있을 때만
      re: new RegExp(`(?<![0-9A-Za-z@+.-])(?<cc>82)(?<s0> ?- ?| ?(?=\\())\\(?(?<pre>1[016789]|2|3[1-3]|4[1-4]|5[1-5]|6[1-4]|70|80)(?<s1>\\) ?-? ?|-)(?<mid>\\d{3,4})-(?<last>\\d{4})${PHONE_END}`, "dg"),
      ok: (x) => phoneDigitsOk("0" + g(x, "pre"), g(x, "mid"), g(x, "last"), false)
        && (has(x, "phone") || (x.ctx().size === 0 && g(x, "s0") === "-" && g(x, "s1") === "-" && g(x, "pre")[0] !== "1" && !PART_NO_BEFORE_RE.test(before(x, 8)))),
      mask: ["mid"],
    },
    { // 0 을 영문 O 로 친 번호 — "O2-6345-3473"·"O1O-1234-5678"
      re: new RegExp(`(?<![0-9A-Za-z@+.-])(?<pre>[Oo](?:1[Oo016789]|2|3[1-3]|4[1-4]|5[1-5]|6[1-4]|70|80)|01[Oo])-(?<mid>\\d{3,4})-(?<last>\\d{4})${PHONE_END}`, "dg"),
      ok: (x) => !/^0+$/.test(g(x, "mid") + g(x, "last")) && !serialBefore(x) && (has(x, "phone") || (!has(x, "other") && !PART_NO_BEFORE_RE.test(before(x, 8)))),
      mask: ["mid"],
    },
    { // 자리를 잘못 나눈 번호 — "전화 052-4560-789"(052-456-0789). 전화 이름표 바로 뒤에서만
      re: new RegExp(`(?<![0-9A-Za-z@+-])(?<pre>0(?:3[1-3]|4[1-4]|5[1-5]|6[1-4]|2))-(?<mid>\\d{4})-(?<last>\\d{3})${PHONE_END}`, "dg"),
      ok: (x) => /(?:전\s?화|전\s?송|팩\s?스|연\s?락\s?처|☎|☏|(?<![A-Za-z])(?:tel|fax))[^0-9A-Za-z가-힣]{0,6}$/i.test(before(x, 24)),
      mask: ["mid"],
    },
    { // 82 를 붙여 쓴 국제 번호(821023456789). + 없이는 다른 숫자와 같아 전화 라벨이 있을 때만
      re: new RegExp(`(?<![0-9A-Za-z@+])82(?<pre>1[016789])(?<mid>\\d{3,4})(?<last>\\d{4})${PHONE_END}`, "dg"),
      needs: "phone",
      ok: (x) => phoneDigitsOk("0" + g(x, "pre"), g(x, "mid"), g(x, "last"), true),
      mask: ["mid"],
    },
    { // 엑셀 숫자 칸에서 앞 0 이 빠진 휴대전화(1023456789). 전화 이름표가 있을 때만
      re: /(?<![0-9A-Za-z@+.-])(?<!\d,)(?<pre>1[016789])(?<mid>\d{3,4})(?<last>\d{4})(?![0-9A-Za-z@-])(?![.,]\d|\s*원)/dg,
      needs: "phone",
      ok: (x) => phoneDigitsOk("0" + g(x, "pre"), g(x, "mid"), g(x, "last"), true) && namedBy(x, PHONE_NO_RE),
      mask: ["mid"],
    },
    { // 대표번호 15xx·16xx·18xx — 구분자 필수. 연도 범위 모양(1592-1598)·온점/공백 구분은 전화 라벨이 있을 때만.
      // 뒤 4자리 0000 은 자리표시자
      re: new RegExp(`(?<![0-9A-Za-z@+-])(?<!\\d\\.)(?<pre>1(?:5[2-9]\\d|6\\d\\d|8\\d\\d))(?<sep> {0,2}- {0,2}| {1,2}|\\.)(?<last>\\d{4})${PHONE_END}`, "dg"),
      ok: (x) => {
        if (g(x, "last") === "0000" || serialBefore(x)) return false
        if (g(x, "sep") === "." && /^\.\d/.test(after(x, 2))) return false
        const a = Number(g(x, "pre"))
        const b = Number(g(x, "last"))
        // 뒤 그룹이 앞 그룹 이상이고 올해 이하면 연도 범위(재위·생몰·전쟁·시대) — 폭과 무관
        const yearRange = b >= a && b <= new Date().getFullYear()
        return (g(x, "sep").trim() === "-" && !yearRange) || has(x, "phone")
      },
      mask: ["last"],
    },
  ],
  // 운전면허번호 — 지역코드(11~28)-연도-일련6-검증2 / 구형 지역명 + 2-6-2. 뒤 8자리 마스크
  driver: [
    { // 신형 — 무문맥이지만 비개인 식별번호 문맥("(접수)" 등)이면 아님
      re: /(?<![0-9A-Za-z-])(?<r>1[1-9]|2[0-8])-(?<y>\d{2})-(?<s>\d{6})-(?<c>\d{2})(?![0-9A-Za-z-])/dg,
      ok: (x) => has(x, "driver") || !otherCtx(x, "driver"),
      mask: ["s", "c"],
    },
    {
      re: new RegExp(`(?<![0-9A-Za-z-])(?<r>1[1-9]|2[0-8])${HYPHEN}(?<y>\\d{2})${HYPHEN}(?<s>\\d{6})${HYPHEN}(?<c>\\d{2})(?![0-9A-Za-z-])`, "dg"),
      needs: "driver",
      mask: ["s", "c"],
    },
    {
      re: /(?<rn>서울|부산|경기|강원|충북|충남|전북|전남|경북|경남|제주|대구|인천|광주|대전|울산) ?(?<y>\d{2}) {0,2}- {0,2}(?<s>\d{6}) {0,2}- {0,2}(?<c>\d{2})(?![0-9A-Za-z-])/dg,
      mask: ["s", "c"],
    },
    {
      re: /(?<![0-9A-Za-z@.-])(?<r>1[1-9]|2[0-8])(?<y>\d{2})(?<s>\d{6})(?<c>\d{2})(?![0-9A-Za-z@-])/dg,
      needs: "driver",
      mask: ["s", "c"],
    },
  ],
  // 여권번호 — 신형 복수여권(M123A4567)은 무문맥, 그 밖의 종류 글자(S·R·O·D·G)와 구형(M12345678)은 여권 라벨
  // 필요 ("S123A4567 부품" 같은 제품 코드). 첫 글자만 남김
  passport: [
    {
      re: /(?<![A-Za-z0-9])(?<l>[MSRODG])(?<num>\d{3}[A-Z]\d{4})(?![A-Za-z0-9])/dg,
      ok: (x) => has(x, "passport") || (g(x, "l") === "M" && !otherCtx(x, "passport")),
      mask: ["num"],
    },
    {
      re: /(?<![A-Za-z0-9])(?<l>[MSRODG])(?<num>\d{8})(?![A-Za-z0-9])/dg,
      needs: "passport",
      mask: ["num"],
    },
    { // 소문자로 친 여권번호(m123a4567) — 여권 라벨이 있을 때만
      re: /(?<![A-Za-z0-9])(?<l>[msrodg])(?<num>\d{3}[a-z]\d{4}|\d{8})(?![A-Za-z0-9])/dg,
      needs: "passport",
      mask: ["num"],
    },
    { // 외국 여권: 중국 E12345678·EA1234567, 일본 TR1234567, 베트남 B1234567, 필리핀 P1234567A, 캐나다 AB123456. 여권 라벨이 있을 때만
      re: /(?<![A-Za-z0-9-])(?<l>[A-Za-z])(?<num>[A-Za-z]\d{6,7}|\d{7,8}[A-Za-z]?)(?![A-Za-z0-9]|-\d)/dg,
      needs: "passport",
      ok: (x) => !otherCtx(x, "passport") && (namedBy(x, PASSPORT_NO_RE) || (!has(x, "other") && PASSPORT_WORD_RE.test(`${before(x, 60)} ${x.header() ?? ""}`))),
      mask: ["num"],
    },
    { // 숫자 아홉 자리뿐인 여권(미국·영국·러시아). 흔한 숫자 모양이라 "여권번호" 가 바로 앞이나 열 머리에 있을 때만
      re: /(?<![0-9A-Za-z@.,-])(?<l>\d)(?<num>\d{8})(?![0-9A-Za-z@-])(?![.,]\d)/dg,
      needs: "passport",
      ok: (x) => !allSameDigit(x.m[0]) && namedBy(x, PASSPORT_NO_RE),
      mask: ["num"],
    },
  ],
  // 계좌번호 — 하이픈 3~4그룹, 총 11~16자리 (10자리는 계좌 라벨 필요). 마지막 그룹 빼고 마스크.
  // 무구분 10~14자리는 계좌·은행 라벨이 있을 때만 (뒤 4자리 유지)
  account: [
    {
      // 마지막 그룹 1자리 허용 — 새마을금고 9002-1234-5678-9, 3-2-6-1·3-3-6-1 형식
      re: /(?<![0-9A-Za-z-])(?<!\d\.)(?<head>\d{2,6}(?:-\d{2,6}){1,2})-(?<last>\d{1,8})(?![0-9A-Za-z-])(?!\.\d)/dg,
      ok: (x) => {
        const s = x.m[0]
        const d = digitsOf(s)
        const acct = has(x, "account")
        if (allSameDigit(d) || (!acct && otherCtx(x, "account"))) return false
        // 쉼표 숫자 목록 안(1,234-…)은 계좌 라벨이 있을 때만 ("계좌 110-…,110-…" 나열)
        if (!acct && (/\d,$/.test(before(x)) || /^,\d/.test(after(x, 2)))) return false
        if (/^\d+(?:-0+)+$/.test(s)) return false // 010-0000-0000·000-00-00000 류 자리표시자
        if (d.length < 10 || d.length > 16 || (d.length === 10 && !acct)) return false
        if (/^\s*원/.test(after(x, 3))) return false // 금액 표기 뒤 "원"
        if (acct) return true
        if (/^(?:10|20|30|40)-(?:19|20)\d\d-\d{6,7}$/.test(s)) return false // 특허·상표·디자인 출원번호
        // 연도로 시작하는 일련번호: 날짜 부호(2024-0115-123456)만이 아니라 관리번호·지정번호(2019-141-0002)도. 이름표 없는 값에만 적용한다
        if (/^(?:19|20)\d\d-/.test(s)) return false
        if (/제\s?$/.test(before(x)) && /^\s?호/.test(after(x, 2))) return false // "제12-345-67890호"
        if (s.split("-").filter((p) => /^(?:19|20)\d\d$/.test(p)).length >= 2) return false // 연도 나열 2019-2020-2021
        if (/^\d{3}-\d{2}-\d{5}$/.test(s) && brnChecksumValid(d)) return false // 사업자번호 몫
        return true
      },
      mask: ["head"],
    },
    { // 하이픈 앞뒤를 띄운 것 ("국민은행 123456 - 04 - 123457"). 기간("2026-01-15 - 2026-01-20")은 아님
      re: new RegExp(`(?<![0-9A-Za-z-])(?<!\\d\\.)(?<head>\\d{2,6}(?:${HYPHEN}\\d{2,6}){1,2})${HYPHEN}(?<last>\\d{1,8})(?![0-9A-Za-z-])(?!\\.\\d| {0,2}- {0,2}\\d)`, "dg"),
      needs: "account",
      ok: (x) => {
        const d = digitsOf(x.m[0])
        if (d.length < 10 || d.length > 16 || allSameDigit(d) || /^\d+(?:[ -]+0+)+$/.test(x.m[0]) || SPACED_DATE_RE.test(x.m[0])) return false
        // 은행 이름만 있으면 값 바로 앞일 때만, 연도 나열은 빼고 ("농협 구간 1000 - 2000 - 3000", "국민은행 2023 - 2024 - 2025")
        return /계\s*좌|account/i.test(`${before(x, 40)} ${x.header() ?? ""}`)
          || (BANK_BEFORE.test(before(x, 24)) && x.m[0].split(/ *- */).filter((p) => /^(?:19|20)\d\d$/.test(p)).length < 2)
      },
      mask: ["head"],
    },
    {
      re: /(?<![0-9A-Za-z@.-])(?<!\d,)(?<head>\d{6,10})(?<last>\d{4})(?![0-9A-Za-z@-])(?!,\d)/dg,
      needs: "account",
      ok: (x) => !allSameDigit(x.m[0]),
      mask: ["head"],
    },
    {
      // 빈칸으로 나눈 그룹(신한 110 123 456789) — 은행 이름·계좌 라벨 바로 뒤일 때만. 은행 이름은 흔한 말(우리·국민)과
      // 같아 문맥 라벨로 넓히지 않고 바로 앞 글만 본다
      re: /(?<![0-9A-Za-z.-])(?<head>\d{2,6}(?: \d{2,6}){1,3}) (?<last>\d{1,8})(?![0-9A-Za-z-])(?! \d)/dg,
      ok: (x) => {
        const d = digitsOf(x.m[0])
        return d.length >= 10 && d.length <= 16 && !allSameDigit(d) && BANK_BEFORE.test(before(x, 24))
      },
      mask: ["head"],
    },
  ],
  // IPv4 (opt-in) — 옥텟 0~255, 첫 옥텟 10 이상(1.2.3.4 절 번호·버전 제외) 또는 IP 라벨. 뒤 두 옥텟 마스크
  ip: [
    {
      re: /(?<![0-9A-Za-z.])(?<a>\d{1,3})\.(?<b>\d{1,3})\.(?<c>\d{1,3})\.(?<d>\d{1,3})(?![0-9A-Za-z])(?!\.\d)/dg,
      ok: (x) => {
        const oct = [g(x, "a"), g(x, "b"), g(x, "c"), g(x, "d")]
        if (oct.some((o) => Number(o) > 255 || (o.length > 1 && o[0] === "0"))) return false
        return Number(oct[0]) >= 10 || has(x, "ip")
      },
      mask: ["c", "d"],
    },
  ],
  // 주소·인명 (opt-in): 사전 + 문맥 게이트, redact-address.ts · redact-name.ts
  address: ADDRESS_VARIANTS,
  name: NAME_VARIANTS,
}

/**
 * 지역번호 없는 전화("☎2345-6789"·"이가온 과장(2345-1450)") — 전화로 쓰인 자리인지는 localPhoneOk. 국번은 2~9 로 시작한다("1200-1500"·"0900-1800"·
 * 쪽 범위 "1298-1326" 은 아님). 뒤에 하이픈이 붙으면 범위 꼬리("7521-3")까지만. 지역번호 있는 번호처럼 국번을 가린다
 */
const LOCAL_PHONE: readonly Variant[] = [{
  re: new RegExp(`(?:(?<![0-9A-Za-z@+-])(?<!\\d\\.)(?<!(?<![\\d-])\\d{1,3},)|${PHONE_LABEL_BEFORE})(?<mid>[2-9]\\d{2,3})-(?<last>\\d{4})(?![0-9A-Za-z@])(?!-[A-Za-z-]|-\\d{1,2}[0-9A-Za-z@-])`, "dg"),
  ok: localPhoneOk,
  mask: ["mid"],
}]

/**
 * 탐지 차례 — RULE_PRIORITY 그대로이되 지역번호 없는 전화는 주소 뒤에 돈다. 전화 열이나 "연락처" 뒤에 적은 주소의 동-호("자양로 117, 302-1502")가
 * 전화로 먼저 잡히면 그 주소가 통째로 빠진다
 */
export const DETECT_STEPS: ReadonlyArray<readonly [RedactRule, readonly Variant[]]> = RULE_PRIORITY.flatMap((r): Array<readonly [RedactRule, readonly Variant[]]> =>
  r === "address" ? [[r, RULES[r]], ["phone", LOCAL_PHONE]] : [[r, RULES[r]]])
