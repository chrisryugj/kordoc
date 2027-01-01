/**
 * PDF 텍스트 아이템/줄 수준 유틸.
 *
 * pdfjs TextItem → NormItem 정규화(가짜 볼드 dedupe, 균등배분 분해, 공백 힌트 전파),
 * 줄 그룹핑(groupByY, 첨자 병합), 줄 텍스트 조립(mergeLineSimple),
 * 균등배분 공백 제거(collapseEvenSpacing), bbox/스타일 계산.
 */

import type { BoundingBox } from "../types.js"
import type { TextItem } from "./line-types.js"
import { detectEvenSpacedItems, spaceGapThreshold } from "./line-detector.js"
import { maxOf, minOf, pushAll } from "./large-arrays.js"

export interface PdfTextItem {
  str: string
  transform: number[]
  width: number
  height: number
  fontName?: string
  /** 본문과 분리할 워터마크·식별 표식. inferred는 글자 수와 OCR 판정에 남긴다 */
  watermark?: true | "inferred" | number
  /** 공백 글리프 없이 글자 틈(0.1~0.6em)만으로 띄운 자리: 조각의 낱말 수, [앞 낱말 수, 틈 시작, 틈 끝](조각 시작에서 잰 거리)의 나열, 낱말 안
   *  글자 틈 최댓값(em). 제작기가 칸마다 글 상태를 감싸지 않으면(BT … ET 만) 이웃 칸 글이 이 틈으로 한 조각이 된다 (cell-text splitAcrossCells) */
  gaps?: { words: number; at: number[]; tight: number }
  /** 자간으로 보고 공백을 걷기 전 글 (NormItem.spaced) */
  spaced?: string
  /** 유니코드를 모르는 글리프의 위치와 글자 코드. text 는 위치를 기록할 때의 글 — 뒤에서 되살린 글자를 구분한다.
   *  ambiguous 는 채우지 않을 조각: 코드가 공백 문자와 겹치는 글리프가 있어 깨진 글자 수를 모르거나, 보이지 않게(흰 글자 포함) 적었다 (broken-text.ts) */
  lost?: { text: string; at: number[]; codes: number[]; spans: Array<[x1: number, x2: number]>; ambiguous?: boolean }
}

export interface NormItem {
  text: string
  x: number
  y: number
  w: number
  h: number
  /** 폰트 높이(≈폰트 크기) — 헤딩 감지용 */
  fontSize: number
  fontName: string
  /** hidden text 여부 (투명/0pt) */
  isHidden: boolean
  /** pdfjs 공백 아이템이 이 아이템 직전에 있었음 — 단어 경계 힌트 */
  hasSpaceBefore?: boolean
  /** 직전 공백이 pdfjs 가 글자 틈으로 만든 것뿐(글리프 흐름에 공백 글리프 없음, tracked-text markSyntheticSpaces) — 균등배분 run 을 끊지 않는다 */
  syntheticSpace?: boolean
  /** 직전 공백이 글리프 흐름의 공백 글리프와 맞은 것(markSyntheticSpaces 가 확인) — 원문이 친 공백이다. 없으면 모름 (typedSpacePairs) */
  typedSpace?: boolean
  /** 직전 낱말 폭(0.2em 이상) 공백 글리프의 시작 x(반올림 전) — 반올림 좌표뿐인 PDF 에서 틈이 0 이 된 자리를 낱말 경계로 본다(mergeLineSimple) */
  wideSpace?: number
  /** 줄 끝 아이템 뒤 글리프가 공백 글리프인가(tracked-text markTrailingSpaceGlyphs) — true 면 이 줄의 꺾임은 어절 경계, false 는 줄 끝 공백을
   *  찍는 쪽에서 공백이 없던 줄 끝, 없으면 모름 */
  spaceAfter?: boolean
  /** 취소선이 그어진 텍스트 (신구조문대비표 삭제 표시 등) */
  strike?: boolean
  /** 밑줄이 그어진 텍스트 (개정문 추가·변경 표시, 제목 강조 등) */
  underline?: boolean
  /** 반올림 전 x·폭 — 자간 보정 공백 판정(trackedGaps)만 쓴다. 뒤에서 x·폭을 바꾼 아이템은 반올림 값이 어긋나 무시된다 */
  fx?: number
  fw?: number
  /** 콘텐츠 스트림 순번 — 좌표가 겹친 글자의 순서를 되살리는 데만 쓴다 (sortLineByX) */
  seq?: number
  /** PdfTextItem.gaps: 틈 자리는 반올림한 x 에서 잰 거리로 고쳐 담는다 */
  gaps?: PdfTextItem["gaps"]
  /** 글자 간격으로 보고 공백을 지운 숫자 조각의 지우기 전 글 ("45 0 -7 3 40 )") */
  spaced?: string
  /** 세로로 돌린 글 (글자 진행 방향이 y)의 세로 길이 — 쪽 여백 도장("arXiv:… [cs.CL]") 가르기용 */
  rotated?: number
  /** 돌린 글이 아래로 진행(시계 방향 90°) — 없으면 위로(반시계) */
  rotatedDown?: true
}

/** 같은 줄 아이템 x 정렬 — x 가 1pt 이내로 붙은 이웃은 콘텐츠 스트림 순서를 따른다. 좌표를 정수로 반올림하므로
 *  자간을 줄인 숫자에서 뒤 글자가 앞 글자 위로 0.1pt 겹치면(“.”@251.5 → 252, “8”@251.4 → 251) x 만으로는
 *  "147.8" 이 "1478." 로 뒤집힌다(해외직접투자 보도자료 표 실측). 글자 폭의 0.35 안으로 겹쳐 덧찍은 이웃도 같다 — 채움 점이
 *  넘친 목차 줄은 쪽 번호 글자를 거꾸로 겹쳐 찍는다("175" = 1@463.4·7@461.0·5@458.6, 편람 차례). 제자리 정렬 후 반환 */
/** 덧찍은 이웃으로 볼 x 차 상한 (좁은 글자 폭 배수) — 넘친 목차 쪽 번호 실측 0.32, 보통 글자 진행은 0.5 넘게 */
const OVERPRINT_RATIO = 0.35

export function sortLineByX<T extends { x: number; seq?: number; w?: number; fontSize?: number; text?: string }>(items: T[]): T[] {
  items.sort((a, b) => a.x - b.x)
  // 앞 글자와 허용 거리 안으로 이어진 무리는 스트림 순서. 덧찍기 무리의 순번이 흩어졌으면(뒤에 덧붙인 벡터 글리프 복원 숫자 "1"
  // 순번 111 옆 "항" 96) x 순서 그대로
  for (let s = 0; s < items.length;) {
    let e = s + 1, wide = false
    while (e < items.length) {
      const a = items[e - 1], b = items[e]
      const tol = a.w !== undefined && b.w !== undefined ? Math.max(1, Math.min(a.w, b.w) * OVERPRINT_RATIO) : 1
      if (b.x - a.x > tol) break
      if (b.x - a.x > 1) wide = true
      e++
    }
    const run = items.slice(s, e), seqs = run.map(i => i.seq)
    // 1pt 안 이웃은 종전대로(아래첨자 "HL₂" 의 ₂ 가 HL 보다 0.4pt 앞) — 접은 수식 아이템("$…$")만 뺀다(시험지 같은 x 의 두
    // 수식을 스트림 순서로 뒤집어 정밀도가 깎였다). 1pt 넘게 덧찍은 무리는 순번이 몰리고 글자 크기가 같을 때만
    const ok = !wide ? !run.some(i => i.text?.startsWith("$")) : maxOf(seqs as number[]) - minOf(seqs as number[]) <= 2 * (e - s - 1) &&
      run.every(i => Math.abs((i.fontSize ?? 0) - (run[0].fontSize ?? 0)) <= 0.5)
    if (e - s > 1 && seqs.every(q => q !== undefined) && ok) {
      run.sort((a, b) => a.seq! - b.seq!)
      for (let k = 0; k < run.length; k++) items[s + k] = run[k]
    }
    s = e
  }
  return items
}

// ═══════════════════════════════════════════════════════
// Hidden text 필터링 (prompt injection 방어)
// ═══════════════════════════════════════════════════════

/** 한자·가나와 라틴 글자·숫자 사이의 좁은 틈(글자 크기 0.35배 미만)인가 — 조판기의 아시아-라틴 자동 간격이라 공백이 아니다(한글 제외).
 *  LibreOffice 는 이 간격을 0.2~0.3em 공백 글리프로 찍는다 — 정확히 0.3em(kpipa 계약서 일문 "第⏎3者" 3.00pt/10pt)이 경계에 걸려 띄워졌다.
 *  원문에 띄어쓰기가 있으면 자동 간격에 공백 폭이 더해져 0.45em 을 넘는다 */
export function isCjkLatinAutospace(prevText: string, nextText: string, gap: number, fontSize: number, hangulLine = false): boolean {
  if (!(gap < fontSize * 0.35)) return false
  // 한글 줄 속 한자 약칭 뒤 띄어쓰기는 진짜 공백이다("中 H형강" — 한컴 글꼴 공백이 0.3em 남짓으로 좁고, "H" 는 영문 글꼴 조각이라 줄 전체로 본다)
  if (hangulLine) return false
  // 밑줄·취소선 표지는 글자가 아니다("ごとに <u>2部ずつ</u>"). 한자·가나 옆 전각 문장부호("したり、 e-Book")도 같은 자동 간격이다
  // 여는 괄호는 그 안 글자로 본다("請求内訳書 (Invoice)" — 괄호 앞 자동 간격)
  const a = prevText.replace(/(?:<\/?u>|~~)+$/, "").slice(-1), b = nextText.replace(/^(?:<\/?u>|~~)+/, "").replace(/^\(/, "")[0] ?? ""
  const cjk = /[\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef]/, latin = /[A-Za-z0-9]/
  // 중·일문 글자·전각 부호·곡선 따옴표끼리도 — 낱말 사이 공백이 없는 글이라 좁은 틈은 조판 간격이다("（Proprietor） ，"·"附属权 ”）")
  const cjkOrQuote = /[\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uff00-\uffef\u2018-\u201f]/
  // 따로 선 ASCII 괄호 아이템("面" "(" "版権", "ページ" ")" "及び") — 괄호를 떼면 이웃 글자가 없다. 중·일문 글자와 맞닿은 괄호 쪽 틈도 자동 간격이다
  const bare = nextText.replace(/^(?:<\/?u>|~~)+/, "")[0] ?? ""
  if ((bare === "(" && cjk.test(a)) || (a === ")" && cjk.test(b))) return true
  return (cjk.test(a) && latin.test(b)) || (latin.test(a) && cjk.test(b)) || (cjkOrQuote.test(a) && cjkOrQuote.test(b) && (cjk.test(a) || cjk.test(b)))
}

export function filterHiddenText(items: NormItem[], pageWidth: number, pageHeight: number, originX = 0, originY = 0): { visible: NormItem[]; hiddenCount: number } {
  let hiddenCount = 0
  const visible: NormItem[] = []

  for (const item of items) {
    // 0pt 폰트 / 너비 0 → 숨겨진 텍스트
    if (item.isHidden) { hiddenCount++; continue }
    // 페이지 범위 밖 (여백 10% 허용)
    const margin = Math.max(pageWidth, pageHeight) * 0.1
    if (item.x < originX - margin || item.x > originX + pageWidth + margin || item.y < originY - margin || item.y > originY + pageHeight + margin) {
      hiddenCount++; continue
    }
    visible.push(item)
  }

  return { visible, hiddenCount }
}

/**
 * 문자열 기반 균등배분 제거.
 * normalizeItems에서 분해 + 좌표 기반 감지가 주 경로이고, 여기는 안전망.
 * pdfjs가 이미 합친 "홍 보 담 당 관" 같은 TextItem 문자열에 적용.
 * @param whole 줄 전체 한 글자 비율 규칙(1)까지 쓸지 — false 면 홀로 선 한 글자 셋 이상 연속(2)만. 마크다운 최종 정리·헤딩은 false
 *   (1이 기호·쌍점·등호 토큰까지 한 글자로 세어 "□ 개 요"·"N = 잠수펌프의 수" 의 원문 띄어쓰기를 통째로 지웠다)
 * @param typed 한 글자 짝("시 긴")이 원문이 공백 글리프로 띄어 친 것인가 — 참인 자리는 붙이지 않는다. 균등배분은 공백 글리프 없이
 *   글자 틈만 벌리므로, 공백 글리프로 띄운 한 글자 낱말("야외활동 시 긴 옷 착용" → "시긴옷")·띄어 쓴 이름("서 만 교")은 원문 그대로다.
 *   (1)은 이웃한 한 글자 토큰 짝에 그런 자리가 있는 줄("( 제 목 )"·"• 할 수 있습니다.")을 건너뛴다. 띄어 친 짧은 이름표 줄을 붙이는 것은
 *   모든 포맷 공통 정리(table/md-escape sanitizeText)의 몫이다
 */
export function collapseEvenSpacing(text: string, whole = true, typed?: (pair: string) => boolean): string {
  // 1. 전체가 균등배분: 토큰의 70%가 1글자
  if (whole) {
    const tokens = text.split(" ")
    // 표시 서식은 글자 비율·날짜 빈칸 판정에 영향이 없다. 출력 태그는 원래 토큰으로 보존한다.
    const visible = tokens.map(t => t.replace(/<\/?u>|~~/g, ""))
    const singleCharCount = visible.filter(t => t.length === 1).length
    // 한글 세 자 넘게 붙은 낱말의 글자가 한 글자 토큰만큼 있으면 균등배분이 아니다. 균등배분은 글자마다 띄운다
    // ("각 과 및 안전센터" 가 "각과및안전센터"). 균등배분 제목에 낱말 몇 개가 섞인 줄("(채 용 전 ) 개인정보 수 집 · 이 용 동의서")과 문장 부호까지
    // 띄운 줄("· 샘씨엔에스 , 후 성 ,")은 접는다
    const wordy = visible.reduce((n, t) => n + (t.match(/[가-힣]{3,}/g) ?? []).reduce((m, w) => m + w.length, 0), 0) >= singleCharCount &&
      visible.every(t => t.length !== 1 || /[가-힣]/.test(t))
    if (tokens.length >= 3 && singleCharCount / tokens.length >= 0.7 && !wordy && !isDateUnitBlank(visible) && !typedSingles(visible, typed)) return joinSpread(tokens).replace(/[\u2065\u1fff]/g, "") // 공백 글리프 자리표시(quality.ts)도 뗀다
  }

  // 2. 부분 균등배분: 한글 1자가 3개+ 연속 (2자 단어는 건드리지 않음)
  // "홍 보 담 당 관" → "홍보담당관", "지 역 경 제 과" → "지역경제과"
  // "중동 사태 대응" (2자 단어)는 매칭 안 됨 → 공백 유지
  // 앞뒤가 공백·줄 끝(또는 밑줄 표지 <u>·</u>)인 한 글자만 — 한글만 막던 종전 경계는 "10월 중 첫"의 "월"(앞이 숫자)·"6명 등 33명"의
  // "3"(뒤가 숫자)·"제12조 및 제13조"의 "조"를 홀로 선 글자로 보고 붙였다("10월중첫" — 한컴 PDF 는 숫자와 한글을 다른 아이템으로 낸다).
  // hwpx↔pdf 752쌍: 96문서 나아짐·4문서 나빠짐(각 1~2어절)
  return text.replace(
    /(?<![^\s>])[가-힣](?: [가-힣\d]){2,}(?![^\s<])/g,
    (match, offset: number) => {
      // 표지는 낱말 경계가 아니다 — "할 수 있</u>다"의 "있"은 홀로 선 한 글자가 아니다.
      const before = text.slice(0, offset).replace(/(?:<\/?u>|~~)+$/, "")
      const after = text.slice(offset + match.length).replace(/^(?:<\/?u>|~~)+/, "")
      if (/\S$/.test(before) || /^\S/.test(after)) return match
      if (isDateUnitBlank(match.split(" "))) return match
      // 원문이 공백 글리프로 띄어 친 자리에 닿은 글자는 띄어 쓴 낱말이다 — 그런 글자를 빼고 남은 조각(한 글자 셋 이상)만 다시 본다
      // ("년 월 일 성 명" 은 "일"·"성" 사이만 줄 이음 공백이라 그대로, "서 만 교 홍 보 반" 은 "서 만 교 홍보반")
      if (typed) {
        const toks = match.split(" ")
        const gap = toks.map((t, i) => i > 0 && typed(toks[i - 1] + " " + t))
        if (gap.some(Boolean)) {
          const groups: { toks: string[]; typed: boolean }[] = []
          toks.forEach((t, i) => {
            const own = gap[i] || !!gap[i + 1]
            const last = groups[groups.length - 1]
            if (last && last.typed === own) last.toks.push(t)
            else groups.push({ toks: [t], typed: own })
          })
          return groups.map(g => !g.typed && g.toks.length >= 3 ? collapseEvenSpacing(g.toks.join(" "), false) : g.toks.join(" ")).join(" ")
        }
      }
      // 무리 맨 앞·맨 끝의 "및" 은 접속어다. 떼고 남은 한 글자가 셋 이상일 때만 붙인다("각 과 및 안전센터" 의 "각 과" 는 두 낱말)
      const edge = /^및 | 및$/.exec(match)
      if (edge) {
        const rest = match.replace(/^및 | 및$/, "")
        if (rest.split(" ").length < 3) return match
        return match.startsWith("및 ") ? "및 " + rest.replace(/ /g, "") : rest.replace(/ /g, "") + " 및"
      }
      // 가운데 홀로 선 "및" 은 접속어다 — 그 앞뒤 조각만 붙이고 "및" 은 띄운다("영 및 이 규칙" 이 "영및이 규칙", 행정업무운영 편람 위원회 규칙)
      const parts = match.split(/ 및 (?=[가-힣\d])/)
      return parts.length > 1 ? parts.map(p => p.replace(/ /g, "")).join(" 및 ") : match.replace(/ /g, "")
    },
  )
}

/**
 * 균등배분 줄의 토큰을 붙인다. 세 자리 쉼표 금액과 그 옆에 늘어선 "-"(값 없음)는 이름표가 아니라 옆 칸 값이라 띄운 채 둔다.
 * 다 붙이면 "국 고 보 조 금 9,638,664,714 3,519,632,620 -" 이 "국고보조금9,638,664,7143,519,632,620-" 이 되어 금액을 가를 수 없다(#532)
 */
function joinSpread(tokens: string[]): string {
  const value = tokens.map(t => /^[-△▲(]?\d{1,3}(?:,\d{3})+\)?$/.test(t))
  for (let i = 1; i < tokens.length; i++) if (value[i - 1] && tokens[i] === "-") value[i] = true
  for (let i = tokens.length - 1; i > 0; i--) if (value[i] && tokens[i - 1] === "-") value[i - 1] = true
  return tokens.map((t, i) => (i && (value[i] || value[i - 1]) ? " " : "") + t).join("")
}

/** 줄의 이웃한 한 글자 토큰 짝 가운데 원문이 공백 글리프로 띄어 친 것이 있는가 — 있으면 줄 전체를 붙이지 않고 무리 규칙 (2)로 본다 */
function typedSingles(tokens: string[], typed?: (pair: string) => boolean): boolean {
  if (!typed) return false
  for (let i = 1; i < tokens.length; i++) {
    if ([...tokens[i - 1]].length === 1 && [...tokens[i]].length === 1 && typed(tokens[i - 1] + " " + tokens[i])) return true
  }
  return false
}

/**
 * 줄 조각에서 공백 글리프로 띄어 친 한 글자 짝("시 긴"·"긴 옷"·"( 제") — 앞뒤 조각이 한 글자이고 사이 공백이 글리프 흐름의
 * 공백 글리프로 확인된 자리(NormItem.typedSpace). 문서 어휘 증거(WrapLexicon.addTypedPair)에 모아 균등배분 공백 정리가 원문 공백을
 * 지우지 않게 한다. 글자 틈으로 만든 공백(합성)과 확인하지 못한 글꼴의 공백은 넣지 않는다. 글자마다 따로 찍힌 낱말의 끝·머리 조각
 * ("야|외|활|동 시 긴 옷 착|용" 의 "동 시"·"옷 착")은 한 글자 낱말이 아니다 — 줄 글(lineText)에서 두 글자가 홀로 선 토큰으로 이웃한 짝만
 */
export function typedSpacePairs(items: readonly { text: string; x: number; typedSpace?: boolean }[], lineText: string): string[] {
  let any = false
  for (const it of items) if (it.typedSpace) { any = true; break }
  if (!any) return []
  const sorted = [...items].sort((a, b) => a.x - b.x)
  const spaced = " " + lineText.replace(/\s+/g, " ") + " "
  const out: string[] = []
  for (let k = 1; k < sorted.length; k++) {
    const a = sorted[k - 1].text, b = sorted[k].text
    if (sorted[k].typedSpace && [...a].length === 1 && [...b].length === 1 && spaced.includes(" " + a + " " + b + " ")) out.push(a + " " + b)
  }
  return out
}

/** 별지서식 기입 빈칸 "년   월   일"·"시   분" — 한 글자 토큰이 전부 날짜·시각 단위면 균등배분이 아니다 (v4.12.1) */
function isDateUnitBlank(tokens: string[]): boolean {
  return tokens.every(t => t.length !== 1 || !/[가-힣]/.test(t) || /[년월일시분초]/.test(t))
}

/** 아이템 그룹에서 바운딩 박스 계산 */
export function computeBBox(items: NormItem[], pageNum: number): BoundingBox {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const i of items) {
    if (i.x < minX) minX = i.x
    if (i.y < minY) minY = i.y
    if (i.x + i.w > maxX) maxX = i.x + i.w
    // h가 0인 경우 fontSize를 높이 대용으로 사용 (pdfjs가 height를 제공하지 않는 경우)
    const effectiveH = i.h > 0 ? i.h : i.fontSize
    if (i.y + effectiveH > maxY) maxY = i.y + effectiveH
  }
  return { page: pageNum, x: minX, y: minY, width: maxX - minX, height: maxY - minY }
}

/** 줄 첫 글의 크기와 줄에 든 글의 크기들(기호만 든 조각은 끝 조각일 때만) — 크기가 섞인 줄을 앞뒤 줄과 견주는 재료 */
export function lineSizes(items: NormItem[]): { startSize?: number; sizes: number[] } {
  const seen = sortLineByX(items.filter(i => i.text.trim()))
  return { startSize: seen[0]?.fontSize, sizes: [...new Set(seen.filter((it, k) => k === seen.length - 1 || /[\p{L}\p{N}]/u.test(it.text)).map(it => it.fontSize))] }
}

/** 아이템 그룹의 대표 스타일 (최빈 폰트 크기) */
export function dominantStyle(items: NormItem[]): { fontSize: number; fontName?: string } | undefined {
  if (items.length === 0) return undefined
  // 최빈 폰트 크기 찾기 — 아이템 수가 아니라 글자·숫자 수로 센다: 큰 "1.8X" 뒤 작은 위첨자 "↑","1" 두 조각이 줄 크기를 뺏던 것,
  // 목차 리더 점 조각은 세지 않는다
  const freq = new Map<number, number>()
  let maxCount = 0, dominantSize = 0
  for (const i of items) {
    if (i.fontSize <= 0) continue
    const count = (freq.get(i.fontSize) || 0) + Math.max(1, i.text.match(/[\p{L}\p{N}]/gu)?.length ?? 0)
    freq.set(i.fontSize, count)
    if (count > maxCount) { maxCount = count; dominantSize = i.fontSize }
  }
  if (dominantSize === 0) return undefined
  // 대표 폰트명 (빈 문자열은 undefined로)
  const fontName = items.find(i => i.fontSize === dominantSize)?.fontName || undefined
  return fontName ? { fontSize: dominantSize, fontName } : { fontSize: dominantSize }
}

/** 두 자리 넘는 온전한 수: 부호·천 단위·소수점까지. 앞 수에 붙는 괄호 덧말("2,519 (76)")은 아니다 */
const WHOLE_NUMBER = /^[-−]?\d[\d,.]*\d$/
/** 천 단위까지 온전한 금액. 옆에 한 자리 수가 떨어져 서도 따로 선 수다 ("12,345 6") */
const GROUPED_NUMBER = /^[-−]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/
/** 낱말 안에도 이만큼(em) 글자 틈이 있으면 자간을 벌린 글이다 ("20 26" 의 0.06) */
const TRACKED_GAP = 0.03

/**
 * 자간을 벌린 숫자·기호 조각("45 0 -7 3 40 )")의 공백을 지운다. 쉼표·마침표로 시작해 띄운 조각(앞 낱말 뒤 ", 5.")은 낱말 사이 공백이고
 * (ODL 192), 소수 덩어리가 둘 이상("1.0 2.0")이면 따로 선 수들이다(평가 기준 별표2 "21001.02.03.0…"). 날짜 "2026. 8. 28.("·"8. 31.(" 은
 * 원문이 띄어 쓴 글이다(보도자료 머리 보도시점·배포). "수. 수." 꼴은 그대로. 온전한 수 둘이 나란히 서고 낱말 안 글자 틈(tight, em)이 없으면
 * 이웃 칸의 두 수다: "109,731 90,176" 이 "109,73190,176" 이 됐다(고흥·여수 업무계획, 가계동향조사 10행. 코퍼스에서 온전한 수 둘로 갈린 자간 글은
 * "20 26" 뿐이고 낱말 안 틈이 0.06em). 글자 틈을 모르면 종전대로 붙인다
 */
export function joinTrackedDigits(text: string, tight?: number): string {
  const words = text.split(/\s+/)
  if (/^[,.] /.test(text) || words.filter(t => /^\d+\.\d+$/.test(t)).length >= 2 || /(?:^|[^\d])\d{1,4}\. \d{1,2}\.(?: |$|\(|~)/.test(text)) return text
  if (tight !== undefined && tight < TRACKED_GAP && words.some((w, k) => k > 0 && (WHOLE_NUMBER.test(words[k - 1]) && WHOLE_NUMBER.test(w) ||
    GROUPED_NUMBER.test(words[k - 1]) && /^\d$/.test(w) || /^\d$/.test(words[k - 1]) && GROUPED_NUMBER.test(w)))) return text
  return text.replace(/ /g, "")
}

export function normalizeItems(rawItems: PdfTextItem[]): NormItem[] {
  const items: NormItem[] = []
  /** 반올림 전 x·폭 — 가짜 볼드 판정용(자간을 줄인 "129.9" 의 두 "9" 는 3.72pt 떨어졌는데 반올림하면 3 이 되어 덧찍기로 지워졌다, 해외직접투자 보도자료) */
  const rawX = new Map<NormItem, [number, number]>()
  // pdfjs 공백 아이템 위치 수집 — 단어 경계 힌트로 활용
  const spacePositions: { x: number; y: number; synthetic?: boolean; wide?: { start: number; end: number; w: number }; narrow?: { start: number; end: number; fs: number } }[] = []

  let seq = 0
  for (const i of rawItems) {
    seq++
    if (typeof i.str !== "string") continue
    const x = Math.round(i.transform[4])
    const y = Math.round(i.transform[5])

    if (!i.str.trim()) {
      // 공백 전용 아이템: 위치만 기록 (단어 구분 힌트)
      const fs = Math.hypot(i.transform[0], i.transform[1])
      spacePositions.push({ x, y, synthetic: (i as { synthetic?: boolean }).synthetic, ...(i.width >= fs * 0.2
        ? { wide: { start: i.transform[4], end: i.transform[4] + i.width, w: i.width } }
        : { narrow: { start: i.transform[4], end: i.transform[4] + i.width, fs } }) })
      continue
    }

    // 회전 텍스트 대응: 90° 회전 시 [0,s,-s,0] 꼴로 대각 성분이 0이 되므로
    // 열벡터 노름으로 실제 글리프 스케일을 구한다 (사이드탭·회전 표가 hidden 오분류되던 버그)
    const scaleX = Math.hypot(i.transform[0], i.transform[1])
    const scaleY = Math.hypot(i.transform[2], i.transform[3])
    const fontSize = Math.round(Math.max(scaleY, scaleX))
    let w = Math.round(i.width)
    const h = Math.round(i.height)
    // 공백 글리프를 U+0000 으로 매긴 글꼴 — 낱말 끝에 붙은 NUL 이 공백 폭을 차지한 채 제어 문자 정리에서 지워져 "다음 글을 읽고"가
    // "다음글을읽고"가 됐다(온새미로 교재). 글 뒤에 붙은 끝 NUL 런은 공백이다: 폭에서 공백 몫(0.3em)을 덜고 다음 아이템에 공백 힌트
    if (/[^\u0000\u1fff][\u0000\u1fff]+$/.test(i.str)) {
      w = Math.max(1, Math.round(i.width - Math.round(Math.max(Math.hypot(i.transform[2], i.transform[3]), Math.hypot(i.transform[0], i.transform[1]))) * 0.3))
      spacePositions.push({ x: x + w, y })
    }
    const isHidden = fontSize === 0 || (i.width === 0 && i.str.trim().length > 0)

    // letterSpacing이 적용된 숫자/기호 문자열 정규화: "45 0 -7 3 40 )" → "450-7340)" (전화번호, 금액 등. joinTrackedDigits)
    // 강희 부수(U+2F00~2FD5)로 매긴 한자 글리프는 통합 한자로 — "자성(⾃性)" → "자성(自性)" (NFKC, 부수 블록만)
    let text = i.str.trim().replace(/[\u2F00-\u2FD5]/g, c => c.normalize("NFKC"))
    let spaced = i.spaced
    if (!(i as { glyphSpaced?: boolean }).glyphSpaced && /^[\d\s\-().·,☎]+$/.test(text) && /\d/.test(text) && / /.test(text)) {
      const joined = joinTrackedDigits(text, i.gaps?.tight)
      if (joined !== text) { spaced = text; text = joined }
    }
    // 글자마다 띄운 영문 대문자 표시 글(큰 제목 "H O W") — 한 아이템이 한 낱말이다
    if (fontSize >= 14 && /^[A-Z0-9?!&'’](?: [A-Z0-9?!&'’]){2,}$/.test(text)) text = text.replace(/ /g, "")

    // 균등배분 TextItem 분해: "홍 보 지 원 반" → 개별 글자 아이템으로. 세로로 돌린 글은 가로 축으로 쪼개면 글자 자리가 틀어진다
    // (돌려 찍은 표의 사업명 "복선 전 철" 조각이 칸 밖으로 샜다)
    const turned = Math.abs(i.transform[1]) > Math.abs(i.transform[0]) * 4
    const split = turned ? null : splitEvenSpacedItem(text, x, w, fontSize)
    const spaceAfter = (i as { spaceAfter?: boolean }).spaceAfter
    if (split) {
      split.forEach((s, k) => {
        items.push({ text: s.text, x: s.x, y, w: s.w, h, fontSize, fontName: i.fontName || "", isHidden, seq: seq + k / 1000,
          ...(spaceAfter !== undefined && k === split.length - 1 ? { spaceAfter } : {}) })
      })
    } else {
      const rotated = Math.abs(i.transform[1]) > Math.abs(i.transform[0]) * 4
      // 세로 글의 가로 폭은 글자 높이다 — 진행 길이(width)를 가로 폭으로 두면 나란한 세로 라벨이 서로 겹쳐 붙는다("01/201903/2019")
      const rw = rotated ? Math.max(1, fontSize) : w
      const rx = rotated && i.transform[1] > 0 ? x - rw : x
      // 아래로 돌린 글은 진행 방향이 거꾸로라 틈 자리를 버린다
      const start = rotated ? i.transform[5] - y : i.transform[4] - x
      const gaps = i.gaps && !(rotated && i.transform[1] < 0) ? { ...i.gaps, at: i.gaps.at.map((v, k) => k % 3 ? v + start : v) } : undefined
      items.push({ text, x: rx, y, w: rw, h, fontSize, fontName: i.fontName || "", isHidden, seq, ...(spaceAfter !== undefined ? { spaceAfter } : {}),
        ...(gaps ? { gaps } : {}), ...(spaced !== undefined ? { spaced } : {}),
        ...(rotated ? { rotated: Math.max(1, w), ...(i.transform[1] < 0 ? { rotatedDown: true as const } : {}) } : {}) })
      if (!rotated) { rawX.set(items[items.length - 1], [i.transform[4], i.width]); items[items.length - 1].fx = i.transform[4]; items[items.length - 1].fw = i.width }
    }
  }

  const sorted = items.sort((a, b) => b.y - a.y || a.x - b.x)

  // 1. 가짜 볼드 중복 제거: 같은 텍스트가 거의 동일한 좌표(±3px)에 2~3회 겹쳐진 경우
  // PDF에서 볼드 효과를 위해 텍스트를 여러 번 렌더링하는 기법
  const deduped: NormItem[] = []
  for (let i = 0; i < sorted.length; i++) {
    let isDup = false
    // 쪽을 채우는 큰 글자(장 표지의 580pt "1")는 4pt 어긋나게 덧찍어도 크기의 0.7% 다. "11" 로 남았다(편람)
    const big = sorted[i].fontSize * 0.02, yTol = Math.max(3, big)
    // Y 정렬(desc)이므로 역순 스캔 — Y 차이가 tolerance를 넘으면 중단
    for (let j = deduped.length - 1; j >= 0; j--) {
      const prev = deduped[j]
      if (prev.y - sorted[i].y > yTol) break // 이전 아이템이 너무 높음 → 중단
      // x 허용치는 글리프 폭 비례 — 고정 ±3px는 좁은 글리프(괄호 w≈3)에서 나란히
      // 놓인 진짜 두 글자("경북))")까지 삼킨다. 가짜 볼드 오프셋은 폭의 절반 미만.
      const xTol = Math.max(Math.min(3, Math.max(0.5, sorted[i].w * 0.5)), big)
      // 숫자 한 글자는 반올림 전 자리로 — 자간을 줄인 수치("129.9")의 같은 숫자 둘이 반올림으로 3 안에 들었다. 도해 이름표 그림자
      // (LibreOffice 표준안 "마"·"=" 를 2~3pt 밀어 두 번 찍음)는 종전대로 반올림 자리로 지운다
      const ra = /^\d$/.test(prev.text) ? rawX.get(prev) : undefined, rb = ra ? rawX.get(sorted[i]) : undefined
      const dx = ra && rb ? Math.abs(ra[0] - rb[0]) : Math.abs(prev.x - sorted[i].x)
      if (Math.abs(prev.y - sorted[i].y) <= yTol &&
          prev.text === sorted[i].text && dx <= xTol) {
        isDup = true
        break
      }
    }
    if (!isDup) deduped.push(sorted[i])
  }

  // 1.5. 겹친 런 분해 — 빈칸 위에 다른 글꼴 글자를 얹은 런을 빈칸에서 가른다 (splitOverlaidRuns, 제자리)
  splitOverlaidRuns(deduped)

  // 2. 공백 아이템 위치를 NormItem.hasSpaceBefore로 전파
  // 같은 Y라인(±3px)에서 공백 바로 오른쪽의 "가장 가까운" 아이템에만 표시.
  // (기존: 20px 윈도 내 모든 아이템 마킹 → "기관 [공백] 내부에서"의 '부'까지
  //  오마킹되어 "내 부에서" 과다 공백 발생 — 인접 아이템 1개로 제한)
  if (spacePositions.length > 0) {
    // deduped 는 y 내림차순이라 ±3 안의 조각은 한 구간에 모여 있다: 공백마다 그 구간만 훑는다(쪽 전체를 훑으면 공백 수 × 조각 수,
    // TJ 틈으로 띄운 낱말 8.8만 개 쪽이 16초). 구간 안 차례는 그대로라 고르는 조각도 같다. y 가 수가 아니거나 차례가 어긋나면 전부 훑는다
    let ordered = true
    for (let k = 0; k < deduped.length && ordered; k++) ordered = Number.isFinite(deduped[k].y) && (k === 0 || deduped[k].y <= deduped[k - 1].y)
    for (const sp of spacePositions) {
      let nearest: NormItem | null = null
      let from = 0, to = deduped.length
      if (ordered && Number.isFinite(sp.y)) {
        let lo = 0, hi = deduped.length
        while (lo < hi) { const mid = (lo + hi) >> 1; if (deduped[mid].y > sp.y + 3) lo = mid + 1; else hi = mid }
        from = lo
        to = lo
        while (to < deduped.length && deduped[to].y >= sp.y - 3) to++
      }
      for (let k = from; k < to; k++) {
        const item = deduped[k]
        if (Math.abs(sp.y - item.y) > 3) continue
        const dist = item.x - sp.x
        if (dist >= -1 && dist <= 20 && (!nearest || item.x < nearest.x)) {
          nearest = item
        }
      }
      if (nearest) {
        // 진짜 공백이 하나라도 닿으면 진짜 경계
        nearest.syntheticSpace = (nearest.hasSpaceBefore ? nearest.syntheticSpace === true : true) && sp.synthetic === true
        nearest.hasSpaceBefore = true
        if (sp.synthetic === false) nearest.typedSpace = true
        // 다음 글자와 공백 폭 절반 넘게 겹치는 공백은 거꾸로 찍은 글리프 틈이다(수식 "(" 뒤 4.87pt 공백이 "N" 을 덮음, ODL 031)
        if (sp.wide && nearest.fx !== undefined && sp.wide.end - nearest.fx <= sp.wide.w * 0.5) nearest.wideSpace = sp.wide.start
        // 폭이 거의 없는 공백 글리프도 다음 글자까지 낱말 틈(0.07em 이상)을 두면 낱말 경계다. 양끝 맞춘 빽빽한 줄의 틈 1pt 가
        // 반올림으로 0 이 돼 "ArabianNights"·"ofmen" 이 됐다(ODL 010·011·042, 공백 0.1pt + 틈 0.9pt). 수식 글자 사이 공백("N"·"LL",
        // 공백 0.06pt + 틈 0.33pt = 0.04em)은 걸리지 않는다
        else if (sp.narrow && nearest.fx !== undefined && nearest.fx - sp.narrow.start >= sp.narrow.fs * 0.07 && sp.narrow.end <= nearest.fx + 0.05) nearest.wideSpace = sp.narrow.start
      }
    }
  }

  return deduped
}

// ─── 겹친 런 분해 ──────────────────────────────────────
/** 낱말 사이 공백 추정 폭 (글자 크기 대비) — MS Print To PDF 보도자료 실측 0.29em */
const WORD_SPACE_EM = 0.3
/** 얹힌 글이 런 속 같은 글의 추정 위치에서 이만큼(글자 크기 대비) 안이면 중복 그림(입체·그림자 제목) */
const OVERLAY_DUP_EM = 0.5
/** 분해 뒤 추정 끝과 실제 런 끝의 허용 차 (글자 크기 대비) — 넘으면 글자 폭 모델이 안 맞는 런이라 가르지 않는다 */
const OVERLAY_FIT_EM = 0.6

/** 한글·한자·전각·도형 기호는 1em, 나머지(라틴·숫자·반각 구두점)는 0.5em 으로 보는 폭 단위 */
function glyphUnits(s: string): number {
  let u = 0
  for (const ch of s) u += (ch.codePointAt(0) ?? 0) >= 0x2190 ? 1 : 0.5
  return u
}

/**
 * 겹친 런 분해 — 한 글꼴의 글자를 먼저 긋고 다른 글꼴 글자(숫자·괄호·가운뎃점)를 그 빈칸 위에 나중에 얹는
 * 제작기(MS Print To PDF, rhwp cairo 렌더, ezPDF 일부)는 pdfjs 가 앞 런을 빈칸까지 공백으로 품은 한 아이템
 * ("기구인 중장기전략위원회 제 차 전체회의를 개최하였다" x 56.6~394.3)으로 합치고 얹힌 "4"(x 228.1)는 따로 준다.
 * 줄을 x 로만 세우면 "4" 가 런 뒤로 밀려 "…개최하였다4." 가 된다(중장기위원회 보도자료, 개인정보 규제영향분석서
 * "제31조제 항1"). 같은 기준선에서 런의 x 범위 안에 통째로 든 아이템을 찾아, 얹힌 글이 들어갈 빈칸을 추정
 * 위치로 골라 그 빈칸에서 런을 가른다. 글자 폭은 한글 1em·반각 0.5em 비례로 잡고 빈칸마다 얹힌 글 끝으로 다시
 * 맞춰(anchor) 오차가 쌓이지 않게 한다. 같은 글을 조금씩 밀어 여러 번 그린 입체 제목(한컴 여수 계획서 26겹)은
 * 런 속 같은 글의 추정 위치와 겹쳐 중복으로 걸러진다.
 */
function splitOverlaidRuns(items: NormItem[]): void {
  let replaced: Map<NormItem, NormItem[]> | null = null
  for (let ci = 0; ci < items.length; ci++) {
    const c = items[ci]
    if (c.w <= 0 || !/\S\s+\S/.test(c.text)) continue
    // y 내림차순 정렬이라 같은 기준선(±1) 아이템은 앞뒤로 붙어 있다
    const overlays: NormItem[] = []
    for (let j = ci - 1; j >= 0 && items[j].y - c.y <= 1; j--) if (isInside(items[j], c)) overlays.push(items[j])
    for (let j = ci + 1; j < items.length && c.y - items[j].y <= 1; j++) if (isInside(items[j], c)) overlays.push(items[j])
    if (overlays.length === 0) continue
    const pieces = splitAroundOverlays(c, overlays)
    if (pieces) (replaced ??= new Map()).set(c, pieces)
  }
  if (!replaced) return
  const out: NormItem[] = []
  for (const it of items) { const p = replaced.get(it); if (p) pushAll(out, p); else out.push(it) }
  items.length = 0
  for (const item of out.sort((a, b) => b.y - a.y || a.x - b.x)) items.push(item)
}

function isInside(o: NormItem, c: NormItem): boolean {
  return o.x >= c.x + 1 && o.x + o.w <= c.x + c.w + 1 && o.w < c.w
}

function splitAroundOverlays(c: NormItem, overlays: NormItem[]): NormItem[] | null {
  const words = c.text.split(/\s+/)
  const fs = c.fontSize > 0 ? c.fontSize : (c.h > 0 ? c.h : 10)
  const ws = WORD_SPACE_EM * fs
  const totalU = words.reduce((s, w) => s + glyphUnits(w), 0)
  if (totalU <= 0) return null
  // 중복 그림 가드 — 얹힌 글이 런 속 같은 글의 추정 위치에 있으면 빈칸에 든 글이 아니다
  const a0 = (c.w - (words.length - 1) * ws) / totalU
  const ov = overlays.filter(o => {
    for (let at = c.text.indexOf(o.text); at >= 0; at = c.text.indexOf(o.text, at + 1)) {
      const prefix = c.text.slice(0, at)
      const est = c.x + glyphUnits(prefix.replace(/\s+/g, "")) * a0 + (prefix.match(/\s+/g)?.length ?? 0) * ws
      if (Math.abs(est - o.x) <= OVERLAY_DUP_EM * fs) return false
    }
    return true
  }).sort((p, q) => p.x - q.x)
  if (ov.length === 0) return null

  // 글자 폭 단위 a: 런 폭에서 얹힌 글(빈칸 하나씩)과 낱말 공백을 뺀 나머지
  const holes = Math.min(ov.length, words.length - 1)
  let ovW = 0
  for (const o of ov) ovW += o.w
  const a = (c.w - ovW - (words.length - 1 - holes) * ws) / totalU
  if (!(a > 0)) return null

  // 낱말마다 추정 시작·끝을 걸어가며 재고, 얹힌 글이 드는 빈칸(hole) 뒤에서만 새 조각을 연다
  const starts: number[] = [], ends: number[] = [], holeAfter: boolean[] = []
  let p = c.x
  let k = 0
  let assigned = 0
  for (let i = 0; i < words.length; i++) {
    starts.push(p)
    p += glyphUnits(words[i]) * a
    ends.push(p)
    if (i === words.length - 1) break
    // 다음 낱말 가운데보다 앞에서 시작하는 얹힌 글은 이 빈칸 몫. 낱말 속(빈칸 아님)에서 시작하는 것은 건드리지 않는다
    while (k < ov.length && ov[k].x < p - a * 0.6) k++
    const half = glyphUnits(words[i + 1]) * a / 2
    let hole = false
    while (k < ov.length && ov[k].x < p + half) {
      hole = true
      p = Math.max(p, ov[k].x + ov[k].w)
      k++
    }
    holeAfter.push(hole)
    if (hole) assigned++; else p += ws
  }
  if (assigned === 0 || Math.abs(p - (c.x + c.w)) > Math.max(3, OVERLAY_FIT_EM * fs)) return null
  // 조각은 빈칸에서만 가른다 — 낱말마다 가르면 아이템 수가 불어 문서 글꼴 크기 중앙값(아이템 수 기준 헤딩 판정)이
  // 흔들린다(성과평가 보고서 MS Print: 13pt 낱말 조각 +535개로 중앙값 14→13, 16pt 본문 2,180줄이 ### 헤딩으로)
  const pieces: NormItem[] = []
  for (let s = 0; s < words.length;) {
    let e = s
    while (e < words.length - 1 && !holeAfter[e]) e++
    pieces.push({
      ...c, text: words.slice(s, e + 1).join(" "), x: Math.round(starts[s]), w: Math.max(1, Math.round(ends[e] - starts[s])),
      hasSpaceBefore: s === 0 ? c.hasSpaceBefore : false, seq: c.seq === undefined ? undefined : c.seq + pieces.length / 1e4,
    })
    s = e + 1
  }
  return pieces
}

/**
 * 균등배분 TextItem 감지 및 분해.
 * "홍 보 지 원 반" (1자+공백 패턴) → [{text:"홍",x,w}, {text:"보",x,w}, ...]
 * 분해하면 이후 detectEvenSpacedItems가 좌표 기반으로 정확히 감지할 수 있음.
 */
function splitEvenSpacedItem(
  text: string, itemX: number, itemW: number, fontSize: number,
): { text: string; x: number; w: number }[] | null {
  // 한글/숫자 1자 + 공백이 3회+ 반복되는 패턴
  // "홍 보 지 원 반", "세 무 1 과", "주 요 내 용"
  if (!/^[가-힣\d](?: [가-힣\d]){2,}$/.test(text)) return null

  const chars = text.split(" ")
  if (chars.length < 3) return null

  // 글자당 폭 계산 — 전체 width를 글자 수로 나눔
  const charW = itemW / chars.length
  // 글자 폭이 너무 크면 균등배분이 아님 (한 글자가 fontSize의 2배 넘으면 이상)
  if (charW > fontSize * 2) return null

  return chars.map((ch, idx) => ({
    text: ch,
    x: Math.round(itemX + idx * charW),
    w: Math.round(charW * 0.8), // 실제 글자 폭은 간격보다 좁음
  }))
}

export function groupByY(items: NormItem[]): NormItem[][] {
  if (items.length === 0) return []
  const lines: NormItem[][] = []
  let curY = items[0].y
  let curLine: NormItem[] = [items[0]]

  for (let i = 1; i < items.length; i++) {
    // Y좌표 허용 오차 3px — PDF 렌더링 미세 오차 보정, 별표 행 경계 감지에 최적화된 값
    if (Math.abs(items[i].y - curY) > 3) {
      lines.push(curLine)
      curLine = []
      curY = items[i].y
    }
    curLine.push(items[i])
  }
  if (curLine.length > 0) lines.push(curLine)
  return lines
}

/** 화살표로 시작하는 글 — "앞말 → 뒷말" 줄의 뒷말 */
export const ARROW_HEAD = /^[→⇒⇢⇨⇰➔➜➝➞➠➡➩➪➭⟶⟹]/
/** 쌍점으로 시작하는 글: "○ 용역 착수	: ’26. 1." 줄의 값 */
export const COLON_HEAD = /^[:：]/

/**
 * 첨자 줄 병합 — 본문 줄보다 살짝 위에 뜬 작은 글자 조각(각주 마커 `*`, 원문자 ①,
 * 덧말)이 groupByY에서 별도 줄로 분리된 것을 본문 줄에 흡수한다.
 * 조각 줄(아이템 ≤3개·각 ≤8자·글자 박스가 인접 줄보다 확실히 작음)이 인접 줄과
 * 수직으로 겹치면 같은 시각적 줄이다. mergeLineSimple이 x순 정렬하므로
 * 병합 후 원래 인라인 위치("①근로자...")가 복원된다.
 */
/** 글자 앞에 붙는 첨자 꼴 — 라틴 글자·수식 기호가 없다 ("(’10)", "행안부", "①"; 적분 위끝 "3a+x" 는 아님) */
export const PREFIX_SCRIPT = /^[^A-Za-z+=×÷<>≤≥∫∑∏√∞^_{}\\/]+$/
/** 첨자 조각 줄 — 짧은 기호 조각 여럿(각 3자 이하 — 저자 줄 소속 표시 ∗·†·a·1)은 합이 10자를 넘어도, 조각마다 옆 줄 글자 오른끝에
 *  붙어(0.35em 안) 있으면 조각이다. 글자 위에 얹힌 수식 조각(∑ 위아래 극한)은 붙어 있지 않다.
 *  라틴 글자·수식 기호 없는 8자 이하 첨자는 글자 앞(빈칸 하나 0.6em 안)에 붙어도 같다 — 연도 위첨자 "(’10)10.2만건 → (’25)17.1만건"·
 *  부처 첨자 "행안부급경사지, 국토부도로비탈면"·원문자 "①디스플레이, ②항공" 이 한 줄에 여럿. 적분 위끝("3a+x")은 다음 글자 앞에 붙어 있어 뺀다.
 *  글자 상자가 겹치는 폭은 0.25em 까지 — 좌표를 정수로 반올림하면(normalizeItems) 0.8pt 겹친 첨자가 2pt 로 늘어 한 줄 열둘 가운데 하나가
 *  0.1em 허용을 넘었고 첨자 줄이 통째로 따로 남았다(특별교통대책 보도자료 "부산(‘22년10:00"). 본문 줄(mergeSuperscriptLines)과 칸 글(cellTextToString)이 같이 쓴다 */
/** 위첨자 덩어리가 붙는 글자에 맞나 — 덩어리 글자 크기가 고르고(1.15배 안) 붙는 글자보다 작으며(0.85배), 붙는 글자가 괄호만은 아니다.
 *  분수 분모 줄("예정 가 격의 80% 상 당 가격 …")은 9pt·12pt 가 섞였고 늘인 괄호 ")]" 앞에 놓인다(hwp3-sample16). 쉼표 앞 덩어리는 붙는다
 *  ("젖소 160두 ⁽착유 ⁷⁰두 (쿼터 ².⁵톤)⁾, 한우" — 156782262) */
export function scriptRunFits(run: ReadonlyArray<{ fontSize?: number }>, h: { fontSize: number; text?: string }): boolean {
  const sizes = run.map(r => r.fontSize ?? Infinity)
  return !/^[()[\]{}<>]*$/.test(h.text ?? "") && maxOf(sizes) <= h.fontSize * 0.85 && maxOf(sizes) <= minOf(sizes) * 1.15
}

export function isAttachedScripts(line: ReadonlyArray<{ text: string; x: number; w: number; fontSize?: number }>, host: ReadonlyArray<{ x: number; w: number; fontSize: number }>): boolean {
  if (!line.length || line.length > 16) return false
  const short = (i: { text: string }) => { const n = i.text.trim().length; return n > 0 && n <= 8 }
  const prefixBefore = (i: { text: string; x: number; w: number }, smaller?: ReadonlyArray<{ fontSize?: number }>) => PREFIX_SCRIPT.test(i.text.trim()) &&
    host.some(h => {
      const before = h.x - (i.x + i.w)
      return before <= h.fontSize * 0.6 && before >= -h.fontSize * 0.25 &&
        (!smaller || scriptRunFits(smaller, h))
    })
  const attached = (i: { text: string; x: number; w: number }) => short(i) && (prefixBefore(i) || host.some(h => {
    const after = i.x - (h.x + h.w)
    return i.text.trim().length <= 3 && after <= h.fontSize * 0.35 && after >= -h.fontSize * 0.25
  }))
  // 본문 줄의 빈자리에 맞게 올려 적은 덩어리: 왼쪽 글자 바로 뒤에서 시작해 다음 글자 앞에서 끝난다. 날짜와 금액은 세 글자를 넘는다
  // (업무계획 "승인’26년上 ⇨ 보상’27년上", "1,641백만원국476, 군1,165)", "안양83m, 회계64m"). 줄 끝의 덩어리는 왼쪽만 본다.
  // 옆 글자의 0.4배보다 작은 글은 첨자가 아니라 큰 장 번호 옆의 제목이다(교통통계 연보 간지 "Ⅰ" 61pt 와 "2024 국가교통통계(국내)" 16pt)
  const fills = (run: ReadonlyArray<{ text: string; x: number; w: number; fontSize?: number }>) => {
    const text = run.map(i => i.text.trim()).join("")
    if (text.length > 16 || !(PREFIX_SCRIPT.test(text) || /^\d[\d,.]*(?:[mk]?m|km|ha|k?g|t|[kM]W)$/.test(text))) return false
    const left = run[0].x, right = run[run.length - 1].x + run[run.length - 1].w
    return host.some(h => left - (h.x + h.w) <= h.fontSize * 0.35 && left - (h.x + h.w) >= -h.fontSize * 0.25 && scriptRunFits(run, h) &&
      run.every(i => (i.fontSize ?? 0) >= h.fontSize * 0.4)) &&
      !host.some(h => h.x > left && h.x < right - h.fontSize * 0.25) &&
      (host.every(h => h.x < left) || host.some(h => h.x > left && h.x - right <= h.fontSize * 0.6))
  }
  // 아이템 여럿으로 찍힌 위첨자 덩어리("2023.7|월|~|12|월" — 사이 0.7em 안)는 덩어리 끝만 다음 글자 앞에 붙는다. 끝이 붙었으면 덩어리째 첨자다
  // (새마을금고 보도자료 "【금고합병 현황】 ²⁰²³·⁷월 ~ ¹²월5개 → ²⁰²⁴년12개" — 이름표 줄이 따로 남아 값 줄과 열처럼 맞물려 문단까지 표가 됐다)
  const sorted = [...line].sort((a, b) => a.x - b.x)
  let ok = 0
  for (let k = 0, start = 0; k < sorted.length; k++) {
    const next = sorted[k + 1]
    if (next && next.x - (sorted[k].x + sorted[k].w) <= (sorted[k].fontSize ?? host[0]?.fontSize ?? 10) * 0.7) continue
    const run = sorted.slice(start, k + 1)
    // 덩어리는 붙는 글자보다 작고 고른 크기여야 한다(scriptRunFits)
    const runOk = run.length > 1 && run.every(i => short(i) && PREFIX_SCRIPT.test(i.text.trim())) && prefixBefore(run[run.length - 1], run)
    const filled = !runOk && fills(run)
    for (const i of run) if (runOk || filled || attached(i)) ok++
    start = k + 1
  }
  return ok === line.length
}
/** 첨자 조각 줄 — 덩어리 ≤8개·글자 ≤10자. 덩어리는 글자 크기 0.3배 안으로 붙은 아이템 무리다 — 한컴이 첨자를 글자마다 따로 찍은 줄
 *  ("근우,인프라 삼동,미래형운송수단" 의 첨자 10자가 아이템 10개)이 아이템 수 상한에 걸려 따로 남아 본문 줄 위로 올라갔다(국민성장펀드 표 칸).
 *  본문 줄(mergeSuperscriptLines)과 칸 글(cellTextToString)이 같이 쓴다 */
export function isFragmentLine(line: ReadonlyArray<{ text: string; x: number; w: number; fontSize: number }>): boolean {
  let total = 0
  for (const i of line) total += i.text.trim().length
  if (total === 0 || total > 10) return false
  const byX = [...line].sort((a, b) => a.x - b.x)
  let runs = 1
  for (let k = 1; k < byX.length; k++) if (byX[k].x - (byX[k - 1].x + byX[k - 1].w) > byX[k].fontSize * 0.3) runs++
  return runs <= 8
}
export function mergeSuperscriptLines(lines: NormItem[][]): NormItem[][] {
  if (lines.length <= 1) return lines
  const band = (line: NormItem[]) => {
    let bottom = Infinity, top = -Infinity
    for (const i of line) {
      const h = i.h > 0 ? i.h : i.fontSize
      if (i.y < bottom) bottom = i.y
      if (i.y + h > top) top = i.y + h
    }
    return { bottom, top, height: top - bottom }
  }
  // 조각 판정 — 글자 단위로 흩어진 소형 라벨("과기정통부" 1자×5)도 흡수하도록
  // 아이템 수 대신 총 글자수로 제한 (높이비·수직겹침 가드가 과병합을 막는다)
  const isFrag = isFragmentLine
  const isMarkers = isAttachedScripts

  const result: NormItem[][] = [lines[0]]
  for (let i = 1; i < lines.length; i++) {
    const prev = result[result.length - 1]
    const curr = lines[i]
    const a = band(prev)
    const b = band(curr)
    const overlap = Math.min(a.top, b.top) - Math.max(a.bottom, b.bottom)
    const prevIsFrag = (isFrag(prev) || isMarkers(prev, curr)) && a.height <= b.height * 0.8 && overlap >= a.height * 0.5
    const currIsFrag = (isFrag(curr) || isMarkers(curr, prev)) && b.height <= a.height * 0.8 && overlap >= b.height * 0.5
    // 위아래로 쌓인 OCR 낱말은 첨자가 아니다: 둘 다 한글 낱말이고 가로로 절반 넘게 겹치며 폭이 세 배 안이다. 지도 이름표 "제주 / 빌레못동굴" 의
    // 아랫줄 상자가 윗줄까지 물어 키가 두 배라, 윗줄이 첨자로 붙어 "빌레못동굴제주" 로 뒤집혔다. 각주 표지("동의1)")와 분수의 분자·분모는 한글
    // 낱말이 아니라 종전대로 본문 줄에 든다
    const word = (it: NormItem) => it.fontName === "ocr" && /[가-힣]{2}/.test(it.text)
    const stacked = prev.some(o => word(o) && curr.some(it => word(it) && Math.max(it.w, o.w) <= Math.min(it.w, o.w) * 3 &&
      Math.min(it.x + it.w, o.x + o.w) - Math.max(it.x, o.x) > Math.min(it.w, o.w) * 0.5))
    if ((prevIsFrag || currIsFrag) && !stacked) {
      result[result.length - 1] = [...prev, ...curr]
    } else {
      result.push(curr)
    }
  }
  return result
}

type Tracked = { text: string; x: number; w: number; fontSize: number; fx?: number; fw?: number }
const precise = (i: Tracked) => i.fx !== undefined && i.fw !== undefined && Math.round(i.fx) === i.x && Math.abs(Math.round(i.fw) - i.w) <= 1

/** 공백 힌트 자리의 틈 — 둘 다 반올림 전 좌표가 있으면 그것으로 잰다. 공백 글리프 위에 덧찍은 쉼표가 반올림으로 1pt 떨어져 보였다
 *  ("55만원 ,", 실제 −0.06pt, 청년 종합투자 보도자료). 보도자료 42문서 어절 F1 오름 — 자간을 크게 줄인 줄의 진짜 공백 둘은 잃는다("5,514명 발생") */
export function exactGap(a: Tracked, b: Tracked, rounded: number): number {
  return precise(a) && precise(b) ? b.fx! - (a.fx! + a.fw!) : rounded
}

/**
 * 닫는 괄호 앞 합성 공백(글리프 흐름에 공백 글리프가 없음)이 반올림 전 틈 공백 문턱 밑이면 글자 틈이다. 고정폭 글꼴(돋움체)
 * 보도자료 머리 "27.(목)" 의 ")" 앞 틈 1.08pt(0.11em)에 엔진이 공백을 만들어 "(목 )" 이 됐다. 쉼표·마침표 앞과 한글끼리의 좁은 합성 공백은
 * 원문이 띄어 쓴 곳이 섞여("폴리플렉스 ,", 자간 줄인 줄의 낱말 틈) 그대로 둔다
 */
export function tightSyntheticClose(a: Tracked, b: Tracked & { syntheticSpace?: boolean }, gap: number): boolean {
  return b.syntheticSpace === true && /^[)\]}〉》」』’”]/.test(b.text) && precise(a) && precise(b) &&
    exactGap(a, b, gap) < spaceGapThreshold((a.fontSize + b.fontSize) / 2)
}

/**
 * 자간을 줄인 줄의 공백 — 한컴은 자간 음수 글을 글자마다 따로 찍어(아이템 폭은 글리프 본래 폭) 이웃 글자가 같은 만큼 겹치고, 낱말 사이
 * 공백도 그만큼 줄어 문턱 밑으로 사라졌다(노인일자리 표 칸 "65세 이상": 글자 폭 11.04·간격 7.8 → 겹침 3.24, "세"·"이" 틈 0.6 = 공백 3.84 − 3.24).
 * 반올림 전 좌표로 같은 글자 크기 한글 이웃의 겹침이 셋 이상 고르면(글자 크기 5% 안) 그 겹침을 글자 간격 기준으로 보고, 이웃 사이 틈에
 * 더해 공백 문턱과 견준다. 정수 좌표로는 9pt 글에서 오차(±1)가 공백 여유보다 커 "1 만원" 같은 거짓 공백이 났다. 공백을 더하기만 한다
 */
export function trackingShift(lines: Tracked[][]): number | null {
  const { ds, fs } = overlapSamples(lines)
  if (ds.length < 3) return null
  ds.sort((x, y) => x - y)
  const med = ds[ds.length >> 1]
  return ds.filter(d => Math.abs(d - med) <= 0.05 * fs).length >= 3 ? med : null
}

/** 같은 글자 크기 한글 이웃의 겹침 표본(반올림 전 좌표) — 글자 크기의 5~45% 겹친 것만 */
function overlapSamples(lines: Tracked[][]): { ds: number[]; fs: number } {
  const ds: number[] = []
  let fs = 0
  for (const sorted of lines) for (let k = 1; k < sorted.length; k++) {
    const a = sorted[k - 1], b = sorted[k]
    if (!precise(a) || !precise(b) || Math.abs(a.fontSize - b.fontSize) > 0.5 || !/^[가-힣]$/.test(a.text) || !/^[가-힣]$/.test(b.text)) continue
    const d = b.fx! - (a.fx! + a.fw!)
    if (d < -0.05 * a.fontSize && d > -0.45 * a.fontSize) { ds.push(d); fs = a.fontSize }
  }
  return { ds, fs }
}

/** 줄 하나에서 잰 자간 겹침과 그 글자 크기 — 문서 증거(WrapLexicon.addTracking)로 모아 표본이 모자란 짧은 칸 줄이 빌려 쓴다 */
export function lineTracking(sorted: Tracked[]): { fontSize: number; shift: number } | null {
  const shift = trackingShift([sorted])
  return shift === null ? null : { fontSize: overlapSamples([sorted]).fs, shift }
}

/**
 * 겹침 표본이 한둘뿐인 줄의 자간 겹침을 문서의 다른 줄에서 빌린다 — 짧은 칸 "65세 이상" 은 한글 이웃이 "이"·"상" 하나라 제 줄로는
 * 기준을 못 세워 "세"·"이" 사이 공백이 사라졌다("65세이상", 노인일자리 보도자료 표). 제 표본이 서로 고르고(글자 크기 5% 안), 같은 글자
 * 크기에서 그 값과 5% 안으로 맞는 겹침이 문서에 있을 때만(lookup) — 자간을 안 줄인 줄은 표본이 없어 빌리지 않는다
 */
export function borrowedTracking(sorted: Tracked[], lookup: (fontSize: number, shift: number) => number | null): number | null {
  const { ds, fs } = overlapSamples([sorted])
  if (ds.length < 1 || ds.length > 2 || Math.abs(ds[0] - ds[ds.length - 1]) > 0.05 * fs) return null
  return lookup(fs, (ds[0] + ds[ds.length - 1]) / 2)
}

/** 줄 아이템마다 자간 보정으로 공백을 더할 자리 — 겹침 기준(med)은 줄(본문) 또는 칸 전체(칸 글)에서 잰다 */
export function trackedSpaces(sorted: Tracked[], med: number | null = trackingShift([sorted])): boolean[] | null {
  if (med === null) return null
  return sorted.map((b, k) => {
    if (!k) return false
    const a = sorted[k - 1]
    if (!precise(a) || !precise(b) || Math.abs(a.fontSize - b.fontSize) > 0.5) return false
    // 좁은 괄호·문장부호는 겹침이 글자 폭을 넘어 고르지 않다 — 여는 괄호 뒤·닫는 부호 앞은 보정하지 않는다("( 일부" 거짓 공백)
    if (/[(\[{〈《「『‘“]$/.test(a.text) || /^[)\]}〉》」』’”,.·]/.test(b.text)) return false
    // 글자마다 따로 찍은 아이템끼리만 — 여러 글자 아이템 폭에는 자간이 이미 들어 있다("달성 하고자" 거짓 공백)
    if ([...a.text].length !== 1 || [...b.text].length > 2) return false
    // 한글·한자끼리만 — 가운뎃점 이음("연계·활용")은 띄우지 않고, 숫자는 한글과 겹침이 달라 거짓 공백이 났다("2 차", "8 0%")
    if (!/^[가-힣一-鿿]$/.test(a.text) || !/^[가-힣一-鿿]/.test(b.text)) return false
    return b.fx! - (a.fx! + a.fw!) - med > spaceGapThreshold((a.fontSize + b.fontSize) / 2)
  })
}

export function mergeLineSimple(items: TextItem[]): string {
  if (items.length <= 1) return items[0]?.text || ""
  const sorted = sortLineByX([...items])
  const tracked = trackedSpaces(sorted)

  // 좌표 기반 균등배분 감지 (ODL TextLineProcessor 방식)
  const isEvenSpaced = detectEvenSpacedItems(sorted)
  const hangulLine = sorted.some(it => /[가-힣]/.test(it.text))

  let result = sorted[0].text
  for (let i = 1; i < sorted.length; i++) {
    const gap = sorted[i].x - (sorted[i - 1].x + sorted[i - 1].w)
    const avgFs = (sorted[i].fontSize + sorted[i - 1].fontSize) / 2

    // 탭 갭은 항상 탭으로 — 균등배분보다 우선
    // 기준: fontSize의 2배 이상 또는 30px+ (균등배분 간격은 보통 fontSize*1.5 이하)
    const tabThreshold = Math.max(avgFs * 2, 30)
    if (gap > tabThreshold) {
      result += "\t"
      result += sorted[i].text
      continue
    }

    // 균등배분 구간이면 공백 없이 합침
    if (isEvenSpaced[i]) {
      result += sorted[i].text
      continue
    }

    // 한자·가나와 라틴 글자·숫자 사이의 좁은 틈(글자 크기 0.3배 미만)은 조판기의 아시아-라틴 자동 간격이다 — 원문에 공백이 없다.
    // pdfjs 는 이 틈에도 공백 아이템을 만들어 넣으니 아래 공백 힌트보다 먼저 본다
    // ("第1条"·"1番地" 가 "第 1 条"·"1 番地" 로, LibreOffice·Word 일본어·중국어 문서). 한글은 "1 번지" 처럼 실제로 띄어 써 제외
    if (isCjkLatinAutospace(sorted[i - 1].text, sorted[i].text, gap, avgFs, hangulLine)) {
      result += sorted[i].text
      continue
    }
    // pdfjs 공백 아이템이 있었으면 단어 경계 — 갭 크기 무관하게 공백 삽입. 틈은 반올림 전 좌표로 — 공백 글리프 위에 덧찍은 쉼표가
    // 반올림으로 1pt 떨어져 보여 "55만원 ," 가 됐다(실제 −0.06pt, 청년 종합투자 보도자료)
    // 반올림 좌표뿐인 PDF(한컴 외)는 틈이 반올림으로 0 이 된다 — 합성 아닌 낱말 폭 공백 글리프가 끼어 있으면 반올림 오차(1pt) 안 틈도 낱말 경계다
    // (글꼴 바뀌는 자리 " " 아이템 1.69pt 뒤 1.26pt 틈이 52.5→53·154.5→155 반올림으로 0 이 돼 "Universalmodel", ODL 199). 폭 0.1pt 안팎
    // 공백 아이템(LaTeX 수식 "N"·"LL" 사이, ODL 029~031)은 낱말 경계가 아니다. 공백이 앞 아이템 끝 뒤에서 시작해야 한다 — 위첨자("Hong ⁎")는
    // 기준선이 달라 그 앞 공백이 다음 조각(", Gil-Dong")에 붙었다(LibreOffice 논문 양식). 반올림 전 좌표가 있는 쪽(한컴)은 위 규칙대로
    const ws = sorted[i].wideSpace
    const roundedSpace = sorted[i - 1].fx === undefined && sorted[i].fx === undefined && sorted[i].syntheticSpace === false && ws !== undefined
      && ws >= sorted[i - 1].x + sorted[i - 1].w - 1 && gap >= 0
    if (sorted[i].hasSpaceBefore && !tightSyntheticClose(sorted[i - 1], sorted[i], gap) && (exactGap(sorted[i - 1], sorted[i], gap) >= avgFs * 0.05 || roundedSpace)) {
      result += " "
      result += sorted[i].text
      continue
    }
    // 마커(□○▶ 등) 뒤에 한글이 오면 항상 공백 보장 — "□장소" → "□ 장소"
    if (/[□■○●▶◆◇ㅇ]$/.test(sorted[i - 1].text) && /^[가-힣]/.test(sorted[i].text) && gap > 1) {
      result += " "
      result += sorted[i].text
      continue
    }
    // 폰트 크기 비례 공백 임계값 — 고정 px 기준은 Type3/대형 폰트에서 공백 소실·과다 유발
    if (gap > spaceGapThreshold(avgFs) || tracked?.[i]) result += " "
    result += sorted[i].text
  }
  return result
}
