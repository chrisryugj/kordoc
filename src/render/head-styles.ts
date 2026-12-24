/**
 * 레이아웃 보존 렌더 — header.xml 스타일 테이블 (charPr/paraPr/borderFill).
 * 파서 IR과 무관하게 렌더에 필요한 속성만 추출한다.
 */

import { createXmlParser, findChildByLocalName } from "../hwpx/parser-shared.js"
import { isRealStrikeShape } from "../hwpx/styles.js"
import { nameTable } from "../shared/name-table.js"

/** 글꼴 항목이 한컴 HFT 글꼴. "drawn" 은 찍을 때만이다(같은 이름의 HFT 가 대체로 적힌 TTF 항목, collectHangulFonts) */
type HftUse = true | "drawn"
/** 언어 칸(영문·한자·일어·기호) 하나의 글꼴·장평·자간·상대크기 */
export interface RenderLangStyle { face?: string; ratio: number; spacing: number; rel: number; hft?: HftUse; /** 글자 위치 %(+ 아래) */ offset?: number; /** CSS font-family 스택 */ fontFamily?: string }

export interface RenderCharStyle {
  /** 글자 크기 (1/100pt — 1000 = 10pt) */
  height: number
  bold: boolean
  italic: boolean
  underline: boolean
  /** #RRGGBB — 검정이면 undefined */
  color?: string
  /** 장평 % */
  ratio: number
  /** 자간 % */
  spacing: number
  /** CSS font-family 스택 — charPr fontRef(hangul)에서 해석. 없으면 root 기본 폴백 */
  fontFamily?: string
  /** HWP 원본 글꼴명 (fontfaces face) — reflow 폭 테이블 선택용 */
  face?: string
  /** 한글 상대크기 % (relSz hangul) — reflow 폭. 100 이면 생략 */
  rel?: number
  /** 영문 글자(한컴 언어 분류 '영문')의 글꼴·장평·자간·상대크기 — reflow 폭. 한글과 같으면 생략 */
  latin?: RenderLangStyle
  /** 한자·일어·기호 글자(한컴 언어 분류)의 글꼴·장평·자간·상대크기 — reflow 폭. 한글과 같으면 생략 */
  hanja?: RenderLangStyle
  japanese?: RenderLangStyle
  symbol?: RenderLangStyle
  /** 한글 글꼴 항목이 한컴 HFT 글꼴(fontface font type="HFT") — 같은 이름의 TTF 와 조판이 다를 수 있다 */
  hft?: HftUse
  /** 빈칸을 글꼴의 빈칸 폭으로 잰다(charPr useFontSpace="1") — 아니면 반각 */
  fontSpace?: boolean
  /** 커닝을 켠 글자 모양(charPr useKerning="1") */
  kern?: boolean
  /** 위/아래 첨자 — 한컴은 글자 폭을 크기 16/25 로 잰다 */
  script?: "sup" | "sub"
  /** 한글 글자 위치 %(charPr offset, + 아래). 0 이면 생략 */
  offset?: number
  /** 밑줄 자리(BOTTOM 이면 생략)·선 종류(SOLID 이면 생략)·색(없으면 글자색) */
  ulPos?: "CENTER" | "TOP"
  ulShape?: string
  ulColor?: string
  /** 취소선 선 종류·색 */
  strike?: { shape: string; color?: string }
  /** 글자 음영(charPr shadeColor) #RRGGBB — 없음·흰색은 생략 */
  shade?: string
  /** 글자 그림자. solid 는 연속 그림자, dx·dy 는 글자 크기의 %(+ 오른쪽·아래) */
  shadow?: { solid: boolean; color: string; dx: number; dy: number }
  /** 양각·음각 */
  relief?: "emboss" | "engrave"
  /** 외곽선 글자 */
  outline?: boolean
  /** 글자 테두리·배경(charPr borderFillIDRef) — 테두리 위·아래 굵기만큼 줄이 높아진다 */
  borderFill?: string
  /** 한글 2024 이전 판으로 저장된 문서(version.xml appVersion 13 미만) — 조판 규칙 일부가 2024 와 다르다 */
  before2024?: boolean
  /** 한글 2024 초기 빌드(3622 미만) 저장본 */
  early2024?: boolean
  /** 큰따옴표 “ ” 를 반각으로 재는 새 빌드 저장본(한글 2022 4605·2024 3901 이상, hwpxQuoteHalf) */
  halfQuote?: boolean
}

export type ParaAlign = "JUSTIFY" | "LEFT" | "RIGHT" | "CENTER" | "DISTRIBUTE" | "DISTRIBUTE_SPACE"

/** reflow(Tier-2)용 문단 기하 — 줄간격·여백. paraPr `<hh:margin>`·`<hh:lineSpacing>`은
 *  `<hp:switch>/<hp:case>` 안(손자)이라 재귀 탐색으로 뽑는다. 단위 HWPUNIT. */
export interface RenderParaGeom {
  /** PERCENT(기본 160=160%) / FIXED / BETWEEN_LINES / AT_LEAST */
  lineSpacingType: string
  lineSpacingValue: number
  /** 왼쪽 들여쓰기(HWPUNIT) */
  marginLeft: number
  marginRight: number
  /** 첫 줄 들여쓰기/내어쓰기 — 음수=둘째 줄부터 더 들어감(hanging) */
  marginIntent: number
  /** 문단 위 간격(prev) */
  spaceBefore: number
  /** 문단 아래 간격(next) */
  spaceAfter: number
  /** breakSetting의 한글 줄나눔 — 'keep'(어절)/'charAll'(글자). 없으면 호출자 모드.
   *  주의: 저장 속성 의미는 이름과 반대 — breakNonLatinWord "BREAK_WORD"=어절,
   *  "KEEP_WORD"=글자 (한글 COM 실렌더 실측) */
  wrapMode?: "keep" | "charAll"
  /** 탭 정의(tabPrIDRef)가 내어쓰기용 자동 탭(autoTabLeft) — 첫 줄 탭이 내어쓰기 위치에 선다 */
  autoTabLeft?: boolean
  /** 공백 최소값(paraPr condense, %) — 줄 안 공백이 그만큼 줄어들 수 있어 줄 가용폭이 공백 폭 합 × condense% 늘어난다 */
  condense?: number
  /** 영문 단어를 글자 단위로 끊는다(breakLatinWord="BREAK_WORD" — 한글 설정과 달리 이름 그대로. 한컴 저장본 좁은 칸 "Unit P|rice") */
  latinBreak?: boolean
  /** 한 줄로 입력(breakSetting lineWrap="SQUEEZE") — 글이 넘쳐도 줄을 바꾸지 않는다(명시적 줄 나눔만) */
  squeeze?: boolean
  /** 외톨이줄 보호(breakSetting widowOrphan) — 쪽 끝에 첫 줄만 남기거나 다음 쪽에 마지막 줄만 넘기지 않는다 */
  widowOrphan?: boolean
  /** 문단 보호(keepLines) — 쪽에 걸치면 문단째 다음 쪽으로 / 다음 문단과 함께(keepWithNext) / 문단 앞에서 쪽 나눔(pageBreakBefore) */
  keepLines?: boolean
  keepWithNext?: boolean
  pageBreakBefore?: boolean
  /** 문단 세로 정렬(align vertical) — 줄 기준선: BASELINE 은 높이의 85%, CENTER 는 50%(한컴 저장 lineseg 실측) */
  vertAlign?: string
  /** 문단 테두리·배경(hh:border) */
  border?: ParaBorder
  /** 글꼴에 어울리는 줄 높이(paraPr fontLineHeight="1") — 글이 있는 줄의 높이·기준선을 글꼴의 위·아래 높이로 정한다 */
  fontLineHeight?: boolean
  /** 글머리표(heading BULLET) — 첫 줄 앞에 글머리표 글자와 간격(textOffset)이 놓인다. autoIndent 면 둘째 줄부터도 그만큼 들어간다.
   *  lineseg horzpos·horzsize 는 바뀌지 않는다(한컴 저장 lineseg 실측: ◦ 1100 + 50% → 1650 만큼 좁게 채움) */
  bullet?: BulletHead
  /** 문단 번호(heading NUMBER) — 번호 정의 id 와 수준(1부터). 앞머리 폭은 글머리표와 같다 */
  number?: { id: string; level: number; heads: NumberHeads }
  /** 개요 번호(heading OUTLINE) 수준(1부터) — 번호 정의는 구역마다 다르다(secPr outlineShapeIDRef) */
  outline?: { level: number; defs: Map<string, NumberHeads> }
}

/** 글머리표. image 는 그림 글머리표의 그림 채움이고, 그림을 찾지 못하면 글자 ch 를 찍는다(한컴 PDF: 그림 정보가 없는 HWPX 는 같은 자리에 "●").
 *  mark 는 켜진 체크형 글머리표가 ch 대신 찍는 글자다. 빈 글이면 찍지 않고 자리만 지킨다(한컴 PDF: 켜진 글자가 없는 정의도 뒤 글은 같은 자리) */
export interface BulletHead extends HeadLook { ch: string; image?: RenderBorderFill; mark?: string }

/** 문단 머리(글머리표·번호) 모양 — hh:paraHead */
export interface HeadLook {
  charPrId?: string
  /** 본문과의 거리 — offsetPct 면 머리 글자 크기의 % */
  offset: number
  offsetPct: boolean
  autoIndent: boolean
  /** 너비 보정(HWPUNIT) — 머리 글자 폭에 더한다 */
  widthAdjust: number
  /** 보정한 너비 안에서 머리 글자의 자리(없으면 왼쪽) */
  align?: "CENTER" | "RIGHT"
  /** false 면 번호 글이 길어져도 예약 폭 그대로 */
  useInstWidth?: boolean
}

/** 번호 정의 한 수준 — 머리 형식(`^1.` 의 ^N 자리에 N 수준 번호)과 모양 */
export interface NumberHead extends HeadLook { text: string; format: string; start: number }
export type NumberHeads = Map<number, NumberHead>

/** 정의 없는 글머리표(heading BULLET idRef="0")의 모양: 한컴이 새 글머리표에 적는 값과 같다(● 는 예약 폭 1em, 간격은 글자 크기의 50%, 둘째 줄부터도 들인다) */
const DEFAULT_BULLET: BulletHead = { ch: "\u25cf", offset: 50, offsetPct: true, autoIndent: true, widthAdjust: 0, useInstWidth: false }

function headLook(h: Element | null): HeadLook {
  const cpr = h?.getAttribute("charPrIDRef"), align = h?.getAttribute("align")
  return {
    ...(cpr && cpr !== "4294967295" ? { charPrId: cpr } : {}),
    offset: Number(h?.getAttribute("textOffset")) || 0,
    offsetPct: (h?.getAttribute("textOffsetType") ?? "PERCENT") === "PERCENT",
    autoIndent: h?.getAttribute("autoIndent") !== "0",
    widthAdjust: Number(h?.getAttribute("widthAdjust")) || 0,
    ...(align === "CENTER" || align === "RIGHT" ? { align } : {}),
    ...(h?.hasAttribute("useInstWidth") ? { useInstWidth: h.getAttribute("useInstWidth") !== "0" } : {}),
  }
}

/** 문단 테두리·배경. 간격은 글과 테두리 사이(HWPUNIT) */
export interface ParaBorder {
  fillId: string
  left: number; right: number; top: number; bottom: number
  /** 테두리 연결: 이어진 문단이 상자 하나를 함께 쓴다 */
  connect: boolean
  /** 0 이면 상자가 단 폭을 다 쓰고, 1 이면 문단 여백 안쪽이다(이름과 반대로 보이지만 한컴 PDF 가 그렇다) */
  ignoreMargin: boolean
}

export const DEFAULT_PARA_GEOM: RenderParaGeom = {
  lineSpacingType: "PERCENT", lineSpacingValue: 160,
  marginLeft: 0, marginRight: 0, marginIntent: 0, spaceBefore: 0, spaceAfter: 0,
}

export interface RenderBorderEdge {
  /** SOLID/DASH/DOT… — NONE은 edge 자체를 생략 */
  type: string
  /** pt 단위 굵기 */
  widthPt: number
  color: string
}

export interface RenderBorderFill {
  left?: RenderBorderEdge
  right?: RenderBorderEdge
  top?: RenderBorderEdge
  bottom?: RenderBorderEdge
  /** 배경색 #RRGGBB (없으면 undefined) */
  fill?: string
  /** 선이 없는(NONE) 왼·오른 변에 적힌 굵기(pt). 위·아래 선이 이 굵기의 절반만큼 더 나간다 */
  hidden?: { left?: number; right?: number }
  /** 면색 위에 겹치는 무늬·그러데이션·그림(fill-paint.ts). 면색뿐이면 없다 */
  brush?: RenderBrush
  /** 대각선(hh:diagonal 의 선)과 그 모양: "\\"(back)·"/"(slash), 꺾은선, 가로·세로 가운데선 */
  diag?: { e: RenderBorderEdge; back: boolean; slash: boolean; crooked: boolean; midH: boolean; midV: boolean }
  /** 셀 나눔선(breakCellSeparateLine)을 쓰는 표 서식: 쪽에서 잘린 칸의 자른 자리에 긋는 선. 선 모양(hh:diagonal)이 없으면 null(긋지 않음) */
  cut?: RenderBorderEdge | null
}

/** 채움(hc:fillBrush). 겹치는 차례는 면색, 무늬, 그러데이션, 그림 */
export interface RenderBrush {
  color?: string
  /** 면색의 불투명도(투명도 속성 alpha 0~255) */
  opacity?: number
  hatch?: { style: string; color: string }
  grad?: { type: string; angle: number; cx: number; cy: number; step: number; mid: number; colors: string[]; opacity: number }
  image?: ImageLook & { ref: string; mode: string }
}

/** 그림 효과(hc:img): 밝기·명암 −100~100, 효과(REAL_PIC·GRAY_SCALE·BLACK_WHITE), 불투명도 */
export interface ImageLook { bright: number; contrast: number; effect: string; opacity: number }

export interface RenderStyles {
  charPr: Map<string, RenderCharStyle>
  paraAlign: Map<string, ParaAlign>
  /** reflow용 문단 기하 (줄간격·여백) — id별 */
  paraGeom: Map<string, RenderParaGeom>
  borderFill: Map<string, RenderBorderFill>
  /** "쪽 번호"(Page Number) 스타일의 글자 모양 id — 한컴은 쪽 번호를 이 글꼴로 찍는다 */
  pageNumCharPr?: string
  /** 스타일 id → 글자 모양 id */
  styleCharPr?: Map<string, string>
  /** 한글 2024 이전 판으로 저장된 문서 — 판을 모르면(생성 문서 등) 2024 규칙 */
  before2024?: boolean
  /** 한글 2024 초기 빌드(3622 미만) 저장본 — 번호·글머리표 문단도 공백 압축(condense)으로 채운다 */
  early2024?: boolean
}

/** kordoc 이 쓴 version.xml — appVersion 이 kordoc 판(4.x)이라 한글 판 번호가 아니다. 한글 판을 모르는 문서로(2024 규칙).
 *  HWP 를 바꾼 사본은 원본을 저장한 한글 판(한글 꼴 "12, 0, 0, 4204 …")을 appVersion 에 적는다 — 그 판의 조판 규칙을 쓴다 */
const madeByKordoc = (versionXml: string | null | undefined) => !!versionXml && /\bapplication="kordoc"/.test(versionXml) && !/appVersion="\s*\d+\s*,\s*\d+\s*,/.test(versionXml)

/** version.xml 의 저장 빌드(appVersion 넷째 수). 없거나 못 읽으면 undefined */
export function hwpxAppBuild(versionXml: string | null | undefined): number | undefined {
  if (madeByKordoc(versionXml)) return undefined
  const m = versionXml?.match(/appVersion="\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*(\d+)/)
  return m ? Number(m[1]) : undefined
}

/** version.xml 의 저장 판 번호(appVersion 첫 수 — 12 = 한글 2022, 13 = 2024). 없거나 못 읽으면 undefined */
export function hwpxAppMajor(versionXml: string | null | undefined): number | undefined {
  if (madeByKordoc(versionXml)) return undefined
  const m = versionXml?.match(/appVersion="\s*(\d+)/)
  return m ? Number(m[1]) : undefined
}

/** version.xml 의 xmlVersion(1.2·1.31·1.4 …). 없거나 못 읽으면 undefined */
export function hwpxXmlVersion(versionXml: string | null | undefined): number | undefined {
  const m = versionXml?.match(/\bxmlVersion="\s*(\d+(?:\.\d+)?)/)
  return m ? Number(m[1]) : undefined
}

/** 문서에서 온 색 값 — #RRGGBB 만 통과(나머지는 fallback). SVG 속성에 그대로 들어가므로 url(…) 같은 임의 값을 막는다 */
export function docColor(v: string | null | undefined, fallback?: string): string | undefined {
  return v != null && /^#[0-9A-Fa-f]{6}$/.test(v) ? v : fallback
}

export const DEFAULT_CHAR: RenderCharStyle = { height: 1000, bold: false, italic: false, underline: false, ratio: 100, spacing: 0 }

// ─── 글꼴 매핑 (HWP fontfaces face → CSS font-family 스택) ──────────────
//
// HWPX charPr 는 <hh:fontRef hangul="N">으로 fontfaces 테이블의 실제 글꼴명을 가리킨다.
// 렌더는 이 글꼴명을 SVG <text font-family>로 내보내 뷰어(WebView2/브라우저)가 원본과
// 같은 글꼴로 그리게 한다. 미설치 글꼴은 계열(명조=serif / 고딕=sans) 폴백으로 수렴시켜
// 최소한 획 계열(바탕↔돋움)은 원본과 일치시킨다 — 공문서 제목 고딕이 바탕체로 나오던 회귀 해소.

/** 자주 쓰는 글꼴의 별칭 스택 (한글명↔영문 시스템명 병기 — 뷰어 OS별 등록명 차이 흡수) */
const FONT_ALIASES: Record<string, string> = nameTable({
  "함초롬바탕": "'HCR Batang','함초롬바탕','한컴바탕'",
  // 한컴바탕·한컴돋움은 함초롬과 다른 글꼴이다(한컴 PDF 에 Haansoft-Dotum 으로 박히고, 「」가 1em 이라 함초롬 0.5em 으로 그리면 간격이 줄었다).
  // 제 글꼴을 먼저, 없으면 함초롬
  "한컴바탕": "'Haansoft Batang','한컴바탕','HCR Batang','함초롬바탕'",
  "함초롬돋움": "'HCR Dotum','함초롬돋움','한컴돋움'",
  "한컴돋움": "'Haansoft Dotum','한컴돋움','HCR Dotum','함초롬돋움'",
  "맑은 고딕": "'Malgun Gothic','맑은 고딕'",
  "맑은고딕": "'Malgun Gothic','맑은 고딕'",
  "굴림": "'Gulim','굴림'",
  "굴림체": "'GulimChe','굴림체','Gulim'",
  "돋움": "'Dotum','돋움'",
  "돋움체": "'DotumChe','돋움체','Dotum'",
  "바탕": "'Batang','바탕'",
  "바탕체": "'BatangChe','바탕체','Batang'",
  "궁서": "'Gungsuh','궁서'",
  "궁서체": "'GungsuhChe','궁서체','Gungsuh'",
  "나눔고딕": "'NanumGothic','나눔고딕'",
  "나눔명조": "'NanumMyeongjo','나눔명조'",
  "맑은 고딕 Semilight": "'Malgun Gothic Semilight','맑은 고딕'",
  // HY 글꼴의 영문 이름으로 적힌 문서(rhwp k-water-rfp-2024 13쪽 제목이 대체 글꼴로 얇게 나왔다)
  "HYHeadLine-Medium": "HYHeadLine-Medium,'HY헤드라인M',HYHeadLine",
  "HYHeadLine M": "'HYHeadLine M','HY헤드라인M',HYHeadLine",
  "HYGothic-Extra": "HYGothic-Extra,'HY견고딕'",
  "HYGothic-Medium": "HYGothic-Medium,'HY중고딕',HYGothic",
  "HYMyeongJo-Extra": "HYMyeongJo-Extra,'HY견명조'",
  // 윈도우 크롬·엣지는 이 글꼴들을 굵기를 뺀 영문 이름으로만 찾는다(깔린 한글 글꼴 49개를 이름마다 물은 결과: HY헤드라인M·HYHeadLine-Medium 은 찾지 못하고 HYHeadLine 은
  // H2hdrM 을 고른다). HYPost 는 HY엽서M 이고 HY엽서L 은 HYPost Light 로 찾는다. HY견고딕·HY견명조·HY울릉도는 제 이름으로 찾는다
  "HY헤드라인M": "'HY헤드라인M',HYHeadLine",
  "HY중고딕": "'HY중고딕',HYGothic",
  "HY신명조": "'HY신명조',HYSinMyeongJo",
  "HYSinMyeongJo-Medium": "HYSinMyeongJo-Medium,'HY신명조',HYSinMyeongJo",
  "HY그래픽M": "'HY그래픽M',HYGraphic",
  "HY궁서B": "'HY궁서B',HYGungSo",
  "HY엽서M": "'HY엽서M',HYPost",
  "HY엽서L": "'HY엽서L','HYPost Light'",
  "HY목각파임B": "'HY목각파임B',HYPMokGak",
  "HY얕은샘물M": "'HY얕은샘물M',HYShortSamul",
  "MalgunGothic": "'Malgun Gothic','맑은 고딕'",
  "새굴림": "'New Gulim','새굴림','Gulim','굴림'",
  "New Gulim": "'New Gulim','새굴림','Gulim','굴림'",
})

/** 명조/바탕 계열(serif) 여부 — 아니면 고딕/돋움(sans)으로 본다 */
export function isSerifFace(face: string): boolean {
  // "신명 중고딕"·"신명 신그래픽" 은 만든 곳 이름(신명)이 앞에 붙은 고딕이다
  if (/고딕|그래픽|디나루|돋움|굴림|Gothic|Dotum|Gulim|Sans/i.test(face)) return false
  return /바탕|명조|Batang|Myeong|Mincho|궁서|Gungsuh|Serif|신명|순명|Song|송|Times|Roman|Garamond|Georgia|Cambria|Century|CentSch|Palatino|Bookman|HCI (Poppy|Tulip)/i.test(face)
}

/** 한컴 전용(HFT) 글꼴은 다른 프로그램이 쓸 글꼴 파일이 없다. 같은 모양의 TTF 를 바로 뒤에 둔다. 한컴 PDF 글자와 그림으로 견준 차례다
 *  (글 조각마다 자리를 맞추고 잰 차이가 PDF 의 먹 넓이의 몇 % 인지, 96·144·216dpi. 한양신명조 10문서: 한컴바탕 63·69·70, HY신명조 65·73·78, 휴먼명조 85·91·99.
 *  한양중고딕 10문서: 한컴돋움 51·58·64, HY중고딕 54·64·77, 돋움 64·70·65. 신명 태명조 200조각 216dpi: HY신명조 85, 한컴바탕 87, 휴먼명조 99. 한양견고딕은 HY견고딕과
 *  같은 모양. 영문 글꼴은 글자마다 겹쳐 다른 넓이가 em² 의 몇 % 인지다: HCI Poppy 87자 Palatino Linotype 3.2·Palatino 3.5·Times New Roman 7.5, HCI Tulip 58자
 *  Times New Roman 3.6·Arial 10.2, HCI Hollyhock 61자 Arial 3.2. 셋 다 글자 폭도 그 글꼴과 같다). HY 글꼴 뒤의 영문 이름은 FONT_ALIASES 와 같은 이유다.
 *  굵은 글은 한컴바탕·한컴돋움을 뺀다. 두 글꼴의 굵은 파일이 얇아 먹 넓이가 PDF 의 0.80·0.73배인데, 브라우저가 굵게 만든 HY신명조·HY중고딕은 1.05·1.06배다
 *  (144dpi. 96·144dpi 차이는 한양신명조 17문서 38·45 → 36·44, 한양중고딕 18문서 46·58 → 41·55) */
const HFT_KIN: Array<[RegExp, string]> = [
  [/견명조/, "'HY견명조'"], [/견고딕|태고딕/, "'HY견고딕'"], [/중고딕/, "'Haansoft Dotum','HY중고딕',HYGothic"], [/그래픽/, "'HY그래픽',HYGraphic"], [/궁서/, "'HY궁서',HYGungSo"],
  [/한양신명조/, "'Haansoft Batang','HY신명조',HYSinMyeongJo,'휴먼명조'"], [/명조/, "'HY신명조',HYSinMyeongJo,'휴먼명조'"], [/^HCI Poppy/, "'Palatino Linotype',Palatino,'Times New Roman'"], [/^HCI Tulip/, "'Times New Roman'"], [/^HCI Hollyhock/, "Arial"],
]
const hftKin = (face: string, bold: boolean): string => {
  const kin = /^(#|한양|신명|HCI |명조$|고딕$|신명조$|중고딕$|견고딕$|견명조$)/.test(face) ? HFT_KIN.find(([re]) => re.test(face))?.[1] ?? "" : ""
  return bold ? kin.replace(/^'Haansoft \w+',/, "") : kin
}

/** CSS font-family 토큰 인용 — 영숫자·하이픈만이면 무인용, 그 외(공백·한글)는 작은따옴표 */
function cssQuote(name: string): string {
  return /^[A-Za-z0-9_-]+$/.test(name) ? name : `'${name.replace(/['"\\]/g, "")}'`
}

/**
 * HWP 글꼴명 → CSS font-family 스택. 정확한 글꼴 먼저, 이어서 계열 폴백(명조=serif /
 * 고딕=sans, 각 한국어 렌더 가능 글꼴 포함)을 붙여 미설치 시에도 획 계열을 보존한다.
 */
export function hwpFaceToCssStack(face: string | null | undefined, bold = false): string {
  const trimmed = (face ?? "").trim()
  if (!trimmed) return ""
  // 글꼴이 없으면 한컴은 한컴바탕으로 찍고(한컴 PDF: -윤명조120·Arial Unicode MS 자리), 바탕·돋움 글과도 한컴바탕·한컴돋움이 가장 가깝다
  // (그림 차이 바탕 8문서: 한컴바탕 4.2·함초롬바탕 8.5, 돋움 8문서: 한컴돋움 7.2·함초롬돋움 10.5·맑은 고딕 11.5)
  const generic = isSerifFace(trimmed)
    ? "'Haansoft Batang','Batang','HCR Batang','Noto Serif KR',serif"
    : "'Haansoft Dotum','Dotum','HCR Dotum','Malgun Gothic','Noto Sans KR',sans-serif"
  const kin = hftKin(trimmed, bold), head = FONT_ALIASES[trimmed] ?? (kin ? `${cssQuote(trimmed)},${kin}` : cssQuote(trimmed))
  return `${head},${generic}`
}

/** charPr 의 밑줄·취소선 요소 → 자리·선 종류·색. 취소선은 실제 선 종류일 때만(한컴이 취소선 없는 글자에도 shape="3D" 를 적는다) */
function lineOf(u: Element | null, s: Element | null): Partial<RenderCharStyle> {
  const type = u?.getAttribute("type"), shape = u?.getAttribute("shape") ?? "SOLID", sShape = s?.getAttribute("shape") ?? ""
  const uc = docColor(u?.getAttribute("color")), sc = docColor(s?.getAttribute("color"))
  return {
    ...(type === "CENTER" || type === "TOP" ? { ulPos: type } : {}), ...(shape !== "SOLID" ? { ulShape: shape } : {}), ...(type && type !== "NONE" && uc ? { ulColor: uc } : {}),
    ...(isRealStrikeShape(sShape) || sShape === "DOUBLEWAVE" ? { strike: { shape: sShape, ...(sc ? { color: sc } : {}) } } : {}),
  }
}

/** charPr 의 그림자·양각·음각·외곽선 */
function effectOf(el: Element): Pick<RenderCharStyle, "shadow" | "relief" | "outline"> {
  const s = findChildByLocalName(el, "shadow"), type = s?.getAttribute("type"), pct = (a: string): number => Math.max(-100, Math.min(100, Number(s?.getAttribute(a)) || 0))
  return {
    ...(type === "DROP" || type === "CONTINUOUS" ? { shadow: { solid: type === "CONTINUOUS", color: docColor(s!.getAttribute("color"), "#C0C0C0")!, dx: pct("offsetX"), dy: pct("offsetY") } } : {}),
    ...(findChildByLocalName(el, "emboss") ? { relief: "emboss" as const } : findChildByLocalName(el, "engrave") ? { relief: "engrave" as const } : {}),
    ...((findChildByLocalName(el, "outline")?.getAttribute("type") ?? "NONE") !== "NONE" ? { outline: true } : {}),
  }
}

/** fontfaces 테이블에서 HANGUL 그룹의 font id → 글꼴명 맵 (없으면 첫 그룹) */
function collectHangulFonts(root: Element, lang = "HANGUL", hftIds?: Map<string, HftUse>, substKoPub = false, kopubFallback?: string): Map<string, string> {
  const map = new Map<string, string>()
  const findFaces = (el: Element, depth: number): Element | null => {
    if (depth > 24) return null
    for (const ch of Array.from(el.childNodes)) {
      if (ch.nodeType !== 1) continue
      const e = ch as Element
      if ((e.tagName || "").replace(/^[^:]+:/, "") === "fontfaces") return e
      const f = findFaces(e, depth + 1)
      if (f) return f
    }
    return null
  }
  const faces = findFaces(root, 0)
  if (!faces) return map
  let group: Element | null = null
  let firstGroup: Element | null = null
  for (const ch of Array.from(faces.childNodes)) {
    if (ch.nodeType !== 1) continue
    const e = ch as Element
    if ((e.tagName || "").replace(/^[^:]+:/, "") !== "fontface") continue
    if (!firstGroup) firstGroup = e
    if ((e.getAttribute("lang") ?? "").toUpperCase() === lang) { group = e; break }
  }
  // 언어가 적힌 목록들에 영문 목록만 없으면 빈 맵. 호출부가 한컴 대체 글꼴로 잰다(첫 목록 글꼴이 아니다)
  if (!group && lang === "LATIN" && firstGroup?.getAttribute("lang")) return map
  group = group ?? firstGroup
  if (!group) return map
  for (const ch of Array.from(group.childNodes)) {
    if (ch.nodeType !== 1) continue
    const e = ch as Element
    if ((e.tagName || "").replace(/^[^:]+:/, "") !== "font") continue
    const id = e.getAttribute("id")
    let face = e.getAttribute("face")
    let type = e.getAttribute("type")
    // 한양 글꼴은 HFT 로만 있다 — 글꼴 항목이 TTF 면 한컴은 그 이름의 TTF 를 못 찾아 대체 글꼴(substFont)로 조판한다
    // (한컴 저장 lineseg: 한양중고딕 TTF → HY중고딕·한컴바탕 등. 두 줄 이상 문단 줄 시작 +53)
    // 한컴·윈도우에 들어 있지 않은 가는둥근제목체·나눔명조·하이텔울릉도제목체도 대체 글꼴이 적혀 있으면 그 글꼴이 없는 PC 에서 짠 줄이고, 한컴 PDF 도 대체
    // 글꼴로 찍혔다(줄 시작이 모두 맞는 문단: rhwp cheongju-taxi-report-173p 의 가는둥근제목체 378개 가운데 제 폭 36, 대체 글꼴 폭 340.
    // prism-1351000-202000035 의 나눔명조 12개 가운데 3, 12). 글꼴이 있는 PC 도 대체 글꼴을 적으므로 다른 글꼴은 그대로 둔다(모두 바꾸면 20,408 → 8,088)
    // KoPub 글꼴이 없는 PC 에서 작성·인쇄한 문서는 대체 글꼴로 조판됐다 — 렌더가 저장 줄 나눔으로 판정해 substKoPub 를 켠다(kopubSubstituted)
    // 영문 이름으로 적힌 한양 HFT 항목(HY Sinmyeongjo·HY Junggothic …)은 대체 글꼴 칸에 한글 이름이 있다(rhwp issue10520 1312000-201400067)
    const sub = Array.from(e.childNodes).find(c => c.nodeType === 1 && ((c as Element).tagName || "").replace(/^[^:]+:/, "") === "substFont") as Element | undefined, sf = sub?.getAttribute("face")
    // 같은 이름의 HFT 가 대체로 적힌 TTF 항목(휴먼명조·휴먼고딕)은 저장한 PC 에 그 TTF 가 없어 한컴이 HFT 로 찍는다. 저장한 판과 한컴 PDF 를 만든 판이
    // 같은 문서 56개 가운데 54개의 진하게 글자가 폭 1.05em 이다(대체 글꼴이 다른 TTF 항목은 51개 모두 1em. 보도자료 156776048 3쪽). 저장된 줄에는 TTF 가
    // 있는 PC 에서 짠 것이 섞여 있어(여러 줄 문단 639개 가운데 줄 시작이 맞는 것 1em 508, 1.05em 555) 줄 나눔은 TTF 폭 그대로 둔다
    const drawn = type === "TTF" && face === sf && sub?.getAttribute("type") === "HFT"
    if (face && (type === "TTF" ? /^(한양|가는둥근제목체|나눔명조|하이텔)/.test(face) || (substKoPub && /^KoPub/.test(face)) : type === "HFT" && /^HY [A-Z]/.test(face))) {
      if (sf) { face = sf; type = sub!.getAttribute("type") }
      // 대체 글꼴 항목이 없는 KoPub 은 호출부가 준 기본 대체 글꼴(kopubFallback)로
      else if (kopubFallback && /^KoPub/.test(face)) face = kopubFallback
    }
    if (id != null && face) map.set(id, face)
    if (id != null && hftIds && (type === "HFT" || drawn)) hftIds.set(id, type === "HFT" || "drawn")
  }
  return map
}

/** "0.12 mm" / "0.5 mm" → pt */
function borderWidthPt(v: string | null | undefined): number {
  const n = parseFloat(v ?? "")
  if (!Number.isFinite(n)) return 0.34
  return n * 2.834645 // mm → pt
}

function parseEdge(el: Element | null): RenderBorderEdge | undefined {
  if (!el) return undefined
  const type = el.getAttribute("type") ?? "NONE"
  if (type === "NONE") return undefined
  return { type, widthPt: borderWidthPt(el.getAttribute("width")), color: docColor(el.getAttribute("color"), "#000000")! }
}

const HATCH = /^(HORIZONTAL|VERTICAL|BACK_SLASH|SLASH|CROSS|CROSS_DIAGONAL)$/
/** 그러데이션 색 상한. 한글 저장본(코퍼스)은 모두 2색이다 */
const MAX_GRAD_COLORS = 64

const attr = (e: Element, k: string, d = 0): number => { const v = Number(e.getAttribute(k) ?? d); return Number.isFinite(v) ? v : d }
/** 투명도 속성 alpha(0 = 불투명, 255 = 투명) → 불투명도 */
const opacity = (e: Element): number => Math.round((1 - Math.max(0, Math.min(255, attr(e, "alpha"))) / 255) * 1000) / 1000

/** hc:img 의 밝기·명암·효과·투명도 */
export function parseImageLook(img: Element): ImageLook {
  const pct = (k: string): number => Math.max(-100, Math.min(100, attr(img, k)))
  return { bright: pct("bright"), contrast: pct("contrast"), effect: img.getAttribute("effect") ?? "REAL_PIC", opacity: opacity(img) }
}

/** hc:fillBrush → 채움. 칠할 것이 없으면 undefined */
export function parseBrush(el: Element | null | undefined): RenderBrush | undefined {
  if (!el) return undefined
  const br: RenderBrush = {}, win = findChildByLocalName(el, "winBrush"), grad = findChildByLocalName(el, "gradation"), img = findChildByLocalName(el, "imgBrush")
  if (win) {
    const color = docColor(win.getAttribute("faceColor")), o = opacity(win), style = win.getAttribute("hatchStyle") ?? "", ink = docColor(win.getAttribute("hatchColor"))
    if (color && o > 0) { br.color = color; if (o < 1) br.opacity = o }
    if (HATCH.test(style) && ink) br.hatch = { style, color: ink }
  }
  if (grad) {
    const colors: string[] = []
    for (let c = grad.firstChild; c && colors.length < MAX_GRAD_COLORS; c = c.nextSibling) if (c.nodeType === 1 && /(^|:)color$/.test((c as Element).tagName)) colors.push(docColor((c as Element).getAttribute("value"), "#000000")!)
    if (colors.length) br.grad = { type: grad.getAttribute("type") ?? "LINEAR", angle: attr(grad, "angle"), cx: attr(grad, "centerX"), cy: attr(grad, "centerY"), step: attr(grad, "step", 255), mid: attr(grad, "stepCenter", 50), colors, opacity: opacity(grad) }
  }
  const pic = img && findChildByLocalName(img, "img")
  if (img && pic) br.image = { ref: pic.getAttribute("binaryItemIDRef") ?? "", mode: img.getAttribute("mode") ?? "TOTAL", ...parseImageLook(pic) }
  return br.color || br.hatch || br.grad || br.image ? br : undefined
}

/** 서브트리에서 localName이 일치하는 첫 요소를 재귀 탐색 (switch/case 래핑 대응) */
function findDeep(el: Element, name: string, depth = 0): Element | null {
  if (depth > 32) return null
  const children = el.childNodes
  if (!children) return null
  for (let i = 0; i < children.length; i++) {
    const ch = children[i]
    if (ch.nodeType !== 1) continue
    const e = ch as Element
    if ((e.tagName || "").replace(/^[^:]+:/, "") === name) return e
    const found = findDeep(e, name, depth + 1)
    if (found) return found
  }
  return null
}

/** paraPr 요소 → 문단 기하 (margin·lineSpacing은 hp:switch/case 안이라 재귀 탐색). charUnit: 글자 단위 여백 하나의 HWPUNIT */
function parseParaGeom(el: Element, oldUnit: boolean, legacyCase: boolean, charUnit: number): RenderParaGeom {
  const g: RenderParaGeom = { ...DEFAULT_PARA_GEOM }
  const condense = Number(el.getAttribute("condense")) || 0
  if (condense > 0) g.condense = condense
  if (el.getAttribute("fontLineHeight") === "1") g.fontLineHeight = true
  const ls = findDeep(el, "lineSpacing")
  if (ls) {
    g.lineSpacingType = ls.getAttribute("type") ?? "PERCENT"
    // 0% 도 저장값 그대로(줄 간격 몫 = −글자 높이) — `|| 160` 이면 0 이 160% 로 바뀐다
    const lv = Number(ls.getAttribute("value"))
    g.lineSpacingValue = Number.isFinite(lv) && ls.getAttribute("value") !== null ? lv : 160
  }
  const margin = findDeep(el, "margin")
  if (margin) {
    // head version 1.4 미만 문서에서 hp:switch 밖에 바로 놓인 margin 은 옛 단위(HWPUNIT 의 2배) — 한컴은 절반으로 조판한다
    // (한컴 저장 lineseg: 1.2·1.3 문서의 그런 문단 첫 줄 horzpos = left/2 가 262개 중 243개. hp:case 안·1.4 이상(생성기 포함)은 값 그대로)
    const parentTag = ((margin.parentNode as Element | null)?.tagName ?? "").replace(/^[^:]+:/, "")
    const plain = oldUnit && parentTag === "paraPr"
    // version.xml xmlVersion 1.3 미만 문서의 hp:case 여백 값은 옛 표기다: 짝수 V 는 V/2 HWPUNIT, 홀수는 글자 단위 (V − 1)/2(unit 속성은 보지 않는다).
    // 한컴 2020·2022 PDF: rhwp issue1891 80168 HWPX(xmlVersion 1.2) 내어쓰기 짝수 −2336·−2420 은 절반, 홀수 −2437 은 2.5배(둘째 줄 61pt)로 들어간다
    const legacy = legacyCase && parentTag === "case"
    // 글자 단위 값 하나는 바탕글 글자 크기의 1/200 이다. 문단의 글자 크기와는 상관없다(rhwp issue7816 base_style_charpr_20pt 의 한컴 2020 PDF: 바탕글
    // 20pt 면 들여쓰기 500 이 50pt. 한컴 저장 lineseg: 바탕글 10pt 문서는 왼쪽 400 → horzpos 2000, 위 간격 53 → 첫 줄 265, 14pt 문서는 100 → 700)
    const chars = (n: number): number => Math.round(n * charUnit)
    const v = (n: string): number => {
      const c = findDeep(margin, n)
      const raw = c ? Number(c.getAttribute("value")) || 0 : 0
      if (legacy) return raw % 2 === 0 ? raw / 2 : chars(Math.floor(raw / 2))
      const x = c?.getAttribute("unit") === "CHAR" ? chars(raw) : raw
      return plain ? Math.trunc(x / 2) : x
    }
    g.marginLeft = v("left")
    g.marginRight = v("right")
    g.marginIntent = v("intent")
    g.spaceBefore = v("prev")
    g.spaceAfter = v("next")
  }
  const bd = findDeep(el, "border"), n = (k: string): number => Number(bd!.getAttribute(k)) || 0
  if (bd?.getAttribute("borderFillIDRef")) {
    g.border = { fillId: bd.getAttribute("borderFillIDRef")!, left: n("offsetLeft"), right: n("offsetRight"), top: n("offsetTop"), bottom: n("offsetBottom"), connect: bd.getAttribute("connect") === "1", ignoreMargin: bd.getAttribute("ignoreMargin") === "1" }
  }
  const va = findDeep(el, "align")?.getAttribute("vertical")
  if (va && va !== "BASELINE") g.vertAlign = va
  const bs = findDeep(el, "breakSetting")
  if (bs) {
    // 속성 의미 역전 주의(위 RenderParaGeom.wrapMode 주석): BREAK_WORD=어절, KEEP_WORD=글자
    if (bs.getAttribute("breakLatinWord") === "BREAK_WORD") g.latinBreak = true
    if (bs.getAttribute("lineWrap") === "SQUEEZE") g.squeeze = true
    if (bs.getAttribute("widowOrphan") === "1") g.widowOrphan = true
    if (bs.getAttribute("keepLines") === "1") g.keepLines = true
    if (bs.getAttribute("keepWithNext") === "1") g.keepWithNext = true
    if (bs.getAttribute("pageBreakBefore") === "1") g.pageBreakBefore = true
    const nl = bs.getAttribute("breakNonLatinWord")
    if (nl === "BREAK_WORD") g.wrapMode = "keep"
    else if (nl === "KEEP_WORD") g.wrapMode = "charAll"
  }
  return g
}

/** header.xml(구버전 head.xml) → 렌더용 스타일 맵. appMajor = 저장 판(hwpxAppMajor) */
export function parseRenderStyles(headXml: string, opts?: { appMajor?: number; appBuild?: number; substKoPub?: boolean; xmlVersion?: number; kopubFallback?: string }): RenderStyles {
  const before2024 = opts?.appMajor !== undefined && opts.appMajor > 0 && opts.appMajor < 13
  // 새 빌드는 휴먼명조 “ ” 를 반각으로 잰다 — 한컴 저장본: 2024 3901·2022 4605 문단은 반각이라야 줄 나눔이 맞고, 2024 3050·2022 4426 이하는 전각
  const major = opts?.appMajor ?? 0, build = opts?.appBuild ?? 0
  const halfQuote = (major === 12 && build >= 4605) || (major === 13 && build >= 3901) || major > 13
  // 2024 초기 빌드는 번호·글머리표 문단도 공백을 압축해 채운다 — 한컴 저장본: 2024 3050 글머리표 부제(압축 50%)가 공백을 줄여 한 줄,
  // 3622·3901 저장본은 압축 없이 채워야 줄 나눔이 맞다(그 사이 빌드는 표본 없음)
  const early2024 = major === 13 && build > 0 && build < 3622
  const styles: RenderStyles = { charPr: new Map(), paraAlign: new Map(), paraGeom: new Map(), borderFill: new Map(), ...(before2024 ? { before2024 } : {}), ...(early2024 ? { early2024 } : {}) }
  const doc = createXmlParser().parseFromString(headXml, "text/xml")
  const root = doc.documentElement as unknown as Element | null
  if (!root) return styles

  const hv = Number.parseFloat(root.getAttribute("version") ?? "")
  // version.xml xmlVersion 이 1.4 이상이면 header 판이 낮아도 옛 단위가 아니다(rhwp issue8160 mixed-fit-frontiers-independent: header 1.2·xmlVersion 1.4,
  // 한컴 2020 PDF 는 hp:switch 밖 오른쪽 여백 16724 를 그대로 써 문단마다 두 줄. 절반으로 읽어 한 줄씩 1쪽이었다). 코퍼스에서 두 판이 어긋난 HWPX 는 이 한 건
  const oldUnit = Number.isFinite(hv) && hv < 1.4 && !(opts?.xmlVersion !== undefined && opts.xmlVersion >= 1.4)
  const legacyCase = opts?.xmlVersion !== undefined && opts.xmlVersion < 1.3
  /** 바탕글(첫 스타일)의 글자 모양. 글자 모양은 문단 모양보다 앞에 적힌다 */
  const baseChar = findDeep(root, "style")?.getAttribute("charPrIDRef") ?? ""
  // fontfaces(HANGUL) 선파싱 — charPr fontRef 해석에 쓴다
  const hftHangul = new Map<string, HftUse>(), hftLatin = new Map<string, HftUse>()
  const sk = !!opts?.substKoPub, fb = opts?.kopubFallback
  const hangulFonts = collectHangulFonts(root, "HANGUL", hftHangul, sk, fb)
  const latinFonts = collectHangulFonts(root, "LATIN", hftLatin, sk, fb)
  const hftHanja = new Map<string, HftUse>(), hftJapanese = new Map<string, HftUse>(), hftSymbol = new Map<string, HftUse>()
  const langFonts = { hanja: [collectHangulFonts(root, "HANJA", hftHanja, sk, fb), hftHanja], japanese: [collectHangulFonts(root, "JAPANESE", hftJapanese, sk, fb), hftJapanese], symbol: [collectHangulFonts(root, "SYMBOL", hftSymbol, sk, fb), hftSymbol] } as const
  // 탭 정의 — 문단의 tabPrIDRef 는 워크가 끝난 뒤 해석(순서 무관)
  const autoTabPr = new Set<string>()
  const paraTabRef = new Map<string, string>()
  const paraBullet = new Map<string, string>()
  const bullets = new Map<string, NonNullable<RenderParaGeom["bullet"]>>()
  /** 켜진(checked) 문단 모양과, 체크형 글머리표(paraHead checkable)의 켜진 글자 */
  const paraChecked = new Set<string>(), checkedMark = new Map<string, string>()
  const paraNumber = new Map<string, { id?: string; level: number }>()
  /** 번호 정의 id → 수준 → 머리 */
  const numberings = new Map<string, NumberHeads>()

  const walk = (el: Element): void => {
    const tag = (el.tagName || "").replace(/^[^:]+:/, "")
    if (tag === "charPr") {
      const id = el.getAttribute("id")
      if (id != null) {
        const ratioEl = findChildByLocalName(el, "ratio")
        const spacingEl = findChildByLocalName(el, "spacing")
        const underlineEl = findChildByLocalName(el, "underline")
        const textColor = el.getAttribute("textColor")
        const shadeColor = el.getAttribute("shadeColor")
        const fontRef = findChildByLocalName(el, "fontRef")
        const fontId = fontRef?.getAttribute("hangul") ?? fontRef?.getAttribute("latin")
        const face = fontId != null ? hangulFonts.get(fontId) : undefined
        const relEl = findChildByLocalName(el, "relSz")
        const num = (e: Element | null, a: string, d: number): number => { const v = e?.getAttribute(a); return v == null || v === "" ? d : Number(v) }
        // 영문 글꼴 목록(fontface LATIN)이 아예 없으면 한컴은 영문을 한컴바탕으로 잰다(rhwp issue7993 soft-hyphen 한컴 2020 PDF: 영문이 Haansoft Batang,
        // "Bundesverfassungsgerichts" 125.15pt = 한컴바탕 12524. 한글 칸 함초롬바탕 13240 으로 재 줄마다 낱말이 일찍 넘어갔다.
        // 영문 목록 없는 합성 문서 PDF 40건 모두 영문이 Haansoft Batang)
        const latinFace = latinFonts.get(fontRef?.getAttribute("latin") ?? "") ?? (latinFonts.size === 0 && hangulFonts.size > 0 ? "한컴바탕" : undefined)
        const latinHft = hftLatin.get(fontRef?.getAttribute("latin") ?? "")
        const offsetEl = findChildByLocalName(el, "offset"), offset = num(offsetEl, "hangul", 0), bold = findChildByLocalName(el, "bold") != null
        const draw = (f: string | undefined, off: number): Pick<RenderLangStyle, "offset" | "fontFamily"> => ({ ...(off ? { offset: off } : {}), ...(f ? { fontFamily: hwpFaceToCssStack(f, bold) } : {}) })
        const latin: RenderLangStyle = { face: latinFace ?? face, ratio: num(ratioEl, "latin", 100), spacing: num(spacingEl, "latin", 0), rel: num(relEl, "latin", 100), ...(latinHft ? { hft: latinHft } : {}), ...draw(latinFace ?? face, num(offsetEl, "latin", 0)) }
        const rel = num(relEl, "hangul", 100)
        const hangulRatio = Number(ratioEl?.getAttribute("hangul")) || 100, hangulSpacing = Number(spacingEl?.getAttribute("hangul")) || 0, hangulHft = hftHangul.get(fontRef?.getAttribute("hangul") ?? "")
        // 한자·일어·기호 칸 — 한글 칸과 다를 때만(글꼴 칸이 목록에 없으면 한글 칸 글꼴)
        const langs: Partial<Record<"hanja" | "japanese" | "symbol", RenderLangStyle>> = {}
        for (const lang of ["hanja", "japanese", "symbol"] as const) {
          const ref = fontRef?.getAttribute(lang) ?? "", [fonts, hfts] = langFonts[lang], hft = fonts.has(ref) ? hfts.get(ref) : hangulHft
          const ls: RenderLangStyle = { face: fonts.get(ref) ?? face, ratio: num(ratioEl, lang, 100), spacing: num(spacingEl, lang, 0), rel: num(relEl, lang, 100), ...(hft ? { hft } : {}), ...draw(fonts.get(ref) ?? face, num(offsetEl, lang, 0)) }
          if (ls.face !== face || ls.ratio !== hangulRatio || ls.spacing !== hangulSpacing || ls.rel !== rel || hft !== hangulHft || (ls.offset ?? 0) !== offset) langs[lang] = ls
        }
        styles.charPr.set(id, {
          // 크기 0 글자는 한컴이 자리 없이 둔다(인쇄에도 없다): 1000 으로 바꿔 읽으면 다시 짤 때 줄이 늘어 쪽이 넘어갔다
          height: el.getAttribute("height") === "0" ? 0 : Number(el.getAttribute("height")) || 1000,
          bold,
          italic: findChildByLocalName(el, "italic") != null,
          underline: underlineEl != null && (underlineEl.getAttribute("type") ?? "NONE") !== "NONE",
          ...lineOf(underlineEl, findChildByLocalName(el, "strikeout")),
          ...effectOf(el),
          ...(offset ? { offset } : {}),
          color: textColor !== "#000000" ? docColor(textColor) : undefined,
          ratio: Number(ratioEl?.getAttribute("hangul")) || 100,
          spacing: Number(spacingEl?.getAttribute("hangul")) || 0,
          fontFamily: face ? hwpFaceToCssStack(face, bold) : undefined,
          face,
          ...(rel !== 100 ? { rel } : {}),
          // 흰 음영은 흰 바탕에서 보이지 않고 색 칸 위에서만 흰 상자가 된다 — 확인 전이라 그리지 않는다
          ...(shadeColor && /^#[0-9A-Fa-f]{6}$/.test(shadeColor) && shadeColor.toUpperCase() !== "#FFFFFF" ? { shade: shadeColor } : {}),
          ...(el.getAttribute("borderFillIDRef") ? { borderFill: el.getAttribute("borderFillIDRef")! } : {}),
          ...(hangulHft ? { hft: hangulHft } : {}),
          ...(latin.face !== face || latin.ratio !== (Number(ratioEl?.getAttribute("hangul")) || 100) || latin.spacing !== (Number(spacingEl?.getAttribute("hangul")) || 0) || latin.rel !== rel || (latin.offset ?? 0) !== offset ? { latin } : {}),
          ...langs,
          ...(el.getAttribute("useFontSpace") === "1" ? { fontSpace: true } : {}),
          ...(el.getAttribute("useKerning") === "1" ? { kern: true } : {}),
          ...(findChildByLocalName(el, "supscript") ? { script: "sup" as const } : findChildByLocalName(el, "subscript") ? { script: "sub" as const } : {}),
        })
      }
    } else if (tag === "tabPr") {
      const id = el.getAttribute("id")
      if (id != null && el.getAttribute("autoTabLeft") === "1") autoTabPr.add(id)
    } else if (tag === "paraPr") {
      const id = el.getAttribute("id")
      if (id != null) {
        const align = findChildByLocalName(el, "align")
        styles.paraAlign.set(id, (align?.getAttribute("horizontal") as ParaAlign) || "JUSTIFY")
        styles.paraGeom.set(id, parseParaGeom(el, oldUnit, legacyCase, (styles.charPr.get(baseChar)?.height || 1000) / 200))
        const tab = el.getAttribute("tabPrIDRef")
        if (tab != null) paraTabRef.set(id, tab)
        const heading = findDeep(el, "heading")
        if (el.getAttribute("checked") === "1") paraChecked.add(id)
        if (heading?.getAttribute("type") === "BULLET") paraBullet.set(id, heading.getAttribute("idRef") ?? "")
        else if (heading?.getAttribute("type") === "NUMBER") paraNumber.set(id, { id: heading.getAttribute("idRef") ?? "", level: (Number(heading.getAttribute("level")) || 0) + 1 })
        else if (heading?.getAttribute("type") === "OUTLINE") paraNumber.set(id, { level: (Number(heading.getAttribute("level")) || 0) + 1 })
      }
    } else if (tag === "bullet") {
      const id = el.getAttribute("id")
      if (id != null) {
        const img = el.getAttribute("useImage") === "1" ? findChildByLocalName(el, "img") : null, ref = img?.getAttribute("binaryItemIDRef")
        // 1em 정사각형 안에 비율을 지켜 가운데 놓는다(한컴 PDF: 9pt 글에 60×60 그림이 9.00×8.99pt, 61×75 그림이 7.31×8.99pt)
        bullets.set(id, { ch: el.getAttribute("char") ?? "", ...(img && ref ? { image: { brush: { image: { ...parseImageLook(img), ref, mode: "ZOOM" } } } } : {}), ...headLook(findChildByLocalName(el, "paraHead")) })
        if (!img && findChildByLocalName(el, "paraHead")?.getAttribute("checkable") === "1") checkedMark.set(id, el.getAttribute("checkedChar") ?? "")
      }
    } else if (tag === "numbering") {
      const id = el.getAttribute("id")
      if (id != null) {
        const levels: NumberHeads = new Map()
        for (let i = 0; i < el.childNodes.length; i++) {
          const h = el.childNodes[i] as Element
          if (h.nodeType !== 1 || (h.tagName || "").replace(/^[^:]+:/, "") !== "paraHead") continue
          levels.set(Number(h.getAttribute("level")) || 1, { text: h.textContent ?? "", format: h.getAttribute("numFormat") ?? "DIGIT", start: Number(h.getAttribute("start") ?? 1), ...headLook(h) })
        }
        numberings.set(id, levels)
      }
    } else if (tag === "borderFill") {
      const id = el.getAttribute("id")
      if (id != null) {
        const bf: RenderBorderFill = {
          left: parseEdge(findChildByLocalName(el, "leftBorder")),
          right: parseEdge(findChildByLocalName(el, "rightBorder")),
          top: parseEdge(findChildByLocalName(el, "topBorder")),
          bottom: parseEdge(findChildByLocalName(el, "bottomBorder")),
        }
        if ((bf.top || bf.bottom) && !(bf.left && bf.right)) {
          const width = (name: string): number => borderWidthPt(findChildByLocalName(el, name)?.getAttribute("width"))
          bf.hidden = { ...(bf.left ? {} : { left: width("leftBorder") }), ...(bf.right ? {} : { right: width("rightBorder") }) }
        }
        const br = parseBrush(findChildByLocalName(el, "fillBrush"))
        if (br?.color) bf.fill = br.color
        if (br && (br.hatch || br.grad || br.image || br.opacity !== undefined)) bf.brush = br
        // 대각선·가운데선은 선 모양(hh:diagonal)이 있을 때만 그려진다
        const e = parseEdge(findChildByLocalName(el, "diagonal"))
        const on = (name: string): boolean => (findChildByLocalName(el, name)?.getAttribute("type") ?? "NONE") !== "NONE"
        const crook = Number(findChildByLocalName(el, "slash")?.getAttribute("Crooked")) || 0, center = (el.getAttribute("centerLine") ?? "NONE") !== "NONE"
        const back = on("backSlash"), slash = on("slash")
        if (e && (back || slash || center)) bf.diag = { e, back, slash, crooked: !center && crook > 0, midH: center && (crook & 1) > 0, midV: center && (crook & 2) > 0 }
        if (el.getAttribute("breakCellSeparateLine") === "1") bf.cut = e ?? null
        styles.borderFill.set(id, bf)
      }
    }
    if (tag === "style") {
      const id = el.getAttribute("id"), cp = el.getAttribute("charPrIDRef")
      if (id != null && cp != null) (styles.styleCharPr ??= new Map()).set(id, cp)
    }
    if (tag === "style" && (el.getAttribute("engName") === "Page Number" || el.getAttribute("name") === "쪽 번호")) {
      const cp = el.getAttribute("charPrIDRef")
      if (cp != null && styles.pageNumCharPr == null) styles.pageNumCharPr = cp
    }
    const children = el.childNodes
    for (let i = 0; i < children.length; i++) {
      const ch = children[i]
      if (ch.nodeType === 1) walk(ch as Element)
    }
  }
  walk(root)
  for (const [id, tab] of paraTabRef) {
    const g = styles.paraGeom.get(id)
    if (g && autoTabPr.has(tab)) g.autoTabLeft = true
  }
  for (const [id, n] of paraNumber) {
    const g = styles.paraGeom.get(id), heads = n.id !== undefined ? numberings.get(n.id) : undefined
    if (g && n.id === undefined) g.outline = { level: n.level, defs: numberings }
    else if (g && n.id !== undefined && heads?.has(n.level)) g.number = { id: n.id, level: n.level, heads }
  }
  for (const [id, b] of paraBullet) {
    // 글머리표 문단인데 정의 번호가 0(정의 없음)이면 한컴은 기본 글머리표 ● 를 그 뒤 반 글자 간격과 함께 찍고 둘째 줄부터도 들인다
    // (rhwp issue8842 hpv_cohort 한컴 2020 PDF 7쪽: 11pt 문단의 ● 폭 11.03pt, 글은 16.4pt 들어가 시작하고 이어진 줄도 같다)
    const g = styles.paraGeom.get(id), bu = bullets.get(b) ?? (b === "0" ? DEFAULT_BULLET : undefined)
    if (g && (bu?.ch || bu?.image)) g.bullet = paraChecked.has(id) && checkedMark.has(b) ? { ...bu, mark: checkedMark.get(b) } : bu
  }
  if (before2024) for (const st of styles.charPr.values()) st.before2024 = true
  if (early2024) for (const st of styles.charPr.values()) st.early2024 = true
  if (halfQuote) for (const st of styles.charPr.values()) st.halfQuote = true
  return styles
}
