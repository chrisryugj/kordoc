/** reflow 글자 폭(reflow.ts 에서 나눔): 조합형 자모 잇기, 한컴 언어 분류, 글자 하나의 폭(`glyphWidth`) */

import { drawnFace, hancomCharWidth, hancomEmWidth, faceClassForRaster, faceClassForReflow, fontSpaceOf, measureTextWidth, mulDiv, nbspEm, syntheticBoldEm } from "../hwpx/text-metrics.js"
import { BEFORE_2024_WIDTH } from "../hwpx/face-width-fix.js"
import { fontHasGlyph } from "../hwpx/font-metrics.js"
import { DEFAULT_CHAR, type RenderCharStyle, type RenderStyles } from "./head-styles.js"
import type { ParaChar } from "./para-model.js"

/** 조합형 자모 — 첫소리(L)·가운뎃소리(V)·끝소리(T) */
const isJamoL = (cp: number): boolean => (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0xa960 && cp <= 0xa97c)
const isJamoV = (cp: number): boolean => (cp >= 0x1160 && cp <= 0x11a7) || (cp >= 0xd7b0 && cp <= 0xd7c6)
const isJamoT = (cp: number): boolean => (cp >= 0x11a8 && cp <= 0x11ff) || (cp >= 0xd7cb && cp <= 0xd7fb)
const isJamoLV = (cp: number): boolean => isJamoL(cp) || isJamoV(cp)
const isJamoVT = (cp: number): boolean => isJamoV(cp) || isJamoT(cp)
/** 옛한글 자모 잇기 — 첫소리·가운뎃소리 뒤의 가운뎃소리·끝소리 자모는 앞 글자에 합쳐져 폭이 없다(ᄒ+ᆞ+ᆫ = 1em) */
export const joinsJamo = (prevCp: number, cp: number): boolean => isJamoVT(cp) && isJamoLV(prevCp)

/** 한컴 언어 분류 '영문'(U+0250 미만·U+1E00~1FFF·‘’“” 등 U+2018~201F) — 그 글자는 영문 글꼴·장평·자간·상대크기로 잰다 */
export const isLatinCp = (cp: number): boolean => cp < 0x250 || (cp >= 0x1e00 && cp < 0x2000) || (cp >= 0x2018 && cp < 0x2020)

/**
 * 한컴 언어 분류 — 글자는 제 언어 칸(fontRef)의 글꼴·장평·자간·상대크기로 잰다(한글 2022 줄 나눔: 칸마다 장평을 달리 준 글자 129종).
 * 한글(자모·음절) · 영문 · 한자(CJK 한자) · 일어(가나·〒) · 기호(나머지 — 문장부호·화살표·도형·「」、。·원문자·단위·전각·그리스·키릴).
 * 사용자 영역(PUA)은 한글 칸 그대로 둔다(미측정)
 */
export function hancomLangOf(cp: number): "latin" | "hangul" | "hanja" | "japanese" | "symbol" {
  if (isLatinCp(cp)) return "latin"
  if ((cp >= 0x1100 && cp < 0x1200) || (cp >= 0x3130 && cp < 0x3190) || (cp >= 0xa960 && cp < 0xa980) || (cp >= 0xac00 && cp < 0xd800)) return "hangul"
  if ((cp >= 0x3400 && cp < 0x4dc0) || (cp >= 0x4e00 && cp < 0xa000) || (cp >= 0xf900 && cp < 0xfb00) || (cp >= 0x20000 && cp < 0x30000)) return "hanja"
  if ((cp >= 0x3040 && cp < 0x3100) || (cp >= 0x31f0 && cp < 0x3200) || cp === 0x3012) return "japanese"
  if ((cp >= 0xe000 && cp < 0xf900) || cp >= 0xf0000) return "hangul"
  return "symbol"
}

/** 글꼴 빈칸(useFontSpace="1")을 쓰지 않는 꼴 */
export const halfSpace = (st: RenderCharStyle): RenderCharStyle => st.fontSpace ? { ...st, fontSpace: false } : st
/** 문단 글자의 글자 모양. 묶음 빈칸 컨트롤은 글꼴 빈칸을 쓰는 모양에서도 반각이다(rhwp exam_eng: 한컴 PDF 4쪽 "Contest: 11" 의 빈칸 5.4pt = 0.5em.
 *  저장된 줄도 글꼴 빈칸으로 세면 7개가 한 낱말씩 더 들고, 반각으로 세면 모두 맞는다) */
export function charStyle(c: ParaChar, styles: RenderStyles): RenderCharStyle {
  const st = (c.prId != null ? styles.charPr.get(c.prId) : undefined) ?? DEFAULT_CHAR
  return c.nb ? halfSpace(st) : st
}

/** 한양 계열 HFT 에 없어 한컴이 다른 글꼴로 찍는 글자: ㆍ 、。〃〆〒〓〞〟 */
const HANYANG_LENT = new Set([0x318d, 0x3001, 0x3002, 0x3003, 0x3006, 0x3012, 0x3013, 0x301e, 0x301f])
/** HFT 글꼴에 없어 빌려 찍는 글자. 진하게여도 폭이 넓어지지 않는다(한컴 PDF: 진하게 한양신명조·한양견고딕의 ㆍ 8문서, rhwp 신명 순명조 진하게 시험지의 기호 68자).
 *  신명 견명조·태그래픽은 기호를 가진 글꼴이라 넓어진다(진하게 □ 35자, ○ 30자) */
const lentToHft = (cp: number, face: string | undefined): boolean => !!face && (/^한양/.test(face) ? HANYANG_LENT.has(cp) : /^신명 (?!견명조|태그래픽)/.test(face) && hancomLangOf(cp) === "symbol")

/**
 * 한컴 조판의 글자 폭과 그 중 자간 몫(HWPUNIT). 글자는 제 언어(한글/영문)의 글꼴·장평·상대크기로, 첨자는 크기 16/25 로 잰다.
 * 공백은 한글 크기·장평으로 재고 자간만 영문 값을 쓴다(한컴 저장본과 같은 규칙). drawn 이면 그리는 폭(drawnWidth)이고, 래스터가 쓸 폭표와
 * 다르게 잰 글자(저장 판의 폭, 진하게 HFT 의 굵은 폭표나 획 넓힘)에는 그 차이(odd, em×1000)도 준다
 */
export function glyphWidth(ch: string, st: RenderCharStyle, fallback = true, drawn = false): { w: number; sp: number; odd?: number } {
  const cp = ch.codePointAt(0)!
  const space = cp === 0x20
  const lang = space ? "hangul" : hancomLangOf(cp)
  const L = space || lang === "hangul" ? undefined : st[lang]
  const rel = space ? st.rel ?? 100 : L ? L.rel : st.rel ?? 100
  let h = rel !== 100 ? mulDiv(st.height, rel, 100) : st.height
  if (!space && st.script) h = mulDiv(h, 16, 25)
  const ratio = L ? L.ratio : st.ratio
  const spacing = space ? st.latin?.spacing ?? st.spacing : L ? L.spacing : st.spacing
  // 진하게 HFT 글자는 굵은 글꼴 폭표(HCI Tulip Bold 등)에 그 글자가 있으면 그것으로 잰다(획 넓히기 없이)
  // Batang(영문 이름)은 2024 이전 판에선 바탕 — 한글 2022 는 Batang 으로 적힌 문서를 다시 저장하면 바탕으로 적고 줄 나눔도 바탕과 같다.
  // 2024 판은 한컴바탕으로 잰다(2024 저장본 Batang 문단 두 줄+ 1,342 → 1,384 / 1,451). 찍는 글꼴은 2024 판도 바탕이다(rhwp
  // text_footnote_tail_overpagination 한컴 2024 PDF: Batang 괄호 0.377em·숫자 0.596em)
  const face1 = L?.face ?? st.face
  const face0 = face1 === "Batang" ? st.before2024 || drawn ? "바탕" : "한컴바탕" : face1
  // 글에 그대로 든 U+00A0 은 빈칸이 아니라 영문 칸 글꼴의 글자다(컨트롤로 넣은 묶음 빈칸은 " " 로 온다)
  if (cp === 0xa0) {
    const em = nbspEm(face0), b = hancomEmWidth(em, h, ratio, 0), w = hancomEmWidth(em, h, ratio, spacing)
    return { w, sp: w - b }
  }
  const use = L ? L.hft : st.hft, hft = use === true || (drawn && !!use)
  const boldFace = !space && st.bold && hft && face0 && fontHasGlyph(`${face0} Bold`, cp) ? `${face0} Bold` : undefined
  // 한글 2024 이전 판은 일부 기호 폭이 2024 와 다르다(BEFORE_2024_WIDTH) — 그 폭(em×1000)으로 잰다
  // 2024 새 빌드는 휴먼명조 ‘ ’ 도 같은 폭 312(한컴 저장본: 2024 3901 저장 휴먼명조 문단 — 종전 216·588 이면 ‘강력’ 줄이 한 글자 일찍 끊긴다)
  // 휴먼명조 ‧(U+2027)은 2024 초기 빌드(“ ” 반각 전, 3901 미만)도 옛 폭 0.173em(한컴 저장본: 2024 빌드 2725 문단이 그 폭으로 한 줄)
  // KoPub바탕체 ‧ 는 찍을 때만 제 글자 폭(0.9em)이다. rhwp 1490000-201900079: 한컴 2024 PDF 는 0.898em 인데 저장된 줄은 60문단 모두 0.173em
  const oldEm = !drawn && cp === 0x2027 && face0?.startsWith("KoPub바탕체") ? 173 : st.halfQuote && face0 === "휴먼명조" && (cp === 0x201c || cp === 0x201d) ? 500 : st.halfQuote && !st.before2024 && face0 === "휴먼명조" && (cp === 0x2018 || cp === 0x2019) ? 312 : st.before2024 && face0 ? BEFORE_2024_WIDTH[face0]?.[cp]
    // 2024 3050 저장본(해양수산부 보도자료 12편)은 휴먼명조 ‘ ’ 도 옛 폭 1em 이다: 줄 시작이 맞는 문단 57 → 66(70개 중)
    : face0 === "휴먼명조" && (cp === 0x2027 ? !st.halfQuote : st.early2024 && (cp === 0x2018 || cp === 0x2019)) ? BEFORE_2024_WIDTH[face0]?.[cp]
    : undefined
  const fc = (drawn ? faceClassForRaster : faceClassForReflow)(boldFace ?? face0)
  // 글꼴 빈칸(useFontSpace="1"): 반각이 아니라 영문 칸 글꼴의 빈칸을 영문 상대 크기·장평으로 잰다 — 4·MulDiv(빈칸 폭, ⌊크기/4⌋, 1000).
  // 한글 글꼴의 빈칸이 아니다(한컴 PDF: 휴먼명조 + HCI Poppy 0.251em, 휴먼명조 + AmeriGarmnd BT 0.243em, 함초롬바탕 + 굴림 0.333em.
  // 저장된 줄: 신명 중명조 + Times New Roman 106% 는 304 = 0.25em × 1219, 휴먼명조 + HCI Poppy 54줄은 0.5em 으로 0줄·0.25em 으로 47줄 맞는다).
  // 영문 글꼴의 빈칸 폭을 모르면 한글 글꼴의 것, 그것도 모르면 반각이다. 그릴 때 폭표 없는 글꼴은 다른 글자처럼 한컴바탕으로 잰다
  if (space && st.fontSpace) {
    const E = st.latin ?? st
    const em = fontSpaceOf(drawn ? drawnFace(E.face) : E.face) ?? fontSpaceOf(drawn && faceClassForRaster(E.face) === "font:한컴바탕" ? "한컴바탕" : st.face)
    if (em !== undefined) {
      const q = Math.trunc(mulDiv(st.height, E.rel ?? 100, 100) / 4), b = E.ratio === 100 ? 4 * mulDiv(em, q, 1000) : 4 * Math.trunc(em * q * E.ratio / 100000)
      const s = spacing ? 4 * mulDiv(Math.trunc(b / 4), spacing, 100) : 0
      return { w: b + s, sp: s }
    }
  }
  const bAdd = !space && st.bold && !boldFace && !lentToHft(cp, face1) ? syntheticBoldEm(L?.face ?? st.face, hft) : 0
  if (oldEm !== undefined) {
    const b0 = hancomEmWidth(oldEm + bAdd, h, ratio, 0), w0 = spacing ? hancomEmWidth(oldEm + bAdd, h, ratio, spacing) : b0
    return drawn ? { w: w0, sp: w0 - b0, odd: oldEm + bAdd - rasterEm(ch, face0) } : { w: w0, sp: w0 - b0 }
  }
  const base = hancomCharWidth(ch, h, ratio, 0, fc, bAdd, fallback)
  const w = spacing ? hancomCharWidth(ch, h, ratio, spacing, fc, bAdd, fallback) : base
  return drawn ? { w, sp: w - base, odd: boldFace ? rasterEm(ch, boldFace) - rasterEm(ch, face0) : bAdd } : { w, sp: w - base }
}

/** 래스터 폭표의 글자 폭(em×1000) */
const rasterEm = (ch: string, face: string | null | undefined): number => measureTextWidth(ch, 1000, 100, { faceClass: faceClassForRaster(face) })

type DrawnGlyph = Readonly<ReturnType<typeof glyphWidth>>
/** 글자 모양마다 이미 잰 그리는 폭. 줄 폭·줄 맞춤·토막 나누기가 같은 글자를 세 번 넘게 잰다 */
const measured = new WeakMap<RenderCharStyle, Map<string, DrawnGlyph>>()
/** 쪽 그림에 글자를 놓는 폭. 래스터 글 폭 맞춤(fitTextLength)과 같은 폭표라 토막 안 글자 자리가 어긋나지 않는다. 폭표 있는 글꼴은 다시 짜기의 폭과 같다 */
export function drawnWidth(ch: string, st: RenderCharStyle): DrawnGlyph {
  let seen = measured.get(st)
  if (!seen) measured.set(st, seen = new Map())
  let g = seen.get(ch)
  if (!g) {
    // 기본 글자 모양은 문서가 끝나도 남는다
    if (seen.size >= 4096) seen.clear()
    seen.set(ch, g = glyphWidth(ch, st, true, true))
  }
  return g
}
