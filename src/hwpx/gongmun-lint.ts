/**
 * 공문서 표기법 검수기 — 「행정업무의 운영 및 혁신에 관한 규정」 시행규칙 및
 * 행정안전부 행정업무운영 편람의 날짜·시간·금액·기호 표기법을 정규식으로 검사.
 *
 * 원전: jkf87/hwpx-skill gonmun_lint.py(2025 편람 기준 13룰)를 kordoc에 맞게 이식
 * (v4.0.1). URL 쌍점 오탐 가드 등 일부 보강. v4.12.1 에 금액 한글 병기·물결표·두음법칙·
 * 외래어·차별 표현·"끝." 누락 6룰 보강 (pyhwpxlib Gongmun 검사 항목 대조). 검사는 조언용이다 — 생성은 막지 않고
 * 경고만 낸다 (A2 폰트경고와 같은 원칙). 별도 CLI `kordoc lint`는 error 시 exit 1.
 * v4.13.0: 하이픈 날짜(2026-07-18) 룰, 금액 한글 병기·하이픈 날짜는 실제 변환값을 제안.
 * v4.20.0: 기간 대시·요일·금액 한글 불일치·"끝."/붙임 2타·공공언어·맞춤법 룰.
 * 공공언어·맞춤법 낱말표는 행정안전부·국립국어원 행정용어 순화 자료와 표준국어대사전 표기에서 kordoc 이 직접 골랐다.
 * 외래어·공공언어·맞춤법 낱말표 보강분은 국립국어원 자료(외래어 표기 용례의 오표기, 다듬은 말, 표준국어대사전,
 * 한글 맞춤법·표준어 규정)에서 낱말마다 확인한 것만 넣었다 — 묶음별 출처는 각 표의 주석.
 */

import { hangulAmount } from "../shared/numbering.js"

export interface GongmunLintFinding {
  /** 1-based 줄 번호 */
  line: number
  /** 1-based 줄 안 글자 위치(match 첫 글자, UTF-16 단위) — 문서 단위 지적(END_MARK_MISSING)엔 없음 */
  column?: number
  /** 걸린 원문 조각 */
  match: string
  /** 규칙 코드 (DATE_NO_SPACE 등) */
  rule: string
  severity: "error" | "warning"
  message: string
  suggest?: string
}

interface LintRule {
  code: string
  severity: "error" | "warning"
  pattern: RegExp
  message: string
  suggest?: string
  /** 표 줄(GFM `|` 행·HTML td/th)은 건너뜀 — 서식 라벨 셀 오탐 방지 */
  skipTable?: boolean
  /** 완성 원고 검사(`kordoc lint`, opts.document)에서만 — 생성 경로는 엔진이 같은 자리를 스스로 맞춘다 */
  documentOnly?: boolean
  /** 작성자가 쓴 원고에서만 판정하는 규칙 — 문서를 파싱한 글(opts.parsed)은 연속 공백을 하나로 접고 원문 굵게를 `**` 로
   *  옮겨 내므로 공백 개수·강조 표기를 원문 그대로 볼 수 없다 */
  rawSource?: boolean
  /** 걸린 조각을 계산으로 다시 판정 — 문제면 제안 문자열, 아니면 null (요일·금액 대조) */
  check?: (m: RegExpMatchArray) => string | null
}

/** 외래어 오기 → 표준 표기 (국립국어원 외래어 표기법 용례) — 순서 무관, 긴 형태 우선 매칭 */
export const LOANWORD_FIXES: ReadonlyArray<readonly [string, string]> = [
  ["컨텐츠", "콘텐츠"], ["어플리케이션", "애플리케이션"], ["메세지", "메시지"], ["리더쉽", "리더십"],
  ["워크샵", "워크숍"], ["스케쥴", "스케줄"], ["악세사리", "액세서리"], ["네비게이션", "내비게이션"],
  ["타겟", "타깃"], ["화이팅", "파이팅"], ["비지니스", "비즈니스"], ["프리젠테이션", "프레젠테이션"],
  ["라이센스", "라이선스"], ["캐비넷", "캐비닛"], ["렌트카", "렌터카"], ["플랭카드", "플래카드"],
  ["플랜카드", "플래카드"], ["컨셉", "콘셉트"], ["심볼", "심벌"], ["카달로그", "카탈로그"],
  ["팜플렛", "팸플릿"], ["팜플릿", "팸플릿"], ["리모콘", "리모컨"], ["에어콘", "에어컨"], ["알콜", "알코올"],
  ["발란스", "밸런스"], ["매니아", "마니아"], ["코메디", "코미디"], ["판넬", "패널"], ["앵콜", "앙코르"],
  ["로보트", "로봇"], ["바베큐", "바비큐"], ["부페", "뷔페"], ["초코렛", "초콜릿"], ["카페트", "카펫"],
  ["케잌", "케이크"], ["도너츠", "도넛"], ["슈퍼마켙", "슈퍼마켓"], ["써비스", "서비스"], ["센타", "센터"],
  // 국립국어원 외래어 표기 용례에서 '관련 표기(오표기)'로 오른 꼴만 (https://korean.go.kr/kornorms/example/exampleList.do?regltn_code=0003).
  // 이 표는 낱말 경계 없이 글자 그대로 찾으므로 다른 낱말 속에 들어갈 수 있는 꼴("타올"→타오르다, "화일"→대화일지)은 넣지 않는다
  ["데이타", "데이터"], ["비젼", "비전"], ["디지탈", "디지털"], ["심포지움", "심포지엄"], ["페스티발", "페스티벌"],
  ["레크레이션", "레크리에이션"], ["메카니즘", "메커니즘"], ["매커니즘", "메커니즘"], ["엘레베이터", "엘리베이터"],
  ["블럭", "블록"], ["멤버쉽", "멤버십"], ["마켓팅", "마케팅"], ["샷시", "새시"], ["레포트", "리포트"], ["쇼파", "소파"],
  ["카운셀러", "카운슬러"], ["스티로폴", "스티로폼"], ["악세서리", "액세서리"], ["디렉토리", "디렉터리"],
  ["컨테스트", "콘테스트"], ["로얄티", "로열티"],
]
const LOANWORD_RE = new RegExp(LOANWORD_FIXES.map(([w]) => w).sort((a, b) => b.length - a.length).join("|"), "g")

/** 차별·비하 표현 → 순화어 (행안부 공문서 작성 지침·국립국어원) */
export const DISCRIM_FIXES: ReadonlyArray<readonly [string, string]> = [
  ["장애자", "장애인"], ["장애우", "장애인"], ["불구자", "장애인"], ["정신박약", "지적장애"], ["정상인", "비장애인"],
  ["편부모", "한부모"], ["결손가정", "한부모가정"], ["미망인", "고인의 배우자"], ["학부형", "학부모"],
  ["불우이웃", "어려운 이웃"], ["유모차", "유아차"], ["저출산", "저출생"], ["잡상인", "이동상인"],
  ["파출부", "가사도우미"], ["청소부", "환경미화원"], ["간호원", "간호사"], ["운전수", "운전기사"],
  ["노가다", "건설노동자"], ["조선족", "중국동포"], ["매매춘", "성매매"], ["사생아", "혼외자"],
  ["벙어리", "언어장애인"], ["절름발이", "지체장애인"], ["애꾸눈", "시각장애인"], ["귀머거리", "청각장애인"],
]
const DISCRIM_RE = new RegExp(DISCRIM_FIXES.map(([w]) => w).sort((a, b) => b.length - a.length).join("|"), "g")

/**
 * 공공언어 쉬운 말 — 틀린 말이 아니라 바꿔 쓰기 제안. 행정안전부·국립국어원 행정용어 순화 자료에서 공문에 자주 나오고
 * 뜻이 하나로 정해지는 말만 골랐다(문맥에 따라 뜻이 갈리는 "상기"·"전월" 등은 넣지 않음)
 */
export const PLAIN_FIXES: ReadonlyArray<readonly [string, string]> = [
  ["금번", "이번"], ["금일", "오늘"], ["명일", "내일"], ["작일", "어제"], ["익일", "다음 날"],
  ["금년", "올해"], ["명년", "내년"], ["익월", "다음 달"], ["익년", "다음 해"],
  ["하절기", "여름철"], ["동절기", "겨울철"], ["내방", "방문"], ["송부", "보냄"], ["차기", "다음"], ["제반", "여러"],
  // 국립국어원 다듬은 말(https://www.korean.go.kr/front/imprv/refineList.do?mn_id=158)의 순화어 중에서 골랐다(바꿀 말은 그 목록 안에서).
  // 다듬은 말과 다른 뜻으로 더 흔히 쓰는 꼴(지참: 遲參↔持參, 구비: 廐肥↔具備), 조사·어미가 붙은 다른 낱말로 읽히는 꼴
  // ("일부인 경우", "자리를 내주는"), 업무보고 프리셋이 장 표지로 쓰는 '별첨'은 넣지 않는다
  ["금회", "이번"], ["금반", "이번"], ["금월", "이달"], ["금명간", "오늘내일 사이"], ["금후", "앞으로"], ["차후", "앞으로"],
  ["차년도", "다음 연도"], ["작금", "요즈음"], ["견양", "서식"], ["징구", "거두기"], ["상신", "올림"], ["요망", "바람"],
  ["회람", "돌려 보기"], ["시말서", "경위서"], ["연인원", "총인원"], ["수범", "모범"], ["시건", "잠금"],
  ["소정의", "정해진"], ["차제에", "이번 기회에"], ["여타", "그 밖의"],
]
/** 맞춤법 오기 → 표준 표기 (표준국어대사전) — 어느 문맥에서도 틀린 꼴만("금새"·"구지"처럼 다른 낱말이기도 한 꼴은 뺌) */
export const SPELLING_FIXES: ReadonlyArray<readonly [string, string]> = [
  ["몇일", "며칠"], ["갯수", "개수"], ["역활", "역할"], ["오랫만에", "오랜만에"], ["웬지", "왠지"],
  ["일일히", "일일이"], ["깨끗히", "깨끗이"], ["틈틈히", "틈틈이"], ["곰곰히", "곰곰이"],
  ["됬습니다", "됐습니다"], ["됬다", "됐다"], ["되요", "돼요"], ["할께요", "할게요"],
  // 표준국어대사전(https://stdict.korean.go.kr)에서 바른 말로 이끄는(→) 비표준 표제어. 같은 꼴이 다른 표제어이기도 하면 뺀다("번번히"·"간간히"·"우뢰")
  ["인삿말", "인사말"], ["짜집기", "짜깁기"], ["비로서", "비로소"], ["일찌기", "일찍이"], ["더우기", "더욱이"],
  ["애시당초", "애당초"], ["안성마춤", "안성맞춤"], ["통채", "통째"], ["휴계실", "휴게실"], ["휴계소", "휴게소"],
  ["뇌졸증", "뇌졸중"], ["절대절명", "절체절명"], ["윗어른", "웃어른"],
  // 한글 맞춤법 제40항 [붙임 2](어간 끝 '하'가 아주 줄면 준 대로 — 익숙지·넉넉지·생각건대),
  // 표준어 규정 제12항 다만 1(된소리·거센소리 앞은 '위-' — 위층·위쪽)·제17항('-읍니다'를 버리고 '-습니다') — https://korean.go.kr/kornorms/
  ["익숙치", "익숙지"], ["넉넉치", "넉넉지"], ["생각컨대", "생각건대"], ["윗층", "위층"], ["윗쪽", "위쪽"],
  ["있읍니다", "있습니다"], ["없읍니다", "없습니다"],
]
/** 낱말 뒤에 붙어도 되는 조사 — 구성 검수(logic-lint JOSA)와 같은 묶음, 긴 것부터 */
const TRAILING_JOSA = ["으로의", "으로", "에서", "에게", "까지", "부터", "이나", "과의", "와의", "의", "은", "는", "이", "가", "을", "를", "에", "로", "과", "와", "도", "만"]
/**
 * 사전 낱말 하나를 어절로 잡는 정규식 — 앞에 글자가 붙어 있으면 다른 낱말의 일부("지금일"), 뒤에 조사 말고 글자가
 * 이어지면 다른 낱말("금일십일만…" 의 한글 금액, "송부하다")이라 잡지 않는다
 */
const wordRe = (fixes: ReadonlyArray<readonly [string, string]>): RegExp => {
  const words = fixes.map(([w]) => w).sort((a, b) => b.length - a.length)
  return new RegExp(`(?<![가-힣A-Za-z0-9])(?:${words.join("|")})(?=(?:${TRAILING_JOSA.join("|")})?(?![가-힣A-Za-z0-9]))`, "g")
}
const PLAIN_RE = wordRe(PLAIN_FIXES)
const SPELLING_RE = wordRe(SPELLING_FIXES)

/** 일정 줄의 두 자리 연도 — 날짜 바로 앞(최대 40자만 봄)이 탭·점선·두 칸 이상 빈칸이면 허용(null), 아니면 위반("" → 규칙 기본 제안) */
const SCHEDULE_LEADER = /(?:\t|[.·…‥ㆍ∙]{2,}|[  ]{2,})[  ]*$/
function scheduleLineYear(m: RegExpMatchArray): string | null {
  const at = m.index ?? 0
  const before = (m.input ?? "").slice(Math.max(0, at - 40), at)
  return SCHEDULE_LEADER.test(before) ? null : ""
}

/** 산출근거 곱셈 줄("× … = 900천원")인지 — 줄 하나에 "천원"이 수만 번 나와도 줄마다 한 번만 훑게 마지막 줄을 기억한다 */
let calcLineCache: { line: string; calc: boolean } | undefined
function isCalcLine(line: string): boolean {
  if (calcLineCache?.line !== line) calcLineCache = { line, calc: /[×✕]|\s=\s/.test(line) }
  return calcLineCache.calc
}

/**
 * 물결표 앞뒤가 모두 숫자 없는 빈 날짜 칸(단위 글자 년·월·일·시·분이 빈칸·괄호 뒤에 홀로 선 꼴)이면 null(지적 안 함), 아니면 "".
 * "( 년 월 일 ~ 년 월 일)"·"( 월 일 ~ 월 일)" 은 채울 칸이고, "계약체결일 ~ 정년"·"2026년 ~ 년 월 일" 처럼 한쪽이라도 낱말·숫자가 붙으면 잡는다
 */
function blankDateRange(m: RegExpMatchArray): string | null {
  const at = m.index ?? 0, input = m.input ?? ""
  const end = at + m[0].length
  // 첫 갈래(물결표 앞 빈칸)만 이 꼴이 된다. 둘째 갈래는 뒤가 숫자다
  if (!/[∼~～]$/.test(m[0])) return ""
  const before = input.slice(Math.max(0, at - 2), at)
  const after = input.slice(end, end + 8)
  return /(?:^|[^\d가-힣A-Za-z])[년월일시분]$/.test(before) && /^[ \t]*[년월일시분](?![\d가-힣A-Za-z])/.test(after) ? null : ""
}

const WEEKDAYS = "일월화수목금토"
/** 점 날짜의 요일 대조 — 틀리면 바른 요일을 단 표기 */
function weekdayCheck(m: RegExpMatchArray): string | null {
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const date = new Date(y, mo - 1, d)
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null
  const right = WEEKDAYS[date.getDay()]
  return right === m[4] ? null : `${m[0].trim()} → ${y}. ${mo}. ${d}.(${right})`
}

/**
 * 기간 끝 날짜의 요일 — "2026. 11. 10.(화) ∼ 11. 21.(금)" 처럼 연도(와 달)를 줄인 끝 날짜는 앞 날짜의 연·월을 이어받아 본다.
 * 끝 달이 앞 달보다 작으면 다음 해(12. 29.∼1. 2.)
 */
function weekdayRangeCheck(m: RegExpMatchArray): string | null {
  const [y0, mo0] = [Number(m[1]), Number(m[2])]
  const mo = m[3] ? Number(m[3]) : mo0, d = Number(m[4])
  const y = mo < mo0 ? y0 + 1 : y0
  const date = new Date(y, mo - 1, d)
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null
  const right = WEEKDAYS[date.getDay()]
  return right === m[5] ? null : `${m[3] ? `${mo}. ` : ""}${d}.(${m[5]}) → ${y}. ${mo}. ${d}.(${right})`
}

const HANGUL_DIGIT: Record<string, number> = { 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9, 영: 0 }
const HANGUL_SMALL: Record<string, number> = { 십: 10, 백: 100, 천: 1000 }
const HANGUL_BIG: Record<string, number> = { 만: 1e4, 억: 1e8, 조: 1e12 }
/** 한글 금액 → 수 ("일십일만삼천", "십일만삼천" 모두 110000+3000). 모르는 글자면 null */
function hangulToNumber(s: string): number | null {
  let total = 0, section = 0, digit = 0
  for (const ch of s) {
    if (ch in HANGUL_DIGIT) digit = HANGUL_DIGIT[ch]
    else if (ch in HANGUL_SMALL) { section += (digit || 1) * HANGUL_SMALL[ch]; digit = 0 }
    else if (ch in HANGUL_BIG) { total += (section + digit || 1) * HANGUL_BIG[ch]; section = 0; digit = 0 }
    else return null
  }
  return total + section + digit
}
/** 숫자 금액과 병기한 한글 금액 대조 — 다르면 바른 병기 */
function moneyHangulCheck(m: RegExpMatchArray): string | null {
  const n = Number(m[1].replace(/,/g, ""))
  const h = hangulToNumber(m[4].replace(/\s/g, ""))
  if (!Number.isFinite(n) || h === null || h === n) return null
  // 덧말·"일금"·"정" 이 없는 병기는 종전 꼴 그대로, 있으면 적은 덧말을 살려 한글 금액만 바꾼다
  const [between, head, tail] = [m[2], m[3], m[5]]
  if (between.trim() === "" && !head.startsWith("일") && /^\s*원?$/.test(tail)) return `금${m[1]}원(금${hangulAmount(n)}원)`
  return `금${m[1]}원${between}(${head || "금"}${hangulAmount(n)}${tail.trimStart() || "원"})`
}

/** 한글 금액 글자 */
const HANGUL_NUM = "[일이삼사오육칠팔구십백천만억조영]"
/**
 * 병기한 한글 금액 괄호 — "(금삼십만원)"·"(일금 삼십만원정)"·"(금삼십만원 이내)". 묶음: 머리("금"·"일금"), 한글 금액, 꼬리("원"·"원정"·덧말).
 * 한글 금액은 글자 묶음 사이에만 공백(공백 수량자가 겹치면 닫는 괄호 없는 긴 공백 줄에서 폭주했다: 160칸 9.8초), 끝 "원" 앞 공백도 "원" 과
 * 한 묶음으로. 덧말은 "원" 뒤에만 받는다: "원" 없이 받으면 "삼십만 이내" 의 "이" 를 금액 글자로 읽는다
 */
const MONEY_HANGUL_PAREN = `[(（]\\s*((?:일?금\\s*)?)(${HANGUL_NUM}+(?:\\s+${HANGUL_NUM}+)*)((?:\\s*원정?(?:\\s?[가-힣]{1,4})?)?)\\s*[)）]`

// 규칙 순서·코드·문구는 편람 기준 원전(gonmun_lint.py) 유지 — 대조 검증 용이성
const RULES: LintRule[] = [
  // 날짜 ─ 온점 뒤 한 칸, 0 패딩 금지, 연도 4자리, 끝 마침표
  // 법령 연혁 표기 `<개정 2012.2.14>`·`삭제 <2016.2.29.>`·`[시행일:2017.9.8.]` 는 법제처 정본 형식(별지서식 표제) —
  // 편람 날짜 규칙 대상이 아니다 (v4.12.3: 서식 595건 DATE 156건 전부 이 꼴, 기안문 0건)
  // 날짜 모양이 시작되는 자리에서만 뒤쪽 검사 — 뒤쪽 검사(\s*)를 모든 자리에서 먼저 하면 긴 공백 줄에서 이차 폭주(2만 칸 0.7초)
  { code: "DATE_NO_SPACE", severity: "error",
    pattern: /\b(?=\d{4}\.\d{1,2}\.\d)(?<!<(?:개정|신설|전문개정|전부개정|일부개정|제정)\s*)(?<!삭제\s*<)(?<!시행일\s*:\s*)\d{4}\.\d{1,2}\.\d{1,2}\.?/g,
    message: "날짜 온점 뒤에 한 칸씩 띄워야 함", suggest: "예) 2025. 1. 6." },
  { code: "DATE_ZERO_PAD", severity: "error", pattern: /\b\d{4}\.\s*0\d\.|\b\d{4}\.\s*\d{1,2}\.\s*0\d/g,
    message: "월·일 앞의 '0'은 표기하지 않음", suggest: "예) 2025. 1. 6. (2025. 01. 06. ✕)" },
  // 개조식 보고서의 일정 줄("운영 서버 배포 ········ '26. 10.", 탭 뒤 날짜)은 두 자리 연도가 실무 관행이라 허용한다
  // (구청 실무자 결정 2026-10-21) — 날짜 바로 앞이 탭·점선(점·가운뎃점 2개 이상)·두 칸 이상 빈칸일 때만
  { code: "DATE_2DIGIT_YR", severity: "error", pattern: /(?<!\d)['’]\d{2}\.\s*\d/g, check: scheduleLineYear,
    message: "연도는 네 자리로 표기('24 ✕) — 일정 줄(탭·점선 뒤 날짜)은 허용", suggest: "예) 2025. 1. 6." },
  { code: "DATE_NO_END_DOT", severity: "warning", pattern: /\b\d{4}\.\s\d{1,2}\.\s\d{1,2}(?!\s*[.\d(])(?![차회번호기])/g,
    message: "날짜의 '일' 다음에 마침표(.)를 찍어야 함", suggest: "예) 2025. 1. 6." },
  // 하이픈·ISO 날짜(2026-07-18) — 편람은 온점 구분만 인정. URL 경로·파일명·코드 안(앞뒤에 / = & ? # % . - 영숫자)은
  // 제외, 표 셀은 서식 기입란 관행이 섞여 건너뜀. 제안은 실제 변환값(0 패딩 제거)
  // 연도를 줄인 범위 끝("2026-06-11~06-15"·"2026-06-11~15")은 한 건으로 잡아 끝 날짜까지 고친 값을 제안한다: 앞 날짜만 잡으면
  // 제안을 넣은 글이 "2026. 6. 11.~06-15" 였다. 끝 날짜도 연도까지 적은 범위는 종전대로 날짜마다 한 건. 월·일이 될 수 없는 수("~13-45")는 날짜로 보지 않는다
  { code: "DATE_HYPHEN", severity: "warning", skipTable: true,
    pattern: /(?<![\/=&?#%.\w-])(?:19|20)\d{2}-\d{1,2}-\d{1,2}(?:[∼~～](?:(?:0?[1-9]|1[0-2])-)?(?:0?[1-9]|[12]\d|3[01])(?![\/\w-]))?(?![\/\w-])/g,
    message: "날짜는 하이픈(-) 대신 온점으로 구분하고 온점 뒤 한 칸 띄움", suggest: "예) 2026. 7. 18." },
  // 시간 ─ 24시각제, 쌍점 붙여쓰기
  // "오전 4시간" 은 시각이 아니라 걸리는 시간이다
  { code: "TIME_AMPM", severity: "error", pattern: /(오전|오후|아침|밤|낮)\s*\d{1,2}\s*시(?!간)/g,
    message: "24시각제 숫자로 표기(오전/오후 사용 안 함)", suggest: "예) 09:00, 15:30" },
  // "24시간"(기간: 24시간 운영·24시간 이내)·"24시각제"는 시각 24시가 아니다 (코퍼스 487건 적중 25건이 모두 "24시간")
  { code: "TIME_24H", severity: "warning", pattern: /(?<!\d)24\s*시(?![각간])/g,
    message: "'24시'보다 다음 날 00:00 또는 '18:00까지' 권장", suggest: "예) 18:00" },
  { code: "TIME_COLON_SP", severity: "error", pattern: /\b\d{1,2}\s+:\s*\d{2}\b|\b\d{1,2}:\s+\d{2}\b/g,
    message: "시와 분 사이 쌍점은 양쪽을 붙여 씀", suggest: "예) 13:20" },
  // 금액 ─ '천원' 금지, 금+숫자 붙여쓰기
  // 숫자 런 첫머리에서만 시작 — 아니면 긴 숫자 줄에서 시작 자리마다 런을 다시 훑어 이차 폭주(숫자 5만 자 2.9초)
  // "359,600천원"·"1,200천원" 처럼 쉼표를 둔 수 뒤 천원은 예산서 단위 표기(단위: 천원)라 줄임말이 아니다 —
  // 쉼표 묶음 뒤(앞이 숫자·쉼표)는 건너뛴다. 걸리는 것은 "3천원"·"1500천원" 같은 쉼표 없는 수
  // 표 칸("금액(천원)" 열)·산출근거 곱셈 줄("× … = 900천원")의 천원도 예산서 단위 표기다 — 건너뛴다
  { code: "MONEY_CHEONWON", severity: "error", pattern: /(?<![\d,])\d+\s*천\s*원/g, skipTable: true,
    check: (m) => (isCalcLine(m.input ?? "") ? null : ""),
    message: "금액은 '천원'으로 줄이지 않고 아라비아 숫자로", suggest: "예) 345,000원" },
  // 홀로 선 "금"·"일금" 뒤에 "원" 으로 끝나는 금액이 올 때만 잡는다. "보조금 2억 원"·"지금 3개" 는 다른 낱말이고 "월·수·금 10:00" 은 요일이다
  { code: "MONEY_GEUM_SP", severity: "warning", pattern: /(?<=(?<![가-힣])일?)금\s+\d(?=[\d,.\s십백천만억조여]*원)/g,
    message: "'금'과 숫자 사이는 붙여 쓰는 것이 원칙", suggest: "예) 금113,560원" },
  // 붙임 ─ 쌍점 금지(2타 띄움)
  { code: "BUNIM_COLON", severity: "error", pattern: /붙\s*임\s*:/g,
    message: "'붙임' 다음에 쌍점(:)을 붙이지 않음(2타 띄움)", suggest: "예) 붙임  계획서 1부." },
  // 표기 ─ 물결표+까지 중복, 한글 먼저, 쌍점 띄어쓰기
  { code: "KKAJI_DUP", severity: "error", pattern: /[∼~～][^\n]{0,20}?까지/g,
    message: "물결표(∼)와 '까지'를 함께 쓰지 않음", suggest: "예) 2. 20.∼2. 24." },
  { code: "FOREIGN_FIRST", severity: "warning", pattern: /\b[A-Z]{2,5}\s*\([가-힣]/g,
    message: "한글을 먼저 쓰고 괄호 안에 외국어를 병기", suggest: "예) 업무 협약(MOU)" },
  // 쌍점 — URL(https:// 등)·시각(13:20)은 제외
  // 편람: 쌍점은 앞말에 붙이고 뒤는 1타(원장: 김갑동). 표 셀은 제외(skipTable) — 법정 별지서식
  // 자체가 "성 명 :"·"주 소 :" 라벨 셀을 쓰므로 서식 라벨은 이 규칙의 대상이 아니다(v4.12.3 실측:
  // 서식 595건의 표 셀 801건 전부 라벨, 기안문 206건은 본문 414건이 "일 시 : 값" 꼴 — 편람상 위반).
  // 뒤 글자에서 `<`(HTML 태그)·`*`·`_`(마크다운 강조 닫힘)는 제외 — "성명:</td>"·"과정:** 붙임" 오탐
  { code: "COLON_SPACE", severity: "warning", skipTable: true,
    pattern: /\S\s+:(?!\/\/)|\S:(?!\/\/)[^\s\d<*_]/g,
    message: "쌍점은 앞말에 붙이고 뒤는 한 칸 띄움", suggest: "예) 원장: 김갑동" },
  // ── 편람 보강 (v4.12.1) — pyhwpxlib Gongmun 검사·hwpx-skill gonmun_lint 대조로 빈 축 보충 ──
  // 금액 한글 병기 — 규정 시행규칙 제2조: 아라비아 숫자 다음 괄호 안에 한글로 적는다
  // 한글 금액은 글자 묶음 사이에만 공백. 공백 수량자가 겹치면 닫는 괄호 없는 긴 공백 줄에서 폭주했다(160칸 9.8초).
  // 끝 "원" 앞뒤 공백도 "원" 과 한 묶음으로(\s*원?\s* 는 "원" 이 없으면 공백 둘이 맞닿아 6.4만 칸 2.2초)
  // 금액 뒤 짧은 덧말 다음 괄호도 병기다: "금300,000원정도(금오십만원정도)"·"금300,000원 이내(금삼십만원 이내)"·"…원으로 (일금 삼십만원)".
  // 종전엔 숫자 바로 뒤 괄호만 대조해 덧말이 낀 병기는 한글 금액이 달라도 지나쳤다
  { code: "MONEY_HANGUL_MISMATCH", severity: "error", pattern: new RegExp(`금\\s?(\\d[\\d,]*)원((?:\\s?[가-힣]{1,4})?\\s*)${MONEY_HANGUL_PAREN}`, "g"),
    check: moneyHangulCheck, message: "병기한 한글 금액이 숫자와 다름" },
  // 금액 뒤 짧은 덧말 다음 괄호가 한글 금액이면 병기한 것이다: "금300,000원정도(금삼십만원정도)". 괄호가 한글 수로 시작해도 병기 꼴이
  // 아니면("금300,000원정도(이백만원 상당 물품 제외)") 병기가 없는 것이다
  { code: "MONEY_NO_HANGUL", severity: "warning", pattern: new RegExp(`금\\d[\\d,]*원(?![\\s]*[(（])(?!\\s?[가-힣]{1,4}\\s?${MONEY_HANGUL_PAREN})`, "g"),
    message: "금액은 숫자 다음 괄호 안에 한글 병기", suggest: "예) 금113,560원(금일십일만삼천오백육십원)" },
  // 물결표 앞뒤 붙여쓰기 — 기간·범위는 "2. 20.∼2. 24." 처럼 붙여 씀. 숫자·날짜·시각 범위(앞은 숫자·
  // 온점·괄호·년월일시분, 뒤는 숫자·연도 생략부호)에만 건다 — "기간( 부터 ~ 까지)" 기입란·"~ ※ 비고"·
  // "~ 수리완료시까지" 처럼 낱말이 붙는 물결표는 범위 표기가 아니다 (v4.12.2, 별지서식 47→30·기안문 32→27 실측)
  // 기간·시각 범위의 대시 — 점 날짜(연·월·일)나 시:분 사이만 잡아 전화번호(02-123-4567)·조항(제4조-2)·코드(IT-2026-01)는
  // 걸리지 않는다. 자동 치환은 하지 않는다(명세 (d) 물결표 자동 치환 위험 — 검수만)
  { code: "RANGE_DASH", severity: "warning",
    pattern: /\d{2,4}\.\s*\d{1,2}\.\s*\d{1,2}\.?\s*[-–—]\s*(?:\d{2,4}\.\s*)?\d{1,2}\.\s*\d{1,2}\.?|(?<![\d:])\d{1,2}:\d{2}\s*[-–—]\s*\d{1,2}:\d{2}(?![\d:])/g,
    message: "기간·시각 범위는 물결표(∼)로", suggest: "예) 2026. 3. 1.∼6. 30., 14:00∼16:00" },
  { code: "WEEKDAY_MISMATCH", severity: "error", pattern: /(?<![\d.])(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.?\s*\(([월화수목금토일])\)/g,
    check: weekdayCheck, message: "날짜와 요일이 맞지 않음" },
  { code: "WEEKDAY_MISMATCH", severity: "error",
    pattern: /(?<![\d.])(\d{4})\.\s*(\d{1,2})\.\s*\d{1,2}\.?\s*\([월화수목금토일]\)\s*[∼~～\-–]\s*(?!\d{4}\.)(?:(\d{1,2})\.\s*)?(\d{1,2})\.?\s*\(([월화수목금토일])\)/g,
    check: weekdayRangeCheck, message: "기간 끝 날짜와 요일이 맞지 않음(연도는 앞 날짜)" },
  // 서식 기입란의 빈 날짜 칸 "( 년 월 일 ~ 년 월 일)" 은 범위 표기가 아니다(blankDateRange, 서식 615건에서 이 꼴 16건)
  { code: "TILDE_SPACE", severity: "warning", pattern: /(?<=[\d.)일월년시분’'])[ \t]+[∼~～]|[∼~～][ \t]+(?=[\d'’])/g,
    check: blankDateRange, message: "물결표(∼) 앞뒤는 붙여 씀", suggest: "예) 2. 20.∼2. 24., 09:00∼18:00" },
  // 두음법칙 — 어두의 "년도·년간·년말…" 은 "연도·연간·연말" (숫자 뒤 '2026년도' 는 정상). 서식의
  // 기입란("    년도", "( 년간)", "2026 년도")과 셀 하나가 "년도" 뿐인 표 머리글은 어두가 아니라
  // 빈칸 뒤 접미라 제외한다 (v4.12.2, 별지서식 실측 28건 전부 이 꼴·기안문 0건).
  // 앞 낱말이 수량 표현("몇 년간"·"50여 년간"·"십여 년간")이거나 영문 자리표시("n년도")면 '년'은 의존 명사라 어두가 아니다
  // (코퍼스 487건 적중 3건이 모두 이 꼴). "수" 는 명사(학생 수)이기도 해서 기간 꼴 "수 년간·년차·년내" 만 뺀다("학생 수 년도별" 은 그대로)
  { code: "DUEUM_ERROR", severity: "warning",
    pattern: /(?<![가-힣A-Za-z\d])(?<!\d[ \t]{1,3})(?<!(?:^|[^가-힣])몇[ \t]{1,3})(?!(?<=(?:^|[^가-힣])수[ \t]{1,3})년[간차내])(?<![\d십백천만]여[ \t]{1,3})(?<![(（>|][ \t]*)(?<![ \t][ \t])년(?:도별|도|간|말|초|차|세|내)(?![가-힣])(?![ \t]*(?:<\/t[dh]>|\|))/g,
    message: "어두의 '년'은 두음법칙에 따라 '연'으로 적음", suggest: "예) 연도, 연간, 연말, 연초" },
  // 외래어 표기 — 국립국어원 표기법 기준 흔한 오기 (사전 매칭)
  { code: "LOANWORD_ERROR", severity: "warning", pattern: LOANWORD_RE,
    message: "외래어 표기법에 맞지 않는 표기", suggest: "예) 콘텐츠·애플리케이션·메시지·워크숍·스케줄·콘셉트" },
  // 차별·비하 표현 — 행안부 공문서 작성 지침·국립국어원 순화어
  // 표 줄은 건너뜀 — 법정 서식 라벨 칸("전일 지침 | 금일 지침")은 바꿀 대상이 아니다 (gate-fill·licbyl 801건 실측 7건 전부 표 라벨)
  { code: "PLAIN_LANGUAGE", severity: "warning", skipTable: true, pattern: PLAIN_RE,
    message: "공공언어 쉬운 말로 바꿔 쓰기 권장 (틀린 말은 아님)" },
  { code: "SPELLING_ERROR", severity: "warning", pattern: SPELLING_RE,
    message: "맞춤법 오기" },
  // 끝 표시·붙임 표시 2타 (규칙 제2조제2항·편람) — 생성 경로는 official 프리셋이 스스로 맞춘다
  { code: "END_MARK_SPACE", severity: "warning", documentOnly: true, rawSource: true,
    pattern: /(?<=\.)(?:[ \t\u3000]?|[ \t\u3000]{3,})끝\.[ \t\u3000]*$/g,
    message: "'끝.'은 앞 글 마침표에서 2타 띄움", suggest: "예) …바랍니다.  끝." },
  { code: "BUNIM_SPACE", severity: "warning", documentOnly: true, rawSource: true,
    pattern: /^[ \t\u3000]*붙임(?:[ \t\u3000]|[ \t\u3000]{3,})(?=[^ \t\u3000:：])(?=.*(?<!\d)\d+\s*부\.(?:[ \t\u3000]*끝\.)?[ \t\u3000]*$)/g,
    message: "'붙임' 뒤는 2타 띄움", suggest: "예) 붙임  계획서 1부.  끝." },
  { code: "DISCRIMINATORY_TERM", severity: "warning", pattern: DISCRIM_RE,
    message: "차별·비하 표현은 순화어로", suggest: "예) 장애자→장애인, 편부모→한부모, 학부형→학부모, 미망인→고인의 배우자" },
  // ── AI 문체 흔적(슬롭) — 편람 원전 외 kordoc 자체 룰 (v4.9.0) ──────────────
  // 생성형 AI 초안이 공문서로 흘러들 때 남는 기계 문체를 걸러낸다. 조언용 warning.
  { code: "AI_EM_DASH", severity: "warning", pattern: /[—–―]/g,
    message: "줄표(— – ―)는 공문서 표기 관행에 맞지 않음(생성형 AI 문체 흔적)", suggest: "쉼표·괄호·가운뎃점(·)으로 풀어쓰기" },
  { code: "AI_BOLD_OVERUSE", severity: "warning", rawSource: true, pattern: /(?:\*\*[^*\n]+\*\*[^*\n]*){3}/g,
    message: "한 줄에 강조(**) 3회 이상 — 강조 남발은 생성형 AI 문체 흔적", suggest: "리드어·핵심 수치 한 곳만 강조" },
]

/**
 * 파싱한 마크다운의 백슬래시 이스케이프(역슬래시 + ASCII 구두점) 가운데 풀어 글자로 볼 것: 물결표 ~, 목록 머리 "2026\." 의 . ) 등.
 * 규칙이 마크다운 문법으로 가려 보는 글자(강조 * _, 표 |, 태그 < >)는 이스케이프된 채 둔다: 풀면 가림 글자로 채운 "연장기한:\*\*\*" 의
 * * 를 굵게 닫힘으로 보고 쌍점 띄어쓰기를 놓친다(코퍼스 13건)
 */
const MD_ESCAPE = /\\([!-)+-\/:;=?@\[-^\x60{}~])/g

/** 파싱한 마크다운 한 줄의 이스케이프를 푼 글과, 푼 글 자리 → 원래 줄 자리. 이스케이프가 없으면 null */
function unescapeLine(raw: string): { text: string; rawAt: (at: number) => number } | null {
  if (!raw.includes("\\")) return null
  /** 지운 역슬래시마다 그 뒤 글자가 푼 글에서 놓인 자리(오름차순) */
  const shifted: number[] = []
  const text = raw.replace(MD_ESCAPE, (_m, ch: string, off: number) => { shifted.push(off - shifted.length); return ch })
  if (!shifted.length) return null
  // 푼 글 자리 at 의 원래 자리 = at + (at 자리까지 지운 역슬래시 수)
  const rawAt = (at: number): number => {
    let lo = 0, hi = shifted.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (shifted[mid] <= at) lo = mid + 1
      else hi = mid
    }
    return at + lo
  }
  return { text, rawAt }
}

/**
 * 텍스트(마크다운 포함) 표기법 검수. 마크다운 펜스 코드블록(``` ~ ```) 안은
 * 건너뛴다 — 코드·URL이 날짜/쌍점 규칙에 오탐되는 것 방지.
 * opts.document: 완성 원고 검사(문서 단위 규칙 포함). opts.parsed: HWPX·HWP 등을 파싱한 글 — 연속 공백이 접히고
 * 원문 굵게가 `**` 로 옮겨져 원고 전용 규칙("끝."·붙임 2타, 강조 남발)은 판정할 수 없다(원문 "붙임  … 1부.  끝." 이 한 칸).
 * parsed 글은 줄마다 마크다운 이스케이프(\~ \. 등, MD_ESCAPE)를 풀어 판정하고, column·match 는 원래 줄 기준으로 돌려준다
 */
export function lintGongmunText(text: string, opts?: { document?: boolean; parsed?: boolean; refEnDash?: boolean }): GongmunLintFinding[] {
  const findings: GongmunLintFinding[] = []
  // 펜스는 같은 마커 종류(``` 또는 ~~~)로만 닫힌다 — 다른 마커 줄이 안쪽에 있어도
  // 조기에 열리거나 닫히지 않게 여는 마커 종류를 기억한다.
  let fenceMarker: string | null = null
  const lines = text.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    const fence = raw.match(/^\s*(```+|~~~+)/)
    if (fence) {
      const kind = fence[1][0]
      if (fenceMarker === null) fenceMarker = kind
      else if (kind === fenceMarker) fenceMarker = null
      continue
    }
    if (fenceMarker !== null) continue
    const tableLine = /^\s*\|/.test(raw) || /<t[dhr][\s>]/i.test(raw)
    // 파싱한 글은 원문 글자 ~ 등이 마크다운 이스케이프(\~)로 와서 "2026. 6. 1.(월) \~ 6. 5.(목)" 의 요일·물결표 규칙이 안 걸렸다.
    // 이스케이프를 푼 글로 판정하고 위치·지적 글은 원래 줄 자리로 바꿔 돌려준다. 표 줄·펜스 판정은 원래 줄(글자 "\|" 로 시작하는 문단은 표가 아니다)
    const esc = opts?.parsed ? unescapeLine(raw) : null
    const line = esc ? esc.text : raw
    for (const r of RULES) {
      if (r.skipTable && tableLine) continue
      if (r.documentOnly && !opts?.document) continue
      if (r.rawSource && opts?.parsed) continue
      r.pattern.lastIndex = 0
      for (const m of line.matchAll(r.pattern)) {
        // 광진구 보고서 관행: ※ 줄은 「※ 참고 사례 – 타 자치구 …」처럼 반각 줄표(–)로 앞뒤를 잇는다(사람이 쓴 견본 여러 건).
        // opts.refEnDash 면 ※ 줄 안의 띄어 쓴 「 – 」만 허용하고 긴 줄표(—)는 그대로 잡는다
        if (r.code === "AI_EM_DASH" && opts?.refEnDash && m[0] === "–" && /^[\s>|]*※/.test(line)
          && /\s/.test(line[(m.index ?? 0) - 1] ?? "") && /\s/.test(line[(m.index ?? 0) + 1] ?? "")) continue
        const checked = r.check ? r.check(m) : undefined
        if (checked === null) continue
        const lead = m[0].trim() ? m[0].length - m[0].trimStart().length : 0
        const start = (m.index ?? 0) + lead
        const match = m[0].trim() || m[0]
        findings.push({
          line: i + 1, column: (esc ? esc.rawAt(start) : start) + 1,
          match: esc ? raw.slice(esc.rawAt(start), esc.rawAt(start + match.length - 1) + 1) : match, rule: r.code,
          severity: r.severity, message: r.message, suggest: (checked || undefined) ?? dictSuggest(r.code, m[0], line[(m.index ?? 0) + m[0].length] ?? "") ?? r.suggest,
        })
      }
    }
  }
  // 문서 단위(opts.document) — 붙임이 있는데 "끝." 표시가 없다 (규정: 본문·붙임 표시 끝에 "끝.").
  // 생성 경로는 official 프리셋이 endMark 로 자동 방출하므로 기본(generate 경고)에서는 끄고
  // `kordoc lint` 완성 원고 검사에서만 켠다
  if (opts?.document && /^\s*붙\s*임(?![가-힣])/m.test(text) && !/끝\.\s*$/m.test(text)) {
    findings.push({ line: lines.length, match: "붙임", rule: "END_MARK_MISSING", severity: "warning",
      message: "붙임 표시 뒤에 '끝.' 표시가 없음", suggest: "예) 붙임  계획서 1부.  끝." })
  }
  return findings
}

/**
 * 사전 규칙(외래어·차별 표현)은 걸린 낱말의 표준 표기를, 금액·하이픈 날짜는 실제 변환값을 바로 제안. next: 걸린 글 바로 뒤 글자.
 * 하이픈 날짜 뒤에 이미 마침표가 있으면("2029-08-15. 끝.") 고칠 값의 끝 마침표를 뺀다: 그대로 넣으면 "2029. 8. 15.. 끝." 이 됐다
 */
function dictSuggest(code: string, match: string, next = ""): string | undefined {
  const m = match.trim()
  if (code === "MONEY_NO_HANGUL") return `${m} → ${m}(금${hangulAmount(m)}원)`
  if (code === "DATE_HYPHEN") {
    const d = m.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:([∼~～])(?:(\d{1,2})-)?(\d{1,2}))?$/)
    if (d) {
      const end = d[4] ? `${d[4]}${d[5] ? `${Number(d[5])}. ` : ""}${Number(d[6])}.` : ""
      const fixed = `${d[1]}. ${Number(d[2])}. ${Number(d[3])}.${end}`
      return `${m} → ${next === "." ? fixed.slice(0, -1) : fixed}`
    }
  }
  const table = code === "LOANWORD_ERROR" ? LOANWORD_FIXES : code === "DISCRIMINATORY_TERM" ? DISCRIM_FIXES
    : code === "PLAIN_LANGUAGE" ? PLAIN_FIXES : code === "SPELLING_ERROR" ? SPELLING_FIXES : null
  if (!table) return undefined
  const hit = table.find(([w]) => w === match.trim())
  return hit ? `${hit[0]} → ${hit[1]}` : undefined
}

/** 검수 결과를 사람이 읽는 경고 문자열 배열로 — generate 경고 채널(A2와 동일)용 */
export function gongmunLintWarnings(text: string, limit: number = 10, opts?: { refEnDash?: boolean }): string[] {
  const findings = lintGongmunText(text, opts)
  const shown = findings.slice(0, limit).map(
    (f) => `표기법 [${f.rule}] L${f.line} "${f.match}" — ${f.message}${f.suggest ? ` (${f.suggest})` : ""}`,
  )
  if (findings.length > limit) shown.push(`표기법 경고 ${findings.length - limit}건 더 있음 — kordoc lint로 전체 확인`)
  return shown
}
