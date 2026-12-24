/**
 * 지역번호 없이 국번부터 적은 전화의 판정 — "시설과장 :홍가온☎2345-6789"·"전화 345-6780 /전송 345-6781"·"이가온 과장(2345-1450)".
 * 정규식과 가림 자리는 redact-rules.ts, 여기는 그 모양이 전화로 쓰인 자리인지만 본다.
 *
 * 「3~4자리-4자리」 는 연도 범위("2025-2026")·문서 번호("2026-1234")·규격 번호("KS M 5000-2111")·쪽 범위·수 범위와 모양이 같고 그쪽이 더
 * 흔하다(코퍼스 한글 문서 3,913건에서 지역번호 없는 그 모양 406곳: 전화 114, 규격 번호 222, 연도 범위 39, 자리표시자 12, 쪽 범위 등 19). 그래서 전화라고
 * 알 수 있는 자리에서만 받는다(전화 114곳 가운데 112곳을 가리고 다른 292곳은 하나도 걸리지 않는다):
 * - 같은 줄·칸 앞 24자 안의 전화 이름표(☎·전화·연락처·문의·팩스·TEL …). 사이 글자는 여섯 자까지("구입문의 자료실 789-0141")
 * - 바로 앞의 전송·교환·내선·직통·담당, 괄호에 적은 지역번호("[042] 481-1234")
 * - 이름표뿐인 앞 칸("| 연락처 | 2345-6789 |"), 전화 열의 칸(번호 하나뿐인 칸이면 날짜 모양 "2039-0308" 도), 결문 표의 "/전송" 옆 칸
 * - 직위·부서 뒤 괄호("대변인실(2345-9543∼48)"), 직위와 이름 바로 뒤("홍보담당관 김가온 345-7070")
 * - 앞 전화에 이어 적은 번호("02-353-1234, 352-1234"), 뒤가 "…으로 문의"
 * 이름표 없는 맨 번호, 이름만 있는 괄호("정원(2200-2500)" 과 갈리지 않는다), 이름 칸 옆 칸, 부서 바로 뒤("당직실 789-2600")는 받지 않는다.
 * 데스크톱 앱(kordoc-ai)이 같은 판정을 앱 쪽에 먼저 넣었다: 기준을 바꾸면 두 시험 목록(tests/review100-redact-local-phone)을 함께 본다
 */

import type { Match } from "./redact-rules.js"
import { notPersonName, NAME_SURNAMES } from "./redact-name-address.js"

/** 전화 표지. 이것 뒤에서는 연도 모양("☏ 2079-1234")도 가리지 않고 전화로 본다 */
const MARK_RE = /[☎☏℡✆]|\u{1F57F}|\u{1F4DE}/gu
/**
 * 낱말 이름표. "전문의 정원"·"자문의견서"·"본문의 2000자" 의 문의는 이름표가 아니다: 문의 앞 글자가 늘 다른 낱말인 것(전·자·설·질 …)과,
 * 두 글자 낱말로 섰을 때만 다른 낱말인 것(본문·원문·방문 …. "입학문의"·"통계문의" 는 이름표)을 나눠 본다
 */
const WORD_RE = new RegExp("전\\s?화(?:\\s?번\\s?호)?(?!번?호?부)|연\\s?락\\s?처|(?<![전자설질논공주])(?<!(?<![가-힣])[학본원국영한서조지작예방부인신])문\\s?의\\s?처?(?!견)" +
  "|팩\\s?스|핸\\s?드\\s?폰|휴\\s?대\\s?(?:폰|전\\s?화)|콜\\s?센\\s?터|電\\s?話(?:\\s?番\\s?號)?|(?<![A-Za-z])(?:TEL|FAX|H\\.P|Phone)(?![A-Za-z])", "gi")
/** 한 글자 이름표 "T. 2345-6789 F. 2345-6780" (대문자만: "그림 3 f) …" 는 아니다) */
const LETTER_RE = /(?<![A-Za-z.])[TF](?=\s?[.:)])/g
/** 번호가 바로 뒤에 올 때만 이름표인 말 ("자료 전송 속도 2000-3000" 은 아니다) */
const TIGHT_RE = /(?:전\s?송|교\s?환|내\s?선|직\s?통|담\s?당\s?자?)[\s:：).]{0,4}$/
/** 이름표로 끝나는 칸 글 (빈칸을 뺀 글), 표지뿐인 칸 */
const LABEL_CELL_RE = /(?:전화(?:번호)?|연락처|문의처|휴대폰(?:번호)?|핸드폰(?:번호)?|팩스(?:번호)?|電話(?:番號)?|TEL|FAX|H\.?P)(?:\([^()]{0,6}\))?[:：]?$|^[☎☏℡✆]$/i
/** 전화 열의 머리 (빈칸을 뺀 글) */
const PHONE_HEAD_RE = /전화|연락처|문의처|휴대폰|핸드폰|팩스|내선|직통|TEL|FAX|[☎☏]/i
/**
 * 누구의 번호인지 한 낱말로 이어 적은 이름표 (빈칸을 뺀 글) — "회원 연락처"·"시설관리 담당자 연락처"·"접수기관 전화번호"·"신고접수 전화". 앞의 "회원"·"관리"·
 * "접수" 는 다른 번호의 이름(OTHER_RE)이 아니다. "전화"·"팩스" 로만 끝나면 건수를 센 열("일평균 접수 전화")일 수 있어 사람·창구 뒤만 받고, 다른 것과 함께 적은
 * 머리("접수번호⏎연락처"·"생년월일⏎전화번호")와 세는 머리("접수 건수 전화")는 받지 않는다
 */
const WHOSE_RE = new RegExp("^(?!.*(?:번호.|건수|횟수|세대수|인원|수량|금액|규격|생년|일자|날짜|사번|학번))(?:[가-힣]{1,24}(?:연락처|(?:전화|팩스)번호|(?:휴대|핸드)(?:폰|전화)(?:번호)?)" +
  "|(?:[가-힣]{0,12}(?:회원|관리자|접수자|등록자|주문자|담당자?|담당관|관리사무소|관리실)|(?:신고|민원|상담|예약|신청|불편|고장)?접수처?)(?:전화|팩스))$")
/** 다른 번호·날짜를 말하는 앞 칸 ("접수번호: | 2026-0312"·"등록일 | 2026-0312"): 전화 열 아래에 끼어든 다른 항목의 행이다 */
const OTHER_ITEM_RE = /(?:번호?|No\.?|일자|날짜|기준일|(?:접수|발송|시행|등록|작성|발급|설치|구입|처리|완료|변경|확인|신청|제출)일?)(?:\([^()]*\))?[:：]?$/i
/** 전화를 세거나 값을 매긴 칸·열 ("전화 상담 건수"·"전화 요금") */
const COUNT_HEAD_RE = /건수|횟수|요금|금액|비용|시간|수량|통화량|\(원\)/
/** 이름표와 번호 사이, 앞 전화와 번호 사이, 앞 칸·열 머리에 있으면 다른 번호나 수다 ("전화 접수번호 2026-1234"·"010-1234-5678, 사번 2019-0123") */
const OTHER_RE = new RegExp(["접수", "등록", "허가", "사건", "문서", "관리", "일련", "고유", "주문", "송장", "계좌", "카드", "코드", "규격", "모델", "형식", "공고", "고시",
  "기간", "연도", "년도", "건수", "횟수", "인원", "금액", "요금", "비용", "예산", "실적", "현황", "통계", "시간", "수량", "통화량", "번지", "우편", "사번", "학번", "생년",
  "수험", "회원", "민원번호", "확보", "응대"].map((w) => w.split("").join("\\s?")).join("|") + "|ISBN|ISSN|(?<![A-Za-z])(?:KS|ISO|IEC|ASTM|JIS|DIN|ANSI|IEEE)(?![A-Za-z])", "i")
/** 번호 뒤 세는 말·단위 ("2200-2500건"·"제2026-0041호"·"2000-3000여 건"). 번호에 바로 붙었으면 조사까지("300-4000명이") */
const COUNT = "(?:여\\s?)?(?:호|번지|번길|년도?|개월|시간|분|초|세대|가구|페이지|퍼센트|원|만\\s?원|천\\s?원|억\\s?원|명|건|개|회|배|쪽|톤|매|점|위|통|장|부|곳|자|콜|대|권|종|평|석|%|[㎀-㏟℃℉ℓ]|°[CF])"
const UNIT = "(?:[kKMG]?bps|[kMG]?Hz|[kM]?Pa|kgf|k[mgWN]|[mk]?Wh|m?Ah|[mc]m|m[gLl]|rpm|ppm|nits?|lx|dB|[KN])(?![A-Za-z가-힣0-9])"
const COUNT_AFTER_RE = new RegExp(`^(?:${COUNT}(?:이|은|을|를|가|의|에|으로|로|씩|도|마다|당|간|이상|이하|정도|가량|내외|미만|초과)?|\\s${COUNT})(?![가-힣A-Za-z])|^\\s?${UNIT}`)
/** 번호 앞의 번호 표지·우편번호 표지 */
const NUMBER_BEFORE_RE = /(?:제|№|No\.?|#|\(우\)|우\s?[:：)]|〒)\s?$/i
/** 뒤에서 말하는 이름표 — "731-1234으로 문의 하시면" */
const ASK_AFTER_RE = /^(?:번)?["”’』」)]?\s?(?:으로|로)\s?(?:문의|연락|전화)/
/** 괄호로 적은 지역번호·휴대전화 앞자리 ("[042]"·"(02)"·"031)"). 번호 매긴 목록 "(01)"·"03)" 은 아니다 */
const AREA = "0(?:2|3[1-3]|4[1-4]|5[1-5]|6[1-4]|10|1[16-9]|70|80|50\\d?)"
const AREA_BEFORE_RE = new RegExp(`(?:\\(\\s?${AREA}\\s?\\)|\\[\\s?${AREA}\\s?\\]|(?<!\\d)${AREA}\\))\\s?$`)

const POSITION = "(?:과장|팀장|국장|실장|부장|차장|계장|소장|원장|관장|단장|센터장|본부장|처장|청장|위원장|담당관|주무관|사무관|서기관|연구관|연구사|연구원|연구위원|주사보?|주임|담당자?|간사|교수|박사)"
/** 이름 자리 — 성 + 두 글자, 이미 가린 이름("김○○")도 */
const PERSON = `(?<who>[${NAME_SURNAMES}][가-힣○●◯*×]{2})`
/** 부서·기관 이름의 끝말. "결과"·"효과" 같은 낱말은 과가 아니다 */
const OFFICE = "(?:[가-힣]{2,10}(?:(?<![결효성초경통부전사인여투교다])과|팀|(?<!데이터)센터|담당관|사무소|지소)|[가-힣]{0,10}(?:보건소|당직실|대변인실|사무실|상황실|민원실|비서실|도서관|복지관|공단|재단|협회|위원회|본부))"
/** 번호 바로 앞 여는 괄호의 앞이 직위·부서 — "이가온 과장("·"대변인실("·"담당자 김가온(" */
const WHO_PAREN_RE = new RegExp(`(?:${POSITION}(?:(?:\\s*[:：]\\s*|\\s+)${PERSON})?|${OFFICE})\\s?[(（]\\s?$`)
/** 그 가운데 부서·기관 — 뒤 괄호의 「연도-번호」 는 그 부서의 문서 번호다("홍보과(2025-1234)") */
const OFFICE_PAREN_RE = new RegExp(`${OFFICE}\\s?[(（]\\s?$`)
/** 번호 바로 앞이 직위와 세 글자 이름 — "홍보담당관 김가온 "·"담당자: 김가온 ", 이름과 직위 — "김가온 주무관 " */
const WHO_AFTER_RE = new RegExp(`${POSITION}(?:\\s*[:：]\\s*|\\s+)${PERSON}\\s?[:：]?\\s?$`)
const WHO_BEFORE_RE = new RegExp(`(?<![가-힣])${PERSON}\\s?${POSITION}\\s?[:：]?\\s?$`)

const YEAR_RE = /^(?:19|20)\d\d$/
/** 연도로 보는 국번. 2051 부터는 뒤도 연도일 때만 연도다("2051-2060"): "2072-0301"·"2099-0114" 는 서울 국번에 흔하다 */
const YEAR_MID_RE = /^20(?:[0-4]\d|50)$/
const MONTH_DAY_RE = /^(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/
/** 줄·칸의 경계: 줄바꿈(JSON 글의 \n 포함), 칸 사이, 태그. 칸 안 <br> 도 태그라 여기서 끊긴다 */
const BOUND_RE = /\r?\n|\\n|\||<[^<>]{0,80}>/g
/** 칸 사이, 칸 안 문단 사이("연락처<br>2345-6789") */
const CELL_GAP_RE = /(?:\|[ \t]*|<\/t[dh]\s*>\s*<t[dh]\b[^<>]*>[ \t]*|<br>[ \t]*)$/i

const letters = (s: string): number => s.replace(/[^가-힣A-Za-z\u4E00-\u9FFF]/g, "").length
const tight = (s: string): string => s.replace(/\s+/g, "")

/** 마지막 경계가 끝난 자리 */
function lastBound(s: string): number {
  let end = 0
  for (const m of s.matchAll(BOUND_RE)) end = m.index + m[0].length
  return end
}

/** 번호 앞 같은 줄·칸의 글(own)과, 칸 사이를 한 번 건넌 바로 앞 칸의 글(prev) */
function textBefore(s: string, at: number): { own: string; prev: string } {
  const pre = s.slice(Math.max(0, at - 200), at)
  const start = lastBound(pre)
  const own = pre.slice(start)
  const head = pre.slice(0, start)
  const gap = CELL_GAP_RE.exec(head)
  if (!gap) return { own, prev: "" }
  const before = head.slice(0, gap.index)
  return { own, prev: before.slice(lastBound(before)).trim() }
}

/** 같은 행의 앞 칸들 (가까운 칸부터, 빈칸과 태그를 뺀 글) */
function cellsBefore(s: string, at: number): string[] {
  const row = s.slice(Math.max(0, at - 300), at).replace(/^[^]*(?:\n|<tr\b[^<>]*>)/i, "")
  return row.split(/\||<\/t[dh]\s*>\s*<t[dh]\b[^<>]*>/i).map((c) => tight(c.replace(/<[^<>]*>/g, ""))).reverse().slice(1)
}

/** 가장 가까운 이름표 뒤의 글 */
function behind(own: string, re: RegExp): string | undefined {
  let end = -1
  for (const m of own.matchAll(re)) end = m.index + m[0].length
  return end < 0 ? undefined : own.slice(end)
}
/** 이름표와 번호 사이 — 24자·글자 여섯 자까지, 다른 번호의 이름이 끼지 않을 것 */
const gapOk = (gap: string | undefined, max = 6): boolean =>
  gap !== undefined && gap.length <= 24 && letters(gap) <= max && !OTHER_RE.test(gap)

/** 범위 꼬리("☎2345-7521-3"·"345-7114-15"). 두 자리 꼬리는 끝자리보다 커야 한다 */
const tailOk = (after: string, last: string): boolean => {
  const t = /^-(\d\d)(?!\d)/.exec(after)
  return !t || Number(t[1]) > Number(last.slice(2))
}

/** 앞 전화에 쉼표·빗금으로 이어 적은 번호인가 — 앞 전화가 끝난 자리에서 이 번호까지가 나열 구분과 짧은 말뿐일 때 */
function chained(x: Match, s: string, at: number, mid: string, year: boolean): boolean {
  let p = at
  while (p > at - 20 && p > 0 && x.endedAt(p) !== "phone") p--
  if (x.endedAt(p) !== "phone") return false
  const gap = s.slice(p, at)
  // 연도 모양 국번은 앞 번호와 같은 국번일 때만 ("☎ 2023-8000, 2023-8001". "02-450-1234 / 2026-0456" 은 문서 번호)
  if (year && s.slice(Math.max(0, p - 5 - mid.length), p - 5) !== mid) return false
  return /[,/·、]|및|또는/.test(gap) && !OTHER_RE.test(gap) && letters(gap) <= 6 && gap.replace(/\D/g, "").length <= 5
    && /^[\s,·、/()[\]:~∼\\\d가-힣-]*$/.test(gap) && !/\r?\n|\\n/.test(gap)
}

/** 직위·이름이 앞에 있나. 이름 자리의 낱말("담당 인원수"·"주무관 성과급")은 사람이 아니다. year: 국번이 연도 모양 */
function whoBefore(own: string, year: boolean): boolean {
  if (WHO_PAREN_RE.test(own)) return !(year && OFFICE_PAREN_RE.test(own)) || gapOk(behind(own, WORD_RE))
  const m = WHO_AFTER_RE.exec(own) ?? WHO_BEFORE_RE.exec(own)
  return !!m && !notPersonName(m.groups!.who) && !/^(?:성과|인건|연구|인원|전결|기본|공제|지급|전체)|[급액]$/.test(m.groups!.who)
}

/** 「국번-4자리」 가 전화로 쓰인 자리인가 (그룹 mid·last) */
export function localPhoneOk(x: Match): boolean {
  const s = x.m.input!
  const at = x.m.index as number
  const { mid, last } = x.m.groups!
  const after = s.slice(at + x.m[0].length, at + x.m[0].length + 12)
  const { own, prev } = textBefore(s, at)
  if (COUNT_AFTER_RE.test(after) || NUMBER_BEFORE_RE.test(own) || !tailOk(after, last)) return false
  // 앞 번호를 건너온 표지("☎ 02-450-1234 / 2026-0456")는 아래 나열(chained)이 본다
  const marked = behind(own, MARK_RE)
  if (gapOk(marked) && !/\d{4}/.test(marked!)) return true
  // ☎ 뒤가 아니면 연도 둘("2025-2026")·연도와 월일("2026-1224")·백 단위로 끝나는 두 수("2000-3000")는 범위·날짜다.
  // 그 밖의 연도 모양("2026-1234")은 낱말 이름표에 바로 붙었을 때만 전화로 본다
  const year = YEAR_MID_RE.test(mid)
  const head = tight(x.header() ?? "")
  const other = (label: string): boolean => (COUNT_HEAD_RE.test(label) || OTHER_RE.test(label)) && !WHOSE_RE.test(label)
  const date = year && MONTH_DAY_RE.test(last)
  if (date || (YEAR_RE.test(mid) && YEAR_RE.test(last)) || (mid.endsWith("00") && last.endsWith("00"))) {
    // 이름표로 끝나는 머리("연락처"·"사무실 전화") 아래 번호 하나뿐인 칸(칸 안 줄)이면 날짜 모양과, 뒤 수가 작아 범위가 아닌 것("6900-4600"·"2088-2011")은 번호다.
    // 머리가 "전화" 뿐이면 접수 경로를 센 열일 수 있어 날짜 모양만. 머리가 왼쪽 칸에서 온 것("전화번호 | 2026-0312", 열 머리는 "변경일")은 아니다
    return (date || (!year && Number(mid) > Number(last))) && own.trim() === "" && /^\s*(?:$|[|<]|\\n|\r?\n)/.test(after)
      && LABEL_CELL_RE.test(head) && !(date ? /^안전화$/ : /^(?:안?전화|팩스)$/).test(head) && !other(head)
      && !OTHER_ITEM_RE.test(tight(prev)) && !cellsBefore(s, at).includes(head)
  }
  // "2071-2100" 은 기후 전망 기간에 흔하다
  const reach = year || (YEAR_RE.test(mid) && last === "2100") ? 0 : 6
  if (gapOk(behind(own, WORD_RE), reach) || gapOk(behind(own, LETTER_RE), reach)) return true
  if (TIGHT_RE.test(own) || AREA_BEFORE_RE.test(own) || whoBefore(own, year)) return true
  if (ASK_AFTER_RE.test(after) && !OTHER_RE.test(own.slice(-12))) return true
  if (chained(x, s, at, mid, year)) return true
  if (letters(own) <= 2 && own.length <= 6) {
    // 결문 표 "| 전화 | 345-6780 | /전송 | 345-6781 |". 앞 두 칸이 전화와 그 번호(빈칸일 수 있다)일 때만이다("전화 | 3,210 | 전송 | 512-1024" 는 아니다).
    // 결재선 행("예산과장")이 열 머리로 읽히는 표라 머리는 보지 않는다
    const [send, tel, label] = cellsBefore(s, at)
    if (/^\/?전송$/.test(send ?? "") && /^전화(?:번호)?$/.test(label ?? "") && /^$|-\d{4}/.test(tel)) return true
    // 앞 칸은 이름표로 끝나는 짧은 칸일 때만: "전화 문의가 많은 민원" 칸 옆의 수는 전화가 아니다
    if (prev.length <= 14 && LABEL_CELL_RE.test(tight(prev)) && !other(tight(prev)) && !other(head)) return true
  }
  return PHONE_HEAD_RE.test(head) && !other(head)
}
