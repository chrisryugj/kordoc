/**
 * 글쓰기 프로필: 기관 견본 여러 건에서 서식 밖의 것(구성 순서·분량·끝맺음·머리 꼴·표기 버릇·자주 쓰는 말)을 재어 두고,
 * 새 원고를 그 견본과 견준다. 기관팩(agency-pack)이 서식을 배우듯 이 모듈은 글을 배운다: 특정 기관 전용 규칙이 아니다.
 *
 * 견본은 사람이 쓴 문서여야 한다. 생성형 AI 초안을 견본으로 쓰면 AI 말투를 배운다: AI 초안 신호(낱말·물결표 "∼"·"억 원"
 * 띄움·"(소제목)" 머리 남발)가 둘 이상인 견본은 내용 학습에서 빼고 알린다.
 * 프로필에는 수치와 짧은 구(여러 견본에 함께 나온 어절 둘)만 담는다. 원문 문장·이름·전화번호는 담지 않는다.
 */

import { lineRole } from "./template-scan.js"
import { mapPuaText } from "../shared/pua.js"
import type { GongmunLintFinding } from "./gongmun-lint.js"

/** 장·□ 제목의 역할 */
export type SectionRole =
  | "근거" | "배경" | "현황" | "개요" | "비교" | "세부계획" | "결과" | "예산" | "일정" | "향후계획" | "행정사항" | "효과" | "결론" | "문제" | "붙임" | "연계" | "기타"

/** 문서 종류: 제목 끝말·쪽수로 가른다 */
export type DocType = "원페이퍼" | "계획" | "검토" | "결과" | "착수" | "기본계획" | "사업별쪽" | "기타"
/** 사용자가 고를 수 있는 문서 종류 */
export const DOC_TYPES = ["원페이퍼", "계획", "검토", "결과", "착수", "기본계획", "사업별쪽"] as const

export interface Range { min: number; p10: number; median: number; p90: number; max: number }

export interface EndingMix { noun: number; num: number; ham: number; da: number; other: number; lines: number }

export interface SectionStat { role: SectionRole; share: number; pos: number }

export interface StructureProfile {
  /** 견본 수 */
  docs: number
  /** 역할마다 그 역할 □ 가 있는 견본 비율과 평균 상대 위치(0 처음 ~ 1 끝) */
  sections: SectionStat[]
  /** 첫 □·마지막 □ 의 역할 분포 */
  first: Partial<Record<SectionRole, number>>
  last: Partial<Record<SectionRole, number>>
  /** 흔한 역할(견본 30% 이상)을 평균 위치 순으로 */
  order: SectionRole[]
}

export interface WritingProfile {
  version: 1
  /** 배운 견본 수(AI 초안으로 뺀 것 제외) */
  samples: number
  /** AI 초안 신호로 뺀 견본: 견본 순서(0부터)와 신호 */
  excluded: { index: number; signals: string[] }[]
  /** 문서 종류별 견본 수 */
  types: Partial<Record<DocType, number>>
  structure: StructureProfile
  /** 견본 2건 이상인 종류만 */
  byType: Partial<Record<DocType, StructureProfile>>
  counts: { L0: Range; L1PerL0: Range; L2PerL1: Range }
  /** ○(L1)·-(L2) 줄 끝맺음 비율: 명사형·날짜숫자·~함/~음·~다 */
  endings: { L1: EndingMix; L2: EndingMix }
  /** 요지(리드) 문장 끝말 분포: "하고자 함"·"보고드림"·"보고함"·"기타" */
  lead: Record<string, number>
  /** ○ 줄 머리 꼴 비율: "항목: 값"·"(소제목) 내용"·두 글자 항목 띄움("기 간:"). parenP90 은 문서별 "(소제목)" 비율의 90% 값(○ 5줄 이상 문서) */
  heads: { labelValue: number; paren: number; spacedLabel: number; parenP90?: number }
  /** 표기 버릇: 문서 안 쓰임 횟수 합 */
  /** refDash 는 4.25.42 에 더함. 그 전 판 kordoc 이 만든 팩에는 없다 */
  notation: { yearQuote: Record<string, number>; range: Record<string, number>; eok: Record<string, number>; refDash?: Record<string, number> }
  /** 여러 견본에 함께 나온 어절 둘 (숫자·전화·이름 뺌) */
  phrases: string[]
  /** 견본 어디에도 없는 AI 초안 신호 낱말: 원고에 나오면 알린다 */
  aiWordsAbsent: string[]
}

// ─── 줄 읽기 ────────────────────────────────────────────

/** 파싱 마크다운 한 줄을 평문으로: 제목 #·굵게·밑줄·이스케이프를 걷는다 */
export function plainLine(line: string): string {
  return mapPuaText(line)
    .replace(/(?<!\\)<\/?(?:u|b|strong|em|i|sup|sub)>/gi, "")
    .replace(/\*\*/g, "")
    .replace(/\\([\\`*_{}[\]()#+\-.!~|<>$=&])/g, "$1")
    .replace(/^[\s　]*#{1,6}[\s　]+/, "")
    // 앞뒤 공백 걷기는 trim(정규식 \s 와 같은 공백, 　 포함). [\s　]+$ 는 줄 가운데 긴 공백에서 자리마다 끝까지 훑어 제곱이었다
    .trim()
}

/** 끝의 마침표·온점(。)·공백을 걷는다. /[.。\s]+$/ 를 지운 것과 같다. 정규식은 줄 가운데 긴 공백에서 자리마다 끝까지 훑어 제곱이었다 */
function trimEndDots(s: string): string {
  let end = s.length
  while (end > 0 && (s[end - 1] === "." || s[end - 1] === "。" || /\s/.test(s[end - 1]))) end--
  return s.slice(0, end)
}

/** 표·그림·HTML 줄 */
const NON_TEXT = /^(?:\||<|!\[|```)/

interface DocLine { role: "L0" | "L1" | "L2" | "L3" | "ref" | "other"; text: string; line: number }

/** 부호를 뗀 글 */
function body(text: string): string {
  return text.replace(/^[□■○●ㅇ◦❍\-–·ㆍ•▪▸※*\d.)]+[\s　]*/u, "").trim()
}

/** 본문 끝 표시("… 1부. 끝." · "끝.") */
const END_MARK = /끝\.?\s*$/

/** 본문 줄. "끝." 뒤(붙임 서식·참고로 실은 보도자료 원문)는 재지 않는다 */
function docLines(markdown: string): DocLine[] {
  const out: DocLine[] = []
  const raws = markdown.split(/\r?\n/)
  for (let i = 0; i < raws.length; i++) {
    const raw = raws[i]
    if (NON_TEXT.test(raw.trim())) continue
    const t = plainLine(raw)
    if (!t) continue
    const r = lineRole(t)
    const role = r === "L0" || r === "L1" || r === "L2" || r === "L3" || r === "ref" ? r : "other"
    out.push({ role, text: t, line: i + 1 })
    if (END_MARK.test(t) && /(?:^|[\s.])끝\.\s*$/.test(t)) break
  }
  return out
}

// ─── 분류 ───────────────────────────────────────────────

/** 앞에서부터 처음 맞는 규칙. 순서가 뜻이다("필요성 및 산출근거"는 배경, "비용 산출 근거"는 예산, "관련 법령"은 근거) */
const SECTION_RULES: [SectionRole, RegExp][] = [
  ["붙임", /^붙\s*임|^참\s*고(?:\s*자료)?$|용어\s*풀이/],
  ["결론", /^결\s*론/],
  ["배경", /^필요성/],
  ["예산", /산출\s*근거|예\s*산|소요\s*재원|사업비|산출|비\s*용/],
  ["근거", /근\s*거|법\s*령|법적|관련\s*규정/],
  ["행정사항", /행정\s*사항|협조\s*사항|협조\s*요청|부서별\s*역할|하실\s*일|할\s*일|역할\s*분담/],
  ["향후계획", /향후|추진\s*일정|일\s*정|로드맵|후속|중점\s*관리|관리\s*사항/],
  ["효과", /효\s*과|기대/],
  ["결과", /결\s*과|실\s*적|성\s*과/],
  ["비교", /비\s*교|방식|대안|방안\s*검토|비싼|저렴|대비/],
  ["문제", /문제|현\s*안|개선\s*(?:필요|사항)|애로/],
  ["배경", /배\s*경|필요성|목\s*적|취\s*지/],
  ["현황", /현\s*황|실\s*태|동향|사\s*례/],
  ["개요", /개\s*요|구\s*분/],
  ["세부계획", /계\s*획|내\s*용|방\s*향|과\s*제|운영|추진|전략|방안|구성|진\s*행|순\s*서|\(안\)$/],
]

/** "항목: 값" □ 의 항목이 개요 항목(기간·대상·일시·장소·방법·내용·규모·구분)이면 개요 */
const OVERVIEW_LABEL = /기\s*간|대\s*상|일\s*시|장\s*소|방\s*법|내\s*용|규\s*모|구\s*분|인\s*원|참\s*석/

/** □ 제목 → 역할. "항목: 값" 꼴이면 쌍점 앞 항목으로만 가른다(값 안의 "향후"·"추진"에 끌려가지 않게) */
export function sectionRole(title: string): SectionRole {
  let t = title.replace(/[\s　]+/g, " ").trim()
  const label = /^([^:：]{1,24})[:：]/.exec(t)?.[1]
  if (label) {
    if (/^결\s*론/.test(label)) return "결론"
    if (OVERVIEW_LABEL.test(label)) return "개요"
    t = label
  }
  for (const [role, re] of SECTION_RULES) if (re.test(t)) return role
  return "기타"
}

/** 일정·할 일 표 줄이 □ 로 읽힌 것: 날짜·시기(월중·상반기·까지)나 부서명(○○과·소관부서)으로 끝나는 두 어절 이상 줄 */
export function isScheduleItem(text: string): boolean {
  const t = trimEndDots(text).trim()
  const words = t.split(/[\s　]+/)
  if (words.length < 2) return false
  // 구분 글자(. 년 월)와 그 뒤 공백을 한 묶음으로. 구분 글자가 없으면 공백 수량자 둘이 맞닿아 "2026" 뒤 긴 공백에서 제곱이었다
  if (/(?:\d{4}\s*(?:[.년]\s*)?(?:\d{1,2}\s*(?:[.월]\s*)?(?:\d{1,2}\s*\.?)?)?(?:\([월화수목금토일]\))?|월\s*중|상반기|하반기|분기|연중|까지|중순|월말|월초)$/.test(t)) return true
  const last = words[words.length - 1]
  return /^[가-힣○]{1,10}과$/.test(last) && !/^(?:효과|결과|성과|교과|사과|역효과|기대효과)$/.test(last) || /^(?:소관\s*부서|각\s*부서|부서|전\s*부서)$/.test(last)
}

/**
 * 제목·쪽수 → 문서 종류. 쪽수를 모르면(원고 .md, 줄 배치 정보 없는 HWPX) □ 4개 이하인 짧은 계획·기타 문서를 원페이퍼로 본다
 */
export function docType(title: string, pages?: number, l0?: number): DocType {
  const t = title.replace(/[\s　]+/g, "")
  if (/기본계획|종합계획|중장기/.test(t)) return "기본계획"
  if (/착수/.test(t)) return "착수"
  if (/예산편성/.test(t)) return pages === 1 ? "원페이퍼" : "계획"
  if (/결과/.test(t)) return "결과"
  if (/검토|방향$/.test(t)) return "검토"
  if (pages === 1) return "원페이퍼"
  if (pages === undefined && l0 !== undefined && l0 > 0 && l0 <= 4) return "원페이퍼"
  if (/계획|방침/.test(t)) return "계획"
  return "기타"
}

/** ○·- 줄 끝맺음 */
export function endingKind(text: string): keyof Omit<EndingMix, "lines"> {
  const t = trimEndDots(body(text))
  if (!t) return "other"
  if (/다$/.test(t)) return "da"
  if (/(?:함|음|됨|임|드림|바람|요망)$/.test(t)) return "ham"
  // 끝 12자 안에 숫자가 있고 날짜·수량 꼴로 끝남: "2026. 11월 중", "35.9%(14건)", "’27. 1.~5."
  const tail = t.slice(-12)
  if (/\d/.test(tail) && /(?:[\d)%~.]|월|일|년|분기|중|까지|말|초|건|명|개|회|원|억|천|만|㎡|시간)$/.test(t)) return "num"
  if (/[가-힣A-Za-z)]$/.test(t)) return "noun"
  return "other"
}

const LABEL_VALUE = /^[가-힣][가-힣 ]{0,8}[\s　]*[:：]/
const PAREN_HEAD = /^[(（【\[][^()（）【】\[\]]{1,20}[)）】\]][\s　]*\S/
const SPACED_LABEL = /^[가-힣](?: {1,4}[가-힣]){1,3}[\s　]*[:：]/

/** AI 초안 신호 낱말: 사람이 쓴 보고서에서 드문 것 */
export const AI_WORDS = ["판정", "소결", "리스크", "As-Is", "To-Be", "환각 차단", "온톨로지", "근거 그래프", "자기교정"]
/** 통계·평가 지표 용어(β 계수·F1 점수): 행정 보고서 사람 글에는 드물고 AI 초안에 나온다 */
const STAT_JARGON = /β\s*[=+−-]?\s*[+−-]?\d|(?<![A-Za-z])F1(?![A-Za-z0-9])|자기\s*교정/

/** 요지 문장 끝말 */
function leadKind(s: string): string {
  const t = trimEndDots(s)
  if (/(?:하고자|고자|하려)\s*함$/.test(t)) return "하고자 함"
  if (/보고\s*드림$/.test(t)) return "보고드림"
  if (/보고\s*함$/.test(t)) return "보고함"
  return "기타"
}

// ─── 문서 하나 재기 ──────────────────────────────────────

/** 제목 끝말: 보고서 제목은 대개 이것으로 끝난다 */
const TITLE_END = /(?:계획|보고|검토|방향|결과|추진|방안|현황|요청|알림|대책|협조|운영|개최|도입|구축|조성|정비|개선)(?:\(안\)|안)?$/

/**
 * 제목 찾기: 첫 □ 앞 머리(표 칸 글 포함) 가운데 제목 끝말로 끝나는 6~60자 줄, 없으면 담당 줄(☎) 바로 앞 줄, 그도 없으면 첫 글 줄.
 * 제목은 머리 표 칸에 드는 일이 많고 문서 메타 제목은 비어 있거나 틀 이름이다
 */
export function guessTitle(markdown: string): string {
  const cands: string[] = []
  for (const raw of markdown.split(/\r?\n/)) {
    const t = plainLine(raw)
    if (!NON_TEXT.test(raw.trim()) && /^[□■]/u.test(t)) break
    if (/^\|/.test(raw.trim())) continue
    const parts = /<t[dh]\b/.test(raw) ? [...raw.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/g)].flatMap((m) => m[1].split(/<br\s*\/?>/)) : NON_TEXT.test(raw.trim()) ? [] : [raw]
    for (const p of parts) { const x = plainLine(p.replace(/<[^>]+>/g, "")); if (x) cands.push(x) }
  }
  const ok = (x: string) => x.length >= 6 && x.length <= 60 && !/☎|[:：]/.test(x) && !/^\d{4}\s*\./.test(x)
  const byEnd = cands.find((x) => ok(x) && TITLE_END.test(x.replace(/[\s　「」『』“”"']/g, "")))
  if (byEnd) return byEnd
  const tel = cands.findIndex((x) => /☎/.test(x))
  if (tel > 0 && ok(cands[tel - 1])) return cands[tel - 1]
  return cands.find(ok) ?? ""
}

export interface DocMeasure {
  title: string
  type: DocType
  /** □ 제목 역할 순서 */
  sections: SectionRole[]
  /** 사업별 쪽 모음(근거·개요로 시작해 예산으로 끝나는 묶음이 3번 이상)이면 묶음마다의 □ 역할 순서 */
  units?: SectionRole[][]
  l0: number
  l1PerL0: number[]
  l2PerL1: number[]
  endings: { L1: EndingMix; L2: EndingMix }
  lead: string | null
  heads: { l1: number; labelValue: number; paren: number; spacedLabel: number }
  notation: WritingProfile["notation"]
  aiSignals: string[]
  /** 어절 둘 묶음(문서 안 한 번만) */
  bigrams: Set<string>
  lines: DocLine[]
}

const emptyMix = (): EndingMix => ({ noun: 0, num: 0, ham: 0, da: 0, other: 0, lines: 0 })

/** 파싱 마크다운(또는 원고) 하나를 잰다. title·pages 를 모르면 첫 글 줄·undefined */
export function measureDocument(markdown: string, meta: { title?: string; pages?: number; type?: DocType } = {}): DocMeasure {
  const lines = docLines(markdown)
  const firstL0 = lines.findIndex((l) => l.role === "L0")
  const head = lines.slice(0, firstL0 < 0 ? Math.min(lines.length, 6) : firstL0)
  const title = (meta.title ?? guessTitle(markdown)).trim()
  const leadLine = head.filter((l) => l.text.length >= 20 && /(?:함|드림)\.?$/.test(l.text)).sort((a, b) => b.text.length - a.text.length)[0]
  const sections: SectionRole[] = [], titles: string[] = [], l1PerL0: number[] = [], l2PerL1: number[] = []
  const endings = { L1: emptyMix(), L2: emptyMix() }
  const heads = { l1: 0, labelValue: 0, paren: 0, spacedLabel: 0 }
  let parenL2 = 0, l2 = 0, prevSchedule = false
  for (const l of lines) {
    if (l.role === "L0") {
      // 일정·할 일 표 줄이 □ 로 잇따라 읽히면 향후계획 □ 하나와 그 항목들
      const sched = isScheduleItem(body(l.text))
      if (sched && prevSchedule) {
        l1PerL0[l1PerL0.length - 1]++
        l2PerL1.push(0)
        continue
      }
      prevSchedule = sched
      sections.push(sched ? "향후계획" : sectionRole(body(l.text)))
      titles.push(body(l.text))
      l1PerL0.push(0)
      continue
    }
    if (l.role === "L1" || l.role === "L2") prevSchedule = false
    if (l.role === "L1") {
      if (l1PerL0.length) l1PerL0[l1PerL0.length - 1]++
      l2PerL1.push(0)
      const b = body(l.text)
      heads.l1++
      if (LABEL_VALUE.test(b)) heads.labelValue++
      if (PAREN_HEAD.test(b)) heads.paren++
      if (SPACED_LABEL.test(b)) heads.spacedLabel++
    } else if (l.role === "L2") {
      if (l2PerL1.length) l2PerL1[l2PerL1.length - 1]++
      l2++
      if (PAREN_HEAD.test(body(l.text))) parenL2++
    }
    if (l.role === "L1" || l.role === "L2") {
      const mix = endings[l.role]
      mix[endingKind(l.text)]++
      mix.lines++
    }
  }
  const all = lines.map((l) => l.text).join("\n")
  const count = (re: RegExp) => (all.match(re) ?? []).length
  const notation = {
    yearQuote: { "’": count(/’\d{2}(?=[.\s년])/g), "'": count(/'\d{2}(?=[.\s년])/g) },
    range: { "~": count(/[\d.)월일분기]\s?~\s?[\d’'(]/g), "∼": count(/∼/g) },
    eok: { 억원: count(/\d억원/g), "억 원": count(/\d\s?억 원/g) },
    // ※ 줄을 「※ 참고 사례 – 타 자치구 …」처럼 띄어 쓴 반각 줄표로 잇는 줄 수(광진구 관행, 표기법 AI_EM_DASH 를 풀지 가름)
    refDash: { "–": count(/^[ \t>|]*※[^\n]*?[ \t]–[ \t]/gm) },
  }
  const aiSignals: string[] = []
  for (const w of AI_WORDS) if (all.includes(w)) aiSignals.push(w)
  if (notation.range["∼"] >= 3) aiSignals.push("물결표 ∼")
  if (notation.eok["억 원"] > 0) aiSignals.push("억 원 띄움")
  // (소제목) 머리는 ○·- 줄을 함께 센다: 초안마다 소제목 단계가 다르다
  if (heads.l1 + l2 >= 6 && (heads.paren + parenL2) / (heads.l1 + l2) > 0.5) aiSignals.push("(소제목) 머리 과다")
  if (STAT_JARGON.test(all)) aiSignals.push("통계·평가 용어")
  // 견본 HWPX 를 읽은 글 머리에 인용 요지(">")가 있으면 kordoc 이 만든 문서(원고의 요약 상자)다. 원고(.md) 검수에는 이 신호를 쓰지 않는다
  if (markdown.split(/\r?\n/).slice(0, 40).some((l) => /^>\s*\S.{9,}/.test(l.trim()))) aiSignals.push("인용 요지(>)")
  const bigrams = new Set<string>()
  for (const l of lines) {
    if (l.role === "other" && l !== leadLine) continue
    // 조사로 끝나는 어절("서울의"·"수립을")은 구의 끝이 아니다. 앞 어절과 묶지 않는다
    const words = body(l.text).split(/[\s　]+/)
    const ok = (w: string) => /^[가-힣]{2,8}$/.test(w) && !/[의을를에은는와과로도이가]$/.test(w)
    for (let i = 0; i + 1 < words.length; i++) if (ok(words[i]) && ok(words[i + 1])) bigrams.add(`${words[i]} ${words[i + 1]}`)
  }
  // 문서 끝에서 예산·계획 뒤에 오는 근거 □("법적 근거"·"관련 법령")는 참고 성격이라 붙임으로 본다
  for (let i = sections.length - 1; i > 0 && sections[i] === "근거"; i--) {
    if (sections.slice(0, i).some((r) => r !== "근거")) sections[i] = "붙임"
  }
  const units = businessUnits(sections, titles)
  return {
    title, type: units ? "사업별쪽" : meta.type ?? docType(title, meta.pages, sections.length), sections, ...(units ? { units } : {}),
    l0: sections.length, l1PerL0, l2PerL1, endings,
    lead: leadLine ? leadKind(leadLine.text) : null, heads, notation, aiSignals, bigrams, lines,
  }
}

/**
 * 사업별 쪽 모음(업무계획·추진방안): 사업마다 "추진근거 → 사업개요 → 추진계획 → 소요예산"이 되풀이된다. 근거(없으면 개요)로 시작하는
 * 묶음이 3번 이상이고 예산 □ 도 3번 이상이면 묶음으로 나눈다. 한 문서로 재면 □ 가 백 개를 넘고 순서가 엉킨다
 */
function businessUnits(sections: SectionRole[], titles: string[]): SectionRole[][] | undefined {
  const n = (r: SectionRole) => sections.filter((x) => x === r).length
  if (n("예산") < 3) return undefined
  const start: SectionRole | null = n("근거") >= 3 ? "근거" : n("개요") >= 3 ? "개요" : null
  if (!start) return undefined
  const units: SectionRole[][] = []
  sections.forEach((r0, i) => {
    // 사업이 어느 전략·과제에 속하는지 적는 □("AI 혁신방향", "추진전략 연계")는 묶음 안 "연계"(순서 판단 밖)
    const r: SectionRole = /혁신\s*방향|(?:추진|정책)\s*방향|전\s*략|연\s*계/.test(titles[i] ?? "") && r0 !== start ? "연계" : r0
    const cur = units[units.length - 1]
    // 근거 □ 없이 시작하는 사업: 예산 □ 뒤에 예산·붙임이 아닌 □ 가 오면 새 묶음
    if (r === start || !cur || (cur.includes("예산") && r !== "예산" && r !== "붙임")) units.push([])
    units[units.length - 1].push(r)
  })
  const real = units.filter((u) => u.includes("예산") && (u[0] === start || u[0] === "개요" || u[0] === "연계"))
  return real.length >= 3 ? real : undefined
}

// ─── 견본 묶어 프로필 만들기 ──────────────────────────────

function range(values: number[]): Range {
  const v = [...values].sort((a, b) => a - b)
  if (!v.length) return { min: 0, p10: 0, median: 0, p90: 0, max: 0 }
  const q = (p: number) => v[Math.min(v.length - 1, Math.max(0, Math.round(p * (v.length - 1))))]
  return { min: v[0], p10: q(0.1), median: q(0.5), p90: q(0.9), max: v[v.length - 1] }
}

const round = (x: number) => Math.round(x * 100) / 100

function structure(docs: { sections: SectionRole[] }[]): StructureProfile {
  const roles = new Map<SectionRole, { docs: number; pos: number[] }>()
  const first: Partial<Record<SectionRole, number>> = {}, last: Partial<Record<SectionRole, number>> = {}
  const withSections = docs.filter((d) => d.sections.length)
  for (const d of withSections) {
    // 위치는 문서마다 그 역할의 평균 하나. □ 가 백 개 넘는 기본계획 한 건이 순서를 다 정하지 않게
    const mine = new Map<SectionRole, number[]>()
    d.sections.forEach((r, i) => mine.set(r, [...(mine.get(r) ?? []), d.sections.length > 1 ? i / (d.sections.length - 1) : 0]))
    for (const [r, list] of mine) {
      const s = roles.get(r) ?? { docs: 0, pos: [] }
      s.docs++
      s.pos.push(list.reduce((a, b) => a + b, 0) / list.length)
      roles.set(r, s)
    }
    first[d.sections[0]] = (first[d.sections[0]] ?? 0) + 1
    const z = d.sections[d.sections.length - 1]
    last[z] = (last[z] ?? 0) + 1
  }
  const n = withSections.length || 1
  const sections = [...roles].map(([role, s]) => ({ role, share: round(s.docs / n), pos: round(s.pos.reduce((a, b) => a + b, 0) / s.pos.length) }))
    .sort((a, b) => a.pos - b.pos)
  for (const k of Object.keys(first) as SectionRole[]) first[k] = round(first[k]! / n)
  for (const k of Object.keys(last) as SectionRole[]) last[k] = round(last[k]! / n)
  return { docs: withSections.length, sections, first, last, order: sections.filter((s) => s.share >= 0.3 && s.role !== "기타").map((s) => s.role) }
}

function mixShare(list: EndingMix[]): EndingMix {
  const sum = list.reduce((a, m) => ({ noun: a.noun + m.noun, num: a.num + m.num, ham: a.ham + m.ham, da: a.da + m.da, other: a.other + m.other, lines: a.lines + m.lines }), emptyMix())
  const t = sum.lines || 1
  return { noun: round(sum.noun / t), num: round(sum.num / t), ham: round(sum.ham / t), da: round(sum.da / t), other: round(sum.other / t), lines: sum.lines }
}

/** AI 초안 신호가 이만큼 이상인 견본은 내용 학습에서 뺀다 */
const AI_SIGNAL_LIMIT = 2

/**
 * 견본(파싱 마크다운)들 → 글쓰기 프로필. 견본마다 title·pages 를 알면 함께 준다(문서 종류 가르기).
 * AI 초안 신호가 둘 이상인 견본은 빼되, 다 빠지면 뺀 견본 없이 그대로 쓰지 않고 빈 프로필 대신 전부로 잰다(알림은 남긴다)
 */
export function buildWritingProfile(samples: { markdown: string; title?: string; pages?: number }[]): WritingProfile {
  const measured = samples.map((s) => measureDocument(s.markdown, s))
  const excluded = measured.map((m, index) => ({ index, signals: m.aiSignals })).filter((x) => x.signals.length >= AI_SIGNAL_LIMIT)
  const skip = new Set(excluded.map((x) => x.index))
  const docs = measured.filter((_, i) => !skip.has(i)).length ? measured.filter((_, i) => !skip.has(i)) : measured
  const types: Partial<Record<DocType, number>> = {}
  for (const d of docs) types[d.type] = (types[d.type] ?? 0) + 1
  const byType: Partial<Record<DocType, StructureProfile>> = {}
  // 사업별 쪽 모음은 묶음 하나를 견본 하나로 센다
  const shapes = (list: DocMeasure[]) => list.flatMap((d) => (d.units ? d.units.map((u) => ({ sections: u })) : [{ sections: d.sections }]))
  for (const [t, n] of Object.entries(types) as [DocType, number][]) if (n >= 2 || t === "사업별쪽") byType[t] = structure(shapes(docs.filter((d) => d.type === t)))
  const lead: Record<string, number> = {}
  const leads = docs.map((d) => d.lead).filter((x): x is string => !!x)
  for (const k of leads) lead[k] = (lead[k] ?? 0) + 1
  for (const k of Object.keys(lead)) lead[k] = round(lead[k] / leads.length)
  const h = docs.reduce((a, d) => ({ l1: a.l1 + d.heads.l1, labelValue: a.labelValue + d.heads.labelValue, paren: a.paren + d.heads.paren, spacedLabel: a.spacedLabel + d.heads.spacedLabel }), { l1: 0, labelValue: 0, paren: 0, spacedLabel: 0 })
  const sumRec = (pick: (d: DocMeasure) => Record<string, number>) => {
    const out: Record<string, number> = {}
    for (const d of docs) for (const [k, v] of Object.entries(pick(d))) out[k] = (out[k] ?? 0) + v
    return out
  }
  // 자주 쓰는 말: 견본 3건 이상(견본 6건 미만이면 2건)에 함께 나온 어절 둘, 많이 나온 순 30개. 이름·고유명은 여러 문서에 겹치지 않아 걸러진다
  const df = new Map<string, number>()
  for (const d of docs) for (const b of d.bigrams) df.set(b, (df.get(b) ?? 0) + 1)
  const minDf = docs.length >= 6 ? 3 : 2
  const parenDocs = docs.filter((d) => d.heads.l1 >= 5).map((d) => d.heads.paren / d.heads.l1)
  const phrases = [...df].filter(([, n]) => n >= minDf).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 30).map(([p]) => p)
  return {
    version: 1,
    samples: docs.length,
    excluded,
    types,
    // 전체 구성은 사업별 쪽 모음을 빼고 문서 단위로: 묶음 수십 개가 전체 구성을 사업별 쪽으로 쏠리게 했다(기본계획 1건 → "견본 67건 중 91% 개요")
    structure: structure(docs.some((d) => !d.units) ? docs.filter((d) => !d.units) : shapes(docs)),
    byType,
    counts: { L0: range(shapes(docs).map((d) => d.sections.length).filter((n) => n > 0)), L1PerL0: range(docs.flatMap((d) => d.l1PerL0)), L2PerL1: range(docs.flatMap((d) => d.l2PerL1)) },
    endings: { L1: mixShare(docs.map((d) => d.endings.L1)), L2: mixShare(docs.map((d) => d.endings.L2)) },
    lead,
    heads: { labelValue: round(h.labelValue / (h.l1 || 1)), paren: round(h.paren / (h.l1 || 1)), spacedLabel: round(h.spacedLabel / (h.l1 || 1)), ...(parenDocs.length ? { parenP90: round(range(parenDocs).p90) } : {}) },
    notation: {
      yearQuote: sumRec((d) => d.notation.yearQuote), range: sumRec((d) => d.notation.range), eok: sumRec((d) => d.notation.eok),
      // 줄 수와, 그렇게 쓴 견본 수(docs). 견본 2건 이상이면 관행으로 본다
      refDash: { ...sumRec((d) => d.notation.refDash ?? {}), docs: docs.filter((d) => (d.notation.refDash?.["–"] ?? 0) > 0).length },
    },
    phrases,
    aiWordsAbsent: AI_WORDS.filter((w) => !docs.some((d) => d.lines.some((l) => l.text.includes(w)))),
  }
}

// ─── 원고를 프로필과 견주기 ─────────────────────────────

const pct = (x: number) => `${Math.round(x * 100)}%`

/** 표기 갈래 중 견본이 쓰는 쪽(기본 80% 이상)이 있으면 그것 */
function dominant(rec: Record<string, number>, share = 0.8): string | null {
  const total = Object.values(rec).reduce((a, b) => a + b, 0)
  if (total < 3) return null
  const top = Object.entries(rec).sort((a, b) => b[1] - a[1])[0]
  return top && top[1] / total >= share ? top[0] : null
}

/**
 * 원고를 견본 프로필과 견준다: 견본 범위를 벗어난 곳을 경고로. 원고는 마크다운(□·ㅇ·- 줄). 문서 종류는 첫 `# 제목` 으로 가르고,
 * 그 종류 견본이 2건 이상이면 종류별 구성과, 아니면 전체 구성과 견준다
 */
export function lintWithProfile(markdown: string, p: WritingProfile, opts: { docType?: DocType; pages?: number } = {}): GongmunLintFinding[] {
  const out: GongmunLintFinding[] = []
  const add = (line: number, rule: string, match: string, message: string, suggest?: string) =>
    out.push({ line, rule, severity: "warning", match: match.slice(0, 60), message, ...(suggest ? { suggest } : {}) })
  const title = /^#\s+(.+)$/m.exec(markdown)?.[1]
  const m = measureDocument(markdown, { ...(title ? { title } : {}), pages: opts.pages, type: opts.docType })
  const l0Lines = m.lines.filter((l) => l.role === "L0")
  // 구성: 흔한 절이 빠짐(그 종류 견본 5건 이상·출현 80% 이상), 순서가 견본과 거꾸로, 첫·끝 절.
  // 사업별 쪽 모음은 묶음마다 사업별 쪽 견본과 견주고, 그 견본이 없으면 구성은 보지 않는다
  const checkShape = (sections: SectionRole[], lines: DocLine[], st: StructureProfile, where: string) => {
    if (!sections.length) return
    if (st.docs >= 5) {
      for (const s of st.sections) {
        if (s.share >= 0.8 && s.role !== "기타" && s.role !== "붙임" && !sections.includes(s.role)) {
          add(lines[0]?.line ?? 1, "WP_SECTION_MISSING", s.role, `${where} 중 ${pct(s.share)}에 있는 '${s.role}' □ 가 없음`, `견본 순서: ${st.order.join(" → ")}`)
        }
      }
    }
    // 순서는 역할마다 처음 나온 자리로 본다: 긴 문서는 같은 역할 □ 가 여러 번 나와 짝마다 세면 경고가 쏟아진다
    const stat = new Map(st.sections.map((s) => [s.role, s]))
    const firsts: { role: SectionRole; i: number }[] = []
    sections.forEach((r, i) => { if (r !== "연계" && !firsts.some((x) => x.role === r)) firsts.push({ role: r, i }) })
    for (let k = 0; k + 1 < firsts.length; k++) {
      const a = stat.get(firsts[k].role), b = stat.get(firsts[k + 1].role)
      if (a && b && a.share >= 0.3 && b.share >= 0.3 && a.pos - b.pos > 0.4) {
        add(lines[firsts[k + 1].i]?.line ?? 1, "WP_SECTION_ORDER", `${a.role} → ${b.role}`, `'${b.role}' □ 가 '${a.role}' □ 뒤에 옴: ${where}에서는 보통 '${b.role}' □ 가 앞`, `견본 순서: ${st.order.join(" → ")}`)
      }
    }
    const f = sections[0], z = sections[sections.length - 1]
    if (st.docs >= 3 && f !== "기타" && !st.first[f]) add(lines[0]?.line ?? 1, "WP_SECTION_FIRST", f, `첫 □ 가 '${f}': ${where}의 첫 □ 는 ${Object.keys(st.first).join("·")}`)
    if (st.docs >= 3 && z !== "기타" && z !== "붙임" && !st.last[z]) add(lines[lines.length - 1]?.line ?? 1, "WP_SECTION_LAST", z, `마지막 □ 가 '${z}': ${where}의 마지막 □ 는 ${Object.keys(st.last).join("·")}`)
  }
  const whereOf = (t: DocType) => (p.byType[t] ? `견본 '${t}' ${p.byType[t]!.docs}건` : `견본 ${p.structure.docs}건`)
  if (m.units) {
    const st = p.byType["사업별쪽"]
    if (st) {
      let at = 0
      for (const u of m.units) {
        const from = m.sections.indexOf(u[0], at)
        checkShape(u, l0Lines.slice(from, from + u.length), st, whereOf("사업별쪽"))
        at = from + u.length
      }
    }
  } else checkShape(m.sections, l0Lines, p.byType[m.type] ?? p.structure, whereOf(m.type))
  // 분량
  const c = p.counts
  if (p.samples >= 3 && !m.units && m.l0 && (m.l0 < c.L0.min || m.l0 > c.L0.max)) add(l0Lines[0]?.line ?? 1, "WP_L0_COUNT", `□ ${m.l0}개`, `□ ${m.l0}개: 견본은 ${c.L0.min}~${c.L0.max}개`)
  m.l1PerL0.forEach((n, i) => {
    if (p.samples >= 3 && n > c.L1PerL0.max) add(l0Lines[i]?.line ?? 1, "WP_L1_PER_L0", `○ ${n}개`, `이 □ 아래 ○ ${n}개: 견본은 □ 하나에 ○ ${c.L1PerL0.p10}~${c.L1PerL0.p90}개(최대 ${c.L1PerL0.max})`, "○ 를 묶거나 □ 를 나눔")
  })
  const l1Lines = m.lines.filter((l) => l.role === "L1")
  m.l2PerL1.forEach((n, i) => {
    if (p.samples >= 3 && n > c.L2PerL1.max) add(l1Lines[i]?.line ?? 1, "WP_L2_PER_L1", `- ${n}개`, `이 ○ 아래 - ${n}개: 견본은 최대 ${c.L2PerL1.max}개`)
  })
  // 끝맺음: ~다·~함 이 견본보다 많음
  for (const lv of ["L1", "L2"] as const) {
    const mine = m.endings[lv], ref = p.endings[lv]
    if (mine.lines < 5 || ref.lines < 10) continue
    const sym = lv === "L1" ? "○" : "-"
    const da = mine.da / mine.lines, ham = mine.ham / mine.lines
    if (da > ref.da + 0.1) add(1, "WP_ENDING_DA", `${sym} ~다 ${pct(da)}`, `${sym} 줄 ${pct(da)}가 '~다'로 끝남: 견본은 ${pct(ref.da)}`, `명사형(~ 추진·~ 강화·~ 마련)으로`)
    if (ham > ref.ham + 0.15) add(1, "WP_ENDING_HAM", `${sym} ~함 ${pct(ham)}`, `${sym} 줄 ${pct(ham)}가 '~함·~음'으로 끝남: 견본은 ${pct(ref.ham)}`, `명사형으로. '~함'은 요지·결론 줄에만`)
  }
  // 머리 꼴: (소제목) 남발
  if (m.heads.l1 >= 6) {
    const paren = m.heads.paren / m.heads.l1
    // 견본 평균이 아니라 문서별 비율의 90% 값과 견준다: 이유를 나열하는 원페이퍼는 사람 글도 20~40%
    const limit = Math.max(0.3, (p.heads.parenP90 ?? p.heads.paren * 2) + 0.1)
    if (paren > limit) add(1, "WP_PAREN_HEAD", `(소제목) ${pct(paren)}`, `○ 줄 ${pct(paren)}가 '(소제목) 내용' 머리: 견본은 문서 90%가 ${pct(p.heads.parenP90 ?? p.heads.paren)} 이하`, "이유·근거를 나열할 때만 쓰고 나머지는 바로 내용으로")
  }
  // 표기 버릇
  const lineOf = (re: RegExp) => m.lines.find((l) => re.test(l.text))?.line ?? 1
  const range = dominant(p.notation.range)
  if (range === "~" && m.notation.range["∼"]) add(lineOf(/∼/), "WP_NOTATION_RANGE", "∼", "범위 기호 '∼': 견본은 '~'", "~")
  const eok = dominant(p.notation.eok)
  if (eok === "억원" && m.notation.eok["억 원"]) add(lineOf(/억 원/), "WP_NOTATION_EOK", "억 원", "'억 원' 띄움: 견본은 '억원' 붙여 씀", "억원")
  // 연도 약칭 따옴표는 기관 안에서도 문서마다 갈린다(문서 안에서만 한 가지): 견본이 95% 넘게 한쪽일 때만
  const yq = dominant(p.notation.yearQuote, 0.95)
  for (const q of ["’", "'"]) if (yq && yq !== q && m.notation.yearQuote[q]) add(lineOf(new RegExp(`${q}\\d{2}`)), "WP_NOTATION_YEAR", `${q}26`, `연도 약칭 따옴표 '${q}': 견본은 '${yq}'`, yq)
  // AI 초안 신호 낱말: 견본에 없는 것만
  for (const w of p.aiWordsAbsent) {
    const at = m.lines.find((l) => l.text.includes(w))
    if (at) add(at.line, "WP_AI_WORD", w, `'${w}': 견본 ${p.samples}건에 없는 말(생성형 AI 초안에 흔함)`, w === "리스크" ? "우려" : undefined)
  }
  return out
}

// ─── 사람이 읽는 작성 요령 ─────────────────────────────────

/** 프로필 → 작성 요령 마크다운 (기관팩 guide.md·writing_guide 도구) */
export function writingGuide(p: WritingProfile, kind?: DocType): string {
  const st = (kind && p.byType[kind]) || p.structure
  const lines: string[] = []
  lines.push(`### 글쓰기 규칙 (견본 ${p.samples}건 실측${kind && p.byType[kind] ? ` · '${kind}' ${st.docs}건` : ""})`, "")
  if (p.excluded.length) lines.push(`AI 초안 신호가 많아 배우지 않은 견본: ${p.excluded.map((x) => `${x.index + 1}번째(${x.signals.join(", ")})`).join(" · ")}`, "")
  const types = Object.entries(p.types).map(([t, n]) => `${t} ${n}`).join(" · ")
  if (types) lines.push(`- 견본 종류: ${types}`)
  if (st.order.length) lines.push(`- □ 순서: ${st.order.join(" → ")}`)
  const firsts = Object.entries(st.first).sort((a, b) => b[1] - a[1]).map(([r, s]) => `${r} ${pct(s)}`).join(" · ")
  const lasts = Object.entries(st.last).sort((a, b) => b[1] - a[1]).map(([r, s]) => `${r} ${pct(s)}`).join(" · ")
  if (firsts) lines.push(`- 첫 □: ${firsts}`)
  if (lasts) lines.push(`- 마지막 □: ${lasts}`)
  const c = p.counts
  lines.push(`- 분량: □ ${c.L0.min}~${c.L0.max}개(가운데 ${c.L0.median}), □ 하나에 ○ ${c.L1PerL0.p10}~${c.L1PerL0.p90}개, ○ 하나에 - ${c.L2PerL1.p10}~${c.L2PerL1.p90}개`)
  const e1 = p.endings.L1, e2 = p.endings.L2
  if (e1.lines) lines.push(`- ○ 끝맺음: 명사형 ${pct(e1.noun)} · 날짜·숫자 ${pct(e1.num)} · ~함·~음 ${pct(e1.ham)} · ~다 ${pct(e1.da)}`)
  if (e2.lines) lines.push(`- - 끝맺음: 명사형 ${pct(e2.noun)} · 날짜·숫자 ${pct(e2.num)} · ~함·~음 ${pct(e2.ham)} · ~다 ${pct(e2.da)}`)
  const leads = Object.entries(p.lead).sort((a, b) => b[1] - a[1]).map(([k, s]) => `${k === "기타" ? "그 밖" : `'~${k}'`} ${pct(s)}`).join(" · ")
  if (leads) lines.push(`- 요지 문장 끝: ${leads}`)
  lines.push(`- ○ 머리: '항목: 값' ${pct(p.heads.labelValue)} · '(소제목) 내용' ${pct(p.heads.paren)} · 두 글자 항목 띄움('기 간:') ${pct(p.heads.spacedLabel)}`)
  const notes: string[] = []
  const yq = dominant(p.notation.yearQuote), rg = dominant(p.notation.range), ek = dominant(p.notation.eok)
  if (yq) notes.push(`연도 약칭 ${yq}26`)
  if (rg) notes.push(`범위 '${rg}'`)
  if (ek) notes.push(`'${ek}'`)
  if (notes.length) lines.push(`- 표기: ${notes.join(" · ")}`)
  if (p.phrases.length) lines.push(`- 견본에 자주 나온 말: ${p.phrases.slice(0, 15).join(" · ")}`)
  if (p.aiWordsAbsent.length) lines.push(`- 견본에 없는 말(쓰지 않음): ${p.aiWordsAbsent.join(" · ")}`)
  return lines.join("\n") + "\n"
}
