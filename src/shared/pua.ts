/**
 * 한컴 PUA(Private Use Area) 문자 → 유니코드 표준 문자 매핑.
 *
 * 한글(HWP)은 글머리표·문자표 기호를 Symbol/Wingdings 계열 PUA 코드포인트
 * (U+F020~U+F0FF)와 한컴 자체 Supplementary PUA-A 영역(U+F0000대)에 저장한다.
 * 매핑 없이 마크다운에 내보내면 빈 네모로 깨진다.
 *
 * 매핑 출처: rhwp (MIT, https://github.com/edwardkim/rhwp)
 * paragraph_layout.rs map_pua_bullet_char — 한컴 PDF 정답지 시각 검증 테이블.
 */

import { wingdingsChar } from "./symbol-fonts.js"
import { circledNumber } from "./numbering.js"

/** BMP Symbol 영역 (U+F020~U+F0FF) 매핑 — 키는 (code - 0xF000) */
const BMP_SYMBOL_MAP: Record<number, string> = {
  // 도형/기호
  0x6c: "●", // ●
  0x6d: "●", // ● (그림자 원 근사)
  0x6e: "■", // ■
  0x6f: "□", // □
  0x70: "□", // □ (굵은 흰 사각 근사)
  0x71: "□", // □ (그림자 근사)
  0x72: "□", // □ (그림자 근사)
  0x73: "⬧", // ⬧
  0x74: "⧫", // ⧫
  0x75: "◆", // ◆
  0x76: "❖", // ❖
  0x77: "⬥", // ⬥
  // 체크/별/점
  0x9e: "·", // ·
  0x9f: "•", // •
  0xa0: "·", // · (한컴 PDF 정답지 정합 — ▪ 아님)
  0xa1: "⚪", // ⚪
  0xa2: "○", // ○
  0xa3: "○", // ○
  0xa4: "◉", // ◉
  0xa5: "◎", // ◎
  0xa7: "▪", // ▪
  0xa8: "◻", // ◻
  0xaa: "✦", // ✦
  0xab: "★", // ★
  0xac: "✶", // ✶
  0xad: "✴", // ✴
  0xae: "✹", // ✹
  // 손 모양
  0x45: "☜", // ☜
  0x46: "☞", // ☞
  0x47: "☝", // ☝
  0x48: "☟", // ☟
  // 체크마크
  0xfb: "✗", // ✗
  0xfc: "✔", // ✔
  0xfd: "☒", // ☒
  0xfe: "☑", // ☑
  // 화살표
  0xe8: "➔", // ➔ (heavy wide-headed — 한컴 PDF 정답지 정합)
  0xef: "⇦", // ⇦
  0xf0: "⇨", // ⇨
  0xf1: "⇧", // ⇧
  0xf2: "⇩", // ⇩
  // 기타
  0x22: "✂", // ✂
  0x36: "⌛", // ⌛
  0x4a: "☺", // ☺
  0x4e: "☠", // ☠
  0x52: "☼", // ☼
  0x54: "❄", // ❄
  0x58: "✠", // ✠
  0x59: "✡", // ✡
}

/** Supplementary PUA-A (U+F0000대) — 한컴 자체 영역 매핑.
 *  매핑 없는 코드는 호출부가 **삭제**하므로(sanitizeText) 누락은 곧 글자 증발이다.
 *  범위 추정으로 채우지 말 것 — PUA는 글꼴별 사적 영역이라 한컴 PDF 대조로 확인된 것만 넣는다. */
const SUPPLEMENTARY_MAP: Record<number, string> = {
  0xf003b: "↓", // ↓
  0xf02ef: "·", // ·
  0xf0854: "《", // 《
  0xf0855: "》", // 》
  // 네모 안 "예" — 예시 표지(편람 "[예] 여자(女子)", 시험지 "관계([예]단풍 철:철 성분)"). 한컴 글꼴 6종의 글리프와
  // 시험지 PDF 에 찍힌 윤곽 모두 네모 안 예다(종전 ▸)
  0xf00da: "[예]",
  0xf080f: "━", // ━
  0xf0827: "■", // ■
  0xf03c5: "□", // □ 글머리 — HWP3→HWP5 한컴 변환본 보존 코드, 한컴오피스 표시값 (rhwp #1105)
  // 아래 5종 — rhwp 44cabad9 verified_hancom_pua 표 (한컴 PDF 대조 확정)
  0xf012b: "(인)", // 결재·서명란
  // 한컴 PDF 실렌더 대조(v4.12.3): 네모 테두리 안 "인" 글리프 — 결재 위치("수련치과병원장"·"청원주"·"경찰서장"
  // 뒤, licbyl2 17754757·17975885). HWP5 에는 A0E1 로 접혀 저장(record.ts PUA-A 접힘 해제)
  0xf00e1: "(인)",
  0xf02fc: "►", // 2025 행정업무운영 편람 callout 글머리
  0xf031c: "■", // 2025 행정업무운영 편람 목차 글머리
  0xf03a0: "↵", // 하이퍼텍스트 안내문의 Enter 키 픽토그램
  // 머리말 회사명 6자 (HWP3 johab 0x37C0~0x37C5의 HWP5/HWPX 변환본 대응 코드)
  0xf03ef: "한",
  0xf03f0: "글",
  0xf03f1: "과",
  0xf03f2: "컴",
  0xf03f3: "퓨",
  0xf03f4: "터",
  // 아래는 rhwp VERIFIED_HANCOM_PUA_DISPLAY(한컴 PDF 대조 확정표)에서 kordoc 에만
  // 빠져 있던 항목. 매핑이 없으면 sanitizeText 가 지워 글자가 사라진다 —
  // hwp3-sample11 한 문서에서만 괘선 조각·원문자 57자가 그렇게 증발했다.
  0xf0090: "✺", // 물방울 asterisk 글머리
  // 원 숫자·네모 숫자(U+F0288~F029B·F02B0~F02CC)는 아래 번호 글리프 규칙
  0xf02ec: "◇", // 작은 빈 마름모 글머리
  0xf02fb: "▸", // 중첩 표 글머리
  0xf03a7: "⊟", // 둥근 네모 안 −
  0xf03a8: "⊞", // 둥근 네모 안 +
  0xf03da: "□", // 둥근 모서리 빈 네모 글머리
  0xf03ff: "□", // 표 셀 제목 빈 네모 글머리
  0xf0806: "┌", // 텍스트 다이어그램 괘선 조각
  0xf0807: "┬",
  0xf0808: "┐",
  0xf080c: "└",
  0xf080e: "┘",
  0xf0810: "│",
  0xf081c: "┈", // 점선 괘선 조각
  0xf0832: "═", // 이중 가로 괘선 조각
  0xf0848: "━", // 굵은 가로 막대 글머리
}

/** 둘러싸인 숫자 n → 원 숫자 ⓪①~㊿ (51 이상은 괄호 숫자 — 번호 시퀀스 규칙 numbering.ts circledNumber 와 같다) */
export function enclosedNumber(n: number): string {
  return n === 0 ? "⓪" : circledNumber(n - 1)
}

/** 한컴 번호 글리프 (한컴 글꼴 6종의 글리프 모양):
 *  원 U+F0288~F0291 = 원 안 0~9 (숫자가 왼쪽 — 두 자리 번호의 십의 자리 조각도 된다), U+F0292~F029B = 일의 자리 숫자 0~9,
 *  네모 U+F02B0~F02B9 = 네모 안 0~9, U+F02BA~F02C2 = 왼쪽에 1~9 를 든 네모(십의 자리 조각), U+F02C3~F02CC = 일의 자리 숫자 0~9.
 *  두 자리 번호는 십의 자리 조각과 일의 자리 숫자를 글자 겹치기로 겹친다(원문 F0289 + F0298 = ⑯, F02BA + F02C3 = 네모 10) —
 *  이어진 두 조각은 한 번호로 옮긴다(mapPuaText). 종전 표는 U+F02B1~F02C4 를 ①~⑳ 으로 이어 매겨 조각을 번호로 읽었다.
 *  네모 숫자도 마크다운은 폰트 없는 소비자(RAG·grep)가 읽으므로 둘러싸인 숫자(원 숫자)로 옮긴다 (rhwp b74b5098 / #3385) */
function tensDigit(code: number): number | undefined {
  if (code >= 0xf0288 && code <= 0xf0291) return code - 0xf0288
  if (code >= 0xf02ba && code <= 0xf02c2) return code - 0xf02b9
  return undefined
}
function unitsDigit(code: number): number | undefined {
  if (code >= 0xf0292 && code <= 0xf029b) return code - 0xf0292
  if (code >= 0xf02c3 && code <= 0xf02cc) return code - 0xf02c3
  return undefined
}
function numberGlyph(code: number): string | undefined {
  const t = tensDigit(code)
  if (t !== undefined) return enclosedNumber(t)
  if (code >= 0xf02b0 && code <= 0xf02b9) return enclosedNumber(code - 0xf02b0)
  const u = unitsDigit(code)
  return u === undefined ? undefined : String(u)
}

/**
 * 글자 겹치기 도형 안 글 → 맨 숫자. HWP 는 원·네모 겹치기 글을 원 숫자(②)나 위 PUA 번호 조각(원·네모 안 숫자, 두 자리 번호의 십·일의
 * 자리)으로 담고, 한글이 HWPX 로 저장할 때는 맨 숫자로 담는다 — 도형은 circleType 이 그린다(한글 저장 짝: ② + 원 → "2"). 조각을
 * 그대로 옮기면 한글이 펼쳐 놓아 뒤 조각이 네모 밖으로 밀렸다(#178). 글이 전부 숫자 글리프일 때만 바꾸고 아니면 그대로
 */
export function composeDigits(text: string): string {
  let out = ""
  for (const c of text) {
    const code = c.codePointAt(0)!
    const d = code >= 0x2460 && code <= 0x2473 ? code - 0x245f
      : code === 0x24ea ? 0
      : code >= 0xf02b0 && code <= 0xf02b9 ? code - 0xf02b0
      : tensDigit(code) ?? unitsDigit(code)
    if (d === undefined) return text
    out += String(d)
  }
  return out || text
}

/** 이어진 두 글자가 두 자리 번호의 십의 자리 조각 + 일의 자리 숫자면 그 번호(원 숫자) */
export function pairedNumber(a: string, b: string): string | undefined {
  const t = tensDigit(a.codePointAt(0) ?? 0), u = unitsDigit(b.codePointAt(0) ?? 0)
  return t !== undefined && u !== undefined ? enclosedNumber(t * 10 + u) : undefined
}

/** chars 의 i 번째와 그다음 글자가 그리는 두 자리 번호. 두 조각을 거꾸로 적은 문서도 있다(일의 자리 → 십의 자리): 겹쳐 그리므로 보이는 번호는
 *  같다. 다음 번호의 앞 조각이면 합치지 않는다 */
export function pairedNumberAt(chars: string[], i: number): string | undefined {
  if (i + 1 >= chars.length) return undefined
  return pairedNumber(chars[i], chars[i + 1])
    ?? (i + 2 < chars.length && pairedNumber(chars[i + 1], chars[i + 2]) !== undefined ? undefined : pairedNumber(chars[i + 1], chars[i]))
}

/** 글자 겹치기(HWPX hp:compose · HWP5 tcps)의 글 — 둘러싼 도형(원·사각형 …) 안 숫자는 원 숫자, 그 밖은 겹친 글 그대로
 *  (두 자리 번호 조각은 mapPuaText 가 한 번호로 합친다) */
export function composeText(chars: string, enclosed: boolean): string {
  return enclosed && /^\d{1,2}$/.test(chars) ? enclosedNumber(Number(chars)) : chars
}

/** 단일 코드포인트 매핑 — 매핑 없으면 원본 유지 */
function mapPuaChar(code: number): string | undefined {
  if (code >= 0xf020 && code <= 0xf0ff) {
    // 검증 표에 없는 심볼 PUA 는 Wingdings 코드표로 — 한컴은 이 구간을 글꼴과 무관하게 Wingdings
    // 글리프로 그린다 (156782334 보도자료: 글꼴은 전부 맑은 고딕인데 한컴 PDF 는 U+F08C~F08E 를
    // Wingdings ❶❷❸ 로 렌더. 코퍼스 U+F021~F0FF 520여 건 모두 비심볼 글꼴 run). 한양 PUA 옛한글
    // (KTUG 표 U+E0BC~F8F7 5,660자)은 이 구간에 한 자도 없어 충돌하지 않는다
    return BMP_SYMBOL_MAP[code - 0xf000] ?? wingdingsChar(code - 0xf000)
  }
  if (code >= 0xf0000 && code <= 0xf09ff) {
    return numberGlyph(code) ?? SUPPLEMENTARY_MAP[code]
  }
  return undefined
}

/**
 * 문자열 내 한컴 PUA 문자를 표준 유니코드로 치환.
 * 매핑 없는 BMP PUA는 원본 유지(옛한글 한양PUA 가능성 — 제거하면 안 됨),
 * 매핑 없는 Supplementary PUA-A는 호출부의 기존 제거 로직에 위임한다.
 */
export function mapPuaText(text: string): string {
  let out = ""
  const chars = Array.from(text)
  for (let i = 0; i < chars.length; i++) {
    const pair = pairedNumberAt(chars, i)
    if (pair !== undefined) { out += pair; i++; continue }
    out += mapPuaChar(chars[i].codePointAt(0)!) ?? chars[i]
  }
  return out
}
