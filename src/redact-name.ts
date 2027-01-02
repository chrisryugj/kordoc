/**
 * redact 인명 룰 (opt-in): 문맥 게이트와 이름 꼴. 낱말 목록은 redact-name-words.ts, 주소는 redact-address.ts.
 *
 * 번호형과 달리 모양만으로는 판정이 안 되는 PII 라 정밀도가 먼저다. 문맥이 없으면 잡지 않는다.
 * 문맥: 라벨("성명:"·표 머리글 "성명"), 당사자 역할어(피고인·원고·신청인 …), 호칭(씨·님), 직함(앞·뒤, 붙여 쓴 것), 결문의
 * 결재선, 연락처·주민등록번호·전자우편·주소 옆, 나이·성별·소속 괄호, 나열("A, B, C 등"), 명패 줄, 사람 이름을 담는
 * 열쇠(userName), 한자 병기("김도현(金度賢)"). 성은 남기고 이름 글자만 가린다("홍●●").
 * 문맥 없는 맨 이름("이수아는 거래처 대표에게 …")은 잡지 않는다. 드문 성(기·인·제·국 …)은 낱말 첫 글자와 겹쳐 강한
 * 문맥(라벨·당사자·호칭·연락처·나이 괄호)에서만, 약한 문맥(직함)은 흔한 성 + 세 글자 이상만. 보통명사도 자주 오는 자리는
 * 이름 음절(GIVEN_SYLLABLES)과 이름 꼴 보통명사(NAMELIKE_NOUNS)까지 본다(likelyName).
 * 근거·오탐 실측은 bench/redact-bench.mjs (합성 cases.md·스키프트 외부 정답·--corpus).
 */

import type { Match, Variant } from "./redact-rules.js"
import { alt, spaced, SIGUNGU, SIDO_ALT, REGION_PREFIX_RE } from "./redact-address.js"
import {
  DOUBLE_SURNAMES, COMMON_SURNAMES, ALL_SURNAMES, P_ALL, NOT_NAME_FINAL, NOT_LONE_FINAL, hangulName, SURNAME_HANJA, DOUBLE_SURNAME_HANJA,
  LATIN_NAME, LATIN_LABEL_NAME, LATIN_LABEL_WORD, CJK_NAME, FOREIGN_FOLLOW, PARTY_ROLES, COLON_ROLES, TITLES, RANKS, titleJoined,
  TITLE_IN_NOUN_RE, STOP_WORDS, LONE_NOUNS, PARTICLE_GIVEN, SUFFIX_FINAL, ORG_FINAL, REGION_WORDS, NON_NAME_END, FOREIGN_SYLLABLE,
  TITLE_SET, notPersonName, GIVEN_SYLLABLES, sureWord, NAMELIKE_NOUNS, LONE_GIVEN,
} from "./redact-name-words.js"

const g = (x: Match, name: string): string => x.m.groups?.[name] ?? ""
/** 매치된 한글 이름 (성 + 이름) */
const nameOf = (x: Match): string => g(x, "dsur") + g(x, "dgiven") + g(x, "sur") + g(x, "given") + g(x, "given1") + g(x, "s2") + g(x, "s3")

/** 이름 스팬 (span 그룹 n) */
const span = (x: Match): [number, number] | undefined => x.m.indices?.groups?.n
/** 이름 바로 뒤 글자가 이것인가 */
const nextIs = (x: Match, re: RegExp): boolean => {
  const n = span(x)
  return !!n && re.test(x.m.input!.slice(n[1], n[1] + 1))
}
/** 이름 바로 뒤 글 (조사 판정용 몇 글자) */
const afterName = (x: Match, k = 2): string => {
  const n = span(x)
  return n ? x.m.input!.slice(n[1], n[1] + k) : ""
}
/**
 * 역할어 뒤 두 글자 이름의 조건: 주어·주제·관형격·공동격·여격 조사나 쉼표·괄호가 바로 붙음("피해자 문솔의",
 * "원고 한별은", "(대표이사 하윤, 본점"). 목적격·부사격(을·를·으로·에서 …)이 붙은 두 글자는 역할어가 꾸미는 명사다:
 * "피고인 구속을"·"피해자 신체를"·"피의자 신분으로"·"증인 신문을"(판결문 투 문장 실측, 코퍼스에는 판결문이 없어
 * 지난 표본에 안 보였다). 관형격·주격 쪽 명사("운전자 방향의"·"피해자 오빠가")는 STOP_WORDS
 */
const closedAfter = (x: Match): boolean => /^(?:[은는이가의도와과,，)）(（]|께|에게|한테)/.test(afterName(x))
/**
 * 이름 뒤가 글 단위의 끝: 줄·칸 끝, 서명 표지("(인)"), "귀하". 라벨·역할어 뒤 외자 이름("신청인 허준"·"대표자 김 구")을 받는 자리:
 * 조사가 붙지 않은 두 글자는 역할어가 꾸미는 명사("피해자 구제 조치")와 갈리지 않아 뒤에 글이 더 없을 때만 이름으로 본다(loneNameSlot)
 */
const UNIT_END_RE = /^[ \t]*(?:[\r\n|]|<\/t[dh]>|<br>|귀하(?![가-힣])|[(（]\s?(?:서\s?명|날\s?인|인|印)[\s)）]|㊞)/
const SIGN_AFTER_RE = /^[ \t]*(?:[(（]\s?(?:서\s?명|날\s?인|인|印)[\s)）]|㊞)/
/** 문맥어가 글 단위의 머리인가: 줄·칸 머리에서 기호·번호·"위"만 건너 바로 문맥어("위 신청인 허준"·"2029. 8. 15.  대표자 김구") */
const UNIT_START_RE = /(?:^|[\n|>])[^가-힣A-Za-z\n|>]*(?:위[ \t]+)?$/
/**
 * 조사 없는 외자 이름을 받는 자리: 이름 뒤에 글이 더 없고(UNIT_END_RE), 서명 표지가 따르거나 문맥어가 글 단위의 머리다. 문장·제목 속의
 * 역할어 + 두 글자 명사("…에 대한 증인 선서"·"개명에 따른 성명 정정")는 줄 끝에 와도 이름이 아니다
 */
const loneNameSlot = (x: Match): boolean => {
  const n = span(x)
  if (!n) return false
  const s = x.m.input!
  const tail = s.slice(n[1], n[1] + 16)
  if (!UNIT_END_RE.test(tail) && !(n[1] + tail.length >= s.length && tail.trim() === "")) return false
  return SIGN_AFTER_RE.test(tail) || UNIT_START_RE.test(s.slice(Math.max(0, x.m.index! - 40), x.m.index!))
}
/** 라벨 칸 옆 칸이 머리 칸(<th>)인가: 머리 행의 낱말("성명 | 지분")은 값이 아니다 */
const thValueCell = (x: Match): boolean => /<th[^>]*>\s*$/.test(g(x, "sep") + g(x, "sep2") + g(x, "rsep"))
/** 이름 바로 뒤 여는 괄호 ("유다온(010-…)") */
const parenAfter = (x: Match): boolean => nextIs(x, /^[(（]/)
/** 이름 바로 뒤 여격 조사: 받는 사람 자리("담당 주무관 한솔에게"). 직함 뒤 두 글자 이름의 조건 */
const dativeAfter = (x: Match): boolean => /^(?:에게|께|한테)/.test(afterName(x))
/**
 * 연락처가 옆 칸에 있으면 이름이 칸 글의 머리여야 한다(칸 경계·줄바꿈 뒤, 앞에 이름 나열 "김철수, 이영희"·짧은 괄호
 * 표지 "(선박) 한도윤"만 허용). 시설 주소 칸의 꼬리("대전 서구 ○○길 900 소망원 | 042-…"·"…○○로 7번길 38 ○○동 |
 * 031-…"·"…사회복지법인 ○○원 | 02-…"·"…상담센터 ○○점 | 031-…")는 시설 이름·참고 동이다(코퍼스 기관 목록 표 12곳)
 */
const CELL_HEAD_RE = /(?:\||<t[dh][^<>]*>|<br>)\s*(?:[(（][^)）]{1,10}[)）]\s*)?(?:[가-힣]{2,4}\s*[,.·、]\s*)*$/
const phoneCellOk = (x: Match): boolean => {
  const n = span(x)!
  const s = x.m.input!
  if (!/^\s*(?:\||<\/t[dh]>|<br>)/.test(s.slice(n[1], n[1] + 8))) return true
  const before = s.slice(Math.max(0, n[0] - 200), n[0])
  return CELL_HEAD_RE.test(n[0] <= 200 ? `|${before}` : before) // 줄 머리도 칸 머리
}
/** 대학 약칭 + 교원 직함: "(홍익대 조교수)"·"연세대 교수"는 소속이다 (코퍼스 보도자료. 이름 끝이 "대"인 인명도 있어 교원 직함 앞만). t: 뒤 직함 글 */
const universityAbbr = (x: Match, t: string): boolean => (nameOf(x).endsWith("대") && /교\s?수|총\s?장|학\s?장/.test(t)) || (/[초중고]$/.test(nameOf(x)) && /교\s?[장감사]/.test(t))

/**
 * 이름 후보 검증. level: 2 강함(라벨·호칭·나이·연락처: 두 글자 이름·드문 성 허용), 1 중간(당사자 역할어·표 머리글:
 * 세 글자, 모든 성), 0 약함(직함·나열: 흔한 성 + 세 글자). 복성 이름은 어느 문맥이든. two: 중간 문맥에서도 흔한 성
 * 두 글자 이름을 받는다 (역할어 뒤 조사·쉼표·괄호가 바로 붙은 자리). titled: 직함이 이미 앞에 붙어 이름 자리가 정해진
 * 곳(회의록 화자 표지 "○복지실장 김태장"): 끝 글자 "장"을 조직·직함 꼬리로 보지 않는다. 상장류("○위원장 위촉장 수여")는
 * 앞 두 글자가 사전 낱말이라 SUFFIX_FINAL 에서 걸린다
 */
function nameOk(x: Match, level: 0 | 1 | 2, two = false, titled = false): boolean {
  if (g(x, "latin") || g(x, "cjk")) return level === 2
  const n = nameOf(x)
  const given = g(x, "dgiven") + g(x, "given") + g(x, "given1") + g(x, "s2") + g(x, "s3")
  if (n.length === 2 && LONE_NOUNS.has(n)) return false
  if (STOP_WORDS.has(n) || TITLE_SET.has(n) || REGION_WORDS.has(n) || (ORG_FINAL.test(n) && !(titled && n.endsWith("장")))
    || NON_NAME_END.test(n) || FOREIGN_SYLLABLE.test(given) || PARTICLE_GIVEN.has(given)) return false
  if (n.length === 3 && SUFFIX_FINAL.includes(n[2]) && (STOP_WORDS.has(n.slice(0, 2)) || TITLE_SET.has(n.slice(0, 2)) || REGION_WORDS.has(n.slice(0, 2)))) return false
  if (g(x, "dsur")) return true
  if (g(x, "given1")) return level === 2 || (two && COMMON_SURNAMES.includes(g(x, "sur")))
  return level > 0 || COMMON_SURNAMES.includes(g(x, "sur"))
}
/** 그 칸의 판정. 같은 모양의 업무 분장표("| 주무관 | 예산 | 450-… |")는 열 머리가 업무다 */
const sureName = (x: Match): boolean =>
  !/업\s?무|사\s?무|분\s?장|내\s?용|기\s?능|분\s?야|구\s?분|비\s?고/.test(x.header() ?? "") && (!!g(x, "dsur") || sureWord(nameOf(x)))
/**
 * 약한 자리에 오는 이름. 세 글자면 둘째·셋째 글자가 이름 음절이고 이름 꼴 보통명사가 아니다 ("마지막"·"소비자" 는 아니다). 두 글자는 띄어 썼거나
 * ("김 현") 외자 이름에 흔한 글자로 끝날 때만이다 ("고객: 문제"·"책임자: 공정" 은 아니다)
 */
const likelyName = (x: Match): boolean => {
  const n = nameOf(x)
  if (g(x, "dsur") || n.length > 3) return true
  if (NAMELIKE_NOUNS.has(n)) return false
  if (n.length === 2) return LONE_GIVEN.includes(n[1]) || /\s/.test(g(x, "n"))
  return GIVEN_SYLLABLES.has(n[1]) && GIVEN_SYLLABLES.has(n[2]) && !(SUFFIX_FINAL.includes(n[2]) && STOP_WORDS.has(n.slice(0, 2)))
}
/** 사람 이름만 오는 이름표의 끝: "명·성명·이름" 이 붙었거나("고객명"·"근로자 성명") 글쓴이·발표자·연구자다 */
const STRONG_LABEL_RE = /(?:성\s?명|이\s?름|[가-힣]\s?명|연구\s?(?:책임\s?)?자|(?:발표|발제|토론|사회|집필|편집)\s?자|저\s?자|역\s?자|좌\s?장)[^가-힣]*$/
/** 이름 바로 앞의 이름표가 그런 이름표인가 */
const strongLabel = (x: Match): boolean => {
  const [a] = span(x)!
  return STRONG_LABEL_RE.test(x.m.input!.slice(Math.max(0, a - 80), a).replace(/<[^>]*>/g, "|"))
}
/** 나열된 이름의 한 토막. 흔한 성 + 이름 음절 둘이고 이름이 아닌 낱말이 아니다 */
const listedName = (w: string): boolean => /^[가-힣]{3}$/.test(w) && COMMON_SURNAMES.includes(w[0]) && GIVEN_SYLLABLES.has(w[1]) && GIVEN_SYLLABLES.has(w[2]) && !notPersonName(w) && !NAMELIKE_NOUNS.has(w) && !NOT_NAME_FINAL.includes(w[2])
/** 나열의 사이. 빈칸·쉼표·가운뎃점, 칸 안 줄바꿈과 글머리표, 칸 경계 하나 */
const LIST_SEP = "(?:[ \\t]{1,3}|\\s?[,、·ㆍ/]\\s?|\\s*<br>\\s*(?:[-·‧∙•ㆍ○◦*]\\s*)?|\\s*(?:\\||<\\/t[dh]>\\s*<t[dh][^<>]*>)\\s*)"
const LIST_BEFORE_RE = new RegExp(`(?<![가-힣])((?:[가-힣]{3}${LIST_SEP}){1,3})$`)
const LIST_AFTER_RE = new RegExp(`^((?:${LIST_SEP}[가-힣]{3}(?![가-힣])){1,3})`)
/** 이 이름이 이름 꼴 넷 이상이 이어진 나열 속에 있는가 */
const inNameRun = (x: Match): boolean => {
  const s = x.m.input!, [a, b] = span(x)!
  const words = (t: string | undefined): string[] => t?.match(/[가-힣]{3}/g) ?? []
  const before = words(LIST_BEFORE_RE.exec(s.slice(Math.max(0, a - 240), a))?.[1]).reverse(), after = words(LIST_AFTER_RE.exec(s.slice(b, b + 240))?.[1])
  const run = (ws: string[]): string[] => { const k = ws.findIndex((w) => !listedName(w)); return k < 0 ? ws : ws.slice(0, k) }
  const all = [nameOf(x), ...run(before), ...run(after)]
  // 끝 글자가 거의 같은 나열은 동·산·대학 이름이다 ("신림동, 서원동, 조원동, 남현동"). 같은 낱말의 반복도 명단이 아니다
  const tail = Math.max(...all.map((w) => all.filter((v) => v[2] === w[2]).length))
  return listedName(nameOf(x)) && all.length >= 4 && new Set(all).size > 2 && (tail < 3 || tail < all.length * 0.6)
}

// ─── 인명 룰 ─────────────────────────────────────────

/** 이름 앞 경계: 낱말 한가운데("공원녹지팀"의 "지팀")·회사 이름 안("(주)피앤씨")에서 시작하지 않는다 */
const NB = "(?<![가-힣A-Za-z0-9])(?<!(?:\\(주\\)|㈜)\\s?)"
/** 이름 뒤: 회사 이름 앞("피고 한빛물산 주식회사")이면 사람이 아니다 */
const NOT_ORG_AFTER = "(?!\\s?(?:주식회사|유한회사|\\(주\\)|㈜|\\(유\\)|법인|재단|협회|조합|공사|공단|은행|병원))"
/**
 * 직함은 균등배분("팀 장"·"과 장": 보도자료 담당자 표)도, 이름 뒤에서는 차수("제2차관")도. 띄우면 흔한 말이 되는
 * 직함(이 장·동 장·면 장·읍 장: "이 장의 규정")은 붙여 쓴 것만
 */
const NO_SPACING = new Set(["이장", "동장", "면장", "읍장"])
const titleAlt = (ts: readonly string[]): string => alt(ts.map((t) => (NO_SPACING.has(t) ? t : t.split("").join("\\s?"))))
/**
 * 기관 이름이 붙은 직함: 결재란·담당자 줄에서 이름 뒤에 온다("재난안전과장 정종민 자연재난팀장 임희정"). 낱말 전체가
 * 직함으로 끝나야 하고, 보통명사 꼬리와 겹치는 직함(차장: 주차장, 이사·감사: 종합감사, 대표: 국가대표, 의원: 치과의원)은
 * 넣지 않는다
 */
const ORG_TITLES = [
  "장관", "차관", "청장", "처장", "실장", "국장", "과장", "팀장", "계장", "부장", "원장", "소장", "센터장", "관장", "총장",
  "학장", "단장", "본부장", "위원장", "위원", "정책관", "심의관", "기획관", "담당관", "조정관", "협력관", "비서관", "대변인",
  "주무관", "사무관", "서기관", "연구관", "연구사", "조사관", "수사관", "감독관", "심사관", "담당", "담당자",
]
const ORG_TITLE = `[가-힣]{1,12}(?:${alt(ORG_TITLES)})`
/** 이름 뒤·결재 날짜 앞에서 기관·부서가 붙는 직함. ORG_TITLES 에서 꾸밈을 흔히 받는 위원·담당(자)을 뺀 것과 통제관·보좌관 */
const ORG_HEADS = [...ORG_TITLES.filter((t) => !["위원", "담당", "담당자"].includes(t)), "통제관", "보좌관", "감사관"]
/** 이름 뒤에 와도 되는 낱말: 직함(기관 붙은 직함 포함)·역할어·호칭·"사이"·"등" */
const NEXT_OK = `${titleAlt(TITLES)}|${ORG_TITLE}|${alt([...PARTY_ROLES, "씨", "님", "사이", "등", "외", "본인", "명의", "측", "귀하"])}`
/** 조사 떼고 끝: 라벨 뒤 ("성명 홍길동 주소 …" 처럼 뒤에 한글 낱말이 와도 된다) */
const tailPlain = (p: string): string => `(?:${p})?(?![가-힣])${NOT_ORG_AFTER}`
/**
 * 역할어·직함 뒤 이름의 끝: 조사가 붙거나, 한글이 아닌 것(괄호·쉼표·표 칸·연락처·끝)이 오거나, 직함·호칭이 온다.
 * 맨 이름 뒤에 한글 낱말이 이어지면 명사구다 ("피해자 구제 조치", "대표자 신분증 사본", "담당자 전문성 강화").
 * 여기선 두 글자 이름 뒤 은·이·나도 뗀다: 세 글자 해석("서윤은")은 뒤에 낱말이 와서 이미 떨어졌다
 */
const tailRole = (): string =>
  `(?:(?:${P_ALL})(?![가-힣])|(?![가-힣])(?![ \\t]+[가-힣])|[ \\t]+(?:${NEXT_OK})(?:${P_ALL})?(?![가-힣]))${NOT_ORG_AFTER}`
/** 연락처가 곧 이어짐: 괄호·전화 표지·표 칸 건너 전화번호 전체 모양 ("예제 02-01." 같은 번호 조각은 아님) */
const PHONE_NEXT = "(?:\\s{0,3}(?:<br>\\s?)?|\\s*(?:\\||<\\/t[dh]>\\s*<t[dh][^<>]*>)\\s*)[(（]?\\s?(?:☎|☏|TEL|Tel|tel|전화|연락처|H\\.?P|휴대폰|핸드폰)?\\s?[:.]?\\s?" +
  "(?:0\\d{1,2}[-)．. ]\\s?\\d{3,4}[-．. ]\\d{4}|\\+82|1[568]\\d\\d-\\d{4})"
/** 문맥어와 이름 사이: 쌍점 또는 공백 (표 칸 경계는 라벨만: 역할어 칸 옆은 대개 하위 라벨 칸 "신고인 | 조합명") */
const SEP = "(?<sep>\\s{0,2}[:：]\\s{0,2}|\\s{1,3})"
const CELL_SEP = "(?<sep>\\s{0,2}[:：]\\s{0,2}|\\s{1,3}|\\s*(?:\\||<\\/t[dh]>\\s*<t[dh][^<>]*>)\\s*)"
/**
 * "이름" 앞에 오면 사람 이름 라벨이 아닌 낱말: 한컴 그림 개체 설명("원본 그림의 이름: 공정위로고.png",
 * "프로그램 이름 : Adobe Photoshop")이 문단 밖 속성·레코드 문자열에 흔하다(코퍼스 HWPX·HWP 파일 단위 실측)
 */
const NOT_PERSON_OF = alt(["그림의", "프로그램", "파일", "모델", "글꼴", "필드", "개체", "카메라", "제조사", "장치", "기기", "폴더",
  "문서", "양식", "서식", "항목", "제품", "상품", "회사", "업체", "기관", "단체", "시트", "변수", "함수", "도메인", "서버", "계정"])
/** 이름 라벨: "성명"·"성함"은 공백 뒤도, 보통명사로도 흔한 "이름"(글꼴 이름·필드 이름)은 쌍점·표 칸 뒤만 */
const NAME_LABEL = `(?:(?:${spaced(["성명", "성함", "한글성명", "대표자성명"])})(?:\\s?\\(\\s?한\\s?글\\s?\\))?${CELL_SEP}|(?<!(?:${NOT_PERSON_OF})\\s?)(?:${spaced(["이름"])})(?<sep2>\\s{0,2}[:：]\\s{0,2}|\\s*(?:\\||<\\/t[dh]>\\s*<t[dh][^<>]*>)\\s*))`
/**
 * 이름 뒤 직함(약한 문맥)에서 빼는 직함: 꾸밈말을 흔히 받는 일반 명사형 직함 ("우수한 교장", "지정한 담당자",
 * "해당 교사", "외부 위원", "하반기 강사": 코퍼스 실측). 이름 앞 직함("교장 홍길동")으로는 그대로 쓴다
 */
const TITLES_AFTER = TITLES.filter((t) => !["교장", "교감", "교사", "강사", "담당", "담당자", "위원", "이사", "감사", "선생", "선생님", "간호사", "약사", "연구원", "주임"].includes(t))
/** 가리는 그룹: 성·첫 글자는 남긴다 */
const NAME_MASK = ["dgiven", "given", "given1", "lrest", "crest", "s2", "s3"]
/** 서명 표지: "(인)"·"(서명)"·"(서명 또는 인)"·"(날인)"·"㊞" */
const SIGN = "(?:서\\s?명|날\\s?인|인|印)"
const SIGN_MARK = `[ \\t]{0,10}(?:[(（]\\s?${SIGN}(?:\\s?(?:또는|및|[·,/])?\\s?${SIGN})?\\s?[)）]|㊞)`
/**
 * 한 글자씩 같은 너비로 띄운 세 글자 이름("홍 길 동"). 같은 너비로 한 글자가 더 이어지면("법 정 대 리 인") 낱말이다.
 * 라벨·역할어 뒤나 서명 표지 앞에서만 쓴다
 */
const SPACED_NAME = `(?<sur>[${ALL_SURNAMES}])(?<gap>[ \\t]{1,4})(?<s2>[가-힣])\\k<gap>(?<s3>[가-힣])(?![가-힣])(?!\\k<gap>[가-힣](?![가-힣]))`
/**
 * 성과 이름 한 글자를 띄어 쓴 외자 이름("허 준"·"김 구"). 같은 너비로 한 글자가 더 이어지면 세 글자 이름이거나 낱말이고("이 하 생략"),
 * 붙이면 서식 낱말이 되는 균등배분 라벨("주 소"·"성 명"·"변 경")은 nameOk 가 거른다. 라벨·역할어 뒤와 이름 열의 칸에서만 쓴다
 */
const SPACED_NAME2 = `(?<sur>[${ALL_SURNAMES}])(?<gap>[ \\t]{1,4})(?<s2>(?![${NOT_NAME_FINAL}씨님])[가-힣])(?![가-힣])(?!\\k<gap>[가-힣](?![가-힣]))`
const ROLE_RE = alt(PARTY_ROLES)
const TITLE_RE = titleAlt(TITLES)
/** 명패 줄의 직함. 글자 사이를 줄 맞춤 빈칸으로 벌려 적는다 ("위  원   김가온") */
const NAMEPLATE = [...TITLES, ...RANKS].filter((t) => !["담당", "감사", "검사", "시장", "지사", "통장", "경사", "경위", "경정", "경감", "고문"].includes(t))
  .sort((a, b) => b.length - a.length).map((t) => [...t].join("[ \\t]{0,4}")).join("|")
/** 칸 경계 */
const CELL_GAP = "\\s*(?:\\||<\\/t[dh]>\\s*<t[dh][^<>]*>)\\s*"
/** 쌍점·칸 경계가 따를 때의 사람 이름표 (COLON_ROLES): "연구책임자(주관)"·"수상자 성명"·"고객명" */
const COLON_LABEL = `(?<![가-힣])(?:(?:${spaced(COLON_ROLES)})(?:\\s?(?:성\\s?명|이름|명))?|(?:대상자|참가자|참여자|가입자|수급자|수혜자|사용자|이용자|학생|직원|사원|환자|담당자|작성자)\\s?명)(?:\\s?[(（][^()（）\\n|<]{1,20}[)）])?`
const TITLE_AFTER_RE = `(?:제\\d{1,2}\\s?)?(?:${titleAlt(TITLES_AFTER)})`
/**
 * 이름 뒤 기관 붙은 직함: 보도자료의 "한도윤 농촌진흥청장은"·"배수아 디지털융합심사국장은"(붙여 씀: ORG_TITLES 에서 꾸밈을
 * 흔히 받는 위원·담당(자)을 뺀 것)과 "서지안 기후에너지환경부 장관은"·"문가람 한국수자원공사 사장"·"오하람 중기부
 * 제1차관은"(기관 이름을 띄어 씀)
 */
const NAME_ORG_TITLE = `[가-힣]{1,12}(?:${alt(ORG_TITLES.filter((t) => !["위원", "담당", "담당자"].includes(t)))})` +
  `|[가-힣]{2,12}(?:부|처|청|원|위원회|공사|공단|재단|협회|본부|센터|은행)\\s${TITLE_AFTER_RE}`
/**
 * 기관·부서 이름이 더 길게 온 직함: "산림청 산림재난통제관"·"개인정보위 조사조정국장"·"한국수자원공사(K-water) 사장"·"한국대학교 경영학과 교수"·
 * "수확후관리공학과 연구사"·"세종상공회의소 회장"·"책임연구원"·"능동장"·"국무총리". 이름 자리가 이름 음절로만 될 때 쓴다(listedName)
 */
const NAME_LONG_TITLE = `(?:[가-힣]{2,12}\\s)?[가-힣]{2,12}(?:부|처|청|원|위|위원회|공사|공단|재단|협회|본부|센터|은행)(?:[(（][A-Za-z&. -]{2,20}[)）])?\\s(?:${TITLE_AFTER_RE}|[가-힣]{1,12}(?:${alt(ORG_HEADS)}))` +
  `|[가-힣]{2,14}(?:과|팀|담당관실|연구소|연구실)\\s(?:연구사|연구관|주무관|사무관|서기관|과장|팀장|소장)|[가-힣]{2,14}(?:회의소|연합회|협의회|조합|학회|연맹)\\s(?:회장|이사장|위원장)` +
  `|[가-힣]{2,12}(?:대학교|대학|대)\\s(?:[가-힣]{2,14}\\s)?(?:명예|석좌|초빙|겸임|연구|부|조)?\\s?(?:교수|총장|학장|이사장)|(?:국무총리|부총리|국회의원)` +
  `|[가-힣A-Za-z]{2,10}\\s(?:사장|이사장|총장|부위원장|대표이사)|제?\\d차관|제?\\d부시장|의원(?:안|실|측)` +
  `|(?:책임|선임|수석|전임|주임|전문|위촉|객원)연구원|[가-힣]{1,6}\\d{0,2}(?:동장|읍장|면장)|[가-힣]{1,12}(?:통제관|보좌관|감사관)`
/**
 * 회의록 화자 표지: 동그라미 하나를 직함("○위원장 한도윤"·"◯상공부장관 서지안"·"○여성가족실장직무대리 배수아")이나
 * 이름("○오하람 위원"·"◯문가람 의원")에 붙여 쓴다(국회·지방의회 회의록). 띄어 쓴 "○ 위원장 …"은 개조식 항목
 * ("○ 병의원 접종비"·"○ 청장 상장 발급": 코퍼스 44종 전부 항목)이고, 겹동그라미 "○○장관 귀하"는 자리표시자다
 */
const SPEAKER_MARK = "(?<![○◯])[○◯]"
const SPEAKER_TITLE = `[가-힣]{0,12}?(?:${alt(TITLES)})(?:직무대리|직무대행|권한대행)?`
/** 이름 뒤 발언자 직함: 의원·위원 쪽만 (집행부는 직함이 앞: "○복지실장 김태장". "○경로당 회장 교육비"는 예산 항목) */
const SPEAKER_TITLE_AFTER = alt(["위원장", "부위원장", "소위원장", "위원", "의원", "의장", "부의장", "간사"])
/** 표 열 머리글이 이것이면 칸 전체가 이름인 자리 ("담당"은 결재란·업무 분장 표의 담당자 열) */
export const NAME_HEADER_RE = new RegExp(`^\\s*(?:${spaced(["성명", "이름", "성함", "담당", "담당자", "대표자", "예금주", "작성자", "신청인", "청구인", "민원인", "소유자", "수령인", "대리인", "보호자", "세대주", "참석자"])}|(?:${spaced(COLON_ROLES)})(?:\\s?(?:성\\s?명|이름|명))?)(?:\\s*\\([^)]*\\))?\\s*$`)
/** 이름 열로 보되 보통명사도 오는 역할 머리 ("고객"·"회원": "정회원"·"소비자") */
const ROLE_HEADER_RE = new RegExp(`^\\s*(?:${spaced(COLON_ROLES)})(?:\\s*\\([^)]*\\))?\\s*$`)
/** 이름과 부서를 함께 적는 열 머리 */
const DEPT_HEADER_RE = /^\s*담\s?당\s*$/
/** 열 머리글이 기관 붙은 직함인 결재란 ("진압2팀장 | 안전센터장" 아래 이름): 약한 문맥 */
const TITLE_HEADER_RE = new RegExp(`^\\s*[가-힣0-9]{1,12}(?:${alt(ORG_TITLES.filter((t) => !["위원", "담당", "담당자"].includes(t)))})\\s*$`)
/** 결재란의 머리 칸: "장"·"관" 이나 직함으로 끝나는 글 ("★주무관"·"재산관리과장"·"교통운영관"·"행정1부시장 직무대리"·"공무직") */
export const SIGNER_HEAD_RE = new RegExp(`^[^가-힣A-Za-z0-9]*(?:[가-힣A-Za-z0-9·\\s]{0,20}?(?:[가-힣]\\s?[장관]|${spaced([...ORG_TITLES, "군수", "지사", "이사", "감사", "대표", "교감", "주임", "대리"])})(?:\\s?직무\\s?(?:대리|대행))?|공무직)\\s*$`)
/** 그 가운데 직함이 분명한 것: 결재란 행에 하나는 있어야 한다 ("기관 | 현장" 은 결재란이 아니다) */
export const SIGNER_TITLE_RE = new RegExp(`(?:${spaced([...ORG_TITLES.filter((t) => !["위원", "담당", "담당자"].includes(t)), "시장", "서장", "대장", "소방장"])})(?:\\s?직무\\s?(?:대리|대행))?\\s*$`)
/**
 * 결재란의 이름 칸에 다는 머리 글 (redact-table.ts headerLookup): 직함뿐인 머리("주무관"·"과장") 아래도 여기서만 이름 자리다.
 * 날짜가 바로 위아래 행에 있는 칸(SIGNOFF_NEAR)은 기관 붙은 직함 아래와 같은 약한 문맥으로 본다
 */
export const SIGNOFF_HEADER = "결재란"
export const SIGNOFF_NEAR = "결재란 옆"
/** 결문의 결재선 바로 다음 줄에 다는 머리 글. 마지막 결재자는 날짜 다음 문단에 이름만 온다 */
export const SIGNOFF_LINE = "결재선 다음 줄"
/** 결재란 칸에 이름 대신 적는 세 글자 ("승인함"·"진행중"·"전결권") */
const SIGNOFF_WORD_RE = /^(?:(?:승인|진행|전결|후결|반려|공람|위임|서명|조사|공사|조치|이행|주관|연가|연차|공가|조퇴|공석)[함됨중임]|전결권|선결재|이상무)$/
/** 결재 날짜: 이름 위("12/31<br>한가온"·"전결 07/31<br>代한가온")나 뒤("한가온<br>12/31"·"한가온 12/31") */
const SIGNED_ON = "(?:[전대후]\\s?결\\s?)?\\d{1,2}[/.]\\s?\\d{1,2}\\.?"
const SIGN_DATE = `(?:${SIGNED_ON}\\s*<br>\\s*)?`
const SIGN_DATE_AFTER = `(?:(?:<br>|\\s)\\s*${SIGNED_ON})?`
/** 결문에서 결재 날짜가 붙는 직함 ("예방과장 12/31"·"부시장 직무대리 전결 07/31") */
export const SIGN_TITLE = `(?:${alt([...ORG_HEADS, "서장", "대장", "반장", "시장", "군수", "지사", "교장", "이사장"])})(?:\\s?직무\\s?(?:대리|대행))?`
/** 결재선 줄. 직함 바로 뒤에 결재 날짜가 있거나 "협조자" 로 시작한다 ("협조자 소방장 김가온 재무과장 이서준") */
const SIGN_LINE_RE = new RegExp(`${SIGN_TITLE}[ \\t]+${SIGNED_ON}(?![\\d/])|^[ \\t]*협\\s?조\\s?자[ \\t]`)
const onSignLine = (x: Match): boolean => {
  const s = x.m.input!, i = x.m.index!
  const before = s.slice(Math.max(0, i - 300), i), after = s.slice(i, i + 300), z = after.indexOf("\n")
  return SIGN_LINE_RE.test(before.slice(before.lastIndexOf("\n") + 1) + (z < 0 ? after : after.slice(0, z)))
}
/** 이름과 바로 뒤 값 사이. 빈칸·괄호·쉼표·줄바꿈 표지·칸 경계 하나 */
const VALUE_GAP = "(?:[ \\t]{0,3}(?:<br>)?[ \\t]{0,2}[(（<＜,/]?[ \\t]{0,2}|\\s*(?:\\||<\\/t[dh]>\\s*<t[dh][^<>]*>)\\s*[(（]?)"
/** 사람의 주민등록번호·생년월일 ("900101-1234567"·"1990. 1. 1.생"·"생년월일: 1990-01-01") */
const BIRTH_NEXT = `${VALUE_GAP}(?:\\d{6}[ \\t]?[-–][ \\t]?[1-8*●○][\\d*●○]{6}|(?:주민(?:등록)?번호|외국인등록번호|생년월일)[ \\t:：]{0,3}\\d|(?:19|20)?\\d\\d(?:[.\\-/][ \\t]?\\d{1,2}[.\\-/][ \\t]?\\d{1,2}\\.?|년[ \\t]?\\d{1,2}월[ \\t]?\\d{1,2}일)[ \\t]?생(?![가-힣]))`
/** 사람의 전자우편 */
const EMAIL_NEXT = `${VALUE_GAP}[A-Za-z0-9][\\w.+-]{1,40}@[A-Za-z0-9-]{2,40}\\.[A-Za-z]`
/** 나열 이음: 앞 이름과 이 이름 사이 ("A, B", "A와 B") */
const LIST_GAP_RE = /^(?:와|과|이나|나|이랑|랑)?\s{0,2}[,、·]?\s{0,2}$/

/** 한자 한 글자. 호환 한자(U+F900~)도 본다. 한글에서 "이"·"김" 을 한자로 바꾸면 李·金 이 그 자리에 들어간다 */
const HAN = "[\\u4E00-\\u9FFF\\uF900-\\uFAFF]"
const HAN_GATE = /[\u4E00-\u9FFF\uF900-\uFAFF]{2}/
/** 첫 한자(복성은 둘)가 성씨 한자인가 */
const hanjaSurname = (han: string): string => {
  const h = han.normalize("NFKC")
  return DOUBLE_SURNAME_HANJA[h.slice(0, 2)] ?? SURNAME_HANJA[h[0]] ?? ""
}
/** 한자 병기가 같은 이름인가: 글자 수가 같고, 첫 한자(복성은 둘)가 성씨 한자이며 독음이 한글 성과 같다 */
const hanjaMatches = (x: Match): boolean => {
  const han = (g(x, "h1") + g(x, "hrest")).normalize("NFKC")
  if (han.length !== nameOf(x).length) return false
  if (g(x, "dsur")) return DOUBLE_SURNAME_HANJA[han.slice(0, 2)] === g(x, "dsur")
  return (SURNAME_HANJA[han[0]] ?? "").includes(g(x, "sur"))
}
/** 본관 + 성 + 씨: "김해김씨"·"밀양박씨"·"전주이씨"는 사람이 아니라 씨족 */
const clanName = (x: Match): boolean => {
  const n = nameOf(x)
  return n.length === 3 && ALL_SURNAMES.includes(n[2]) && REGION_WORDS.has(n.slice(0, 2)) && nextIs(x, /^\s?씨/)
}
/** 직함 모양 꼬리를 가진 보통명사: 세면장·운동장·주차장·수영장·경기장·공연장·시험장·작업장·사업장·공장장·초청장(청장) 아님 */
const NOT_TITLE_TAIL = /(?:세면장|운동장|주차장|수영장|경기장|공연장|시험장|작업장|사업장|회의장|행사장|전시장|선착장|정류장|야영장|초청장|공사장|분교장)$/
const sepHasColon = (x: Match): boolean => /[:：]/.test(g(x, "sep"))
/** 이름 바로 뒤(조사 건너) 쌍점: "위원 탁서준: …" 발언자 표기 */
const colonAfter = (x: Match): boolean => {
  const n = span(x)
  return !!n && new RegExp(`^(?:${P_ALL})?\\s?[:：]`).test(x.m.input!.slice(n[1], n[1] + 6))
}

export const NAME_VARIANTS: readonly Variant[] = [
  { // 직함·역할어 뒤 한자 병기: "검찰연구관 박서진(朴瑞辰)", "검사 최하준(崔夏俊)" (인사 발령·판결문의 인명 표기).
    // 한자도 같은 이름이라 스팬에 넣고 첫 글자(성)만 남긴다: "박●●(朴●●)". 병기만으로는 문맥이 아니다: 한자어 병기
    // ("고층(高層)"·"황하(黃河)"·"표출(表出)")도 첫 한자가 성씨 한자다(코퍼스 실측). 맨 앞: 직함 변형이 한글만 먼저 잡지 않게
    gate: HAN_GATE,
    re: new RegExp(`(?:${TITLE_RE}|${ROLE_RE}|${spaced(RANKS)}|(?:${spaced(["성명", "성함", "이름", "한글성명", "대표자성명"])})(?:\\s?[(（]한자[)）])?\\s?[:：|]?)${SEP}(?<n>${hangulName(ALL_SURNAMES, () => `\\s?[(（]${HAN}{2,4}[)）]`)}\\s?[(（](?<h1>${HAN})(?<hrest>${HAN}{1,3})[)）])`, "dg"),
    span: "n", mask: [...NAME_MASK, "hrest"],
    ok: (x) => hanjaMatches(x) && nameOk(x, 2),
  },
  { // 문맥 없이도 이름인 한자 병기: "김도현(金度賢)". 흔한 성과 이름 음절이고, 한자가 글자 수와 성의 독음까지 맞을 때만이다
    gate: HAN_GATE,
    re: new RegExp(`${NB}(?<n>${hangulName(ALL_SURNAMES, () => `\\s?[(（]${HAN}{2,4}[)）]`)}\\s?[(（](?<h1>${HAN})(?<hrest>${HAN}{1,3})[)）])`, "dg"),
    span: "n", mask: [...NAME_MASK, "hrest"],
    ok: (x) => hanjaMatches(x) && (listedName(nameOf(x)) || !!g(x, "dsur")),
  },
  { // 라벨·역할어 뒤 띄어 쓴 복성 이름: "성명 선우 진", "성명: 황보 석". 라벨 뒤 변형이 복성을 성 + 외자("황●")로 먼저 잡지 않게 그 앞에 둔다
    re: new RegExp(`(?:${NAME_LABEL}|(?:${ROLE_RE})[ \\t]{0,2}[:：]?[ \\t]{1,4})(?<n>(?<dsur>${alt(DOUBLE_SURNAMES)})[ \\t]{1,2}(?<dgiven>[가-힣]{1,2})(?<![${NOT_NAME_FINAL}]))(?![가-힣])`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => !STOP_WORDS.has(g(x, "dgiven")) && !TITLE_SET.has(g(x, "dgiven")) && nameOk(x, 1),
  },
  { // 라벨·역할어 뒤 띄어 쓴 외자 이름: "성명: 허 준", "| 성명 | 이 산 |", "대표자 김 구". 쌍점·칸 경계가 없으면 흔한 성이고 뒤에 글이 더 없을 때만
    re: new RegExp(`(?:${NAME_LABEL}|(?:${ROLE_RE})(?<rsep>[ \\t]{0,2}[:：]?[ \\t]{1,4}))(?<n>${SPACED_NAME2})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1) && !thValueCell(x) && (/[:：|>]/.test(g(x, "sep") + g(x, "sep2") + g(x, "rsep")) || (COMMON_SURNAMES.includes(g(x, "sur")) && loneNameSlot(x))),
  },
  { // 라벨 뒤: "성명: 홍길동", "| 성명 | 홍길동 |", "이름: 남궁현"
    // 쌍점 없는 라벨 뒤 외자 이름("성명 허준")은 뒤에 글이 더 없을 때만, 라틴 이름은 라벨의 영문 병기가 아닐 때("성명 HONG GILDONG")
    re: new RegExp(`${NAME_LABEL}(?<n>${hangulName(ALL_SURNAMES, tailPlain)}|${LATIN_LABEL_NAME}${FOREIGN_FOLLOW}|${CJK_NAME}${FOREIGN_FOLLOW})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => g(x, "latin") ? !LATIN_LABEL_WORD.test(g(x, "latin"))
      : nameOk(x, /[:：]/.test(g(x, "sep") + g(x, "sep2")) ? 2 : 1, loneNameSlot(x) && !thValueCell(x)),
  },
  { // 당사자 역할어 뒤: "피고인 최지훈은", "대표이사 오세진)", "작성자 한서율,"
    re: new RegExp(`(?:${ROLE_RE})${SEP}(?<n>${hangulName(ALL_SURNAMES, tailRole)}|${LATIN_NAME}${FOREIGN_FOLLOW}|${CJK_NAME}${FOREIGN_FOLLOW})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, g(x, "latin") || g(x, "cjk") ? 2 : 1, closedAfter(x) || loneNameSlot(x)),
  },
  { // 서명 표지 앞: "홍길동 (인)", "홍길동(서명 또는 인)", "홍 길 동 ㊞". 역할어 없이 이름만 적는 서명란
    re: new RegExp(`${NB}(?<!(?<![가-힣])[가-힣][ \\t]{1,4})(?:(?<n>${SPACED_NAME})(?=${SIGN_MARK}))`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1),
  },
  {
    re: new RegExp(`${NB}(?<n>${hangulName(ALL_SURNAMES, () => SIGN_MARK)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1) && !/[함됨]$/.test(nameOf(x)),
  },
  { // 라벨·역할어 뒤 띄어 쓴 이름: "성명: 홍 길 동", "신청인 홍 길 동"
    re: new RegExp(`(?:${NAME_LABEL}|(?:${ROLE_RE})[ \\t]{0,2}[:：]?[ \\t]{1,4})(?<n>${SPACED_NAME})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1),
  },
  { // "서명: 홍길동": 쌍점이 있을 때만("서명 이후"·"날인 여부"는 본문)
    re: new RegExp(`(?:서\\s?명|날\\s?인|서명자|서명인)\\s{0,2}[:：]\\s{0,2}(?<n>${hangulName(ALL_SURNAMES, tailRole)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1),
  },
  { // 직함 뒤: "과장 홍길동", "회장 : 도서연"(쌍점·발언자 쌍점이면 강한 문맥), 두 글자는 여격 조사가 붙을 때만
    // ("주무관 한솔에게"). 직함이 다른 낱말 꼬리인 자리("세면장 조도임"의 면장, "주차장"의 차장)는 직함이 아니다.
    // 빗금은 "…장" 직함 뒤만("학생회장/서지안"·"사회분과위원장/배수아"): 직종/분야("연구원/고고학")와 같은 모양이다(코퍼스 채용공고)
    re: new RegExp(`(?<t>${TITLE_RE})(?<sep>\\s{0,2}[:：]\\s{0,2}|\\s{1,3}|(?<=장)\\s?/\\s?)(?<n>${hangulName(ALL_SURNAMES, tailRole)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => !NOT_TITLE_TAIL.test(x.m.input!.slice(Math.max(0, x.m.index! - 3), x.m.index! + g(x, "t").length))
      && nameOk(x, sepHasColon(x) || colonAfter(x) ? 1 : 0, dativeAfter(x)),
  },
  { // 호칭 앞: "홍길동 씨", "홍길동님께", "Daniel Brown 씨가". "기업날씨"·"솜씨"·"글씨" 같은 씨 낱말, 회사 이름
    // ("한빛씨 주식회사")은 호칭이 아니다
    re: new RegExp(`${NB}(?<n>${hangulName(ALL_SURNAMES, () => `(?:(?<![날솜말글불맘])\\s?씨|\\s?님)(?:${P_ALL})?(?![가-힣])(?!\\s?(?:㈜|\\(주\\)|주식회사|유한회사))`)}|${LATIN_NAME}(?=\\s?(?:씨|님)(?:${P_ALL})?(?![가-힣]))|${CJK_NAME}(?=\\s?(?:씨|님)(?:${P_ALL})?(?![가-힣])))`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 2) && !clanName(x),
  },
  { // 받는 사람: "홍길동 귀하", "김구 귀하". 기관·직위("광진구청장 귀하"·"위원장 귀하"·"임직원 귀하")는 nameOk 가 거른다
    re: new RegExp(`${NB}(?<n>${hangulName(ALL_SURNAMES, () => "[ \\t]{0,2}귀하(?![가-힣])")})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1, true) && !nameOf(x).endsWith("님"),
  },
  { // 연락처 앞: "유다온(010-…)", "홍길동 ☎ 02-…", "| 김지유 | (051-…) |". 두 글자는 괄호가 바로 붙을 때만:
    // 기관 안내 표의 "마음상담센터 한별 | 031-…" 같은 기관 이름 칸(코퍼스 실측). 옆 칸 연락처면 칸 머리만(phoneCellOk)
    re: new RegExp(`${NB}(?<n>${hangulName(ALL_SURNAMES, () => PHONE_NEXT)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1, parenAfter(x)) && phoneCellOk(x),
  },
  { // 나이·성별 괄호 앞: "박도현(만 52세)", "서하(여, 31세)"
    re: new RegExp(`${NB}(?<n>${hangulName(ALL_SURNAMES, () => "\\s?[(（]\\s?(?:만\\s?\\d{1,3}\\s?세|\\d{1,3}\\s?세|여|남|女|男)\\s?[,，)）]")})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 2),
  },
  { // 직함 앞: "홍길동 과장", "김민수 국장에게"(약한 문맥), 칸 안 줄바꿈 "문가람<br>연구사". 직함 뒤에 연락처가 이어지면
    // 강한 문맥("편도윤 담당자(☎ …)")
    re: new RegExp(`${NB}(?<n>${hangulName(ALL_SURNAMES, () => `(?:\\s|<br>)(?:제\\d{1,2}\\s?)?(?:${TITLE_RE})(?:님)?(?:${P_ALL})?(?![가-힣])`)})(?:(?<after>(?:\\s|<br>)(?:${TITLE_RE})${PHONE_NEXT})|(?<weak>(?:\\s|<br>)(?:${TITLE_AFTER_RE})(?:님)?(?:${P_ALL})?(?![가-힣])))`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, g(x, "after") ? 1 : 0) && !universityAbbr(x, g(x, "after") + g(x, "weak")),
  },
  { // 직함을 붙여 쓴 이름: "홍길동과장", "김민수팀장님께". 같은 자리에 "정보화담당관"·"추진위원장"·"지하주차장" 이 더 흔해서 이름 음절로 된 세 글자만 보고,
    // 보통명사와 겹치는 직급(시장·지사·검사 …)은 뺀다("전월세시장")
    re: new RegExp(`${NB}(?<n>(?<sur>[${ALL_SURNAMES}])(?<given>[가-힣]{2}))(?=${titleJoined(TITLES.filter((t) => !t.startsWith("담당")))})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => likelyName(x) && nameOk(x, 0) && !TITLE_IN_NOUN_RE.test(x.m.input!.slice(span(x)![1] - 1)),
  },
  { // 이름 뒤 기관 붙은 직함: "한도윤 농촌진흥청장은", "서지안 기후에너지환경부 장관은", "신도현 법무부장관 직무대행은"
    // (NAME_ORG_TITLE). 보도자료가 기관장·간부를 부르는 방식으로, 직함 앞 변형은 기관 없는 직함만 본다. 약한 문맥: 이름 자리의
    // 코퍼스 모집단(세 글자 뒤 기관 직함 400여 곳)은 이름과 이미 걸러지는 낱말(위하여·조사된·공정위)뿐이었다. 직함 모양 명사
    // ("전시회 초청장")·대학 약칭("고려대 대학원 교수")은 아니다
    re: new RegExp(`${NB}(?<n>${hangulName(ALL_SURNAMES, () => "\\s")})(?<ot>\\s(?:${NAME_ORG_TITLE}))(?:\\s?직무(?:대행|대리))?(?:님)?(?:${P_ALL})?(?![가-힣])`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 0) && !NOT_TITLE_TAIL.test(g(x, "ot")) && !universityAbbr(x, g(x, "ot")),
  },
  { // 당사자 번호 나열: "피고 1. ○○은행(대표자 오세진) 2. 윤지호는", "2. Paul Kim은"
    re: new RegExp(`(?:${ROLE_RE})\\s{1,2}(?:1[.)]\\s?[^\\n]{1,60}?\\s)?\\d{1,2}[.)]\\s?(?<n>${hangulName(ALL_SURNAMES, tailRole)}|${LATIN_NAME}${FOREIGN_FOLLOW}|${CJK_NAME}${FOREIGN_FOLLOW})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, g(x, "latin") || g(x, "cjk") ? 2 : 1),
  },
  { // 표 칸 전체가 이름: 열 머리글이 성명·담당자·대표자 …
    re: new RegExp(`(?:^|\\||<t[dh][^<>]*>)\\s*${SIGN_DATE}(?<n>${hangulName(ALL_SURNAMES, () => `${SIGN_DATE_AFTER}\\s*(?:\\||<\\/t[dh]>|$)`, NOT_LONE_FINAL)})`, "dg"),
    span: "n", mask: NAME_MASK,
    // 외자 이름("허준")도 받되 "…명" 두 글자("차명"·"지명")는 이름 열 아래로 보이는 서식 이름표다. 「담당」 열과 결재란은 부서도 적어서
    // ("기획국"·"정책국": 앞 두 글자가 사전 낱말 + 국) 그 꼴은 뺀다
    ok: (x) => {
      const h = x.header() ?? ""
      const n = nameOf(x)
      const dept = n.length === 3 && n.endsWith("국") && STOP_WORDS.has(n.slice(0, 2))
      if (h === SIGNOFF_LINE) return nameOk(x, 1, true)
      if (h === SIGNOFF_HEADER || h === SIGNOFF_NEAR) return n.length > 2 && !dept && !SIGNOFF_WORD_RE.test(n) && nameOk(x, h === SIGNOFF_HEADER ? 1 : 0)
      if (!NAME_HEADER_RE.test(h)) return TITLE_HEADER_RE.test(h) && nameOk(x, 0)
      if (n.length === 2 && n.endsWith("명")) return false
      if (ROLE_HEADER_RE.test(h) && !STRONG_LABEL_RE.test(h) && !likelyName(x)) return false
      if (DEPT_HEADER_RE.test(h) && dept) return false
      return nameOk(x, 1, true)
    },
  },
  { // 이름 열의 띄어 쓴 외자 이름: "| 이 산 |"
    re: new RegExp(`(?:^|\\||<t[dh][^<>]*>)\\s*(?<n>${SPACED_NAME2})(?=\\s*(?:\\||<\\/t[dh]>|$))`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => NAME_HEADER_RE.test(x.header() ?? "") && COMMON_SURNAMES.includes(g(x, "sur")) && nameOk(x, 1),
  },
  { // 직함 칸 바로 옆 칸이 이름 하나: 결재란 "<td>주무관</td><td>김서준</td><td>복지기획팀장</td><td>유재민</td>".
    // 두 칸 모두 그 낱말뿐일 때만, 약한 문맥(흔한 성 + 세 글자, 두 글자도 흔한 성이면)으로: 옆 칸은 "귀하"·"직인"·"성명"·
    // "사무관" 같은 서식 낱말이 흔하다(코퍼스 직함 옆 두 글자 칸 40여 종 중 비인명은 전부 직함·계급·서식 낱말이라 걸러진다).
    // 머리글 행은 이름 칸이 아니다: HTML 은 <th>, GFM 은 첫 행(열 머리글이 없는 자리): "| 치과의원 | 한의원 |"
    // 칸 시작은 뒤돌아본다: 앞 칸이 "담당자 | 주무관" 처럼 성씨 글자로 시작하는 직함이면 그것을 이름에서 버린 뒤 그 칸부터 다시 찾는다
    re: new RegExp(`(?=[가-힣])(?<=(?:^|\\||<t[dh][^<>]*>)\\s*)(?:${TITLE_RE}|${ORG_TITLE})\\s*(?:(?<pipe>\\|)|<\\/t[dh]>\\s*<td[^<>]*>)\\s*(?<n>${hangulName(ALL_SURNAMES, () => "\\s*(?:\\||<\\/td>)")})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => (!g(x, "pipe") || x.header() !== undefined) && nameOk(x, 0, true),
  },
  { // 결재란 대결 표지: 칸 글이 "代" + 이름뿐 ("<td>代한도윤</td>": 결재권자 대신 서명한 사람, 코퍼스 실결재 문서)
    re: new RegExp(`(?:^|\\||<t[dh][^<>]*>)\\s*${SIGN_DATE}代\\s?(?<n>${hangulName(ALL_SURNAMES, () => "\\s*(?:\\||<\\/t[dh]>|$)")})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 0, true),
  },
  { // 회의록 화자 표지(직함 먼저): "○위원장 한도윤 의석을 정돈하여 …", "◯부의장 서지안 지금부터 …". 발언이 곧 이어져
    // 직함 뒤 변형의 끝 조건(뒤에 한글 낱말이면 명사구)에 걸리던 자리다: 코퍼스 회의록 3건의 화자 표지 845곳 중 9곳만
    // 잡혔다. 약한 문맥(흔한 성 세 글자): 붙여 쓴 동그라미 항목("○위원장 인사말")은 드문 성·두 글자로 갈린다
    re: new RegExp(`${SPEAKER_MARK}(?:${SPEAKER_TITLE})\\s(?<n>${hangulName(ALL_SURNAMES, () => "(?![가-힣])")})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 0, false, true) && !NOT_TITLE_TAIL.test(nameOf(x)),
  },
  { // 회의록 화자 표지(이름 먼저): "○오하람 위원 그런데 …", "◯문가람 의원 여기에 …"
    re: new RegExp(`${SPEAKER_MARK}(?<n>${hangulName(ALL_SURNAMES, () => `\\s(?:${SPEAKER_TITLE_AFTER})(?![가-힣])`)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 0),
  },
  { // 명시적인 속기록·회의록 라벨 바로 뒤의 발언자 + 의회 직함. 일반 본문의 "상임 위원"과 구분되는
    // 문맥에서만 두 글자 이름·드문 성을 허용한다. 라벨만 있는 "회의록: 신규 위원 ..."은 명사 필터를 유지한다.
    re: new RegExp(`(?<![가-힣])(?:속기록|회의록)[ \\t]{0,2}[:：][ \\t]{0,2}(?<n>${hangulName(ALL_SURNAMES, () => `[ \\t](?:${SPEAKER_TITLE_AFTER})(?:${P_ALL})?(?![가-힣])`)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 2),
  },
  { // 결문의 마지막 결재자: "예방과장 12/31" 다음 문단이나 같은 줄 끝에 이름만 온다("…과장 전결 07/15 박가온"). 나란한 결재선에서
    // 가장 흔히 빠지던 자리다: 이름이 직함이 아니라 날짜 뒤에 온다
    gate: /\d[/.]\s?\d|[전대]\s?결/,
    re: new RegExp(`${SIGN_TITLE}[ \\t]+(?:${SIGNED_ON}|[전대]\\s?결)[ \\t]*(?:\\n[ \\t]*){0,3}(?:代[ \\t]?)?(?<n>${hangulName(ALL_SURNAMES, () => "[ \\t]*(?:\\n|$)", NOT_LONE_FINAL)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1, true),
  },
  { // 결재선의 직급·직함 바로 뒤: "소방교 김가온 예방팀장 이서준 예방과장 12/31", "주무관 이솔 서무팀장 …". 날짜 붙은 직함이 같은 줄에
    // 있을 때만이라, 낱말과 겹쳐 직함 목록에서 뺀 계급(경사·경위·소방장)과 드문 성도 받는다
    gate: /\d[/.]\s?\d|협\s?조\s?자/,
    re: new RegExp(`(?<![가-힣])(?:${titleAlt([...TITLES, ...RANKS])}|${ORG_TITLE}|[가-힣0-9]{1,12}(?:서장|대장|반장))[ \\t]+(?:代[ \\t]?)?(?<n>${hangulName(ALL_SURNAMES, () => "(?:[ \\t]+[가-힣0-9]|[ \\t]*(?:\\n|$))", NOT_LONE_FINAL)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => onSignLine(x) && (nameOk(x, 1, true) || sureWord(nameOf(x))),
  },
  { // 주민등록번호·생년월일·전자우편 앞: "김가온 900101-1234567", "이서준(1990. 1. 1.생)", "| 박하늘 | (sky@korea.kr) |"
    gate: /@|\d{6}|생|번호/,
    re: new RegExp(`${NB}(?<n>${hangulName(ALL_SURNAMES, () => `(?:${BIRTH_NEXT}|${EMAIL_NEXT})`)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1, parenAfter(x)) && phoneCellOk(x) && !NAMELIKE_NOUNS.has(nameOf(x)),
  },
  { // 주민등록번호·계좌번호·전화번호 바로 뒤 괄호: "900101-1234567 (김가온)", "국민은행 123-45-678901(예금주 이서준)"
    gate: /\d{3}\s?[(（]/,
    re: new RegExp(`(?<=\\d{2,6}-(?:\\d{2,6}-)?[\\d*●○]{3,8}\\s?[(（]\\s?(?:예금주|명의)?\\s?[:：]?\\s?)(?<n>${hangulName(ALL_SURNAMES, () => "\\s?[)）]")})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOf(x).length > 2 && nameOk(x, 1) && likelyName(x),
  },
  { // 직함 칸과 연락처 칸 사이: "| 사무관 | 이해인 | (044-…) |". 보도자료 담당자 표의 이 칸에는 사람 이름만 온다
    gate: /[|>]/,
    re: new RegExp(`(?=[가-힣])(?<=(?:${titleAlt([...TITLES, ...RANKS])}|${ORG_TITLE})${CELL_GAP})(?<n>(?<dsur>${alt(DOUBLE_SURNAMES)})(?<dgiven>[가-힣]{1,2})|(?<sur>[${ALL_SURNAMES}])(?<given>[가-힣]{1,2}))(?![가-힣])(?=${PHONE_NEXT}|${EMAIL_NEXT})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: sureName,
  },
  { // 쌍점 붙은 이름표 뒤: "연구책임자: 김가온(한국대)", "고객명 : 이서준", "기안자: 박하늘 검토자: …"
    gate: /[:：]/,
    re: new RegExp(`${COLON_LABEL}\\s{0,2}[:：]\\s{0,2}(?<n>${hangulName(ALL_SURNAMES, (p) => `(?:${tailRole()}|(?:${p})?[ \\t]+[가-힣][가-힣 ]{0,9}[:：])`)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1, closedAfter(x) || loneNameSlot(x)) && (strongLabel(x) || likelyName(x)),
  },
  { // 이름표 칸 바로 옆 칸: "| 기안자 | 이서준 |", "<td>연구책임자</td><td>김가온</td>". 칸 전체가 이름일 때만
    gate: /[|>]/,
    re: new RegExp(`(?=[가-힣])(?<=(?:^|\\||<t[dh][^<>]*>)\\s*${COLON_LABEL}${CELL_GAP})(?<n>${hangulName(ALL_SURNAMES, () => "\\s*(?:\\||<\\/t[dh]>|<br>|$)")})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1) && (strongLabel(x) || likelyName(x)),
  },
  { // 자치단체장 앞: "김가온 광진구청장은", "이서준 태안군수", "박하늘 서울특별시장". 지역 이름이 붙은 단체장은 사람 자리가 분명하다
    gate: /청장|군수|시장|지사/,
    re: new RegExp(`${NB}(?<n>${hangulName(ALL_SURNAMES, () => `\\s(?:전\\s|현\\s)?(?:(?:${SIDO_ALT})\\s)?(?:(?:${alt(SIGUNGU.filter((w) => w.endsWith("구")))})청장|(?:${alt(SIGUNGU.filter((w) => w.endsWith("군")))})수|(?:${alt(SIGUNGU.filter((w) => w.endsWith("시")))})장|(?:서울|부산|대구|인천|광주|대전|울산|세종)(?:특별|광역|특별자치)?시장|(?:${SIDO_ALT})지사)(?:${P_ALL})?(?![가-힣])`, NOT_LONE_FINAL)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1) && likelyName(x),
  },
  { // 이름 + 긴 기관·부서 직함 (NAME_LONG_TITLE)
    gate: /[장관사원수리안실측]/,
    re: new RegExp(`${NB}(?<n>(?<sur>[${COMMON_SURNAMES}])(?<given>[가-힣]{2}))(?<ot>\\s(?:${NAME_LONG_TITLE}))(?:\\s?직무(?:대행|대리))?(?:님)?(?:${P_ALL})?(?![가-힣])`, "dg"),
    span: "n", mask: NAME_MASK,
    // 가운데 낱말이 이름이면 직함은 그 사람 것이다 ("공제회 김가온 이사장")
    ok: (x) => listedName(nameOf(x)) && !listedName(g(x, "ot").trim().split(/\s/)[0]) && !universityAbbr(x, g(x, "ot")) && !NOT_TITLE_TAIL.test(g(x, "ot")),
  },
  { // 이름 + 연구원·선생·매니저: "김가온 연구원이", "이서준 선생님". 기관 이름("정부출연 연구원")과 겹쳐 직함 목록에서 뺀 말이라 이름 음절까지 본다
    gate: /연구원|선생|매니저/,
    re: new RegExp(`${NB}(?<n>(?<sur>[${COMMON_SURNAMES}])(?<given>[가-힣]{2}))(?=\\s(?:연구원|선생|선생님|매니저)(?:${P_ALL})?(?![가-힣]))`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => listedName(nameOf(x)),
  },
  { // 기관 칸 옆 이름 칸: "| 한국대학교 | 김가온 |", "<td>㈜가온</td><td>이서준</td>" (위원·연구진 명단). 기관 바로 옆의 온전한 칸이라 약한 문맥
    gate: /[|>]/,
    re: new RegExp(`(?=[가-힣])(?<=(?:대학교|대학|대학원|연구원|연구소|공사|공단|재단|협회|(?:㈜|\\(주\\))[가-힣A-Za-z ]{2,20}|[가-힣A-Za-z ]{2,20}(?:㈜|\\(주\\)))${CELL_GAP})(?<n>${hangulName(COMMON_SURNAMES, () => "\\s*(?:\\||<\\/t[dh]>)")})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => listedName(nameOf(x)) || (!!g(x, "dsur") && nameOk(x, 0)),
  },
  { // 계급 + 점 + 이름: "<td>소방장.김가온</td>", "| 경위·이서준 |"
    gate: /[장교사위경령정감][.·ㆍ]/,
    re: new RegExp(`(?=[가-힣])(?<=(?:^|\\||<t[dh][^<>]*>|<br>)\\s*(?:${titleAlt([...TITLES, ...RANKS])})\\s?[.·ㆍ]\\s?)(?<n>${hangulName(ALL_SURNAMES, () => "\\s*(?:\\||<\\/t[dh]>|<br>|$)", NOT_LONE_FINAL)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1) && likelyName(x),
  },
  { // 이름 + 소속·직위 괄호: "김가온(특허청 심사관)", "이서준 (한국대 교수), …". 괄호 글이 직함으로 끝날 때만
    gate: /[(（]/,
    re: new RegExp(`${NB}(?<n>${hangulName(ALL_SURNAMES, () => `(?:\\s?|\\s*<br>\\s*)[(（](?![^()（）\\n|]*(?:또는|및|외)\\s)[^()（）\\n|]{0,40}?(?:${TITLE_RE}|전문의|연구위원|대사|멘토|(?:심사|조사|수사|감독|연구|사무|서기)관|지검 검사|지청 검사|검찰청 검사)[)）]`)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => listedName(nameOf(x)) || (!!g(x, "dsur") && nameOk(x, 0)),
  },
  { // 괄호 안 직함 + 이름, 이름 + 소속: "자원봉사캠프(캠프장 김가온)", "(센터장: 이서준)", "(박하늘, 충주시청 주무관)", "(옥다온 위원)"
    gate: /[(（]/,
    re: new RegExp(`[(（]\\s?[가-힣]{0,10}(?:${TITLE_RE}|캠프장|단장|반장|간사|대행)(?:\\s?[:：]\\s?|\\s{1,2})(?<n>${hangulName(ALL_SURNAMES, () => "\\s?[)）]", NOT_LONE_FINAL)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => sureWord(nameOf(x)) && nameOf(x).length > 2 && likelyName(x),
  },
  {
    gate: /[(（]/,
    re: new RegExp(`(?<=[(（]\\s?)(?<n>${hangulName(ALL_SURNAMES, () => `(?:\\s?,\\s?[^()（）\\n|,]{0,30}?(?:${TITLE_RE})\\s?[)）]|\\s(?:${TITLE_RE})\\s?[)）])`)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOf(x).length > 2 && likelyName(x) && nameOk(x, 1),
  },
  { // 명패 줄: "위  원   김가온", "전문연구원 이서준", "개발팀 박하늘", "주관책임자 최다온". 줄이 직함·역할과 이름으로 끝난다. 두 글자 이름은
    // 줄 맞춤 빈칸이 둘 이상일 때만("위원 구성"·"위원 추천" 은 제목이다)
    gate: /[가-힣][ \t]+[가-힣]{2,3}[ \t]*$/m,
    re: new RegExp(`(?=[가-힣])(?<=(?:^|[\\n\\t>])[ ]?|[ ]{2})(?:[가-힣]{0,6}(?:${NAMEPLATE})|[가-힣]{2,6}팀|${spaced(COLON_ROLES)})(?<gap>[ \\t]{1,12})(?<n>${hangulName(ALL_SURNAMES, () => "[ \\t]*(?:\\n|$)", NOT_LONE_FINAL)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => sureWord(nameOf(x)) && !NOT_TITLE_TAIL.test(x.m[0].slice(0, x.m[0].indexOf(g(x, "gap"))).trim()) && (nameOf(x).length > 2 ? likelyName(x) : g(x, "gap").length > 1),
  },
  { // 계급 앞: "김가온 소방위", "이서준 해군 대령". 낱말과 겹치는 계급(경감·경정·경위·경사·대위)은 뺀다 ("지방세 경감"·"이동식 경사로")
    gate: /소방[위경장교사령정]|총경|순경|경장|[대중소]령/,
    re: new RegExp(`${NB}(?<n>(?<sur>[${COMMON_SURNAMES}])(?<given>[가-힣]{2}))(?=\\s(?:(?:육군|해군|공군|해병대)\\s)?(?:소방[위경장교사령정]|총경|순경|경장|[대중소]령)(?:${P_ALL})?(?![가-힣]))`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => listedName(nameOf(x)),
  },
  { // 계급 약칭 + 점: "교.김가온<br>사.이서준", "(령. 박하늘)"
    gate: /[령경위장교사][.．]/,
    re: new RegExp(`(?=[가-힣])(?<=(?:^|\\||<t[dh][^<>]*>|<br>|[(（])\\s*(?:[령경위장교][.．]\\s?|사[.．]))(?<n>${hangulName(ALL_SURNAMES, () => "\\s*(?:\\||<\\/t[dh]>|<br>|[)）]|$)", NOT_LONE_FINAL)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1) && likelyName(x),
  },
  { // "김가온 외 3명", "(이서준 외, 2024)"
    gate: / 외/,
    re: new RegExp(`${NB}(?<n>${hangulName(ALL_SURNAMES, () => "\\s외\\s?(?:\\d{1,3}\\s?(?:명|인)(?![가-힣])|[,，.]?\\s?[(（]?(?:19|20)\\d\\d(?!\\d))")})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 0) && likelyName(x),
  },
  { // 칸이나 칸 안 한 줄이 이름 + 직위뿐: "제도운영팀<br>양가온 주임", "<td>이서준 선임연구원</td>", "- 박하늘 수출전문관<br>"
    gate: /[|>]/,
    re: new RegExp(`(?=[가-힣])(?<=(?:\\||<t[dh][^<>]*>|<br>)\\s*(?:[-·‧∙•ㆍ]\\s*)?)(?<n>${hangulName(ALL_SURNAMES, () => `(?:\\s|\\s?/\\s?)[가-힣]{0,6}(?:${alt([...TITLES, ...RANKS].filter((t) => !["감사", "검사", "의사", "시장", "지사", "통장", "경사", "고문", "수석", "선임", "기사"].includes(t)))})(?:님)?\\s*(?:\\||<\\/t[dh]>|<br>|[(（])`)})(?<ot>(?:\\s|\\s?/\\s?)[가-힣]{2,12})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => (listedName(nameOf(x)) || (!!g(x, "dsur") && nameOk(x, 0))) && !universityAbbr(x, g(x, "ot")) && !NOT_TITLE_TAIL.test(g(x, "ot")),
  },
  { // 기계가 쓴 글의 이름 값: "\"userName\": \"김가온\"", "<custNm>이서준</custNm>", "memberName=박하늘". fileName·deptNm 은 사람이 아니다
    gate: /name|nm/i,
    re: new RegExp(`(?<![A-Za-z])(?:(?<who>user|usr|cust(?:omer)?|member|mbr|emp(?:loyee)?|patient|person|owner|holder|sender|receiver|recipient|rcvr?|writer|author|applicant|full|kor(?:ean)?)[_-]?)?(?:name|nm)["']?\\s{0,2}[:=>]\\s{0,2}["']?(?<n>${hangulName(ALL_SURNAMES, () => "(?:[\"'<&,;})\\]\\s]|$)")})`, "dgi"),
    span: "n", mask: NAME_MASK,
    ok: (x) => g(x, "who") ? nameOk(x, 2) && !NAMELIKE_NOUNS.has(nameOf(x)) : nameOk(x, 1, true) && likelyName(x),
  },
  { // 주소 칸 바로 앞 칸: "01012345678|김가온|전라남도 완도군 …", 머리 줄이 없는 명단의 "| 이서준 | 서울특별시 광진구 … |"
    gate: new RegExp(`(?:\\||>)\\s*(?:${SIDO_ALT})`),
    re: new RegExp(`(?=[가-힣])(?<=(?:^|\\||<t[dh][^<>]*>)\\s*)(?<n>${hangulName(ALL_SURNAMES, () => `\\s*(?:\\||</t[dh]>\\s*<t[dh][^<>]*>)\\s*(?:\\(\\d{5}\\)\\s?)?(?:${SIDO_ALT})[가-힣]{0,5}\\s?[가-힣]{1,4}[시군구]\\s`)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1, true) && likelyName(x),
  },
  { // 이름 꼴 넷 이상의 나열: "(팀원) 김가온, 이서준, 박하늘, 최다온", 칸 안 "- 김가온<br>- 이서준<br>…", 한 행에 이름만 든 명단 표.
    // 문맥어가 없어도 명단이다
    gate: /[가-힣]{3}[^가-힣]{1,40}[가-힣]{3}[^가-힣]{1,40}[가-힣]{3}[^가-힣]{1,40}[가-힣]{3}/,
    re: new RegExp(`${NB}(?<n>(?<sur>[${COMMON_SURNAMES}])(?<given>[가-힣]{2}))(?![가-힣])`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: inNameRun,
  },
  { // 직함·역할 칸과 연락처 칸 사이의 띄어 쓴 외자 이름: "| 사무관 | 김 현 | (044-…) |" (보도자료 담당자 표)
    gate: /[|>]/,
    re: new RegExp(`(?=[가-힣])(?<=(?:${TITLE_RE}|${ORG_TITLE}|${ROLE_RE}|책임자)\\s*(?:\\||<\\/t[dh]>\\s*<t[dh][^<>]*>)\\s*)(?<n>${SPACED_NAME2})(?=${PHONE_NEXT}|${EMAIL_NEXT})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => nameOk(x, 1),
  },
  { // 나열: 앞에서 찾은 이름에 쉼표·와/과로 이어진 이름 ("문가윤, 방시우, 엄다인 등")
    re: new RegExp(`(?:[,、·]|(?<=[가-힣])(?:와|과))\\s{0,2}(?<n>${hangulName(ALL_SURNAMES, tailRole)})`, "dg"),
    span: "n", mask: NAME_MASK,
    ok: (x) => {
      const p = x.prev()
      const n = span(x)
      return !!p && !!n && p.rule === "name" && LIST_GAP_RE.test(x.m.input!.slice(p.end, n[0])) && nameOk(x, 0)
    },
  },
  { // 앞에서 찾은 한글 이름 옆의 한자 이름: "성명: 김가온 (金佳溫)", "| 김가온 | 金佳溫 |". 한글만 가리면 한자로 누구인지 보인다. 성명 이름표
    // 바로 뒤의 한자도 이름이다: "성명(한자): 金佳溫"
    gate: HAN_GATE,
    re: new RegExp(`(?=${HAN})(?<=(?<k>[가-힣])\\s?(?:[(（/,]\\s?|\\s|\\|\\s*|</t[dh]>\\s*<t[dh][^<>]*>\\s*)(?:한자\\s?[:：]?\\s?)?|(?<label>성\\s?명|이\\s?름|성\\s?함)(?:\\s?[(（]\\s?한\\s?자\\s?[)）])?\\s?(?:[:：]|\\||</t[dh]>\\s*<t[dh][^<>]*>)\\s*)(?<n>(?<h1>${HAN})(?<hrest>${HAN}{1,3}))(?!${HAN})`, "dg"),
    span: "n", mask: ["hrest"],
    ok: (x) => !!hanjaSurname(g(x, "h1") + g(x, "hrest")) && (!!g(x, "label") || x.endedAt(x.m.indices!.groups!.k[1]) === "name"),
  },
]

// ─── 학습 모델 스팬 마스킹 (redact-model.ts) ───────────────

/**
 * 학습 모델이 찾은 인명·주소 스팬을 룰 매치와 같은 서식으로 가린다: 인명은 성(겹성은 두 글자)을, 주소는 앞의
 * 시·도·시·군·구를 남기고 그 뒤 글자·숫자만 가린다. 구분자·공백·기존 가림표(○·*)는 그대로라 길이가 같다.
 * 공백을 뺀 두 글자 이하 인명은 다 가린다: 모델은 성 없는 이름("지훈이랑")도 잡아서 첫 글자가 성이라는 보장이 없다.
 * norm 은 normalizeForDetect 사본(같은 길이): 글자 판정을 그쪽에서 한다
 */
export function maskModelSpan(value: string, norm: string, rule: "name" | "address", maskChar: string): string {
  let keep = 0
  if (rule === "address") keep = REGION_PREFIX_RE.exec(norm)?.[0].length ?? 0
  else {
    const first = norm.search(/\p{L}/u)
    if (first >= 0 && norm.replace(/\s/g, "").length >= 3) {
      keep = first + (DOUBLE_SURNAMES.some((d) => norm.startsWith(d, first)) ? 2 : 1)
    }
  }
  let out = ""
  for (let i = 0; i < value.length; i++) out += i >= keep && /[\p{L}\p{N}]/u.test(norm[i]) ? maskChar : value[i]
  return out
}
