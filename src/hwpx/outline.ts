/**
 * 마크다운 블록 → 공문서 의미 아웃라인 (v5).
 *
 * 입력이 #/##/###·리스트 깊이·명시 부호(□ ㅇ - ㆍ ※ 1. 가.) 어느 꼴이든 하나의 depth로
 * 정규화한다 — 같은 내용이면 같은 결과. 규칙:
 *   - 첫 h1 → 제목.  h2 → 장(chapter).  h3~h6 → 항목 depth (level-3).
 *   - 리스트 항목 depth = (현재 장 안의 마지막 h3+ 항목 depth + 1) + 리스트 들여쓰기.
 *     h3+가 없으면 리스트 들여쓰기 그대로 (□부터).
 *   - 문단·항목 선두의 명시 부호는 depth를 강제한다(□0 ㅇ○1 -2 ㆍ3 / 1.→0 가.→1 1)→2 …).
 *     개조식 스킴에서 법정 부호는 "소제목(sub)"으로 남긴다(실측: ○ 아래 '가. 기술인력' 한컴돋움 13).
 *   - ※·'* ' 선두 → 참고(ref). 붙임 → attach. 제목 직후 인용문 → 요약 박스(summary), 그 외 인용 → ref.
 *   - <center>/<right> 문단은 정렬만 붙여 para.
 */

import { LINK_DEST, type MdBlock } from "./md-runs.js"
import { stripChapterNumber, stripTitleBullet } from "./gaejosik.js"
import { isPictureCaption, isPictureOnly } from "./gen-image.js"
import { legalHangulMarkers, markerOrdinal, numberClass } from "./hangul-marker.js"
import { ListLevels } from "./list-levels.js"
import { leadsWithDate } from "../shared/numbering.js"

export type OutlineNode =
  | { kind: "title"; text: string }
  | { kind: "chapter"; text: string; index: number; /** 작성자가 쓴 장 번호("Ⅰ"·"1"·"가") — 서울 방침서 장 상자 번호칸 */ label?: string }
  | { kind: "item"; depth: number; text: string; /** 명시 법정 부호(개조식 문서 안 소제목) */ legalMarker?: string; /** 헤딩(h3+)에서 온 항목 — 사이 문단이 번호를 끊지 않는다 */ fromHeading?: boolean; /** 보존할 선두 부호(❶➊⇒↳ — 업무보고 9대 과제·결론 줄) */ marker?: string; /** 원고에 적힌 번호 부호("2."·"(다)"): 법정 번호를 원고대로 잇는다 */ written?: string }
  /** h3~h6 헤딩을 항목이 아니라 서식 틀(절 띠·소제목 박스·항목 띠)로 남긴 것 — headingFrames 옵션 */
  | { kind: "heading"; level: number; text: string }
  | { kind: "ref"; depth: number; text: string; /** 원고 부호가 * (주석 줄) */ star?: boolean }
  /** picture: 그림만 든 문단 또는 그 바로 아래 설명 줄("그림 1. …") */
  | { kind: "para"; depth: number; text: string; align?: "CENTER" | "RIGHT"; picture?: "image" | "caption" }
  | { kind: "attach"; text: string }
  | { kind: "summary"; text: string }
  /** 결론 상자("⇒ …")·참고 상자(본문 인용문 "> ※ 참고 …"): callouts 옵션(광진구 보고서) */
  | { kind: "callout"; box: "conclusion" | "ref"; text: string }
  | { kind: "block"; depth: number; block: MdBlock }

// 부호 → 단계. ❑❏ㅁ(0)·◎(1)·ㅡ‣▪▫(2)는 실무 문서(교육청·학교 결재문)에 섞여 쓰이는 변형 —
// 영문 `o`/`O`/`0`은 영문 문장 선두 오탐이라 넣지 않는다 (v4.13.0)
const BOX_MARKERS: Record<string, number> = {
  "□": 0, "■": 0, "❑": 0, "❏": 0, "ㅁ": 0,
  "○": 1, "ㅇ": 1, "◦": 1, "●": 1, "❍": 1, "◎": 1,
  "-": 2, "–": 2, "―": 2, "—": 2, "ㅡ": 2, "‣": 2, "▪": 2, "▫": 2,
  "ㆍ": 3, "·": 3, "•": 3, "∙": 3,
}
const LEGAL_RE = /^(\d{1,2}\.|[가-힣]\.|\d{1,2}\)|[가-힣]\)|\(\d{1,2}\)|\([가-힣]\)|[①-⑳]|[㉮-㉻])\s+/u
/**
 * 부호를 그대로 남기는 선두 글리프 — 중앙부처 업무보고 실측: 9대 과제 ❶~❿(U+2776~)·➊~➓(U+278A~) 0단계,
 * ⇒ 결론 0단계, ↳ 부연 1단계. 스킴 marker 로 바꾸지 않고 depth 만 강제한다(keepMarkers 옵션).
 */
const KEEP_MARKERS: Record<string, number> = { "⇒": 0, "↳": 1, "☞": 0, "▸": 3 }
/** ▸ — 서울 방침서 4단계(- 아래 사례·수치 나열, 한컴돋움 13) */
const KEEP_RE = /^([❶-❿➊-➓⇒↳☞▸])\s*/u
const BOX_RE = /^([□■❑❏ㅁ○ㅇ◦●❍◎\-–―—ㅡ‣▪▫ㆍ·•∙])\s+/u
/** 부호에 여는 부호가 바로 붙은 항목("ㅇ『2024 …』에 따르면", "ㅇ「법」") — 자모 ㅇ 뒤에 낫표·괄호·따옴표가 오면 낱말일 수 없다 */
const BOX_TIGHT_RE = /^([□■ㅇ○])(?=[「『‘“(（[【])/u
/** ※·＊ 선두, 또는 '* ' (별표 뒤 공백). `**굵게**:` 로 시작하는 항목의 `**` 는 참고 부호가 아니다 */
const REF_RE = /^(※|＊|\*(?=\s))\s*/u
const BUNIM_RE = /^붙\s*임(?:\s|[:：]|$)/
/** 출처·자료·근거 표기 항목 — 본문 항목이 아니라 ※ 참고(작은 글씨)로. 번호를 붙여 쓴 것("1. 근거: 「지방자치법」 제28조")은 항목이다:
 *  바꾸면 기안문이 "2." 부터 시작한다. 실문서 3,989건에서 출처를 적은 줄 83개는 기호를 붙였거나(74) 부호가 없었다(9) */
const SOURCE_RE = /^(출처|자료|근거|참고)\s*[:：]/
/** 장 제목 선두 번호 "Ⅰ. " "1. " "가. " — 서울 방침서 장 상자 번호는 작성자마다 다르다(상자 있는 15건: 로마 숫자 8·아라비아 숫자 6·가나다 1) */
export const CHAPTER_LABEL_RE = /^([ⅠⅡⅢⅣⅤⅥⅦⅧⅨⅩⅪⅫ]+|\d{1,2}|[가나다라마바사아자차카타파하])[.)]\s+/u
/** 법령 인용 뒤 붙는 법제처 MST·ID 코드 "(282791)": 공문에 쓰지 않는 내부 식별자라 벗긴다 */
const LAW_CODE_RE = /(?<!\s)\s*\((\d{5,8})\)/g
/**
 * 코드 바로 앞 글이 법령 이름인가: 낫표로 묶은 이름, 세 글자 이상 한글 낱말이 법률·법·령·규칙·조례·규정·고시·훈령·예규·지침으로 끝남,
 * "… 관한 법률", 두 글자 법률(민법·형법·상법·헌법). "방법(12345)"·"불법(…)"·"규정(…)" 같은 두 글자 낱말은 본문이라 둔다
 */
const LAW_NAME_END = /(?:[」』]|(?<![가-힣])(?:민법|형법|상법|헌법|법률)|[가-힣]{2}(?:법률|법|령|규칙|조례|규정|고시|훈령|예규|지침)[」』]?)$/

/** "개인정보 보호법(20260315)" 의 여덟 자리 날짜. 법령 코드가 아니라 본문이다 */
const DATE8_RE = /^(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/

/** KOSIS 통계표 번호("DT_1YL21161"·"DT_106N_03_0200045"·"DT_BA102")와 그 나열. 숫자가 든 네 글자 이상만이다: "DT_ABC" 는 본문이다 */
const STAT_ID = "DT_(?=[A-Z_]*\\d)[A-Z0-9_]{4,}\\b"
const STAT_IDS = `${STAT_ID}(?:\\s*[,，·/]\\s*${STAT_ID})*(?!\\s*[,，·/]\\s*DT_)`
/**
 * 괄호 안이나 구절 끝에 적은 통계표 번호: "장비 DT_1234 를 발주함"·"DT_1YL21161을 내려받아" 처럼 문장에 쓴 이름은 본문이다.
 * 차례로 번호만 든 괄호, 괄호 첫머리의 번호(뒤 쉼표까지), 구절 끝의 번호(앞 쉼표까지). 다른 글이 함께 든 괄호("(인구총조사, DT_1IN1502)")는 남긴다
 */
const STAT_ID_RE = new RegExp([
  `(?<!\\s)\\s*\\(\\s*${STAT_IDS}\\s*\\)`,
  `(?<=\\()\\s*${STAT_IDS}\\s*[,，]\\s*`,
  `(?<!\\s)[,，]?\\s*\\b${STAT_IDS}(?=\\s*(?:[(),，.;·/」』\\]]|$))`,
].join("|"), "gm")

/** 인라인 코드·링크(그림): stripLawCodes 가 손대지 않는 구간 */
const CODE_OR_LINK_RE = new RegExp("`[^`]+`|!?\\[[^[\\]]*\\]\\(" + LINK_DEST + "\\)", "g")

/**
 * 공문에 남으면 안 되는 내부 식별자·도구 흔적: 법령 코드 "(282791)", KOSIS 표 ID "DT_1YL21161",
 * "(법정동코드 11215-10700)", "…, 통계 MCP 조회"류 도구 언급. 출처는 기관·자료명만 남긴다. 지운 글은 removed 에 담아 경고로 알린다
 */
export function stripLawCodes(text: string, removed: string[] = []): string {
  const drop = (m: string): string => { removed.push(m.trim().replace(/^[,，]\s*|\s*[,，]$/g, "")); return "" }
  // 인라인 코드·링크 안 글은 그대로 둔다: 쉼표·마침표 앞 공백 지우기가 `cp a .` 를 `cp a.` 로 바꿨다
  const kept: string[] = []
  const masked = text.replace(/\x01/g, "").replace(CODE_OR_LINK_RE, (m) => `\x01${kept.push(m) - 1}\x01`)
  return masked
    .replace(LAW_CODE_RE, (m: string, code: string, at: number, s: string) => (LAW_NAME_END.test(s.slice(Math.max(0, at - 40), at)) && !DATE8_RE.test(code) ? drop(m) : m))
    // 공백으로 시작하는 꼴은 공백 묶음 첫 자리에서만 잰다(?<!\s): 묶음 가운데 자리마다 끝까지 다시 훑어 공백 2만 칸에 0.8초였다
    .replace(STAT_ID_RE, drop)
    // 행정 구역 코드만: "업종(코드 56211)" 같은 본문 코드는 둔다
    .replace(/(?<!\s)\s*\((?:법정동|행정동|시군구|지역)\s*코드\s*[\d-]+\)/g, drop)
    // 도구 흔적은 쉼표 뒤 "○○ MCP 조회"로 끝나는 꼴과 괄호 "(○○ MCP 조회)"만 — 본문의 "공개 MCP 서버" 같은 낱말은 남긴다.
    // 도구 이름 없이 쉼표로 늘어놓은 "문서 검색, MCP 호출, 보고서 작성" 은 본문이다
    // 낱말 앞뒤 공백은 낱말이 있을 때만(\s*[…]*\s* 는 긴 공백을 두 몫으로 나누는 길이 제곱이었다)
    .replace(/[,，]\s*[가-힣A-Za-z·]+\s*MCP\s*(?:조회|호출|응답)(?=\s*(?:[),，.;]|$))/gm, drop)
    .replace(/(?<!\s)\s*\(\s*(?:[가-힣A-Za-z·]+\s*)?MCP\s*(?:조회|호출|응답)\s*\)/g, drop)
    // 쉼표·문장 끝 마침표 앞 공백만 지운다. 소수 ".5"·확장자 ".hwpx"·도메인 ".go.kr" 앞 띄어쓰기는 본문이다
    .replace(/(?<!\s)\s+(?=[,，]|\.(?=\s|$|[)\]」』’”'"]))/g, "")
    .replace(/[,，]\s*$/g, "")
    // 연속 공백은 한 칸으로. 끝 표시 앞 2타("…합니다.  끝.")는 둔다
    .replace(/ {2,}(?![*_~]*끝\s*\.)/g, " ")
    .trim()
    .replace(/\x01(\d+)\x01/g, (_, k: string) => kept[+k])
}

/** 아웃라인을 쓰지 않는 글(개조식·보도자료 본문, 미리보기 글)에서도 식별자를 지운다. 붙임 줄은 아웃라인과 같이 두고, 지울 것이 없는 글은 빈칸까지 그대로다 */
export function stripBlockCodes(b: MdBlock, removed: string[] = []): MdBlock {
  if (!b.text || !(b.type === "heading" || b.type === "list_item" || b.type === "blockquote" || b.type === "paragraph")) return b
  if (b.type === "paragraph" && (b.bunim || BUNIM_RE.test(b.text.trim().replace(/^\*\*/, "")))) return b
  const n = removed.length, text = stripLawCodes(b.text, removed)
  return removed.length > n ? { ...b, text } : b
}

const quoteCodes = (found: string[]): string => {
  const shown = [...new Set(found)]
  return shown.slice(0, 5).map((s) => `"${s.slice(0, 40)}"`).join(", ") + (shown.length > 5 ? ` 외 ${shown.length - 5}가지` : "")
}

/** 지운 식별자 경고(없으면 빈 목록). 백틱 안 글은 지우지 않는다 */
export function removedCodesWarning(removed: string[]): string[] {
  return removed.length ? [`공문에 쓰지 않는 내부 식별자로 보고 ${removed.length}곳을 뺐습니다: ${quoteCodes(removed)}. 필요한 글이면 원고에서 백틱(\`)으로 감싸세요`] : []
}

/** 표 칸에 든 식별자 경고. "통계표 번호" 열처럼 일부러 적은 표가 있어 칸의 글은 지우지 않는다 */
export function tableCodesWarning(blocks: MdBlock[]): string[] {
  const found: string[] = []
  for (const b of blocks) {
    const cells = b.type === "table" ? (b.rows ?? []).flat() : b.type === "html_table" ? [b.text ?? ""] : []
    for (const c of cells) for (const t of c.split(/<[^<>]*>/)) stripLawCodes(t, found)
  }
  return found.length ? [`표 칸에 내부 식별자로 보이는 글 ${found.length}곳이 있습니다(표는 고치지 않습니다): ${quoteCodes(found)}. 공문에 쓰지 않을 번호면 원고에서 지우세요`] : []
}

export function legalMarkerDepth(marker: string): number {
  if (/^\d{1,2}\.$/.test(marker)) return 0
  if (/^[가-힣]\.$/.test(marker)) return 1
  if (/^\d{1,2}\)$/.test(marker)) return 2
  if (/^[가-힣]\)$/.test(marker)) return 3
  if (/^\(\d{1,2}\)$/.test(marker)) return 4
  if (/^\([가-힣]\)$/.test(marker)) return 5
  if (/^[①-⑳]$/u.test(marker)) return 6
  return 7
}

/**
 * 선두 명시 부호 해석 — {kind, depth, marker, rest}. keep = ❶⇒↳ 등 글리프 보존 부호(keepMarkers 옵션일 때만).
 * hangul = 원고에서 부호로 인정한 한글 부호(legalHangulMarkers): 주면 그 밖의 "(주) "·"월) "·"네. " 는 글로 둔다
 */
export function parseLeadingMarker(text: string, keepMarkers = false, hangul?: ReadonlySet<string>): { kind: "box" | "legal" | "ref" | "keep" | null; depth: number; marker: string; rest: string } {
  // 굵게가 부호를 감싼 줄("**ㅇ 전문가 자문회의** (4회)") — 부호를 굵게 밖으로 꺼낸다(항목 굵기는 스킴이 정한다)
  // 파서가 마크다운 목록과 겹치지 않게 이스케이프해 낸 부호("\- 소항목"·"1\) 세부", blocksToMarkdown listDepth)는 부호로 읽는다
  const t = text.replace(/^[\s　]+/, "").replace(/^\\(?=-\s)/, "").replace(/^(\d{1,2})\\(?=[.)]\s)/, "$1")
    .replace(/^(\*\*|__)([□■ㅇ○◦●❍◎▸※-])\1(?=\s|$)/u, "$2")
    .replace(/^(\*\*|__)([□■ㅇ○◦●❍◎▸※-])\s*(?=\S)/u, "$2 $1")
  const ref = REF_RE.exec(t)
  if (ref) return { kind: "ref", depth: 0, marker: ref[1], rest: t.slice(ref[0].length).trim() }
  if (keepMarkers) {
    const keep = KEEP_RE.exec(t)
    if (keep) return { kind: "keep", depth: KEEP_MARKERS[keep[1]] ?? 0, marker: keep[1], rest: t.slice(keep[0].length).trim() }
  }
  const box = BOX_RE.exec(t) ?? BOX_TIGHT_RE.exec(t)
  if (box) return { kind: "box", depth: BOX_MARKERS[box[1]] ?? 3, marker: box[1], rest: t.slice(box[0].length).trim() }
  // "10. 28.(수) 14:00" 의 "10." 은 부호가 아니라 월이다
  const legal = leadsWithDate(t) ? null : LEGAL_RE.exec(t)
  if (legal && !(hangul && /[가-힣]/.test(legal[1]) && !hangul.has(legal[1]))) return { kind: "legal", depth: legalMarkerDepth(legal[1]), marker: legal[1], rest: t.slice(legal[0].length).trim() }
  return { kind: null, depth: 0, marker: "", rest: t }
}

/**
 * 숫자 위계 원고(서울 방침서 16건 중 1: "1." → "1)" → "①" → "-") — □·ㅇ 부호가 없고 숫자 부호 갈래가 둘 이상이면
 * 갈래가 처음 나온 순서를 단계로 삼는다(1.→0 1)→1 ①→2). 한 갈래뿐인 번호 목록은 위계가 아니라 목록이라 null.
 */
function numberRanks(blocks: MdBlock[], hangul: ReadonlySet<string>): Map<string, number> | null {
  const order: string[] = []
  for (const b of blocks) {
    if (b.type !== "list_item" && b.type !== "paragraph") continue
    const lm = parseLeadingMarker((b.text ?? "").trim(), false, hangul)
    if (lm.kind === "box" && lm.depth <= 1) return null
    const m = b.type === "list_item" && b.ordered ? b.marker : lm.kind === "legal" ? lm.marker : null
    if (m && !order.includes(numberClass(m))) order.push(numberClass(m))
  }
  return order.length >= 2 ? new Map(order.map((c, i) => [c, i])) : null
}

export interface OutlineOptions {
  /** 개조식 스킴이면 명시 법정 부호를 소제목으로 보존, 법정 스킴이면 항목으로 재부호 */
  gaejosik: boolean
  /** 제목(h1)을 아웃라인에서 소비할지 — 기안문은 두문 제목으로 쓴다 */
  consumeTitle: boolean
  /** 제목 직후 인용문을 요약 박스로 (보고서형) */
  summaryFromQuote: boolean
  /** 인용문을 위치와 무관하게 전부 요약 박스로 (업무보고형 — 장·절마다 성과 요약 박스) */
  quoteBox?: boolean
  /** h3~h6 을 항목이 아니라 heading 노드로 남기고 리스트 깊이에도 영향을 주지 않는다 (업무보고형 절·소제목·항목 띠) */
  headingFrames?: boolean
  /** ❶➊⇒↳ 선두 글리프를 보존한 항목으로 (업무보고형) */
  keepMarkers?: boolean
  /** 명시 부호 항목 아래 목록을 원고 들여쓰기와 관계없이 바로 한 단계 아래로 ("□ …" 뒤 네 칸 들여 쓴 "- …" → ㅇ): 광진구 보고서·견본.
   *  업무보고·서울 방침서(headingFrames)는 이 동작을 늘 켠다 */
  listUnderMarker?: boolean
  /** 숫자 위계 원고(numberRanks)면 숫자 부호를 보존한 항목으로 — 서울 방침서 */
  numbered?: boolean
  /** □·ㅇ 를 글자로 쓴 원고에서 앞에 부호 항목이 없는 "- …" 목록(소제목·서술 문단 바로 아래)은 - 단계(2)로: 서울 방침서.
   *  이런 원고의 "-" 는 마크다운 목록 문법과 겹친 셋째 단계 부호다 */
  dashUnderHeading?: boolean
  /** "⇒ …" 줄은 결론 상자, 요약이 아닌 본문 인용문은 참고 상자로: 광진구 보고서 */
  callouts?: boolean
}

export interface Outline {
  title: string | null
  nodes: OutlineNode[]
  /** 본문에 □/ㅇ 명시 부호가 있었는지 — 기안문 개조식형 자동감지 */
  hasBoxMarkers: boolean
  /** 숫자 위계 원고(1. → 1) → ①) — numbered 옵션일 때만 */
  numbered: boolean
  /** 장(h2) 수 */
  chapters: number
  /** 8단계보다 깊어 8단계로 맞춘 목록 항목 수 */
  overDepth: number
  /** stripLawCodes 가 지운 글 */
  removed: string[]
}

export function buildOutline(blocks: MdBlock[], opts: OutlineOptions): Outline {
  const nodes: OutlineNode[] = []
  let title: string | null = null
  let chapters = 0
  let headingDepth = -1   // 현재 장 안의 마지막 h3+ 항목 depth (-1 = 없음)
  let lastItemDepth = -1  // 마지막 항목 depth (참고·표 들여쓰기 기준)
  let seenBody = false    // 제목·요약 이후 본문(항목·장) 시작 여부
  let hasBoxMarkers = false
  let overDepth = 0
  const removed: string[] = []

  const keep = !!opts.keepMarkers
  const hangul = legalHangulMarkers(blocks.map((b) => b.text ?? ""))
  /** 부호 없는 마크다운 목록의 단계. 직전 명시 부호 항목의 한 단계 아래에서 시작한다("ㅇ (먹거리) …" 문단 뒤 "- 신선란 …" → -(2단계)) */
  const lists = new ListLevels(blocks, blocks.map((b) =>
    b.type === "list_item" ? b.ordered ? b.marker : undefined : b.type === "paragraph" ? parseLeadingMarker(b.text ?? "", keep, hangul).marker : undefined), !opts.gaejosik)
  /** 개조식 문서의 "가." 소제목 갈래별 단계. "가. … / - … / 나. …" 의 "나." 가 사이 목록 단계로 내려가 "- …" 가 계단처럼 깊어졌다 */
  const subs = new Map<string, number>()
  const pushItem = (depth: number, text: string, legalMarker?: string, fromHeading = false, marker?: string, explicit = true, written?: string) => {
    nodes.push({ kind: "item", depth, text, ...(legalMarker ? { legalMarker } : {}), ...(fromHeading ? { fromHeading: true } : {}), ...(marker ? { marker } : {}), ...(written !== undefined && !opts.gaejosik ? { written } : {}) })
    lastItemDepth = depth
    seenBody = true
    if (explicit) { if (fromHeading) lists.reset(false); else lists.mark(depth, !!legalMarker) }
  }
  const pushSub = (marker: string, text: string) => {
    const kind = numberClass(marker), depth = (markerOrdinal(marker) === 1 ? undefined : subs.get(kind)) ?? Math.max(lastItemDepth, 0)
    subs.set(kind, depth)
    pushItem(depth, text, marker)
  }
  /** 법정 스킴에서 장(h2)·소제목이 윗단계를 차지해 "1." 목록이 내려간 만큼: 그 아래 적은 "가."·"1)" 도 같이 내려간다
   *  (안 내리면 "1." 과 그 아래 "가." 가 한 단계에 나란히 놓인다). 동그라미 번호는 법 조문의 항("②")을 옮긴 것이 많아 부호를 바꾸지 않는다 */
  const legalDepth = (marker: string) => {
    const depth = legalMarkerDepth(marker)
    return depth >= 6 ? depth : depth + Math.min(lists.numberDepth, 7 - depth)
  }
  const ranks = opts.numbered ? numberRanks(blocks, hangul) : null
  const boxDoc = !!opts.dashUnderHeading && blocks.some((b) => {
    if (b.type !== "paragraph" && b.type !== "list_item") return false
    const lm = parseLeadingMarker((b.text ?? "").trim())
    return lm.kind === "box" && lm.depth <= 1
  })

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i]
    lists.at = i
    switch (b.type) {
      case "heading": {
        const lvl = b.level ?? 1
        const raw = stripLawCodes((b.text ?? "").trim(), removed)
        if (lvl === 1 && title === null && opts.consumeTitle) { title = stripTitleBullet(raw) || raw; break }
        if (lvl <= 2) {
          const label = leadsWithDate(raw) ? undefined : CHAPTER_LABEL_RE.exec(raw)?.[1]
          nodes.push({ kind: "chapter", text: stripChapterNumber(raw) || raw, index: ++chapters, ...(label ? { label } : {}) })
          lists.reset(true); subs.clear()
          // 법정 스킴: h2가 1단계(1.)를 차지하므로 아래 리스트는 가.부터 (개조식은 장이 별도 층)
          headingDepth = opts.gaejosik ? -1 : 0; lastItemDepth = opts.gaejosik ? -1 : 0; seenBody = true
          break
        }
        // 업무보고형: h3~h6 은 서식 틀(절 띠·소제목 박스·항목 띠) — 리스트 깊이는 그대로 □부터
        if (opts.headingFrames) {
          const lm = parseLeadingMarker(raw, keep, hangul)
          nodes.push({ kind: "heading", level: lvl, text: lm.kind === "legal" || lm.kind === "keep" ? lm.rest : raw })
          lastItemDepth = -1; lists.reset(false); seenBody = true
          break
        }
        // h3+ → 항목. 선두 법정 부호("가. ")는 벗긴다(스킴이 부호를 다시 붙인다).
        // 법정 스킴에서 장(h2)은 첫째 단계(1.) 항목이므로 그 아래 h3 는 둘째 단계(가.)부터: 형제(1. 2.)로 번호가 이어지던 것
        const depth = Math.min(lvl - 3 + (!opts.gaejosik && chapters > 0 ? 1 : 0), 7)
        const lm = parseLeadingMarker(raw, false, hangul)
        pushItem(depth, lm.kind ? lm.rest : raw, undefined, true)
        headingDepth = depth
        break
      }
      case "list_item": {
        const text = stripLawCodes((b.text ?? "").trim(), removed)
        const lm = parseLeadingMarker(text, keep, hangul)
        if (opts.callouts && /^⇒/.test(text)) { nodes.push({ kind: "callout", box: "conclusion", text }); seenBody = true; break }
        if (!b.ordered && lm.kind !== "legal" && SOURCE_RE.test(lm.kind === "box" ? lm.rest : text)) { nodes.push({ kind: "ref", depth: lastItemDepth + 1, text: lm.kind ? lm.rest : text }); break }
        if (b.marker === "*" && !/^\*/.test(text) && opts.gaejosik) { nodes.push({ kind: "ref", depth: lastItemDepth + 1, text, star: true }); break }
        if (lm.kind === "ref") { nodes.push({ kind: "ref", depth: lastItemDepth + 1, text: lm.rest, ...(lm.marker !== "※" ? { star: true } : {}) }); break }
        if (ranks && b.ordered && b.marker) { pushItem(Math.min(ranks.get(numberClass(b.marker)) ?? 0, 7), text, undefined, false, b.marker); break }
        // 법정 스킴: 마크다운 번호 목록 꼴 "1) 세부" 는 셋째 단계 명시 부호다(문단 "가. 목적" 과 같다). 들여쓰기로 단계를 정하면
        // 첫째 단계 "2." 나 넷째 단계 "가)" 가 되었다. "1." 목록은 마크다운 목록 그대로 들여쓰기·헤딩이 단계를 정한다
        if (!opts.gaejosik && b.ordered && b.marker && /^\d{1,2}\)$/.test(b.marker) && !lm.kind) { pushItem(legalDepth(b.marker), text, undefined, false, undefined, true, b.marker); break }
        if (lm.kind === "box") { hasBoxMarkers = true; pushItem(lm.depth, lm.rest); break }
        if (lm.kind === "keep") { pushItem(lm.depth, lm.rest, undefined, false, lm.marker); break }
        if (lm.kind === "legal" && opts.gaejosik) { pushSub(lm.marker, lm.rest); break }
        const written = b.ordered ? b.marker : lm.kind === "legal" ? lm.marker : undefined
        const indent = b.indent ?? 0, framed = opts.headingFrames || opts.listUnderMarker, mark = lists.marked
        // □·ㅇ 원고의 "-" 목록: 부호 항목이 없거나(서술 문단 뒤도) 더 깊은 부호(▸) 뒤면 - 단계(2)로 돌아온다
        const dash = boxDoc && !b.ordered && b.marker === "-" && (mark < 0 || mark >= 2 || lists.afterText)
        const below = parseLeadingMarker(blocks[i + 1]?.text ?? "", keep, hangul)
        const first = dash ? 2
          // □ 바로 아래 네 칸 들여 쓴 "- …" 는 원고 들여쓰기(□ 0칸 · ㅇ 2칸 · - 4칸)의 단계를 지킨다
          : mark >= 0 && !lists.apart(below.kind === "box" ? below.depth : undefined) ? Math.max(mark + 1, framed ? 0 : indent)
          : headingDepth + 1 + (framed && headingDepth >= 0 ? 0 : indent)
        const depth = lists.next(first)
        if (depth > 7) overDepth++
        pushItem(Math.min(depth, 7), lm.kind === "legal" ? lm.rest : text, undefined, false, undefined, false, written)
        break
      }
      case "paragraph": {
        // 줄 전체를 굵게로 감싼 붙임("**붙임 운영기준 1부.  끝.**") — 붙임 서식이 굵기를 정한다
        const before = removed.length
        const text = stripLawCodes((b.text ?? "").trim(), removed).replace(/^\*\*(붙\s*임[^*]*)\*\*$/, "$1")
        if (!text) break
        // 붙임 블록 둘째 줄부터: 들여 쓰지 않은 "2. 예산서 1부." 도 붙임 줄이다(선행 공백만 보면 본문 2. 항목으로 다시 읽혔다)
        if (BUNIM_RE.test(text) || (nodes.length && nodes[nodes.length - 1].kind === "attach" && (b.bunim || /^\s/.test(b.text ?? "")))) {
          removed.length = before // 붙임 줄은 원고 글 그대로 쓴다
          nodes.push({ kind: "attach", text: b.text ?? "" }); break
        }
        const ctr = /^<center>([\s\S]*)<\/center>$/i.exec(text)
        if (ctr) { nodes.push({ kind: "para", depth: 0, text: ctr[1].trim(), align: "CENTER" }); break }
        const rgt = /^<right>([\s\S]*)<\/right>$/i.exec(text)
        if (rgt) { nodes.push({ kind: "para", depth: 0, text: rgt[1].trim(), align: "RIGHT" }); break }
        const lm = parseLeadingMarker(text, keep, hangul)
        if (opts.callouts && /^⇒/.test(text)) { nodes.push({ kind: "callout", box: "conclusion", text }); seenBody = true; break }
        if (lm.kind === "ref") { nodes.push({ kind: "ref", depth: lastItemDepth + 1, text: lm.rest, ...(lm.marker !== "※" ? { star: true } : {}) }); break }
        if (lm.kind !== "legal" && SOURCE_RE.test(lm.kind ? lm.rest : text)) { nodes.push({ kind: "ref", depth: lastItemDepth + 1, text: lm.kind ? lm.rest : text }); break }
        if (lm.kind === "box") { hasBoxMarkers = true; pushItem(lm.depth, lm.rest); break }
        if (lm.kind === "keep") { pushItem(lm.depth, lm.rest, undefined, false, lm.marker); break }
        if (lm.kind === "legal") {
          if (ranks) pushItem(Math.min(ranks.get(numberClass(lm.marker)) ?? 0, 7), lm.rest, undefined, false, lm.marker)
          else if (opts.gaejosik) pushSub(lm.marker, lm.rest)
          else pushItem(legalDepth(lm.marker), lm.rest, undefined, false, undefined, true, lm.marker)
          break
        }
        const prev = nodes[nodes.length - 1]
        const picture = isPictureOnly(text) ? "image" : prev?.kind === "para" && prev.picture === "image" && isPictureCaption(text) ? "caption" : undefined
        nodes.push({ kind: "para", depth: 0, text, ...(picture ? { picture } : {}) })
        seenBody = true
        // 목록 사이의 그림과 설명 줄은 표처럼 항목의 자료다: 뒤 목록의 단계를 끊지 않는다
        if (!picture) lists.paragraph()
        break
      }
      case "blockquote": {
        const lines = stripLawCodes(b.text ?? "", removed).split("\n").map((l) => l.trim()).filter(Boolean)
        if (!lines.length) break
        // 요약박스는 줄 경계 보존(3줄 개조식 요약), 참고는 한 문단. quoteBox(업무보고)는 위치 무관 전부 박스
        if (opts.quoteBox || (opts.summaryFromQuote && !seenBody)) nodes.push({ kind: "summary", text: lines.join("\n") })
        else if (opts.callouts) nodes.push({ kind: "callout", box: /^⇒/.test(lines[0]) ? "conclusion" : "ref", text: lines.join("\n") })
        else nodes.push({ kind: "ref", depth: lastItemDepth + 1, text: lines.join(" ").replace(/^※\s*/, "") })
        break
      }
      default:
        nodes.push({ kind: "block", depth: lastItemDepth, block: b })
        seenBody = true
    }
  }
  return { title, nodes, hasBoxMarkers, numbered: !!ranks, chapters, overDepth, removed }
}
