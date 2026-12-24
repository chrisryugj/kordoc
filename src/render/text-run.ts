/**
 * 글 조각(글자 모양 하나) 그리기. 한 조각을 한컴 언어 칸(한글·영문·한자·일어·기호)마다 토막으로 나눠 제 글꼴·장평·상대 크기·글자 위치로 찍는다.
 * 한 토막은 `<text>` 하나다. 폭은 그리는 글자 폭(drawnWidth)이고, 장평은 글자 모양을 가로로 줄이거나 늘인다(한컴 PDF 도 글자 행렬의 가로
 * 배율로 찍는다. 코리아 보도자료 156775902 4쪽 표의 장평 67% "유기무기화합물"). 양쪽 정렬로 늘린 몫은 빈칸에만 있어 word-spacing 으로 적는다
 */

import { drawnWidth, halfSpace, hancomLangOf, joinsJamo } from "./reflow-glyph.js"
import { faceClassForRaster, firstFamily, fontBlankEm, mulDiv, syntheticBoldEm } from "../hwpx/text-metrics.js"
import { isSerifFace, type RenderCharStyle, type RenderLangStyle } from "./head-styles.js"
import { puaDisplay, type PuaMark } from "./pua-display.js"
import { BOLD_LATIN, hftSymbol } from "./hft-symbols.js"
import { nameTable } from "../shared/name-table.js"

const pt = (u: number): string => String(Math.round(u) / 100)

/** 같은 언어 칸의 이어진 글자들. base 는 자간·늘인 몫을 뺀 글자 폭 합, mark 는 글꼴 없이 그리는 한컴 기호(네모 안 숫자 등) 하나,
 *  anchor 는 다른 글자로 바꿔 그려 폭이 다를 수 있는 글자 하나가 제 칸에 놓이는 쪽(폭에 눌러 맞추지 않는다) */
export interface TextPart { text: string; lang?: RenderLangStyle; w: number; base: number; chars: number; spaces: number; /** 줄 끝 글자라 w 에서 뺀, 줄 맞춤이 글자마다 더하는 폭 */ cut?: number; /** base 가 래스터 폭표로 잰 폭보다 넓은 몫(em×1000, 진하게 HFT 의 획 넓힘 등) */ odd?: number; /** 글자 모양의 글꼴 대신 쓰는 글꼴 */ family?: string; /** 굵은 글꼴 자리의 바꾼 글꼴 글자(진하게 찍어 둘레와 맞춘다) */ heavy?: boolean; mark?: PuaMark; anchor?: "start" | "middle" | "end"; /** 바꾼 글꼴 글자의 크기 배율 */ zoom?: number; /** 바꾼 글꼴 글자를 기준선 위로 올리는 몫(em) */ lift?: number; /** 오른쪽으로 옮기는 몫(em) */ shift?: number; /** 기울여 찍는다 */ italic?: boolean; /** 글자마다 토막 앞에서 떨어진 자리와 제 폭. isSpotted 인 토막에만 있다 */ cells?: Array<[at: number, base: number]> }

/** 다른 글꼴에 없어 한컴이 대체 글꼴(missingFamily)로 찍는 문장부호(가운뎃점 ․‧ 등). 뷰어의 대체 글꼴에 맡기면 "-"·"." 로 나왔다(rhwp issue6469
 *  wmf_fill_shapes 2쪽). 칸은 글꼴마다 달라(한양신명조 ․ 1em, 한컴바탕 0.17em) 제 칸 가운데에 놓는다: 한컴 PDF 의 점은 두 칸 모두 가운데다 */
const HANCOM_BATANG_ONLY = new Set([0x2024, 0x2027, 0x2218, 0x2023, 0x21e8, 0x3007])
const HAS_OWN = /^(함초롬|HCR |한컴바탕|한컴돋움|Haansoft)/
const FALLBACK_FAMILY = "'Haansoft Batang','HCR Batang','Batang',serif"
/** 글꼴에 없는 글자(사용자 영역 기호·큰 원 숫자)를 한컴이 찍는 글꼴. 제 글자가 있으면 undefined. 네모·원 안 숫자 75문서의 한컴 PDF: 돋움은
 *  한컴돋움, 맑은 고딕은 함초롬돋움, HY·휴먼·한양·윤고딕은 고딕 자리도 한컴바탕 */
export const missingFamily = (face: string): string | undefined => HAS_OWN.test(face) ? undefined
  : /^(돋움|굴림|Dotum|Gulim)/.test(face) ? "'Haansoft Dotum','HCR Dotum','Dotum',sans-serif" : /^(맑은 고딕|Malgun)/.test(face) ? "'HCR Dotum','Haansoft Dotum','Dotum',sans-serif" : FALLBACK_FAMILY
/** 글꼴 파일의 따옴표가 판에 따라 전각(잉크가 칸 한쪽에 치우친다)·반각인 글꼴. 조판 폭과 파일의 폭이 다르면 따옴표가 옆 글자를 덮으므로(rhwp exam_kor
 *  17쪽, chungbuk-childcare-schedule-2026 1쪽) 따옴표만 따로 여는 것은 칸 오른쪽, 닫는 것은 왼쪽에 맞춘다 */
const WIDE_QUOTE_FACE = /^(HY|휴먼|한양|신명|#|명조$|고딕$|중고딕$|견고딕$|견명조$)/
const QUOTE_SIDE: Record<number, "start" | "end"> = { 0x2018: "end", 0x2019: "start", 0x201c: "end", 0x201d: "start" }
/** 폭표가 글꼴 파일의 폭과 이만큼(em×1000) 넘게 다른 글자(drawnWidth 의 odd)도 제 칸에 따로 놓는다: 2024 이전 판 명조의 0.5em "·" 은 칸 가운데,
 *  HCI Tulip 진하게 "%" 같은 아스키는 칸 앞에 놓는다(한컴 PDF 156775763 3쪽의 HCI Poppy 진하게 "/" 는 0.3em 칸 앞에서 시작해 뒤 글자를 덮는다) */
const ODD_WIDTH = 150
const HEAVY_FACE = /견고딕|태고딕|견명조|헤드라인/
/** 옆 글자와 상관없이 혼자 놓을 수 있는 글자. 결합 부호와 이어 쓰는 글자(아랍·인도 문자 등)는 브라우저가 함께 놓아야 한다 */
const ALONE = /^[\p{Script=Hangul}\p{Script=Latin}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Greek}\p{Script=Cyrillic}\p{N}\p{P}\p{S}\p{Lm}\p{Co} ]$/u
/** 그리는 글자의 폭이 조판 폭과 다른 글꼴: 한컴 안에만 있는 HFT 와 폭표가 없는 글꼴은 다른 글꼴로 그리고, 휴먼고딕 TTF 는 숫자 폭이 HFT 와 다르다 */
const isLentFace = (face: string): boolean => /^(#|한양(?!해서)|신명 |HCI |(명조|고딕|휴먼고딕)$)/.test(face) || (faceClassForRaster(face) === "font:한컴바탕" && !/^(한컴바탕|Haansoft Batang)$/.test(face))
/** 글자마다 자리를 적어야 하는 글: 자간은 글자 폭에 비례하는데 브라우저는 글자마다 똑같이 나누고, 다른 글꼴이나 굵은 파일로 그리면 숫자·부호 폭이 다르다.
 *  폭이 같은 글자뿐이거나 제 글꼴로 자간 없이 놓는 글은 폭 맞춤으로도 자리가 같아 x 하나로 둔다. 커닝은 브라우저가 건다 */
const isSpotted = ({ spacing, face = "" }: RenderLangStyle | RenderCharStyle, st: RenderCharStyle): boolean => !st.kern && (!!spacing || isLentFace(face) || (st.bold && face in BOLD_SQUEEZE))
const isJamo = (cp: number): boolean => (cp >= 0x1100 && cp < 0x1200) || (cp >= 0xa960 && cp < 0xa980) || (cp >= 0xd7b0 && cp < 0xd800)

/** 글자 하나를 글자 모양의 글꼴(face) 말고 다른 글꼴로 찍어야 하면 그 글꼴. ch 는 바꿔 그린 글일 수 있다 */
function otherFamily(cp: number, ch: string, face: string): string | undefined {
  // 옛한글은 자모를 모아 찍는 글꼴이라야 한다(없는 글꼴은 ㅎ·ㆍ·ㄴ 이 따로 놓였다)
  if (isJamo(ch.codePointAt(0)!)) return /^(함초롬|HCR )/.test(face) ? undefined : isSerifFace(face) ? "'HCR Batang','Noto Serif KR',serif" : "'HCR Dotum','Noto Sans KR',sans-serif"
  if (HANCOM_BATANG_ONLY.has(cp)) return missingFamily(face)
  return cp >= 0xf0000 || (WIDE_QUOTE_FACE.test(face) && isLateEnclosed(cp)) ? missingFamily(face) : undefined
}
/** 옛 한글 글꼴(완성형 글자만 가진 것)에 없는 원·괄호 숫자: ⑯~⑳ ⒃~⒇ ❶~ ㉑~㉟ ㊱~㊿ */
const isLateEnclosed = (cp: number): boolean => (cp >= 0x2470 && cp <= 0x2473) || (cp >= 0x2483 && cp <= 0x2487) || (cp >= 0x24ea && cp <= 0x24ff) || (cp >= 0x2776 && cp <= 0x2793) || (cp >= 0x3251 && cp <= 0x325f) || (cp >= 0x32b1 && cp <= 0x32bf)
const quoteFamily = (face: string): string => isSerifFace(face) ? FALLBACK_FAMILY : "'Haansoft Dotum','HCR Dotum','Dotum',sans-serif"

/** 줄 맞춤이 글자·빈칸에 더하는 몫 */
export interface RunSpread {
  /** 빈칸마다 더하는 폭 */
  spaceAdd: number
  /** 빈칸 아닌 글자마다 더하는 폭 */
  charAdd: number
  /** 이 개수만큼의 앞 빈칸은 늘이지 않는다(줄 앞 빈칸) */
  skipLead: number
  /** 더하는 폭이 뒤에 들지 않는 줄 끝 글자(이 조각에 없으면 음수나 글자 수 이상) */
  tail: number
  /** 묶음 빈칸 컨트롤인 글자인가. 제 폭(반각) 그대로 따로 놓는다 */
  nb?: (i: number) => boolean
}
export const NO_SPREAD: RunSpread = { spaceAdd: 0, charAdd: 0, skipLead: 0, tail: -1 }

function langOf(cp: number, st: RenderCharStyle): RenderLangStyle | undefined {
  const l = hancomLangOf(cp)
  return l === "hangul" ? undefined : st[l]
}

/** 글 조각 → 언어 칸마다 나눈 토막. 빈칸은 앞 토막에 붙는다(맨 앞 빈칸은 뒤 토막) */
export function textParts(text: string, st: RenderCharStyle, sp: RunSpread = NO_SPREAD): TextPart[] {
  const parts: TextPart[] = []
  // 지금 토막과 그 언어 칸(한글 칸은 undefined, 다른 글꼴로 찍는 글자는 그 글꼴). 빈칸만 있는 토막은 아직 정해지지 않았다
  let cur: TextPart | undefined, key: RenderLangStyle | string | undefined, open = false, last = 0
  /** 지금 토막의 글자 자리(글자마다 따로 놓을 수 없는 토막은 undefined)와 첫 글자의 폭 */
  let cells: TextPart["cells"], first = 0
  const chars = [...text]
  for (let i = 0; i < chars.length; i++) {
    let ch = chars[i]
    const cp = ch.codePointAt(0)!, space = ch === " " || ch === "\u00a0", nb = !!sp.nb?.(i), fixed = nb || ch === "\u2005"
    const width = (c: string, at: number): { w: number; base: number; odd?: number; joined: boolean } => {
      const code = c.codePointAt(0)!, joined = joinsJamo(last, code), g: ReturnType<typeof drawnWidth> = joined ? { w: 0, sp: 0 } : drawnWidth(c, nb ? halfSpace(st) : st)
      last = code
      return { w: g.w + (joined || fixed || at === sp.tail ? 0 : c === " " ? (at >= sp.skipLead ? sp.spaceAdd : 0) : sp.charAdd), base: g.w - g.sp, odd: g.odd, joined }
    }
    const g = width(ch, i)
    const pua = cp >= 0xe000 ? puaDisplay(cp, chars[i + 1]?.codePointAt(0)) : undefined
    // 두 조각이 한 기호(두 자리 번호)면 뒤 조각까지. 기호는 앞 조각 칸에 놓는다
    if (pua?.pair) g.w += width(chars[++i], i).w
    const lang = space ? undefined : langOf(cp, st), face = lang?.face ?? st.face ?? ""
    if (pua?.mark) {
      parts.push({ text: ch, lang, w: g.w, base: g.base, chars: 1, spaces: 0, mark: pua.mark, family: missingFamily(face) })
      cur = undefined; open = false
      continue
    }
    if (cp === 0xad) {
      // 소프트 하이픈: 브라우저와 래스터는 보이지 않는 글자로 치지만 한컴은 제 글자(대개 "-" 보다 짧은 붙임표)를 찍는다. 같은 글꼴의 "-" 를
      // 그 폭으로 좁혀 그린다. 전각 칸인 글꼴(HY 등)은 붙임표가 가운데에 있다
      const d = drawnWidth("-", st), dash = d.w - d.sp, L = lang ?? { ...st, rel: st.rel ?? 100 }
      parts.push({ text: "-", w: g.w, base: g.base, chars: 1, spaces: 0, ...(dash > g.base ? { lang: { ...L, ratio: L.ratio * g.base / dash } } : { lang, anchor: "middle" }) })
      cur = undefined; open = false
      continue
    }
    // 글에 그대로 든 U+00A0 은 따로 둔다: 한컴은 늘이지 않는데 브라우저는 word-spacing 을 여기에도 더한다. 묶음 빈칸도 같고, 고정폭 빈칸은
    // 글자마다 더하는 몫이 있을 때만 다르다
    if (ch === "\u00a0" || nb || (fixed && sp.charAdd)) {
      parts.push({ text: ch, w: g.w, base: g.base, chars: 1, spaces: 0 })
      cur = undefined; open = false
      continue
    }
    if (pua?.text !== undefined) ch = pua.text
    const stand = pua ? undefined : hftSymbol(cp, face), latin = !stand && !space && cp < 0x80 ? BOLD_LATIN[face] : undefined
    if (stand?.ch) ch = stand.ch
    let family = stand ? stand.family : latin ?? (cp >= 0x1100 && !(cp >= 0xac00 && cp < 0xd7b0) ? otherFamily(cp, ch, face) : undefined), heavy = !!stand?.heavy || !!latin || (isJamo(ch.codePointAt(0)!) && HEAVY_FACE.test(face))
    const quote = !stand && QUOTE_SIDE[cp] && WIDE_QUOTE_FACE.test(face) ? QUOTE_SIDE[cp] : undefined
    if (quote && g.base < 0.7 * st.height * (lang ?? st).ratio / 100) { family = quoteFamily(face); heavy = HEAVY_FACE.test(face) }
    const lent = family !== undefined && HANCOM_BATANG_ONLY.has(cp)
    if (lent && (cp === 0x2024 || cp === 0x2027)) ch = "·"
    if (stand || quote || lent || Math.abs(g.odd ?? 0) >= ODD_WIDTH || (pua?.text !== undefined && [...ch].length === 1)) {
      parts.push({ text: ch, lang, w: g.w, base: g.base, odd: g.odd, chars: 1, spaces: 0, anchor: stand?.anchor ?? quote ?? pua?.anchor ?? (cp < 0x80 && !stand ? "start" : "middle"), ...(family ? { family } : {}), ...(heavy ? { heavy } : {}), ...(stand?.zoom ? { zoom: stand.zoom } : {}), ...(stand?.lift ? { lift: stand.lift } : {}), ...(stand?.shift ? { shift: stand.shift } : {}), ...(stand?.italic ? { italic: true } : {}) })
      cur = undefined; open = false
      continue
    }
    // 늘이지 않는 줄 앞 빈칸은 따로 둔다: 빈칸을 늘인 몫(word-spacing)은 토막의 모든 빈칸에 걸린다
    if (i === sp.skipLead && !open && sp.spaceAdd) cur = undefined
    const nk = family ?? lang
    if (!cur || (!space && open && nk !== key)) {
      cur = { text: "", w: 0, base: 0, chars: 0, spaces: 0 }
      parts.push(cur)
      open = false
      cells = []; first = 0
    }
    if (!space && !open) { cur.lang = lang; if (family) cur.family = family; if (heavy) cur.heavy = heavy; key = nk; open = true }
    cur.text += ch
    if (g.joined || !ALONE.test(ch) || ch.length > 1) cells = cur.cells = undefined
    cells?.push([cur.w, g.base])
    if (!space) { if (first && Math.abs(first - g.base) > 1 && isSpotted(cur.lang ?? st, st)) cur.cells = cells; first ||= g.base }
    cur.w += g.w; cur.base += g.base
    // 앞 글자와 한 음절로 모이는 옛한글 자모는 세지 않는다(브라우저는 음절 사이에만 폭을 나눈다)
    if (!g.joined) cur.chars++
    if (g.odd) cur.odd = (cur.odd ?? 0) + g.odd
    if (ch === " ") cur.spaces++
    if (i === sp.tail) cur.cut = sp.charAdd
  }
  return parts
}

/** 토막의 글자 크기(HWPUNIT): 상대 크기, 첨자는 16/25 */
export function partSize(p: TextPart, st: RenderCharStyle): number {
  const rel = p.lang ? p.lang.rel : st.rel ?? 100
  const h = rel !== 100 ? mulDiv(st.height, rel, 100) : st.height
  return st.script ? Math.round(h * 16 / 25) : h
}

/** 토막의 기준선 옮김: 위첨자는 0.44·크기 위, 글자 위치(offset %)는 + 가 아래(코리아 보도자료 156782485 3쪽 "붙임1" −7% 16pt 글이 1.2pt 위) */
export function partShift(p: TextPart, st: RenderCharStyle): number {
  return (st.script === "sup" ? -Math.round(st.height * 0.44) : 0) + Math.round(st.height * ((p.lang ? p.lang.offset : st.offset) ?? 0) / 100)
}

export const partRatio = (p: TextPart, st: RenderCharStyle): number => (p.lang ? p.lang.ratio : st.ratio) / 100
export const partFamily = (p: TextPart, st: RenderCharStyle): string | undefined => p.family ?? (p.lang ? p.lang.fontFamily : st.fontFamily)

/** 진하게 HFT 글자마다 폭에 더한 획 넓힌 몫(em×1000). 굵은 폭표로 잰 글자에는 없다 */
function boldWiden(p: TextPart, st: RenderCharStyle): number {
  const { face, hft } = p.lang ?? st, own = p.chars - p.spaces
  return st.bold && own > 0 ? Math.max(0, Math.min(syntheticBoldEm(face, !!hft), (p.odd ?? 0) / own)) : 0
}

/** 그림자·양각의 거리를 재는 높이 ÷ 글자 크기. 줄 높이(ascent + descent)가 1em 인 글꼴은 1 이고, 넘으면 넘는 몫을 두 번 더한 값이다. 한컴 PDF:
 *  HY헤드라인M 14~46pt 5~8% 는 크기의 그 %, 함초롬바탕 22pt 10% 3.48pt·한컴 고딕 14pt 10% 2.24pt, 한컴 윤체 B 20pt 13% 4.68pt,
 *  한컴 윤고딕 250 41pt 10% 7.8pt, Wingdings 11pt 10% 1.32pt·Monotype Corsiva 60pt 2% 1.44pt */
const effectHeight = (face: string): number => /^(함초롬|HCR |한컴 고딕|Hancom Gothic|맑은 고딕|Malgun Gothic)/.test(face) ? 1.6
  : /^한컴 윤체/.test(face) ? 1.8 : /^한컴 윤고딕/.test(face) ? 1.9 : /^(Wingdings|Monotype Corsiva)/.test(face) ? 1.2 : 1
/** 연속 그림자의 한 칸(HWPUNIT)과 칸 수 상한. 한컴 PDF 는 0.12pt(600dpi 한 점)씩 옮겨 찍는다. 세 점씩이면 200% 화면에서도 계단이 한 점이다 */
const SOLID_STEP = 36, MAX_SOLID_STEPS = 40

/** 본문 글보다 먼저 찍는 같은 글의 옮김(HWPUNIT, + 오른쪽·아래)과 색: 그림자, 양각(오른쪽 아래 회색·왼쪽 위 흰색)·음각(그 반대, 거리는 크기의 2%).
 *  상대 크기는 거리에 들지 않는다(HY헤드라인M 38pt·90% 8% 가 3.0pt) */
export function effectCopies(p: TextPart, st: RenderCharStyle): Array<{ dx: number; dy: number; color: string }> {
  const h = (st.script ? st.height * 16 / 25 : st.height) * effectHeight((p.lang ?? st).face ?? ""), s = st.shadow
  const out: Array<{ dx: number; dy: number; color: string }> = []
  if (s) {
    const dx = h * s.dx / 100, dy = h * s.dy / 100
    const n = s.solid ? Math.min(MAX_SOLID_STEPS, Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy)) / SOLID_STEP))) : 1
    for (let i = 1; i <= n; i++) out.push({ dx: dx * i / n, dy: dy * i / n, color: s.color })
  }
  if (st.relief) {
    const d = h * 0.02, [under, over] = st.relief === "emboss" ? ["#999999", "#FFFFFF"] : ["#FFFFFF", "#999999"]
    out.push({ dx: d, dy: d, color: under }, { dx: -d, dy: -d, color: over })
  }
  return out
}

/** 진하게를 테두리로 그리는 글꼴: 한컴 안에만 있는 영문 HFT. 대신 쓰는 TTF 는 굵은 파일이 따로 있어 font-weight 로 두면 세로획이 Times New Roman 0.155·Arial
 *  0.144em 까지 굵어진다. 한컴 PDF 의 진하게는 다른 HFT 처럼 보통 글자에 크기 2% 를 더한 굵기다(HCI Poppy 8문서 38자: n·u·b 0.082 → 0.103em, D 0.093 → 0.114em.
 *  HCI Hollyhock 5문서 19자: 1 0.094 → 0.109em, P 0.097 → 0.116em) */
const INKED_BOLD = /^HCI /
/** 한양 HFT 의 글자를 대신 그리는 글꼴 가운데 굵은 파일이 따로 있는 것. 진하게는 위와 같다 */
const INKED_FAMILY = /^(Arial|'Times New Roman'),/

/** 굵은 파일이 따로 있는 글꼴의 진하게에 장평을 걸면 한컴은 글자 모양을 장평보다 좁게 찍는다(글자가 나아가는 폭은 장평 그대로). 그 배율은 보통 굵기와
 *  굵은 파일의 평균 글자 폭(OS/2 xAvgCharWidth) 비율과 같다. 한컴 PDF: 맑은 고딕 24문서 641자 0.948, Verdana 0.895, Times New Roman 은 같은
 *  문서의 보통 굵기보다 0.943 배(Arial 은 표본이 없어 글꼴 파일의 비율이다). 두 파일의 평균 폭이 같은 함초롬·한컴 고딕은 장평 그대로다 */
const BOLD_SQUEEZE: Record<string, number> = nameTable({ "맑은 고딕": 0.948, "Malgun Gothic": 0.948, "Arial": 0.922, "Times New Roman": 0.939, "Verdana": 0.895 })

/**
 * 토막 하나의 `<text>` 속성(x 가 첫 번째). fit 은 폭을 맞춘(textLength) 토막이다. 장평이 100 이 아니면 글자 모양까지 맞추고(spacingAndGlyphs)
 * 자간 몫은 letter-spacing 으로 따로 적어 글자 배율이 장평 그대로가 되게 한다(이때 textLength 에는 끝 글자 뒤의 letter-spacing 도 든다).
 * 장평 100 이면 간격만 맞춘다(spacing). 브라우저 규칙은 Chromium 151·WebKit 26.5 에 그려 잰 것이다.
 * 글자마다 자리를 적는 토막(cells)은 폭을 맞추지 않고 제 칸 가운데를 x 목록으로 적는다. 폭 맞춤으로는 자간을 줄인 글의 숫자가 겹쳤고, 대신 쓰는
 * 글꼴의 숫자 폭이 다르면(신명 태명조 0.71em, HY신명조 0.5em) 한글까지 밀렸다
 */
export function partAttrs(p: TextPart, x: number, y: number, st: RenderCharStyle, sp: RunSpread, escape: (s: string) => string): { attrs: string[]; fit: boolean } {
  const set = partRatio(p, st), family = partFamily(p, st), face = (p.lang ?? st).face ?? ""
  const narrow = set > 0 && Math.abs(set - 1) > 0.001
  // 글자 모양의 가로 배율. 진하게면 장평보다 좁은 글꼴이 있다
  const squeeze = narrow && st.bold && !p.family ? BOLD_SQUEEZE[face] ?? 1 : 1, ratio = set * squeeze
  // 글자 하나는 자간을 뺀 제 폭에 맞춘다(뒤 토막은 제 x 를 가진다). 자간까지 뺀 폭에 맞추면 글자가 눌려 안 보였다(0.17em 가운뎃점에 자간 −17%)
  const size = partSize(p, st), one = p.chars === 1, len = one ? p.base * squeeze : p.w + (p.cut ?? 0)
  const fit = !p.anchor && (narrow ? len > 0 : !one && p.w > 50)
  // 장평을 transform 배율로 거는 토막: 제 칸의 한쪽·가운데에 놓는 글자(폭을 맞추지 않는다. 칸은 자간을 뺀 폭이다), 줄 맞춤이 글자마다 더한 몫이 큰 토막
  // (폭 맞춤으로 걸면 래스터가 그 몫을 자간처럼 글자 폭에 비례해 나눠, 배분 정렬 칸의 "사망," 이 6.7·13.4pt 밀렸다. rhwp text_footnote_tail 201쪽)
  const list = fit && !!p.cells, scaled = narrow && (list || !!p.anchor || (!one && Math.abs(sp.charAdd) * p.chars >= size / 2))
  // 넓힌 몫은 글자 뒤에 있어 제 칸은 그 앞까지다(한컴 PDF 의 진하게 기호 21종은 보통 굵기와 가운데가 같다)
  const wide = boldWiden(p, st) * size / 1000, cell = p.base - wide * ratio
  const ax = pt((p.anchor === "middle" ? x + cell / 2 : p.anchor === "end" ? x + cell : x) + (p.shift ?? 0) * size * ratio), ay = pt(y + partShift(p, st) - size * (p.lift ?? 0))
  const xs = !list ? scaled ? "0" : ax : p.cells!.map(([at, base]) => at + (base - wide * ratio) * squeeze / 2).map(v => pt(scaled ? v / ratio : x + v)).join(" ")
  const attrs = scaled ? [`x="${xs}"`, `y="0"`, `transform="matrix(${Math.round(ratio * 1000) / 1000} 0 0 1 ${ax} ${ay})"`] : [`x="${xs}"`, `y="${ay}"`]
  attrs.push(`font-size="${pt(size * (p.zoom ?? 1))}"`)
  if (family) attrs.push(`font-family="${escape(family)}"`)
  const anchor = list ? "middle" : p.anchor
  if (anchor && anchor !== "start") attrs.push(`text-anchor="${anchor}"`)
  if (fit && !list) {
    // each: 빈칸 아닌 글자마다 글꼴의 제 폭에 더한 몫(자간·줄 맞춤·획 넓힘·좁게 찍은 모양의 빈자리)의 평균. back: 장평 배율을 받는 값이라 되돌려 적는 몫
    const back = narrow ? ratio : 1, glyphs = narrow && !scaled, em = size / 1000
    const gap = p.spaces ? drawnWidth(" ", st) : undefined, own = p.chars - p.spaces
    const slack = (p.base - (gap ? p.spaces * (gap.w - gap.sp) : 0)) * (1 - squeeze)
    const each = own > 0 ? (len - p.base + slack + (p.odd ?? 0) * em * back - (gap ? p.spaces * (gap.sp + sp.spaceAdd) : 0)) / own : 0
    // 간격만 맞추는 글은 letter-spacing 없이 끝 글자의 끝까지를 적는다. 브라우저는 남는 폭을 글자 사이(n − 1)에 똑같이 나누는데, 끝 글자 뒤의
    // letter-spacing 을 Chromium 은 글 폭에 넣고 WebKit 은 빼서 배분 정렬 칸의 끝 글자가 한쪽에서 그 몫만큼 밀렸다
    attrs.push(`textLength="${pt(glyphs ? len : (len - each) / back)}"`, `lengthAdjust="${glyphs ? "spacingAndGlyphs" : "spacing"}"`)
    // data-gap: 그 가운데 줄 맞춤과 진하게 HFT 의 획 넓힘이 글자마다 똑같이 더한 몫. 자간은 글자 폭에 비례하므로 래스터(fitTextLength)가 둘을 나눠 놓는다
    const even = sp.charAdd / back + wide
    if (glyphs && Math.abs(each / back) >= 0.5) attrs.push(`letter-spacing="${pt(each / back)}"`)
    if (Math.abs(even) >= 0.5) attrs.push(`data-gap="${pt(even)}"`)
    // data-face: 래스터는 font-family 첫 이름의 폭표로 글자 자리를 나누는데, 굵은 Arial 로 그리는 글의 폭은 원래 글꼴의 것이다
    if (p.family && BOLD_LATIN[face]) attrs.push(`data-face="${escape(face)}"`)
    // 조판의 빈칸은 대개 0.5em 인데 글꼴 파일의 빈칸은 0.25~0.35em 이다. 그 차이를 빈칸에 적지 않으면 브라우저가 글자 사이마다 나눠 벌린다
    const ws = gap ? (gap.w + sp.spaceAdd - each) / back - fontBlankEm(firstFamily(family)) * em : 0
    if (Math.abs(ws) >= 0.5) attrs.push(`word-spacing="${pt(ws)}"`)
  }
  const inked = st.bold && !st.outline && (INKED_BOLD.test(face) || INKED_FAMILY.test(p.family ?? ""))
  if (p.heavy || (st.bold && !inked)) attrs.push(`font-weight="bold"`)
  if (st.italic || p.italic) attrs.push(`font-style="italic"`)
  // 함초롬바탕 보통 굵기는 "ᄒᆞ"·"ᄒᆞᆫ" 을 합친 글자가 비어 있다. 합치는 규칙을 끄면 Chromium 151 은 자모를 모아 그린다(WebKit 26.5 는 끄지 못해
  // 이 글꼴을 설치한 PC 에서만 빈칸으로 남는다. 래스터는 rasterize 의 fillHollow)
  const style = [...(st.kern ? ["font-kerning:auto"] : []), ...(p.text.includes("\u1112\u119e") ? ["font-feature-settings:'rlig' 0"] : [])]
  if (style.length) attrs.push(`style="${style.join(";")}"`)
  // 외곽선 글자는 속을 비우고 600dpi 한 점 굵기로 둘레만 긋는다(rhwp SO-SUEOP 9쪽)
  if (st.outline) attrs.push(`fill="none"`, `stroke="${escape(st.color ?? "#000000")}"`, `stroke-width="0.12"`)
  else if (st.color) attrs.push(`fill="${escape(st.color)}"`)
  if (inked) attrs.push(`stroke="${escape(st.color ?? "#000000")}"`, `stroke-width="${pt(size * (p.zoom ?? 1) * 0.02)}"`)
  // 크롬·엣지(145~159)는 맨 바깥 svg 에 적은 xml:space 를 글에 적용하지 않는다. 조각 앞·뒤 빈칸이 사라지고 폭 맞춤이 남은 글자를 그만큼 벌렸다
  if (/^ | $| {2}/.test(p.text)) attrs.push(`xml:space="preserve"`)
  return { attrs, fit }
}
