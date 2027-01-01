/**
 * 문단 하나의 줄 나눔과 lineseg 합성(reflow.ts 에서 나눔): 줄 높이·baseline 모델, 글꼴 줄 지표, 낡은 표 크기 캐시,
 * 감싸기 구역(`WrapZone`)을 피한 줄 배치(`reflowPara`), 그리기 개체 글 높이. XML 도우미 ln·elements·num 도 여기 둔다
 */

import { buildPara, dropFieldGuides, measureTableHeight, tabAdvance, captionExtra, reflowedParas, storedBreaks, floatLead, floatSpanX, paperOrigin, sideGap, SIDE_GAP_MIN, type ExtentMemo, type ParaObj } from "./para-model.js"
import { bulletEmptyHost, spacesHost } from "./reflow-tables.js"
import { noneFlows } from "./reflow-float.js"
import { nextParaHead, paraHeadWidth, lineLeads, type NumberCounters } from "./para-number.js"
import { simulateWrap, mulDiv, SOFT_HYPHEN_MARK, type WrapMode } from "../hwpx/text-metrics.js"
import { DEFAULT_CHAR, DEFAULT_PARA_GEOM, type RenderStyles, type RenderParaGeom } from "./head-styles.js"
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { toInt32, maxOf } from "./layout.js"
import { appendNarrowLineFragments } from "./reflow-fragments.js"
import { lineBorderBox } from "./reflow-borders.js"
import { charStyle, joinsJamo, isLatinCp, glyphWidth } from "./reflow-glyph.js"
import { HFT } from "./hft-symbols.js"
import { shadowReach } from "./pic-effects.js"
import { rubyBox } from "./ruby-text.js"
import { firstIndex } from "../shared/first-index.js"

/** 표 높이 측정용 새 memo — reflow 는 줄을 고쳐 쓰므로 캐시는 매번 새로, 문단 기하는 떠 있는 개체 위치(문단 위 간격 앞)에 쓴다 */
export const geomMemo = (styles: RenderStyles): ExtentMemo => ({ cell: new WeakMap(), table: new WeakMap(), paraGeom: styles.paraGeom })

/** lineseg flags 고정값 (한컴 저장본 실측 — 0x60000) */
const LINESEG_FLAGS = "393216"
/** baseline / textheight 비율 (실측 94/94 일치) */
const BASELINE_RATIO = 0.85

/**
 * 글꼴에 어울리는 줄 높이(fontLineHeight)의 글꼴 위·아래 높이(em 비) — 한컴 저장 lineseg 실측:
 * 맑은 고딕 1200 → 줄 1598·기준선 1307(2230/2048 + 497/2048), 바탕·돋움·굴림·HY 계열 1000 → 1000·858(1758/2048 + 290/2048),
 * 휴먼명조 1000 → 1054·859, KoPub돋움체 Light 1200 → 1320·1020. 표에 없는 글꼴(옛 HFT 등)은 높이 그대로·기준선 85%.
 * 셋째 값이 참이면 아래 높이를 반올림한다 — 맑은 고딕 아래 496/2048: 1100 → 266, 1200 → 291, 2000 → 484, 2100 → 509(한컴 저장본 칸 제목 줄 2662·2796)
 */
const FONT_LINE_METRICS: Array<[RegExp, number, number, boolean?]> = [
  [/^맑은 고딕/, 2230 / 2048, 496 / 2048, true],
  [/^(바탕|돋움|굴림|궁서)(체)?$|^한컴바탕$|^HY/, 1758 / 2048, 290 / 2048],
  [/^휴먼명조$/, 0.859, 0.195],
  [/^KoPub(World)?(돋움|바탕)체 Light$/, 0.85, 0.25],
]
function fontLineMetrics(face: string | undefined, hft?: boolean): [number, number, boolean?] | undefined {
  if (!face || hft && face.trim() === "한컴바탕") return undefined
  for (const [re, a, d, up] of FONT_LINE_METRICS) if (re.test(face.trim())) return [a, d, up]
  return undefined
}

/** 위의 줄 높이 표에 없는 글꼴의 위·아래 높이(글꼴 파일의 값). 마지막 휴먼은 휴먼고딕·휴먼옛체다 */
const GLYPH_BOXES: Array<[RegExp, number, number]> = [
  [/^(함초롬|HCR )/, 1.07, 0.23], [/^한컴 고딕/, 1, 0.3], [/^휴먼(모음|엑스포)/, 0.859, 0.256], [/^휴먼편지/, 0.865, 0.299], [/^휴먼아미/, 0.859, 0.221],
  [/^휴먼둥근/, 0.859, 0.184], [/^휴먼(매직|.*[샘팸])체/, 0.859, 0.145], [/^휴먼/, 0.859, 0.195],
]
/** 글꼴의 위·아래 높이(em 비). 문단 세로 정렬이 위·아래인 줄은 글자의 이 높이가 줄 위·바닥에 닿는다(한컴 PDF 에서 글꼴 17종을 재니 글꼴 파일의 값과 같다).
 *  HFT 는 0.8·0.2, 모르는 글꼴은 줄 기준선처럼 0.85·0.15 */
export function glyphBox(font: { face?: string; hft?: true | "drawn" }): [up: number, down: number] {
  const face = font.face?.trim() ?? ""
  if (font.hft === true || HFT.test(face)) return [0.8, 0.2]
  const own = GLYPH_BOXES.find(([re]) => re.test(face)), [up, down] = own ? own.slice(1) as [number, number] : fontLineMetrics(face) ?? [BASELINE_RATIO, 1 - BASELINE_RATIO]
  return [up, down]
}

export function ln(el: Element): string {
  return (el.tagName || "").replace(/^[^:]+:/, "")
}

export function elements(el: Element): Element[] {
  const out: Element[] = []
  const kids = el.childNodes
  if (!kids) return out
  for (let i = 0; i < kids.length; i++) if (kids[i].nodeType === 1) out.push(kids[i] as Element)
  return out
}

export function num(el: Element | null, attr: string, fallback = 0): number {
  return el ? toInt32(el.getAttribute(attr) ?? undefined, fallback) : fallback
}

/** 표 저장 높이(sz)가 칸 저장 높이로 쌓은 행 합보다 크게 남았다(칸 내용을 지운 편집본) */
function staleTableSz(tbl: Element): boolean {
  const rows = new Map<number, number>()
  for (const tr of elements(tbl)) if (ln(tr) === "tr") for (const tc of elements(tr)) if (ln(tc) === "tc") {
    const ra = num(findChildByLocalName(tc, "cellAddr"), "rowAddr"), rs = num(findChildByLocalName(tc, "cellSpan"), "rowSpan") || 1
    if (rs === 1) rows.set(ra, Math.max(rows.get(ra) ?? 0, num(findChildByLocalName(tc, "cellSz"), "height")))
  }
  let sum = 0
  for (const v of rows.values()) sum += v
  return rows.size > 0 && sum + 1000 < num(findChildByLocalName(tbl, "sz"), "height")
}

/** 둘째 줄 이후 앵커 줄에서 vo 만큼 내려 놓은 위아래 배치 개체. h 는 바깥 여백·캡션까지 높이 */
export interface LateFloat { index: number; vo: number; h: number; tbl: boolean }
/** 어울림(SQUARE·TIGHT·THROUGH) 개체가 글 흐름에서 차지하는 영역 — 그 흐름(본문·칸) 좌표 */
/** paper: 용지 기준 개체의 띠 — 자리가 용지에 고정이라 앵커 줄을 따라 내려가지 않는다 */
/** fullPages: 쪽 바닥을 넘어 다음 쪽으로 옮길 때 carry 높이 앞에 온 쪽으로 막는 쪽 수(셋 이상 쪽에 걸친 나눔 표의 가운데 쪽) */
export interface WrapZone { top: number; bottom: number; left: number; right: number; flow: string; anchor?: number; carry?: number; nextPage?: boolean; paper?: boolean; fullPages?: number; tbl?: boolean }

/** 줄 pitch(다음 줄 vertpos 증분, HWPUNIT) — lineSpacing type별 */
function pitchFor(height: number, geom: RenderParaGeom): number {
  const v = geom.lineSpacingValue
  switch (geom.lineSpacingType) {
    // 줄 간격 몫(spacing)은 4 HWPUNIT 단위 — 높이를 먼저 ⌊h/4⌋ 로 내린 뒤 %를 곱해 0에서 먼 쪽으로 반올림한다. 한컴 저장 lineseg 실측:
    // 1400 × 155% → 4·round(350 × 0.55 = 192.5) = 772, 1500 × 90% → −152, 1250 × 160% → 4·round(312 × 0.6 = 187.2) = 748(750 아님),
    // 1270 × 155% → 696. 100% 미만이면 spacing 은 음수다
    case "PERCENT": { const e = (Math.trunc(height / 4) * (v - 100)) / 100; return height + 4 * Math.sign(e) * Math.floor(Math.abs(e) + 0.5) }
    case "FIXED": return Math.max(0, v) // 고정 줄높이(HWPUNIT) — 0 이면 줄이 겹친다(한컴 저장본: 고정 0 문단의 줄 13개 모두 spacing = −줄 높이)
    case "AT_LEAST": return Math.max(v, height)
    default: return Math.round(height * 1.6) // BETWEEN_LINES 등 — 기본 160% 근사
  }
}

/**
 * 문단 하나의 linesegarray를 합성해 p에 삽입.
 * @returns 세로 흐름 갱신값 (캐시 있어 건너뛴 경우 null)
 */
export function reflowPara(
  p: Element,
  doc: Document,
  styles: RenderStyles,
  areaW: number,
  startV: number,
  mode: WrapMode,
  zones: WrapZone[] = [],
  nums: NumberCounters = new Map(),
  /** 본문 흐름인가 — 표 칸 등 하위 목록에서는 떠 있는 위아래 배치 개체가 글을 밀지 않는다 */
  bodyFlow = true,
  /** 쪽 본문 높이(본문 흐름일 때) — 쪽 바닥을 넘는 어울림 개체는 통째로 다음 쪽 위로 */
  pageH = 0,
  /** 자리를 따로 정한 떠 있는 표. 없는 것으로 보고 줄을 짠다(쪽을 넘는 표는 띠로 막는다) */
  skip?: Element,
): { paraBottom: number; floatFloor: number; textBottom: number; spaceAfter: number; late?: LateFloat; inLines: boolean } | null {
  const m = buildPara(p)
  const geom = styles.paraGeom.get(m.paraPrId ?? "") ?? DEFAULT_PARA_GEOM
  // 문단 번호는 조판 캐시가 있는 문단도 센다(뒤 문단 번호가 밀리지 않게)
  const bu = nextParaHead(nums, geom, p)
  if (m.segs.length > 0) return null // 이미 캐시 있음 — Tier-1 무회귀
  dropFieldGuides(m)

  // 실텍스트 + UTF-16 유닛 → chars 슬롯 인덱스 매핑 (서로게이트 쌍은 슬롯 1개, 유닛 2개).
  // 폭은 글자마다 제 charPr(글꼴·크기·장평·자간)로 — 부호 run 과 압축된 내용 run 이 섞인 문단도 한컴과 같게.
  // 탭은 "\t" 한 글자로 넣고 폭 = 탭 전진폭(첫 줄 기준 — 항목부호 뒤 내어쓰기용 자동 탭).
  // 묶음 빈칸은 U+00A0 — 공백 폭이지만 줄을 끊지 않는다("2026. 9. 23."·"3억 원")
  const realIdx: number[] = []
  /** 오른쪽 탭 자리(text 의 UTF-16 위치) */
  const rightTabs = new Set<number>()
  /** 오른쪽 탭 폭 다시 재기 — widths 자리·탭 앞 x·탭 뒤 글 폭(줄 폭이 정해진 뒤 맞춘다) */
  const rightTabFit: Array<{ wi: number; x: number; after: number }> = []
  const widths: number[] = []
  const spacings: number[] = []
  let text = ""
  /** 바로 앞에 더한 글자와 그 뒤 text 길이(옛한글 자모 잇기 판정). 글자마다 늘린 text 의 끝 글자를 읽으면 문자열을 펴느라 긴 문단이 제곱 시간이었다(40만 자 13초) */
  let prevCp = 0, prevEnd = -1
  let x = Math.max(geom.marginIntent, 0) // 탭 정지점은 왼쪽 여백 기준 — 첫 줄 들여쓰기만큼 들어가서 시작
  // 글자처럼 취급하는 개체(treatAsChar 표·그림)는 폭(outMargin 좌우 포함)을 가진 글자 하나로 줄 채우기에 넣는다 —
  // 한컴도 개체를 그 폭의 글자로 줄에 채운다. 넓은 표 두 개는 줄을 하나씩 차지한다(정답 lineseg textpos 0·8)
  const inlineAt = new Map<number, ParaObj>()
  for (const o of m.objs) if (o.inline) inlineAt.set(o.index, o)
  for (let i = 0; i < m.chars.length; i++) {
    const c = m.chars[i]
    const io = inlineAt.get(i)
    if (io) {
      const adv = io.omL + io.width + io.omR
      realIdx.push(i); widths.push(adv); spacings.push(0); text += "\ufffc"; x += adv
      continue
    }
    if (c.tab) {
      let adv = tabAdvance(x, true, geom, c.tabW)
      if (c.tabRight) {
        rightTabs.add(text.length)
        // 오른쪽 탭은 한컴이 조판 때마다 탭 폭을 다시 잰다 — 저장 폭으로 탭 뒤 글이 줄 끝을 넘으면 줄 끝에서 끝나게 줄인다
        // (한컴 저장본: 차례 "…작성·활용⇥ 259" 가 저장 탭 폭으로는 31 넘치지만 한 줄)
        let after = 0
        for (let k = i + 1; k < m.chars.length && !m.chars[k].tab; k++) {
          const ck = m.chars[k]
          if (!ck.ch) continue
          after += glyphWidth(ck.ch, charStyle(ck, styles)).w
        }
        rightTabFit.push({ wi: widths.length, x, after })
      }
      realIdx.push(i); widths.push(adv); spacings.push(0); text += "\t"; x += adv
      continue
    }
    if (c.ctrl) {
      // 컨트롤 — 줄의 내용으로 친다(뒤에서 넘치는 개체는 다음 줄로). 주석 머리 번호("1)")처럼 글을 그리는 컨트롤은
      // 그 글 폭의 한 덩어리(미주 lineseg 실측: 8.0pt 문단이 "1) " 몫만큼 일찍 꺾인다), 쪽 번호·필드 등은 폭 0
      let w = 0
      if (c.ctrlText) {
        const st0 = (c.prId != null ? styles.charPr.get(c.prId) : undefined) ?? DEFAULT_CHAR
        // 주석 번호 폭은 한글 2024 가 진하게를 빼고 잰다(2024 저장 시험지 미주 +15) — 2024 이전 판은 진하게 그대로(한글 2022 재조판)
        // 덧말의 본말은 보통 글이라 그 자리 글자 모양 그대로 잰다
        // 한글 2024 의 미주 머리 번호는 진하게 폭 그대로 재되 뒤 장식 문자(")")는 재지 않는다. 찍을 때는 장식 문자까지 찍고 그 줄 빈칸을 줄인다
        // (rhwp SO-SUEOP 2024 저장본 미주 115문단 첫 줄: 한양신명조 10pt 진하게 번호 1·2·3자리가 들 수 있는 폭은 (520, 732]·(1044, 1116]·(1644, 1676] 로
        // 진하게 숫자 552씩일 때만 다 든다. 진하게를 빼고 괄호까지 잰 876·1376·1876 은 92문단만 맞았다. 한컴 PDF 는 "7)" 을 980 폭으로 찍고 그 줄 빈칸
        // 352 를 320 으로 줄였다. 두 줄 이상 문단 +24). 각주는 종전대로다(같은 판 저장본 각주 100여 문단은 괄호까지 재야 맞는다)
        const tail = !styles.before2024 && c.ctrlTail ? c.ctrlTail : 0
        const st1a = styles.before2024 || c.ruby || tail ? st0 : { ...st0, bold: false }
        // 주석 머리 번호("17)")에는 자간을 매기지 않는다(한글 2022 줄 나눔: 바탕 9pt 자간 −5 각주 130개 — 자간을 넣으면 두 자리 번호 문단이 한 글자 더 든다)
        const st1 = c.ctrlSup || c.ruby ? st1a : { ...st1a, spacing: 0, ...(st1a.latin ? { latin: { ...st1a.latin, spacing: 0 } } : {}) }
        // 각주·미주 본문 참조 번호는 글자 크기의 3/4 로 잰다(한글 2022 줄 나눔: 번호 1~3자리 모두 75~77% 에서 맞는다. 위첨자 16/25 는 좁다)
        const st = c.ctrlSup ? { ...st1, height: mulDiv(st1.height, 3, 4) } : st1
        for (const ch of tail ? c.ctrlText.slice(0, -tail) : c.ctrlText) w += glyphWidth(ch, st).w
      }
      realIdx.push(i); widths.push(w); spacings.push(0); text += w > 0 ? "\ufffc" : c.fieldEnd ? "\ufdd0" : "\u2060"; x += w
      continue
    }
    if (c.br) {
      // 강제 줄바꿈 — 그 뒤 글은 새 줄(simulateWrap 이 \n 에서 끊는다)
      realIdx.push(i); widths.push(0); spacings.push(0); text += "\n"; x = Math.max(0, -geom.marginIntent)
      continue
    }
    // 소프트 하이픈(hp:hypen)은 줄을 나눌 수 있는 자리다. 폭은 그 자리에서 나눌 때 줄 끝에 그릴 "-" 몫(줄 가운데선 simulateWrap 이 0 으로 센다)
    // (rhwp issue7993 soft-hyphen 한컴 2020 PDF 1쪽: "Gesetz-" / "gebungskompetenz". 나누지 않아 문단마다 한 줄씩 늘고 2쪽이었다)
    if (c.shy) {
      const st = (c.prId != null ? styles.charPr.get(c.prId) : undefined) ?? DEFAULT_CHAR
      const g = glyphWidth("-", st)
      realIdx.push(i); widths.push(g.w); spacings.push(g.sp); text += SOFT_HYPHEN_MARK
      continue
    }
    if (c.ch === "") continue
    const st = charStyle(c, styles)
    // 폭 테이블: 고정폭 글꼴(굴림체류)은 전용 클래스 — 함초롬 테이블(한글 0.97em)로 재면 줄당 1~2자
    // 과대적재로 wrap 이 어긋난다 (seoul 코퍼스 3건 실측). 폭표 없는 한글 글꼴은 한글 1em(faceClassForReflow).
    // 글자 폭은 한컴처럼 글자마다 4 단위로 양자화하고, 언어별 글꼴·장평·자간·상대크기와 첨자 크기를 따른다(glyphWidth)
    // 옛한글: 첫소리 자모 뒤의 가운뎃소리·끝소리 자모는 한 글자로 합쳐진다 — 폭은 첫소리 자리의 한 글자 몫뿐(ᄒ+ᆞ+ᆫ = 1em)
    const cp = c.ch.codePointAt(0)!
    const joins = prevEnd === text.length && joinsJamo(prevCp, cp)
    const { w, sp } = joins ? { w: 0, sp: 0 } : glyphWidth(c.ch, st)
    for (let u = 0; u < c.ch.length; u++) { realIdx.push(i); widths.push(u === 0 ? w : 0); spacings.push(u === 0 ? sp : 0) }
    text += c.nb ? "\u00a0" : c.ch
    prevCp = c.nb ? 0xa0 : cp; prevEnd = text.length
    x += w
  }

  // 문단 지배 charPr — 첫 실문자 우선(줄 높이·기준선. 가로 폭은 위 widths 가 글자별로 잰다)
  let domChar = DEFAULT_CHAR
  for (const c of m.chars) {
    if (c.ch !== "" && c.prId != null) {
      const st = styles.charPr.get(c.prId)
      if (st) { domChar = st; break }
    }
  }
  // 실문자가 없는 문단(빈 줄·개체 전용)도 run의 charPrIDRef가 줄높이를 지배한다 —
  // DEFAULT_CHAR(1000)로 재면 빈 문단 pitch가 본문(예: 1300→2080)보다 작아 이후
  // 문단 전체가 위로 밀린다 (seoul 코퍼스 36264961 실측 −480×빈줄 누적)
  if (domChar === DEFAULT_CHAR) {
    for (const run of elements(p)) {
      if (ln(run) !== "run") continue
      const st = styles.charPr.get(run.getAttribute("charPrIDRef") ?? "")
      if (st) { domChar = st; break }
    }
  }
  const height = domChar.height || 1000

  const marginL = geom.marginLeft
  // 한컴은 영역 폭(본문·단·칸 안쪽)을 4 HWPUNIT 단위로 내린 뒤 문단 여백을 빼고, 1440(0.5 cm) 보다 좁히지 않는다
  // (저장 lineseg horzsize 실측: 본문 48190 → 48188, 본문 39686 − 왼쪽 여백 1850 → 37834(빼고 내리면 37836), 칸 폭 200~1400 → 1440)
  const avail = Math.max(1440, Math.floor(areaW / 4) * 4 - marginL - geom.marginRight)
  // hanging(intent<0): 둘째 줄부터 |intent| 더 들어감 → contWidth 축소·contHorz 우측 이동.
  // 들여쓰기(intent>0)는 첫 줄을 그만큼 좁혀 채운다 — lineseg horzsize 는 한컴처럼 들여쓰기를 빼지 않은 폭으로 둔다
  const firstWidth = avail
  // 글머리표: 글자 폭 + 간격(textOffset — % 면 글자 크기의 %)만큼 첫 줄이, autoIndent 면 둘째 줄부터도 좁게 찬다
  // (한컴 저장 lineseg 260문단: 맞는 문단 65 → 235. 간격을 글머리표 폭의 % 로 보면 224)
  // 문단 번호도 같다 — 머리 글("1."·"가)") 폭 + 간격 (한컴 저장본 번호 문단 대조)
  const bst = (bu?.charPrId != null ? styles.charPr.get(bu.charPrId) : undefined) ?? domChar
  const bulletW = bu ? paraHeadWidth(bu, bst).w : 0
  // 칸 subList lineWrap="SQUEEZE"(자간 줄여 한 줄)면 글은 줄을 바꾸지 않는다 — 명시적 줄 나눔만(한컴 저장본 SQUEEZE 칸 문단 4,316개 전부 한 줄, 줄 나눔 있는 35개만 여러 줄).
  // 문단 모양의 한 줄로 입력(breakSetting lineWrap="SQUEEZE")도 같다(한컴 저장본: 돋움체 칸 "(mansikzang@korea.kr)" 10500 이 칸 폭 9680 에 한 줄. 줄 수 +56)
  const squeeze = (p.parentNode as Element | null)?.getAttribute?.("lineWrap") === "SQUEEZE" || !!geom.squeeze
  const NO_WRAP = 1e9
  const leads = lineLeads(geom.marginIntent, avail, bu, bulletW)
  const firstWrapWidth = squeeze ? NO_WRAP : Math.max(500, avail - leads.first)
  // 한글 2024 저장본의 번호·글머리표 문단은 공백 압축(condense) 없이 채운다(같은 문서를 압축 0 으로 바꿔 다시 조판하면 저장본 줄 나눔과 같다) —
  // 초기 빌드(early2024)는 압축한다
  const condenseUse = !styles.before2024 && !styles.early2024 && (geom.number || geom.bullet || geom.outline) ? 0 : geom.condense
  for (const r of rightTabFit) {
    const edge = avail - bulletW
    if (r.x + widths[r.wi] + r.after > edge && edge - r.x - r.after >= 0) widths[r.wi] = edge - r.x - r.after
  }
  // 내어쓰기(intent<0)는 둘째 줄부터 그만큼 좁게 채우되, lineseg 의 horzpos·horzsize 는 들여쓰기처럼 바꾸지 않는다
  // (한컴 저장본 내어쓰기 문단 수천 개 전부 둘째 줄 horzpos = 왼쪽 여백 — 그리기가 내어쓰기만큼 민다)
  const contSegWidth = avail
  // 내어쓰기로 남는 폭이 한 글자도 안 되면(칸 7496 에 −10152) 한컴은 둘째 줄부터도 온 폭으로 채운다 — 폭 500 으로 묶으면 한 글자씩 끊긴다
  const hang = avail - leads.cont
  const contWidth = squeeze ? NO_WRAP : hang < height ? avail - (bu?.autoIndent ? bulletW : 0) : hang
  const contHorz = marginL

  // 문단 paraPr의 breakSetting이 있으면 그 선언(어절/글자)을 따르고, 없으면 호출자 모드
  const paraMode = geom.wrapMode ?? mode
  const pitch = pitchFor(height, geom)

  // ── 떠 있는 개체(treatAsChar=0)의 세로 흐름 (Phase 3 — 한컴 실측 모델, 36264961) ──
  // · TOP_AND_BOTTOM + PARA 앵커: 개체가 문단 상단을 차지하고 텍스트는 outTop+개체높이+outBottom 아래부터 흐른다
  //   (두문 결재표 실측: 140+16653+852=17645 정확 일치)
  // · SQUARE·TIGHT·THROUGH(어울림) + PARA 앵커: 글이 개체 둘레로 흐른다 — 개체 영역(위 = max(문단 시작 + vertOffset, 앵커 줄 위),
  //   아래 = 위 + 높이 + outBottom, 옆 = horzOffset − outLeft ~ + 폭 + outRight)과 세로로 겹치는 줄은 남는 폭으로 줄고
  //   (정답 lineseg horzpos 12994 = 그림 폭 12144 + outRight 850), 개체는 다음 문단을 밀지 않는다
  // · BEHIND_TEXT/IN_FRONT_OF_TEXT 또는 PAGE/PAPER 앵커: 본문 흐름에 불참 (페이지 하단 직인 스탬프가 커서를 밀던 것 제거) — 단 용지 기준 어울림 개체는
  //   본문 좌표로 옮긴 영역이 같은 쪽 줄을 좁히고, 용지 기준 위 정렬 위아래 배치 개체는 온 폭 띠가 된다
  let floatBelow = 0 // 텍스트 시작을 아래로 미는 float 개체 바닥 (문단 로컬)
  let firstFloatVo = 0 // 첫 위아래 배치 개체의 vertOffset — 글 시작보다 아래면 개체는 글 사이에 끼는 띠가 된다
  /** 본문 문단에서 차례로 쌓은 위아래 배치 개체(floatBelow 몫). 쪽 바닥에서 뒤 표를 다음 쪽으로 넘길 때 */
  const stackParts: Array<{ tbl: boolean; vo: number; h: number; overlap: boolean }> = []
  /** 앵커 글자가 첫 줄 뒤에 있는 위아래 배치 개체(앵커 칸 위치·높이). 그 앵커 줄 앞에 낀다. whole: 쪽에서 나누지 않아 안 들면 통째로 다음 쪽으로 간다 */
  const lineFloats: Array<{ index: number; h: number; overlap: boolean; whole?: boolean }> = []
  /** 둘째 줄 이후에 앵커해 그 줄보다 아래로 내려 놓은 위아래 배치 개체. 자리는 문단 위가 아니라 앵커 줄 위에서 구한다 */
  let late: LateFloat | undefined
  /** 둘째 줄 이후에 앵커해 다음 쪽 맨 위로 보낸 나누지 않는 개체의 앵커 글자 */
  let sentAt = -1
  let objBottom = startV
  // 글자처럼 취급하는 글상자는 안 글이 sz 보다 길면 그 글 높이만큼 자란다(한컴 저장본: sz 1249 인 조건 상자 줄 높이 = 안 글 바닥 7629 + 안 여백 425×2)
  // 표 sz 가 칸 저장 높이로 쌓은 행 합보다 크게 남았으면(칸 내용을 지운 편집본) 한컴은 행 합으로 다시 짠다(같은 판 PDF: 칸 282 세 칸 표의 sz 11565 가 한 줄 높이)
  const effHOf = (o: ParaObj): number => (o.tag === "tbl" ? (staleTableSz(o.el) ? measureTableHeight(o.el, geomMemo(styles)) : Math.max(o.height, measureTableHeight(o.el, geomMemo(styles)))) : o.inline ? Math.max(shadowReach(o.el).reduce((h, v) => h + v, o.height), drawTextHeight(o.el)) : o.height) + captionExtra(o.el)
  let cellFloatBottom = 0, cellTextBelow = 0
  // 칸 안 위아래 배치 개체의 호스트가 공백뿐이면 그 줄은 개체 아래로 내려간다(빈 문단은 제자리) — 한컴 저장본: 칸 안 공백 호스트 8개 중 7개가
  // 개체 바닥 아래(18538 + 1920 + 바깥 283×2 + 표 8328 = 29352), 글자 없는 호스트는 130개가 제자리
  const spacesOnly = spacesHost(p)
  const zoneStart = zones.length
  // 본문의 공백뿐인 호스트는 글 있는 문단처럼 띠를 따른다 — 줄이 개체 세로 오프셋 안에 들면 제자리, 아니면 개체 아래
  // (한컴 저장본: 공백 호스트 29개 중 27개 — 오프셋 289 표 6252 뒤 줄 68526 = 61703 + 289 + 141 + 6252 + 141, 오프셋 1624 위 줄 1500 은 제자리)
  // 겹침 허용(allowOverlap) 위아래 배치 그림만 든 빈 문단도 줄이 그림 아래로 간다(한컴 저장본: 그림 35580 + 바깥 852×2 + 캡션 뒤 줄 39136, 빈 문단 3개 모두 — 같은 꼴 글상자 8개는 제자리)
  const OVP = bodyFlow && m.objs.length > 0 && !m.chars.some(c => c.ch !== "" && c.ch.trim() !== "") && m.objs.every(o => !o.inline && o.tag === "pic" && o.el.getAttribute("textWrap") === "TOP_AND_BOTTOM" && findChildByLocalName(o.el, "pos")?.getAttribute("allowOverlap") === "1")
  // 글머리표 문단인 빈 호스트에 위아래 배치 표만 있으면 줄도 표 아래로 간다(한컴 저장본: 그런 문단 5개 모두 줄이 표 아래, 글머리표 없는 빈 호스트 345개 중 줄 위 306)
  const spacesText = bodyFlow && (spacesOnly || !!OVP || bulletEmptyHost(p, geom))
  const textish = m.chars.some(c => c.ch !== "" && !c.nb && c.ch.trim() !== "") || m.objs.some(o => o.inline) || spacesText
  const nTopBottom = m.objs.filter(o => !o.inline && o.el.getAttribute("textWrap") === "TOP_AND_BOTTOM").length
  /** 앵커 글자가 첫 줄 뒤에 있는가 */
  const startsBelowFirst = (index: number): boolean => {
    if (!m.chars.slice(0, index).some(c => c.ch !== "" && c.ch.trim() !== "")) return false
    const next = simulateWrap(text, firstWrapWidth, contWidth, height, 100, paraMode, { widths, spacings, condensePct: condenseUse, kinsoku: "hancom", before2024: styles.before2024, latinBreak: geom.latinBreak, rightTabs }).starts[1]
    return next !== undefined && next < realIdx.length && realIdx[next] <= index
  }
  /** 쪽 바닥을 넘는 그림·글상자를 다음 쪽 맨 위로. 앞에서 넘어간 개체가 있으면 그 아래로 쌓인다 */
  const toNextPage = (h: number): void => {
    const ahead = zones.find(z => z.left === -1e9 && z.carry !== undefined && !z.paper && (z.nextPage || z.bottom > pageH))
    if (ahead) ahead.carry! += h
    else zones.push({ top: -1, bottom: -1, left: -1e9, right: 1e9, flow: "BOTH_SIDES", carry: h, nextPage: true })
  }
  for (const o of m.objs) {
    if (o.inline || o.el === skip) continue
    const pos = findChildByLocalName(o.el, "pos")
    const om = findChildByLocalName(o.el, "outMargin")
    const outT = num(om, "top"), outB = num(om, "bottom")
    const wrapAttr = o.el.getAttribute("textWrap") ?? ""
    if (wrapAttr === "BEHIND_TEXT" || wrapAttr === "IN_FRONT_OF_TEXT") continue
    const vertRel = pos?.getAttribute("vertRelTo") ?? "PARA"
    // 용지 기준 어울림 개체 — 본문 좌표(용지 좌표에서 본문 원점을 뺀다)로 영역을 둔다. 같은 쪽의 뒤 문단 줄도 피해 간다
    // (한컴 저장본: 용지 왼쪽 3872 + 바깥 852 그림 35840 옆 줄 horzpos 37164 = 3872 − 왼쪽 여백 4252 + 852 + 35840 + 852)
    // 용지 기준 위 정렬 위아래 배치 개체는 같은 쪽 뒤 글이 겹치지 못하는 온 폭 띠다 — 띠에 닿는 줄부터 띠 아래로, 쪽에 안 들면 다음 쪽
    // (한컴 PDF: 용지 위 48283 그림 27084 에 닿은 문단이 새 쪽 800 — 종전엔 흐름에서 빼 그림 자리에 글을 겹쳤다). 쪽 기준 개체도 본문 위에서 잰 같은 띠다
    // (rhwp issue7696 page-anchored-band 한컴 2024 PDF 3쪽: 본문 20000 에서 시작하는 높이 15000 사각형 위에 열 줄, 나머지 줄은 그 아래)
    const paperBand = wrapAttr === "TOP_AND_BOTTOM" && (pos?.getAttribute("vertAlign") ?? "TOP") === "TOP"
    if (bodyFlow && (paperBand ? vertRel !== "PARA" : vertRel === "PAPER" && wrapAttr !== "TOP_AND_BOTTOM")) {
      const [oxL, oyT, paperW] = paperOrigin(p)
      const hRel = pos?.getAttribute("horzRelTo") ?? "COLUMN", hAlign = pos?.getAttribute("horzAlign") ?? "LEFT"
      const ho = num(pos, "horzOffset"), base = hRel === "PAPER" ? -oxL : hRel === "PARA" ? marginL : 0, span = hRel === "PAPER" ? paperW : hRel === "PARA" ? avail : areaW
      const x0 = base + (hAlign === "RIGHT" ? span - ho - o.width : hAlign === "CENTER" ? (span - o.width) / 2 + ho : ho)
      const vo0 = Math.max(0, num(pos, "vertOffset")), top = vertRel === "PAPER" ? vo0 - oyT : vo0
      const omLx = num(om, "left"), omRx = num(om, "right")
      const xs = hAlign === "RIGHT" ? x0 - omRx : hAlign === "CENTER" ? x0 : x0 + omLx
      // 세로도 가로처럼 개체 자리 = 오프셋 + 바깥 위 — 영역 아래 = 오프셋 + 바깥 위 + 높이 + 바깥 아래
      // (한컴 저장본: 용지 위 5668(= 본문 위) 그림 26440, 바깥 852 — 27360 줄까지 좁고 28800 줄부터 온 폭)
      zones.push({ top, bottom: top + outT + effHOf(o) + outB, left: paperBand ? -1e9 : xs - omLx, right: paperBand ? 1e9 : xs + o.width + omRx, flow: o.el.getAttribute("textFlow") ?? "BOTH_SIDES", anchor: o.index, paper: true })
      continue
    }
    if (vertRel === "PAGE" || vertRel === "PAPER") continue
    // vertOffset 은 부호 없는 32비트로 저장된다(4294960072 = −7224) — 위로 올린 개체는 문단 위에서 멈춘다
    const voRaw = num(pos, "vertOffset"), voSigned = Math.max(0, voRaw >= 2 ** 31 ? voRaw - 2 ** 32 : voRaw)
    const effH = effHOf(o)
    // 단(문단) 밖으로 완전히 나간 위아래 배치 개체는 이 흐름의 글을 밀지 않는다 — 한컴 저장본: 가운데 정렬 + horzOffset 22531 로 단 오른쪽 밖에
    // 놓인 그림(20400)의 빈 앵커 문단 다음 줄이 바로 이어진다(시험지 문서 9개)
    if (wrapAttr === "TOP_AND_BOTTOM") {
      const hR = pos?.getAttribute("horzRelTo") ?? "COLUMN", hA = pos?.getAttribute("horzAlign") ?? "LEFT"
      const hoff = num(pos, "horzOffset"), b0 = hR === "PARA" ? marginL : 0, sp = hR === "PARA" ? avail : areaW
      const xL = b0 + (hA === "RIGHT" ? sp - hoff - o.width : hA === "CENTER" ? (sp - o.width) / 2 + hoff : hoff)
      if ((hR === "COLUMN" || hR === "PARA") && (xL >= areaW || xL + o.width <= 0)) continue
    }
    if (wrapAttr === "TOP_AND_BOTTOM") {
      // 표 칸 안에서는 그 문단의 글을 밀지 않는다(한컴 저장본: 칸 안 떠 있는 위아래 개체 문단 202개 중 201개가 첫 줄 vertpos 0) —
      // 다음 문단은 개체 바닥(문단 위치 + vertOffset + 바깥 위 + 높이 + 바깥 아래) 아래에서 시작한다(칸 안 위아래 개체 뒤 문단 114개)
      // 같은 문단의 위아래 배치 개체는 겹치지 않고 차례로 쌓인다 — 위치 = max(앞 개체 바닥, vertOffset)
      // (한컴 저장본: 보도자료 머리 표 셋 3481·2797·12846 + 바깥 여백 283×2 씩 = 첫 줄 vertpos 20822)
      if (bodyFlow) {
        // 앵커 글자가 첫 줄 뒤에 있으면 개체는 그 앵커 줄 위에 끼고, 그 줄부터 개체 아래로(한컴 저장본: 연락처 문단 인라인 표 줄 56218,
        // 떠 있는 표 3764 + 566 뒤 둘째 줄 64776) — 줄을 나눈 뒤 정한다
        // 겹침 허용(allowOverlap) 개체는 쌓이지 않고 제자리에 겹친다 — 띠는 가장 아래 개체 바닥까지(한컴 저장본: 같은 자리에 둔 글상자 3736 둘 → 줄이 3736 아래, 7472 아님)
        const overlap = pos?.getAttribute("allowOverlap") === "1"
        // 쪽을 넘어 이어지는 표(한 쪽보다 큼) 아래로 밀리는 글 있는 앵커 줄은 저장 높이(sz = 첫 쪽 몫) 아래에 둔다 — 한컴 저장본: 칸 글로 세 쪽에 걸친
        // 틀 표(sz 67886) 아래 앵커 줄 68223, 쪽을 되돌린 다음 줄은 표 끝 쪽(렌더 앞 패스가 표 끝 쪽으로 보낸다). 잰 높이로 밀어 앵커 줄이 203953 에 갔다.
        // 글 없는 앵커 문단 뒤 문단은 종전대로 잰 높이 아래(한컴 저장본: 줄 7128 아래 두 쪽 표 97352 뒤 문단이 표 끝 쪽 37892)
        const effTB = o.tag === "tbl" && (o.el.getAttribute("pageBreak") ?? "NONE") !== "NONE" && pageH > 0 && outT + effH + outB > pageH && o.height > 0 ? o.height : effH
        // 쪽 영역 제한을 끈(flowWithText="0") 개체는 쌓이지 않고 제 오프셋 자리라(위로 올린 오프셋도 그대로) 앵커 줄은 그 바닥들 가운데 가장 아래 밑이다
        // (rhwp issue1510 coanchored_float_tables 한컴 2020 PDF: 표 B(−2000 + 6566)·C(0 + 3166) 뒤 제목 줄이 4566. 높이 합 9732 아래에 두었다)
        const free = pos?.getAttribute("flowWithText") === "0"
        // 쪽 바닥을 넘는 그림·글상자는 통째로 다음 쪽 맨 위로 가고(세로 오프셋은 버린다) 이 쪽에는 자리를 남기지 않는다. 앵커 글과 뒤 문단은 이 쪽에
        // 드는 만큼 이어진다(그리기 svg-section 과 같은 규칙. 한컴 2024 PDF picture_top_and_bottom: 그림 2067 + 오프셋 16595 는 2쪽 위, 뒤 글 열 줄은 1쪽)
        const placeH = outT + effH + outB, areaY = startV - (geom.spaceBefore ?? 0)
        if (!free && voSigned + outT >= height && nTopBottom === 1 && startsBelowFirst(o.index)) { late = { index: o.index, vo: voSigned, h: placeH, tbl: o.tag === "tbl" }; continue }
        if (o.tag !== "tbl" && !free && pageH > 0 && areaY > 0 && placeH <= pageH && areaY + voSigned + placeH > pageH) { toNextPage(placeH); continue }
        if (free && voRaw <= 0 && textish) { lineFloats.push({ index: o.index, h: Math.max(0, voRaw + outT + effTB + outB), overlap: true }); continue }
        if (voSigned === 0 && textish) { lineFloats.push({ index: o.index, h: outT + effTB + outB, overlap, whole: !free && (o.tag !== "tbl" || noneFlows(o.el)) }); continue }
        if (floatBelow === 0) firstFloatVo = voSigned
        floatBelow = overlap ? Math.max(floatBelow, voSigned + outT + effH + outB) : Math.max(floatBelow, voSigned) + outT + effH + outB
        stackParts.push({ tbl: o.tag === "tbl", vo: voSigned, h: outT + effH + outB, overlap })
      } else if (spacesOnly) cellTextBelow = Math.max(cellTextBelow, voSigned + outT + effH + outB)
      else cellFloatBottom = Math.max(cellFloatBottom, voSigned + outT + effH + outB)
      continue
    }
    // 세로 오프셋은 부호 있는 값 — 위로 올린 개체(4294964178 = −3118)는 문단 위에서 멈춘다(voSigned). 부호 없는 값으로 읽어 쪽 밖 개체로 보고 다음 쪽
    // 맨 위로 옮겨, 한컴 저장본에서 새 쪽 0 인 다음 문단을 사각형 높이 5029 아래로 밀었다
    const top = startV - (bodyFlow && vertRel === "PARA" && wrapAttr === "SQUARE" ? geom.spaceBefore : 0) + voSigned
    // 영역은 바깥 여백까지(쪽 나눔의 옆 자리 판정과 같은 셈)
    const [zoneL, zoneR] = floatSpanX(o.el, o.width, areaW, geom)
    // carry: 쪽 바닥을 넘어 다음 쪽 위로 옮겨질 때 그 쪽 위부터 막는 높이(바깥 위 + 높이 + 바깥 아래 — 세로 오프셋은 버린다, 칸 안 넘김과 같다.
    // 한컴 저장본: 오프셋 3566 + 바깥 510 + 그림 25554 + 캡션 3450 인 그림이 넘어간 쪽에서 30000 줄까지 좁고 32000 줄부터 온 폭)
    // 쪽 바닥을 넘는 개체는 이 쪽에 두지 않고 통째로 다음 쪽 맨 위로 — 이 쪽 줄은 좁히지 않는다(한컴 저장본: 바닥 근처 문단의 어울림 그림 22713 이
    // 그 문단과 뒤 문단 줄을 온 폭으로 두고 다음 쪽 첫 줄부터 좁힌다)
    // 옆에 글 들 틈(1440 이상)을 남기는 쪽보다 큰 나눔 표는 어느 쪽에도 다 들지 않아 제자리에서 갈린다 — 옮기지 않고 이 쪽 줄부터 좁힌다
    // (다음 쪽 몫은 본문 흐름이 carry 로 잇는다). 틈 없는 온 폭 표는 종전대로 — 앵커 글은 본문 흐름이 표 나머지 아래로 옮긴다
    const splitsHere = o.tag === "tbl" && /^(CELL|TABLE)$/.test(o.el.getAttribute("pageBreak") ?? "") && outT + effH + outB > pageH && sideGap([zoneL, zoneR], areaW) >= SIDE_GAP_MIN
    const nextPage = pageH > 0 && top + effH + outB > pageH && !splitsHere
    // 쪽 영역 밖으로 나갈 수 있는(flowWithText="0") 개체가 위부터 본문 바닥 아래에 놓이면 그 쪽 아래 여백에 남는다 — 다음 쪽으로 옮기지 않고 띠도 두지 않는다
    // (한컴 저장본: 쪽 바닥 문단에 오프셋 6189 로 앵커한 어울림 사각형(위 70908, 본문 70415) 뒤 다음 쪽 첫 문단이 0. 다음 쪽 맨 위로 옮겨 사각형 높이 5029 아래로 밀었다)
    if (pageH > 0 && top >= pageH && pos?.getAttribute("flowWithText") === "0") continue
    zones.push({ top: nextPage ? -1 : top, bottom: nextPage ? -1 : top + effH + outB, left: zoneL, right: zoneR, flow: o.el.getAttribute("textFlow") ?? "BOTH_SIDES", anchor: nextPage ? undefined : o.index, carry: outT + effH + outB, ...(nextPage ? { nextPage } : {}) })
  }
  // 글 없는 문단(개체·컨트롤만)은 줄이 제자리에 남고 개체가 문단 바닥을 민다 — 한컴 저장본: 두문 표만 있는 첫 문단 줄 vertpos 0, 다음 문단 17645
  // 글자처럼 취급하는 개체(인라인 표·그림)도 줄을 차지하는 내용이다 — 한컴 저장본: 떠 있는 머리 표(4741 + 바깥 566) 아래 인라인 표 줄 vertpos 5307
  const hasText = textish
  // 그런 개체가 둘 이상이면 빈 줄도 그 아래로 내려간다(한컴 저장본: 머리 표 셋인 첫 문단 19개 중 17개, 하나면 181개 중 178개가 제자리)
  const nFloat = m.objs.filter(o => !o.inline && o.el.getAttribute("textWrap") === "TOP_AND_BOTTOM" && (findChildByLocalName(o.el, "pos")?.getAttribute("vertRelTo") ?? "PARA") === "PARA").length
  // 위아래 배치 개체는 문단 영역 맨 위(문단 위 간격 앞)에 놓이고, 글은 max(위 간격 뒤, 개체 바닥)에서 시작한다 — 위 간격을 개체 아래에 더하지 않는다.
  // 글 없는 문단의 개체 바닥은 다음 문단 첫 줄의 바닥선이다(그 문단 위 간격도 더하지 않는다). 한컴 저장본: 위 간격 1000 인 두문 표 문단 첫 줄 17645
  // (= 140 + 16653 + 852), 위 간격 500 인 빈 문단의 표 25320 + 10895 = 다음 문단 36215
  const areaTop = bodyFlow ? startV - (geom.spaceBefore ?? 0) : startV
  let floatFloor = 0
  if (!hasText && nFloat < 2) { objBottom = areaTop + floatBelow; if (bodyFlow) floatFloor = objBottom; floatBelow = 0 }
  // 글 없는 문단의 쌓인 위아래 배치 개체 둘 이상: 앞 개체 아래 남은 자리에 안 드는 뒤 표(한 쪽에 드는 표)는 다음 쪽 맨 위, 그 뒤 개체는 그 아래로 이어 쌓인다.
  // 줄은 앵커 쪽에 든 개체 아래, 다음 쪽 글은 넘어간 개체 아래(쪽을 넘길 때 옮기는 띠 carry). 앵커 쪽 남은 자리는 막지 않아 뒤 문단은 앵커 쪽에 이어진다
  // (#399 제안요청서 한컴 저장본: 표 셋 문단 줄 72305 = 앞 표 바닥 52062 + 첫 표 20243, 뒤 빈 문단 74557 은 앵커 쪽, 다음 쪽 첫 줄 58658 = 넘어간 두 표.
  // 그리기의 쌓기 흐름 flowStackedFloats 와 같다. 종전엔 줄을 셋 모두의 아래 80846 에 두어 앵커 쪽 바닥 밖이었다)
  if (bodyFlow && pageH > 0 && !hasText && nFloat >= 2 && stackParts.length >= 2 && !stackParts.some(s => s.overlap)) {
    let y = 0, carry = -1
    for (const [k, s] of stackParts.entries()) {
      if (carry >= 0) { carry += s.h; continue }
      const top = Math.max(y, s.vo)
      if (k > 0 && s.tbl && areaTop + top + s.h > pageH && s.h <= pageH) carry = s.h
      else y = top + s.h
    }
    if (carry > 0 && carry <= pageH) { floatBelow = y; zones.push({ top: pageH + 1, bottom: pageH + 2, left: -1e9, right: 1e9, flow: "BOTH_SIDES", carry }) }
  }
  // 글 있는 문단에서 개체가 글 시작보다 아래에 놓이면(vertOffset) 글을 밀지 않고 띠가 된다 — 띠와 겹치는 줄부터 띠 아래로
  // (한컴 저장본: vertOffset 6770 표 위 두 줄은 문단 위치 그대로 25805·27885)
  let band: [number, number] | undefined
  // 글 없이 글자처럼 취급한 개체만 든 문단(인라인 표 줄)에서 그 줄 높이 안에 겹쳐 놓인 개체는 띠가 되지 않는다 — 줄은 제자리, 개체가 문단 바닥을 민다
  // (같은 판 한컴 PDF: 쪽 바닥 인라인 머리띠 표 4274 줄 62840 에 오프셋 2076 으로 겹쳐 둔 로고 그림 — 띠로 보면 줄이 5683 아래로 밀려 빈 쪽이 하나 생겼다.
  // 인라인 줄 아래에서 시작하는 개체(인라인 제목 표 2831 아래 오프셋 3977 의 큰 표)는 종전대로 띠 — 한컴 저장본 줄이 그렇다)
  const inlineH = maxOf(m.objs.filter(o => o.inline).map(o => effHOf(o)), 0)
  const inlineOnly = bodyFlow && floatBelow > 0 && firstFloatVo > 0 && firstFloatVo < inlineH && !spacesText && !m.chars.some(c => c.ch !== "" && !c.nb && c.ch.trim() !== "") && m.objs.some(o => o.inline)
  if (inlineOnly && areaTop + firstFloatVo > startV) { objBottom = Math.max(objBottom, areaTop + floatBelow); floatFloor = objBottom; floatBelow = 0 }
  if (floatBelow > 0 && hasText && areaTop + firstFloatVo > startV) {
    band = [areaTop + firstFloatVo, areaTop + floatBelow]; floatBelow = 0
    // 띠는 뒤 문단에도 영역으로 남는다 — 띠 위에서 끝나는 뒤 문단은 제자리, 띠에 닿는 문단부터 띠 아래로
    // (한컴 저장본: 오프셋 3022 표 띠 36235~ 위의 빈 문단 35213 은 그대로, 그다음 문단이 표 바닥 54688)
  }
  let textStartV = floatBelow > 0 ? Math.max(startV, areaTop + floatBelow) : startV
  if (cellTextBelow > 0) textStartV = Math.max(textStartV, startV + cellTextBelow)
  // 앞 문단의 어울림 개체가 첫 줄 자리를 거의 다 덮으면(남는 틈 1440 미만) 문단은 그 개체 아래에서 시작한다
  // (한컴 저장본: 본문보다 넓은 어울림 그림 아래 문단들이 그림 바닥 41121 부터. 틈에 한 글자씩 넣던 것)
  // 문단이 글자처럼 취급한 개체로 시작하면 그 개체(바깥 여백 포함)가 들 틈이어야 한다(한컴 저장본: 폭 41552 인라인 표가 앞 문단 그림 옆 틈 25139 에 안 들어 그림 아래 27183)
  const firstInline = m.objs.find(o => o.inline)
  const needW = firstInline && !m.chars.slice(0, firstInline.index).some(c => c.ch !== "" && c.ch.trim() !== "") ? Math.max(1440, firstInline.omL + firstInline.width + firstInline.omR) : 1440
  for (let guard = 0; guard < 8 && zoneStart > 0; guard++) {
    const y0 = textStartV, y1 = y0 + height
    let free: Array<[number, number]> = [[marginL, marginL + avail]], bottom = -1
    for (const z of zones.slice(0, zoneStart)) {
      if (!(y1 > z.top && y0 < z.bottom)) continue
      bottom = Math.max(bottom, z.bottom)
      free = free.flatMap(([a, b]): Array<[number, number]> => (z.right <= a || z.left >= b ? [[a, b] as [number, number]] : [[a, Math.max(a, z.left)] as [number, number], [Math.min(b, z.right), b] as [number, number]]).filter(([c, d]) => d - c > 0))
    }
    if (bottom < 0 || free.some(([a, b]) => b - a >= needW)) break
    textStartV = bottom
  }

  /** 줄 i 의 [horzpos, horzsize] — 어울림 개체와 세로로 겹치면 남는 폭(넓은 쪽, LEFT_ONLY/RIGHT_ONLY 는 그쪽) */
  const lineBox: Array<[number, number] | undefined> = []
  /** 줄 i 가 양쪽에 걸친 어울림 개체 사이에 남긴 조각들(왼쪽부터) — 둘 이상일 때만 */
  const lineParts: Array<Array<[number, number]> | undefined> = []
  const collisionHeights: number[] = []
  /** 옆에 글 들 틈(SIDE_GAP_MIN)이 없는 영역에 닿아 그 아래로 내려간 줄 [번호, 줄 위]. 첫 줄은 위에서 정했다(textStartV) */
  const lineFloors: Array<[number, number]> = []
  const boxAt = (i: number): [number, number] | undefined => {
    if (!zones.length) return undefined
    if (i in lineBox) return lineBox[i]
    // 앞 줄의 글자처럼 놓은 개체가 줄을 키웠으면 이 줄은 그만큼 아래다(rhwp issue8282 tac_picture_square_* 한컴 2020 PDF: 그림 4447 줄 뒤 둘째 줄 5047.
    // 줄 간격씩만 세어 용지 기준 어울림 그림 바닥 4749 위로 보고 둘째·셋째 줄까지 좁혔다). 키운 줄만 훑는다(collisionHeights 는 그런 줄에만 든다)
    const [from, base] = lineFloors.filter(f => f[0] < i).pop() ?? [0, textStartV]
    let y0 = base + (i - from) * pitch
    for (const j in collisionHeights) if (+j < i && +j >= from) y0 += Math.max(0, collisionHeights[+j] - height)
    let free: Array<[number, number]> = [], hit = false, flow = "BOTH_SIDES"
    for (let guard = 0; guard < 8; guard++) {
      const y1 = y0 + Math.max(height, collisionHeights[i] ?? 0)
      let bottom = 0
      free = [[marginL, marginL + avail]]; hit = false; flow = "BOTH_SIDES"
      for (const z of zones) {
        if (!(y1 > z.top && y0 < z.bottom)) continue
        hit = true; flow = z.flow; bottom = Math.max(bottom, z.bottom)
        free = free.flatMap(([a, b]): Array<[number, number]> => {
          const parts: Array<[number, number]> = z.right <= a || z.left >= b ? [[a, b]] : [[a, Math.max(a, z.left)], [Math.min(b, z.right), b]]
          return parts.filter(([c, d]) => d - c > 0)
        })
      }
      if (i === 0 || !hit || free.some(([a, b]) => b - a >= Math.min(SIDE_GAP_MIN, avail))) break
      y0 = bottom
      if (lineFloors[lineFloors.length - 1]?.[0] === i) lineFloors.pop()
      lineFloors.push([i, y0])
    }
    let box: [number, number] | undefined
    if (hit) {
      const pick = flow === "LEFT_ONLY" ? free[0] : flow === "RIGHT_ONLY" ? free[free.length - 1] : free.reduce((x, y) => (y[1] - y[0] > x[1] - x[0] ? y : x), free[0] ?? [marginL, marginL])
      box = pick ? [pick[0], pick[1] - pick[0]] : [marginL, 0]
      if (flow === "BOTH_SIDES" && free.length > 1) lineParts[i] = free
    }
    lineBox[i] = box
    return box
  }
  const lineWidth = zones.length
    ? (i: number): number => {
        const b = boxAt(i)
        // 한글 2024 는 왼쪽 어울림 개체가 깎은 줄에서 개체 오른쪽에 문단 왼쪽 여백을 한 번 더 띄운다 — 저장 horzpos 는 개체 끝 그대로
        // (2024 저장본: 왼쪽 여백 850 문단, 개체 끝 2269·폭 35149 줄 넷의 나눔이 모두 폭 34299 로만 맞는다. 같은 문서의 한글 2022 재조판은 35149)
        const w = b ? b[1] - (!styles.before2024 && b[0] > marginL ? marginL : 0) : avail
        return Math.max(500, w - (i === 0 ? leads.first : leads.cont))
      }
    : undefined
  const own = zones.slice(zoneStart)
  if (own.length && text.length) {
    // 이 문단의 어울림 개체는 앵커 글자가 놓인 줄보다 위로 가지 않는다 — 개체 영역 없이 먼저 나눠 앵커 줄을 찾는다
    // (한컴 저장본: vertOffset 0 인 그림이 셋째 줄에 앵커되면 첫 두 줄은 온 폭, 셋째 줄부터 좁다. 어울림 문단 줄 시작 일치 20 → 61 / 73)
    const keep = zones.slice(0, zoneStart)
    const saved = zones.splice(0, zones.length, ...keep)
    lineBox.length = 0; lineFloors.length = 0
    const pre = simulateWrap(text, firstWrapWidth, contWidth, height, 100, paraMode, { widths, spacings, condensePct: condenseUse, kinsoku: "hancom", before2024: styles.before2024, lineWidth: zones.length ? lineWidth : undefined, latinBreak: geom.latinBreak , rightTabs })
    zones.splice(0, zones.length, ...saved)
    lineBox.length = 0; lineFloors.length = 0
    for (const z of own) {
      const k = realIdx.indexOf(z.anchor!)
      // 용지 기준 개체는 앵커 줄과 무관하게 용지 자리 — 본문 위로 삐져나온 띠를 줄 위로 끌어내리지 않는다
      // (한컴 저장본: 용지 위 10885 머리 표(본문 위 −5130, 높이 11058 + 바깥 아래 1132) 아래 첫 줄 7060 — 끌어내리면 12190, 시험지 네 개 쪽 수 두 배)
      if (k < 0 || z.paper) continue
      let li = 0
      for (let j = 1; j < pre.starts.length; j++) if (pre.starts[j] <= k) li = j
      const h = z.bottom - z.top, lineTop = textStartV + li * pitch
      if (lineTop > z.top) { z.top = lineTop; z.bottom = lineTop + h }
      // 앵커 글자가 줄 중간이고 개체가 그 줄 위보다 아래서 시작하면 앵커 줄은 좁히지 않는다(한컴 저장본: 문단 끝에 앵커한 오프셋 2650 그림 옆 둘째 줄이 온 폭)
      else if (z.top > lineTop && k > pre.starts[li]) z.top = Math.max(z.top, lineTop + pitch)
    }
  }
  // 글 있는 문단의 어울림 개체가 첫 줄 자리를 다 덮으면(남는 틈 1440 미만) 글은 그 개체 아래에서 시작한다
  // (한컴 저장본: 본문 폭 어울림 표 아래 한 줄 — 틈에 한 글자씩 넣던 것. 그림만 있는 문단은 줄이 제자리)
  if (own.length && textish) {
    for (let guard = 0; guard < 8; guard++) {
      const y0 = textStartV, y1 = y0 + height
      let free: Array<[number, number]> = [[marginL, marginL + avail]], bottom = -1
      for (const z of zones) {
        if (!(y1 > z.top && y0 < z.bottom)) continue
        bottom = Math.max(bottom, z.bottom)
        free = free.flatMap(([a, b]): Array<[number, number]> => (z.right <= a || z.left >= b ? [[a, b] as [number, number]] : [[a, Math.max(a, z.left)] as [number, number], [Math.min(b, z.right), b] as [number, number]]).filter(([c, d]) => d - c > 0))
      }
      if (bottom < 0 || free.some(([a, b]) => b - a >= 1440)) break
      textStartV = bottom
      lineBox.length = 0; lineParts.length = 0; lineFloors.length = 0
    }
  }
  // 자리만 다시 놓는 문단은 저장된 줄에서 나눈다(옆을 흐르는 개체가 없고 줄 폭이 그대로일 때)
  const was = zones.length ? undefined : storedBreaks.get(p)
  let at = 0
  const kept = was?.every(s => Math.abs(s.horzsize - avail) < 4)
    ? { starts: was.map((s, i) => { while (i && at < realIdx.length && realIdx[at] < s.textpos) at++; return at }) } : undefined
  const wrapLines = () => text.length === 0
    ? { lines: 1, starts: [0], lastLineWidth: 0 }
    : kept ?? simulateWrap(text, firstWrapWidth, contWidth, height, 100, paraMode, { widths, spacings, condensePct: condenseUse, kinsoku: "hancom", before2024: styles.before2024, lineWidth, latinBreak: geom.latinBreak , rightTabs })
  let wrap = wrapLines()
  // 그림이 밀려난 줄도 충돌을 발견한 높이는 유지한다. 다시 넓혀 같은 그림을 끌어오는 진동을 막는다.
  if (zones.length) for (let pass = 0; pass < text.length; pass++) {
    let changed = false
    for (const o of m.objs) if (o.inline) {
      const k = realIdx.indexOf(o.index), om = findChildByLocalName(o.el, "outMargin")
      if (k < 0) continue
      let li = 0
      for (let j = 1; j < wrap.starts.length; j++) if (wrap.starts[j] <= k) li = j
      const h = num(om, "top") + effHOf(o) + num(om, "bottom")
      if (h > Math.max(height, collisionHeights[li] ?? 0)) { collisionHeights[li] = h; changed = true }
    }
    if (!changed) break
    lineBox.length = 0; lineParts.length = 0; lineFloors.length = 0
    wrap = wrapLines()
  }

  // · inline(treatAsChar=1): 그 줄의 높이가 된다 — outMargin 포함 높이
  /** 줄마다 인라인 개체 높이(outMargin 위아래 포함)의 최대 — 그 줄 높이가 된다 */
  const lineObjH = new Array<number>(wrap.starts.length).fill(0)
  /** 줄마다 인라인 개체의 기준선 위 높이(윗부분) 최대 — 수식은 높이 × baseLine%, 그 밖의 개체는 85% */
  const lineObjAsc = new Array<number>(wrap.starts.length).fill(0)
  /** 줄마다 '줄 간격에 영향'(pos affectLSpacing="1") 개체가 있는지 — 그 줄은 줄 간격 몫을 개체까지 든 줄 높이로 잰다 */
  const lineObjLs = new Array<boolean>(wrap.starts.length).fill(false)
  const lineSlots = wrap.starts.slice(1).map(s => (s < realIdx.length ? realIdx[s] : Infinity))
  const lineOf = (slot: number): number => firstIndex(lineSlots, s => s > slot)
  /** 수식이 든 줄 */
  const equationLines = new Set<number>()
  for (const o of m.objs) {
    if (!o.inline) continue
    const om = findChildByLocalName(o.el, "outMargin")
    const li = lineOf(o.index)
    if (o.tag === "equation") equationLines.add(li)
    const h = num(om, "top") + effHOf(o) + num(om, "bottom")
    // 폭을 넘긴 표를 시도했던 컨트롤 전용 줄은 점유 높이를 남긴다. 실제 줄 전진은 글자 높이 그대로다.
    if (o.tag === "tbl" && li > 0 && o.omL + o.width + o.omR > (lineWidth?.(li - 1) ?? (li === 1 ? firstWrapWidth : contWidth))
      && /^[\u2060\ufdd0]+$/.test(text.slice(wrap.starts[li - 1], wrap.starts[li]))) collisionHeights[li - 1] = Math.max(collisionHeights[li - 1] ?? 0, h)
    lineObjH[li] = Math.max(lineObjH[li], h)
    if (findChildByLocalName(o.el, "pos")?.getAttribute("affectLSpacing") === "1") lineObjLs[li] = true
    // 수식 기준선: 한컴 저장 lineseg 631줄 전부 일치(높이 900·baseLine 86 → 774)
    const bl = o.tag === "equation" ? Number(o.el.getAttribute("baseLine")) : NaN
    lineObjAsc[li] = Math.max(lineObjAsc[li], Math.round(h * (Number.isFinite(bl) ? bl / 100 : BASELINE_RATIO)))
  }

  const lsa = doc.createElement("hp:linesegarray")
  reflowedParas.add(p)
  // 가운데 배치 세로쓰기 하위 목록의 자동 기준선은 글줄 중앙이다(저장본 29문단).
  const subList = p.parentNode as Element | null
  const verticalCenter = subList?.getAttribute?.("vertAlign") === "CENTER" && ["VERTICAL", "VERTICALALL"].includes(subList.getAttribute("textDirection") ?? "")
  let v = textStartV
  let firstAcc = 0
  // 실텍스트 없는 문단(인라인 표·개체만)의 textpos는 0 — chars.length로 폴백하면
  // planLines의 plan.start가 개체 index보다 커져 advanceTo 가로 전진에서 개체가
  // 전부 빠지고 같은 x에 겹쳐 그려진다 (공문 결재란 라벨표∩스탬프표 겹침의 원인)
  // 첫 줄은 늘 0 — 문단 앞 컨트롤(구역·단 정의, 개체) 슬롯도 첫 줄에 속한다(한컴 저장 lineseg)
  // 줄 나눔으로 끝난 문단의 마지막 빈 줄은 문단 끝 칸에서 시작한다(한컴 저장본: "·네이버AI⏎" 둘째 줄 textpos 8)
  const textposOf = wrap.starts.map((startReal, li) => (li === 0 ? 0 : startReal < realIdx.length ? realIdx[startReal] : realIdx.length ? m.chars.length : 0))
  /** 글자 자리 at 부터 시작하는 첫 run (runs 는 자리 순) */
  const runFrom = (at: number): number => firstIndex(m.runs, r => r.at >= at)
  const heightOf = (prId: string | null): number => (prId != null ? styles.charPr.get(prId)?.height : undefined) || 0
  /** 줄 li 의 글자 높이 — 그 줄 슬롯의 글자와 그 자리 run(마지막 줄은 문단 끝 빈 run 까지) 중 가장 큰 글자 크기.
   *  한컴 저장 lineseg 실측: 표 run 1200 + 문단 끝 빈 run 1500 → 줄간격 180% 의 spacing 1200(1500 기준) */
  const lineTextH = (li: number): number => {
    const s = textposOf[li], last = li === wrap.starts.length - 1, e = last ? m.chars.length : textposOf[li + 1]
    let h = 0
    for (let k = s; k < e; k++) h = Math.max(h, heightOf(m.chars[k].prId))
    for (let k = runFrom(s), end = runFrom(last ? e + 1 : e); k < end; k++) h = Math.max(h, heightOf(m.runs[k].prId))
    // 문단 번호·글머리표 머리 글은 첫 줄의 글이다 — 머리 글자 모양이 더 크면 첫 줄이 그 높이(한컴 저장본: 1000 문제 발문의 번호 글자 1200 → 줄 1200·간격 960)
    if (li === 0 && bu?.ch && bu.charPrId != null) h = Math.max(h, heightOf(bu.charPrId))
    return h || height
  }
  /** 글꼴에 어울리는 줄 높이 — 줄 li 의 글자마다 글꼴 위·아래 높이로 [줄 높이, 기준선]. 글 없는 줄·표에 없는 글꼴만이면 undefined */
  const fontLineOf = (li: number): [number, number] | undefined => {
    if (!geom.fontLineHeight) return undefined
    const s = textposOf[li], e = li === wrap.starts.length - 1 ? m.chars.length : textposOf[li + 1]
    // ASCII 공백뿐인 줄은 명목 높이 그대로, 글이 있는 줄은 공백 run의 글꼴 높이도 포함한다.
    if (!m.chars.slice(s, e).some(c => c.ch && c.ch !== " ")) return undefined
    let h = 0, b = 0, any = false
    for (let k = s; k < e; k++) {
      const c = m.chars[k]
      if (!c.ch) continue
      const st = c.prId != null ? styles.charPr.get(c.prId) : undefined
      if (!st) continue
      const cp = c.ch.codePointAt(0)!
      const font = c.ch !== " " && st.latin && isLatinCp(cp) ? st.latin : st
      const fm = fontLineMetrics(font.face, font.hft === true)
      any = true
      // 글꼴 줄 높이 = 반올림한 ascent + 버린 descent(한컴 저장본: 맑은 고딕 1100 → 1198 + 266 = 1464, 1200 → 1307 + 291 = 1598)
      h = Math.max(h, fm ? Math.round(st.height * fm[0]) + (fm[2] ? Math.round : Math.trunc)(st.height * fm[1]) : st.height)
      b = Math.max(b, fm ? Math.round(st.height * fm[0]) : Math.round(st.height * BASELINE_RATIO))
    }
    return any ? [h, b] : undefined
  }
  /** 줄 li 의 덧말까지 든 글의 [높이, 기준선]. 덧말이 없으면 0 */
  const rubyOf = (li: number): [number, number] => {
    let h = 0, b = 0
    for (let k = textposOf[li], e = li === wrap.starts.length - 1 ? m.chars.length : textposOf[li + 1]; k < e; k++) {
      const c = m.chars[k]
      if (c.ruby) { const r = rubyBox(c.ruby, heightOf(c.prId) || height); h = Math.max(h, r[0]); b = Math.max(b, r[1]) }
    }
    return [h, b]
  }
  const natW = widths.reduce((a, w) => a + w, 0) + spacings.reduce((a, w) => a + w, 0)
  for (let li = 0; li < wrap.starts.length; li++) {
    const textpos = textposOf[li]
    // 개체가 있는 줄은 개체 높이가 줄 높이·글자 높이, 기준선은 그 85% (한컴 저장 lineseg 실측: 표 h 3679 + 여백 566 = 4245, 기준선 3608).
    // 줄 간격 몫은 그 줄 글자 높이로 정한다(개체 줄도 — 표 줄 spacing −600 = 1500 × (60% − 100%))
    const fl = fontLineOf(li)
    // 테두리 있는 글자는 글자 상자가 테두리만큼 크다 — 줄 글 높이는 위·아래 테두리까지, 줄 높이(vertsize)는 위 테두리까지
    // (한컴 저장본: 1000 글자 0.15mm 테두리 → 1042·1084, 1200 글자 0.1mm → 1228·1256, 1100 줄의 1000 테두리 글자는 그대로)
    const [boxTop, boxAll, emptyBorder] = lineBorderBox(m, styles, textposOf[li], textposOf[li + 1] ?? m.chars.length)
    const textH0 = fl ? Math.max(fl[0], lineTextH(li)) : lineTextH(li)
    const [rubyH, rubyAsc] = rubyOf(li)
    const textH = Math.max(textH0, boxAll, rubyH)
    // 글 없이 수식만 든 줄은 수식이 글자보다 낮아도 줄 높이가 수식 높이다 — 줄 간격은 글자 높이로(한컴 저장본: 높이 32 수식 줄 vertsize 32, spacing 720 = 1200 × 60%)
    const objOnly = lineObjH[li] > 0 && lineObjH[li] < textH && (() => { const s0 = textposOf[li], e = li === wrap.starts.length - 1 ? m.chars.length : textposOf[li + 1]; for (let k = s0; k < e; k++) { const c = m.chars[k]; if (c.ch && c.ch.trim() !== "") return false } return equationLines.has(li) })()
    // 글 없이 표만 든 문단 끝 줄은 줄 높이가 표(바깥 여백 포함)와 문단 끝 run 의 글자 크기 중 큰 것 — 표를 담은 run 의 글자 크기는 줄 높이에
    // 들지 않고 줄 간격 몫만 정한다(한컴 저장본: 2600 run 의 1848 표 + 1500 빈 run → 줄 2414·간격 −260 = 2600 × 90%, 표와 빈 글이 한 2600 run 이면 2600).
    // 기준선도 그 둘로(2414 × 85% = 2052)
    const endH = li === wrap.starts.length - 1 && lineObjH[li] > 0 && lineObjH[li] < textH && !m.chars.slice(textposOf[li]).some(c => c.ch && c.ch.trim() !== "") &&
      m.objs.some(o => o.inline && o.tag === "tbl" && lineOf(o.index) === li) ? heightOf(m.runs[m.runs.length - 1]?.prId ?? null) : -1
    const lineH = objOnly ? lineObjH[li] : endH >= 0 ? Math.max(lineObjH[li], endH) : Math.max(textH, lineObjH[li])
    // 줄간격 100% 미만이면 음수 — 다음 줄·문단이 그만큼 겹쳐 올라온다. '줄 간격에 영향' 개체 줄은 개체까지 든 줄 높이로
    // (한컴 저장본: 140% 문단의 표 줄 60333 → spacing 24132, 그 표 아닌 개체 줄은 글자 높이 1300 → 520)
    // 고정 줄 간격은 개체 줄도 그 간격만 나아간다(한컴 저장본: 고정 1800 문단의 표 줄 20500 → spacing −18700)
    // 최소 줄 간격도 개체까지 든 줄 높이로 잰다 — 줄이 이미 최소보다 높으면 간격 0(한컴 저장본: 최소 1805 문단의 글상자 줄 6700 → spacing 0,
    // 최소 1505 문단의 표 줄 8636 → 0. 글자 높이 950 으로 재면 855·555 가 더해져 쪽 바닥에 22 남은 표가 다음 쪽으로 갔다)
    const spBase = lineObjLs[li] || geom.lineSpacingType === "FIXED" || geom.lineSpacingType === "AT_LEAST" ? lineH : textH
    const spacing = pitchFor(spBase, geom) - spBase
    if (band && v < band[1] && v + lineH > band[0]) v = band[1]
    boxAt(li)
    v = Math.max(v, lineFloors.find(f => f[0] === li)?.[1] ?? v)
    // 이 줄에 앵커된(첫 줄이 아니면) 위아래 배치 개체는 줄 위에 끼고 줄은 그 아래 — 첫 줄 앵커는 종전대로 문단 위를 차지
    let lineOverlap = 0
    for (const lf of lineFloats) if (lineOf(lf.index) === li) {
      if (lf.overlap) { lineOverlap = Math.max(lineOverlap, lf.h); continue }
      // 이 쪽에 안 드는 나누지 않는 표와 그림은 다음 쪽 맨 위로 가고 줄은 제자리다. 쪽보다 높으면 그 쪽을 다 막는다(rhwp 1341000 사이버대학 한컴 저장본:
      // 줄 안 표 50684 뒤 빈 줄 51636 에 앵커한 표 54699 가 본문 53292 를 넘어 다음 쪽, 뒤 문단은 그다음 쪽 0)
      if (li > 0 && lf.whole && pageH > 0 && v <= pageH && v + lf.h > pageH) { toNextPage(Math.min(lf.h, pageH)); sentAt = lf.index; continue }
      if (li > 0) v += lf.h; else { firstAcc += lf.h; v = Math.max(v, areaTop + firstAcc) }
    }
    if (lineOverlap > 0) { if (li > 0) v += lineOverlap; else { firstAcc = Math.max(firstAcc, lineOverlap); v = Math.max(v, areaTop + firstAcc) } }
    const vertpos = v
    if (late && lineOf(late.index) === li) {
      // 앵커 줄과 그 위에 드는 줄은 제자리, 닿는 줄부터 개체 아래다(한컴 저장본: 둘째 줄 이후에 앵커해 내려 놓은 표·그림 7종의 다음 문단이 모두
      // 앵커 줄 위 + 오프셋 + 개체 높이. 줄 38432 에 오프셋 2896 인 표 13963 뒤 문단 55291)
      if (!late.tbl && pageH > 0 && vertpos + lineH <= pageH && late.h <= pageH && vertpos + late.vo + late.h > pageH) { toNextPage(late.h); late = undefined }
      else band = [vertpos + late.vo, vertpos + late.vo + late.h]
    }
    // 다음 줄 첫 글자가 큰 run의 시작이면 앞줄 점유 상자에도 든다. 글높이·기준선·줄 전진은 자체 높이를 유지한다.
    const nextStart = textposOf[li + 1], nextChar = m.chars[nextStart]
    const boundaryH = !m.objs.length && !geom.fontLineHeight && nextChar?.ch.trim() &&
      m.runs.slice(runFrom(nextStart), runFrom(nextStart + 1)).some(r => r.prId === nextChar.prId) ? heightOf(nextChar.prId) : 0
    const occupiedH = Math.max(lineH, collisionHeights[li] ?? 0, boundaryH)
    v += lineH + spacing
    const isFirst = li === 0
    const seg = doc.createElement("hp:lineseg")
    seg.setAttribute("textpos", String(textpos))
    seg.setAttribute("vertpos", String(vertpos))
    seg.setAttribute("vertsize", String(emptyBorder ? textH0 : occupiedH === textH && boxAll > textH0 ? Math.max(textH0, boxTop) : occupiedH))
    seg.setAttribute("textheight", String(lineH))
    // 기준선 = 글자(높이의 85%)와 개체 윗부분 중 가장 높은 것 — 줄 높이는 그 둘의 합이 아니라 가장 큰 높이다(수식 1650·1050 줄 → 1650, 기준선 924).
    // 문단 세로 정렬이 가운데면 기준선이 줄 가운데(개체 줄 2817 → 1408, 글 줄 1100 → 550), 아래면 줄 바닥(1100 → 1100)
    // 위 정렬이면 0(한컴 저장본: 세로 정렬 TOP 문단의 줄 668개 모두 baseline 0)
    seg.setAttribute("baseline", String(geom.vertAlign === "TOP" ? 0 : geom.vertAlign === "CENTER" || verticalCenter && (!geom.vertAlign || geom.vertAlign === "BASELINE") ? Math.floor(lineH / 2) : geom.vertAlign === "BOTTOM" ? lineH : endH >= 0 ? Math.max(Math.round(endH * BASELINE_RATIO), lineObjAsc[li]) : Math.max(fl ? fl[1] : Math.round(textH0 * BASELINE_RATIO), boxTop > textH0 ? Math.round(boxTop * BASELINE_RATIO) : 0, lineObjAsc[li], rubyAsc)))
    seg.setAttribute("spacing", String(spacing))
    let box = boxAt(li)
    // 한 줄 문단이 양쪽에 빈 자리를 남긴 어울림 개체 옆에 오고 글이 왼쪽 조각에 다 들면, 왼쪽 조각에 두고 남은 조각마다
    // 문단 끝 다음 자리의 빈 조각을 둔다(한컴 저장본: 그림 양옆 빈 문단 [0, 왼쪽] [1, 오른쪽], "   - QR코드" [0, 왼쪽] [10, 오른쪽] — 같은 vertpos)
    // 1440(0.2인치)보다 좁은 조각은 비운다 — 한글 2022 재조판: 왼쪽 조각 1439 는 오른쪽 조각 하나, 1440 은 두 조각
    const fit = wrap.starts.length === 1 && lineObjH[li] === 0 ? lineParts[li]?.filter(([a, b]) => b - a >= 1440) : undefined
    const parts = fit && fit.length > 1 && natW <= fit[0][1] - fit[0][0] - Math.max(0, geom.marginIntent) ? fit : undefined
    if (parts) box = [parts[0][0], parts[0][1] - parts[0][0]]
    seg.setAttribute("horzpos", String(box ? box[0] : isFirst ? marginL : contHorz))
    seg.setAttribute("horzsize", String(box ? box[1] : isFirst ? firstWidth : contSegWidth))
    seg.setAttribute("flags", LINESEG_FLAGS)
    if (paraMode === "charAll" && !inlineAt.size && !geom.marginIntent && !bulletW && !condenseUse && appendNarrowLineFragments(lsa, seg, lineParts[li], box,
      { text, widths, spacings, slots: realIdx, start: wrap.starts[li], end: wrap.starts[li + 1] ?? text.length })) continue
    lsa.appendChild(seg)
    for (const [a, b] of parts?.slice(1) ?? []) {
      const more = seg.cloneNode(false) as Element
      more.setAttribute("textpos", String(m.chars.length + 1))
      more.setAttribute("horzpos", String(a))
      more.setAttribute("horzsize", String(b - a))
      lsa.appendChild(more)
    }
  }
  p.appendChild(lsa)
  if (bodyFlow && nFloat === 1) for (const o of m.objs) {
    if (o.inline || o.tag !== "tbl" || o.el.getAttribute("textWrap") !== "TOP_AND_BOTTOM") continue
    if (lineOf(o.index) === 0 && lsa.firstChild) floatLead.set(o.el, num(lsa.firstChild as Element, "vertpos") - areaTop)
    else if (o.index === sentAt) floatLead.set(o.el, 0)
    else floatLead.delete(o.el)
  }

  // 문단 바닥 = 텍스트 줄 흐름(float 개체 아래부터)과 개체 바닥 중 큰 쪽.
  // 표는 셀 콘텐츠 성장으로 선언 sz보다 커질 수 있어 drawTable과 같은 실효 높이를 쓴다
  // (셀 lineseg 필요 — reflowBlockFlow가 reflowTablesIn을 먼저 돌린다).
  const textBottom = v
  // 칸 안 개체 바닥은 다음 문단의 하한이다 — 문단 아래·위 간격을 그 위에 더하지 않는다(한컴 저장본: 아래 간격 300 문단의 표 바닥 25319 = 다음 문단 첫 줄)
  if (cellFloatBottom > 0) floatFloor = Math.max(floatFloor, startV + cellFloatBottom)
  if (band) zones.push({ top: band[0], bottom: band[1], left: -1e9, right: 1e9, flow: "BOTH_SIDES" })
  return { paraBottom: Math.max(textBottom, objBottom), floatFloor, textBottom, spaceAfter: geom.spaceAfter, late, inLines: lineFloats.some(lf => lf.whole && lineOf(lf.index) > 0) }
}

/** 문단에 앵커된, 쪽 위에 붙은 위아래 배치 개체가 차지하는 띠 [위, 아래](바깥 여백 포함). 없으면 [0, 0] */

/** 도형 글상자(drawText)의 글 높이 — 안 글 lineseg 바닥 + 안 여백 위·아래. 글상자가 없거나 줄이 가로로 쌓이는 틀(세로쓰기·돌린 틀)이면 0 */
export function drawTextHeight(el: Element): number {
  const dt = findChildByLocalName(el, "drawText")
  const sub = dt ? findChildByLocalName(dt, "subList") : null
  if (!sub || /^VERTICAL/.test(sub.getAttribute("textDirection") ?? "") || num(findChildByLocalName(el, "rotationInfo"), "angle") % 180) return 0
  let bottom = 0
  for (const q of elements(sub)) {
    if (ln(q) !== "p") continue
    const lsa = findChildByLocalName(q, "linesegarray")
    for (const seg of lsa ? elements(lsa) : []) if (ln(seg) === "lineseg") bottom = Math.max(bottom, num(seg, "vertpos") + num(seg, "vertsize"))
  }
  const tm = findChildByLocalName(dt!, "textMargin")
  return bottom > 0 ? bottom + num(tm, "top") + num(tm, "bottom") : 0
}
