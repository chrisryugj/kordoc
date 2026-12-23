/** 문단·글상자·그룹 개체 그리기와 페이지 출력 문맥. */

import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { stripXmlIllegal } from "../hwpx/gen-ids.js"
import { measureTextWidth, faceClassOf, mulDiv } from "../hwpx/text-metrics.js"
import { DEFAULT_CHAR, docColor, type RenderBorderFill, type RenderCharStyle, type RenderLangStyle, type RenderStyles } from "./head-styles.js"
import { charStyle, drawnWidth, joinsJamo } from "./reflow-glyph.js"
import { KordocError } from "../utils.js"
import { latexToPlain } from "./equation-text.js"
import { layoutFractions } from "./equation-layout.js"
import { hwpEquationToLatex } from "../hwp5/equation.js"
import { RegionCollector, type PageBBox } from "./scene.js"
import { nextParaHead, paraHeadWidth, lineLeads, type NumberCounters, type ParaHead } from "./para-number.js"
import { ln, elements, num, type Seg, type ParaChar, OBJ_TAGS, FORM_TAGS, type ParaObj, type ParaModel, buildPara, dropFieldGuides, tabAdvance, type ExtentMemo, cellContentExtent, measureTableHeight, captionOf, captionExtra } from "./para-model.js"
import { planTableRows } from "./table-pages.js"
import { maxOf } from "./layout.js"
import { flipSigns, mulAffine, renderingMatrix, rotatedBounds, shapeFrame, SHAPE_TAGS, type Affine, type RegionRotation } from "./shape-geometry.js"
import { shapeSvg } from "./shape-draw.js"
import { shadowReach } from "./pic-effects.js"
import { anchorObject, linePushedBy, paraVertOffset, spaceAboveLine, stackedFloatTops } from "./object-anchor.js"
import { effectCopies, NO_SPREAD, partAttrs, partFamily, partRatio, partShift, partSize, textParts, type RunSpread, type TextPart } from "./text-run.js"
import { puaMarkSvg } from "./pua-display.js"
import { drawCompose } from "./compose-char.js"
import { drawRuby } from "./ruby-text.js"
import { formDrawing } from "./form-draw.js"
import { lineSvg } from "./line-style.js"
import { tabLeader } from "./tab-leader.js"
import { drawParaBorder } from "./para-border.js"
import { boxFillSvg, type PaintHost } from "./fill-paint.js"
import type { RenderProbe } from "./page-probe.js"
import type { HostPages } from "./page-stories.js"
import type { WmfBudget } from "./wmf-svg.js"
import type { PackedImage } from "../image/packed.js"

export function escapeXml(s: string): string {
  // XML 1.0 에 쓸 수 없는 글자를 지운다: C0 제어문자(탭 0x09·개행 0x0A·CR 0x0D는 유지), U+FFFE·U+FFFF, 짝 없는 대리 쌍.
  // 남기면 산출 SVG가 불법 XML이라 뷰어·브라우저가 그 페이지 렌더를 통째로 중단한다("PCDATA invalid Char value").
  // 생성 경로 gen-ids.escapeXml 과 같은 글자를 지운다 (rhwp #3382 동종)
  return stripXmlIllegal(s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

// ─── 내부 모델 ────────────────────────────────────

/** mirrorDx — 맞쪽(gutterType LEFT_RIGHT) 짝수 쪽의 본문 가로 이동(오른쪽 여백 − 왼쪽 여백). 짝수 쪽은 좌우 여백이 바뀐다 */
export interface PageGeom { PW: number; PH: number; ML: number; MT: number; BODY_W: number; BODY_H: number; mirrorDx?: number }

export interface Ctx {
  draw: {
    table: (tbl: Element, x: number, y: number, ctx: Ctx, depth: number) => { page: number; dx: number; y: number } | undefined
    pic: (pic: Element, x: number, y: number, ctx: Ctx) => void
    picFrame: (pic: Element, x: number, y: number, w: number, h: number, transform: string, ctx: Ctx) => void
  }
  /** 최상위 문단의 문단 영역 위(앞 문단 끝, 새 쪽이면 0) — 첫 줄이 개체 아래로 밀려 저장된 문단의 개체 기준 */
  paraTops?: Map<Element, number>
  /** 그리는 최상위 문단의 문단 영역 위(절대)·본문 왼쪽·폭 — 칸 안에서 쪽 영역 안으로 제한을 끈(flowWithText 0) 문단 기준 개체의 기준 */
  escOrigin?: { x: number; y: number; w: number }
  /** 다단 구역의 단 폭·간격 — 최상위 떠 있는 개체의 단(COLUMN·PARA) 기준을 앵커 줄의 단으로 잡는다 */
  cols?: { w: number; gap: number }
  /** 지역 좌표 다단 구역의 본문 — 쪽을 넘는 최상위 표는 다음 단으로 이어진다(단 수·폭·간격·본문 왼쪽) */
  colFlow?: { n: number; w: number; gap: number; x0: number }
  /** 쪽에서 갈린 본문 표 칸의 문단을 그리는 중 — 그 문단의 떠 있는 표도 쪽에서 가른다 */
  splitCell?: boolean
  /** 갈린 칸 안 표가 이어지는 쪽에서 다시 시작하는 자리(바깥 표의 이어진 쪽 위 + 칸 위 여백) */
  splitContMT?: number
  /** 본문(맞쪽 이동 묶음 안)을 그리는 중 — 쪽마다 본문 가로 이동량. region·용지 기준 개체는 이만큼 보정한다 */
  bodyDx?: (page: number) => number
  /** 본문 개체를 그린 쪽. 표 칸·글상자 안 각주가 있는 구역만 모은다(각주를 놓을 쪽, page-stories.ts footNoteStories) */
  hosts?: Map<Element, HostPages>
  /** 머리말·꼬리말을 그리는 동안 용지 기준 개체가 재는 상자(object-anchor) */
  paper?: { x: number; y: number; w: number; h: number }
  /** 행 계획이 옮긴 칸 안 떠 있는 개체의 쪽·위(절대 y) — 쪽을 넘게 쌓인 개체(planTableRows place). 다음 단으로 옮긴 미주 개체는 가로 이동(dx)도 */
  objPlace?: Map<Element, { page: number; y: number; dx?: number }>
  /** 페이지별 SVG 버퍼 — emit()이 현재 페이지(page)로 라우팅 */
  pages: string[][]
  /** 현재 그리는 페이지 인덱스 — 최상위 문단만 갱신, 셀/중첩 콘텐츠는 호스트 페이지 상속 */
  page: number
  geom: PageGeom
  styles: RenderStyles
  images: Map<string, RenderImage>
  /** defs(칸 잘라 내기·그라데이션·그림 심볼·그림 채움). 그림은 심볼 하나로 두고 본문은 <use> 참조 (occurrence당 재emit 금지).
   *  그림 항목은 압축된 그림만 들고 data URI 는 쪽 SVG 를 조립할 때 만든다(svgDefText) */
  defs: SvgDef[]
  /** 채움(그러데이션·무늬·그림)이 defs 를 더하는 자리(fill-paint.ts) */
  paint: PaintHost
  /** 검색어 형광펜 (소문자 정규화, 빈 문자열 제거) */
  highlights: string[]
  /** 문단 번호 카운터 — 그리는 순서(문서 순서)로 센다. 전 구역 공유 */
  nums: NumberCounters
  warnings: string[]
  warned: Set<string>
  stats: { texts: number; images: number; tables: number; shapes: number }
  /** 남은 SVG 그리기 글자(MAX_SVG_CHARS 부터)와 그 밖에 글자 그림자에 쓸 몫(MAX_COPY_CHARS 부터): 전 구역 공유 */
  svgBudget: { left: number; copies: number }
  /** 셀/표 측정 메모 — 중첩표 지수 재계산 캡 (렌더 1회 공유) */
  extentMemo: ExtentMemo
  /** 개체 region 수집 — 그리는 순서로 결정적 id (#75). 전 구역 공유 */
  regions: RegionCollector
  /** 현재 열린 부모 region id 스택 (표 셀 콘텐츠·문단 개체·도형 글상자) */
  parentStack: string[]
  /** 앞선 구역들의 페이지 수 누계 — 전역 1-based 페이지 = pageBase + page + 1 */
  pageBase: number
  /** 문서 전체 쪽 수(전체 쪽 수 필드가 있고 구역이 여럿인 문서만). 없으면 이 구역까지의 쪽 수가 전체다 */
  totalPages?: number
  /** 쪽 수만 구한다: 구역을 쪽으로 나누고 그리지 않는다 */
  countOnly?: boolean
  /** 문단을 그리기 전에 그 문단의 쪽 번호·전체 쪽 수 필드 글을 그리는 쪽의 값으로 적는다 */
  fillPageFields?: (p: Element, page: number) => void
  /** 앞선 구역에서 이어지는 찍는 쪽 번호 누계: 새 번호(newNum)로 다시 센 구역 뒤는 쪽 수 누계(pageBase)와 다르다 */
  pageNumBase: number
  /** 앞선 구역의 쪽 번호 위치(pageNum): 위치 컨트롤이 없는 구역은 이것을 잇는다 */
  pageNumDecl?: PageNumDecl
  /** 앞선 구역들에서 이어지는 머리말·꼬리말 정의(runningStories carry) → 그 줄을 짠 본문 폭: 구역이 정의하지 않은 홀짝은 이것을 잇는다 */
  runningCarry?: Map<Element, number>
  /** 이 구역 페이지의 실높이(HWPUNIT) — 단일 페이지 캔버스 연장 포함. region 하단 클램프용 */
  pageH: number
  paintJobs: PaintJob[] | null
  /** Same ancestor rotations as the SVG groups containing this object's paint. */
  regionRotations: Array<RegionRotation | Affine>
  /** reflowPages 쪽 세기: 그린 문단 줄·개체의 쪽을 알린다(page-probe.ts). 그리기에는 쓰지 않는다 */
  probe?: RenderProbe
}
/** 쪽 번호 위치 컨트롤과 그것이 든 쪽(구역 안 0부터)·run 글자 모양 */
export interface PageNumDecl { el: Element; page: number; prId: string | null }
/** story: 머리말·꼬리말의 떠 있는 개체 */
export interface PaintJob { page: number; layer: number; z: number; draw: () => void; body?: boolean; story?: boolean }

/**
 * 문서 그림 하나. 조판 장면은 압축된 채로 든다: 바이트는 쪽 SVG 를 조립할 때 그 쪽이 쓰는 그림만 풀어 싣고 놓는다(page-images.ts).
 * name 은 파트 이름(경고 글), placed 는 문서 쪽 번호마다 놓인 수, wmf 는 문서 그림이 함께 쓰는 WMF 변환 상한, px·wmfSize 는 한 번 구한 화소 크기와
 * WMF 제 크기(image-clip.ts)
 */
export interface RenderImage extends PackedImage {
  name: string; mime: string; symId?: string; placed?: Map<number, number>; wmf: WmfBudget
  px?: { w: number; h: number } | null; wmfSize?: { v?: [number, number] }
}

/**
 * 그림을 싣는 defs 항목(그림 심볼): 조립할 때 head + data URI + tail 로 푼다.
 * symbol 은 그림 심볼 id(binN)로, 쪽 조립이 그 쪽 본문과 그림 채움 무늬가 쓰는 심볼만 고른다
 */
export interface ImageDef { head: string; image: RenderImage; tail: string; symbol: string }
export type SvgDef = string | ImageDef

export const pt = (u: number): string => String(Math.round(u) / 100)
/** HWPUNIT → pt (소수 둘째 자리) */
export const ptNum = (u: number): number => Math.round(u) / 100

/** 현재 그리는 페이지의 전역 1-based 번호 */
export function pageNo(ctx: Ctx): number { return ctx.pageBase + ctx.page + 1 }

/** HWPUNIT 사각형 → 페이지 로컬 pt bbox. 페이지 하단을 넘는 높이는 잘라 기록(분할 지오메트리 없음) */
export function bboxOf(ctx: Ctx, x: number, y: number, w: number, h: number): PageBBox {
  const b = rotatedBounds({ x, y, w, h }, ctx.regionRotations)
  if (ctx.bodyDx) b.x += ctx.bodyDx(ctx.page)
  const clippedH = Math.max(0, Math.min(b.h, ctx.pageH - b.y))
  return { page: pageNo(ctx), x: ptNum(b.x), y: ptNum(b.y), width: ptNum(Math.max(0, b.w)), height: ptNum(clippedH) }
}

export function regionOpenTag(id: string, type: string, page: number): string {
  return `<g data-kordoc-id="${id}" data-kordoc-type="${type}" data-kordoc-page="${page}">`
}

export function parentId(ctx: Ctx): string | undefined {
  return ctx.parentStack.length ? ctx.parentStack[ctx.parentStack.length - 1] : undefined
}

/**
 * 문서 하나의 쪽 SVG 그리기 글자 상한(그림 data URI 는 defs 라 빼고): 글·도형마다 요소를 쌓아 59KB HWPX 가 SVG 2.5억 바이트·RSS 1.78GB 였다.
 * 코퍼스 표본 50건 가운데 가장 큰 384쪽 편람이 그리기 570만 자라 그 10배 남짓
 */
export const MAX_SVG_CHARS = 64 * 1024 * 1024
/** 문서 하나의 글자 그림자(양각·음각 포함) 상한 */
export const MAX_COPY_CHARS = 8 * 1024 * 1024

export function emit(ctx: Ctx, s: string): void {
  spendSvg(ctx.svgBudget, s.length)
  ctx.pages[ctx.page].push(s)
}
/** 그리기 글자 상한에서 chars 만큼 쓴다. defs 에 더하는 그러데이션·무늬도 센다 */
export function spendSvg(budget: Ctx["svgBudget"], chars: number): void {
  if ((budget.left -= chars) < 0) throw new KordocError(`SVG 그리기 총량이 문서 상한(${MAX_SVG_CHARS.toLocaleString("en-US")}자)을 넘었습니다`)
}

export function warnOnce(ctx: Pick<Ctx, "warned" | "warnings">, key: string, msg: string): void {
  if (ctx.warned.has(key)) return
  ctx.warned.add(key)
  ctx.warnings.push(msg)
}

// ─── 문단 모델 구축 ────────────────────────────────

// ─── 줄 렌더 (run별 charPr + 정렬) ──────────────────

interface LinePlan {
  seg: Seg
  /** 줄 시작 x 보정 (정렬) */
  xoff: number
  /** 양쪽 정렬 줄의 빈칸마다 더하는 폭(HWPUNIT) — 한컴은 남는 폭을 빈칸에만 나눈다 */
  spaceAdd: number
  /** 빈칸 아닌 글자마다 더하는 폭(HWPUNIT): 넘친 줄에서 빈칸이 줄 수 있는 몫을 넘은 나머지(음수), 빈칸 없는 줄·배분 정렬이 벌리는 몫 */
  charAdd: number
  /** spaceAdd·charAdd 를 받는 글자의 시작(줄 앞 빈칸 뒤) */
  spFrom: number
  /** 더하는 폭이 뒤에 들지 않는 줄 끝 글자(그 뒤에 개체가 있으면 -1) */
  tail: number
  /** charAdd 를 글자처럼 받는 개체의 자리(배분 정렬 줄만) */
  objs?: Map<number, number>
  start: number
  end: number
  /** 탭 슬롯 → 전진폭(HWPUNIT) */
  tabs: Map<number, number>
  /** 이 인덱스 앞(줄의 마지막 탭까지)은 늘이지 않는다 — 양쪽 정렬은 마지막 탭 뒤 글에만 걸린다 */
  fixedTo: number
  /** 줄 끝 공백을 뺀 끝 — 줄 끝 공백은 걸리기만 하고(hang) 정렬·그리기에서 빠진다 */
  textEnd: number
  /** 첫 줄 앞에 그릴 글머리표 — x 는 줄 글 시작 바로 앞 */
  bullet?: { ch: string; w: number; prId: string | null; image?: RenderBorderFill }
  /** 소프트 하이픈 자리에서 나뉜 줄: 끝에 "-" 를 그린다 */
  shy?: boolean
}

/** 컨트롤이 그리는 글(자동 번호·쪽 번호·각주 참조 번호)의 글자 모양: 그 자리 run 의 모양에서 자간만 뺀다(reflow 와 같은 폭).
 *  각주·미주 참조 번호는 글자 크기의 3/4(한컴 PDF 각주 문서 26개: 크기 0.75, 기준선 0.21·크기 위) */
function ctrlTextStyle(st: RenderCharStyle, sup: boolean | undefined): RenderCharStyle {
  const flat = (l: RenderLangStyle | undefined): RenderLangStyle | undefined => l && { ...l, spacing: 0 }
  return { ...st, spacing: 0, latin: flat(st.latin), hanja: flat(st.hanja), japanese: flat(st.japanese), symbol: flat(st.symbol), ...(sup ? { height: mulDiv(st.height, 3, 4), script: undefined } : {}) }
}

function charW(c: ParaChar, styles: RenderStyles, prev?: ParaChar): number {
  const st = charStyle(c, styles)
  if (c.ch === "" && c.ctrlText) { const cs = c.ruby ? st : ctrlTextStyle(st, c.ctrlSup); return textParts(c.ctrlText, cs).reduce((a, p) => a + p.w, 0) }
  // 글자 폭은 토막 나누기(textParts)와 같은 그리는 폭 — 언어별(영문) 글꼴·장평·상대크기, 4 단위 양자화, 첨자 16/25, 합성 굵기.
  // 옛한글 자모는 reflow 와 같이 앞 자모에 합쳐 잰다
  let w = 0, last = prev?.ch ? prev.ch.codePointAt(prev.ch.length - 1) ?? 0 : 0
  for (const ch of c.ch) { const cp = ch.codePointAt(0)!; if (!joinsJamo(last, cp)) w += drawnWidth(ch, st).w; last = cp }
  return w
}

/** 줄 자연폭 = 텍스트 조각 + 인라인 개체 폭 (개체 폭은 스케일 불변, TAC 표는 outMargin 좌/우 포함) */
function lineNaturalWidth(m: ParaModel, styles: RenderStyles, start: number, end: number): { text: number; obj: number } {
  let text = 0
  for (let i = start; i < end && i < m.chars.length; i++) text += charW(m.chars[i], styles, m.chars[i - 1])
  let obj = 0
  for (const o of m.objs) if (o.inline && o.index >= start && o.index < end) obj += o.omL + o.width + o.omR
  return { text, obj }
}

/**
 * 줄 [start, end) 의 자리 k 에 있는 오른쪽 탭의 폭. room 은 탭 앞에서 줄 끝까지 폭, saved 는 저장 탭 폭이다. 한컴 PDF 는 저장 폭 그대로다(차례 1,073줄).
 * 쪽 번호가 든 줄(머리말)만 쪽마다 번호 폭이 달라 뒤 글이 줄 끝에서 끝나게 다시 잰다(PDF 244줄 모두. rhwp issue8485 7·17·105쪽의 한·두·세 자리 번호).
 * 저장 폭 뒤에 글이 4분의 3도 못 들어가는 줄도 줄 끝에 맞춘다: 글꼴이 없어 앞 글이 넓어진 차례로, 한컴 PDF 는 두 자리 쪽 번호가 뒤집혀 겹친다
 * (rhwp cheonan-waste-plan 5쪽 "13"). 저장 폭이 없는 탭(다른 구역 폭으로 다시 짠 머리말)도 같다.
 * 뒤 글이 다음 줄로 넘어간 탭은 저장 폭만큼 채운다(prism-1420000-201200012 37쪽)
 */
function rightTabAdvance(m: ParaModel, styles: RenderStyles, inlineW: Map<number, number>, start: number, end: number, k: number, room: number, saved: number): number {
  let after = 0, to = k + 1
  for (; to < end && !m.chars[to].tab; to++) after += inlineW.get(to) ?? charW(m.chars[to], styles, m.chars[to - 1])
  if (!(after > 0) || to < end) return saved
  const fit = Math.max(0, room - after)
  if (room - saved < 0.75 * after || m.chars[k].tabW === undefined) return fit
  // 쪽 번호 자릿수로 달라지는 폭(세 글자) 안에서만: 줄 가운데 선 오른쪽 탭은 저장 폭 그대로 둔다
  const em = styles.charPr.get(m.chars[k].prId ?? "")?.height ?? DEFAULT_CHAR.height
  if (Math.abs(fit - saved) < 3 * em) for (let i = start; i < end; i++) if (m.chars[i].pageNo) return fit
  return saved
}

/** bu: 문단 머리(글머리표·번호 "1."·"가)") — 첫 줄 앞에 그리고 그만큼 들인다. oneLine: 한 줄로 입력하는 칸·문단 */
function planLines(m: ParaModel, styles: RenderStyles, bu?: ParaHead, oneLine = false): LinePlan[] {
  const align = (m.paraPrId != null ? styles.paraAlign.get(m.paraPrId) : undefined) ?? "JUSTIFY"
  const geom = m.paraPrId != null ? styles.paraGeom.get(m.paraPrId) : undefined
  // 줄 앞머리 — 한컴 lineseg 의 horzpos·horzsize 는 첫 줄 들여쓰기(양수 intent)·둘째 줄부터의 내어쓰기(음수 intent)·글머리표를 빼지 않는다
  // (들여쓰기 문단 645개·내어쓰기 문단 수천 개 전부 horzpos = 왼쪽 여백). 글은 그만큼 들어가서 시작하고, 양쪽 정렬도 남는 폭에 맞춘다.
  // 글머리표는 autoIndent 면 둘째 줄부터도 들인다
  const firstPr = m.chars.find(c => c.ch !== "")?.prId ?? null
  const bst = (bu?.charPrId != null ? styles.charPr.get(bu.charPrId) : firstPr != null ? styles.charPr.get(firstPr) : undefined) ?? DEFAULT_CHAR
  const head = bu ? paraHeadWidth(bu, bst) : undefined
  const plans: LinePlan[] = []
  // 탭 앞 x 에는 글자처럼 취급하는 개체 폭(바깥 여백 좌우 포함)도 든다 — reflow 와 같다. 빼면 내어쓰기 자동 탭이 개체 폭만큼 더 길어진다
  // (한컴 PDF: 체크칸 사각형 978 뒤 "KZ⇥Kazakhstan" 의 탭이 내어쓰기 위치에 선다 — 빼고 재면 9.6pt 오른쪽)
  const inlineW = new Map<number, number>()
  for (const o of m.objs) if (o.inline) inlineW.set(o.index, o.omL + o.width + o.omR)
  for (let i = 0; i < m.segs.length; i++) {
    const seg = m.segs[i]
    const start = seg.textpos
    const end = i + 1 < m.segs.length ? m.segs[i + 1].textpos : Math.max(m.chars.length, start)
    // 탭 해석 — 자연폭으로 정지점을 잡고, 마지막 탭까지는 스케일 없이 고정폭으로 둔다
    const tabs = new Map<number, number>()
    const lead = lineLeads(geom?.marginIntent ?? 0, seg.horzsize, bu, head?.w ?? 0)[i === 0 ? "first" : "cont"]
    let x = lead // 첫 줄은 들여쓰기(양수 intent)만큼 들어가서 시작
    let fixedTo = start
    let fixedW = 0
    for (let k = start; k < end && k < m.chars.length; k++) {
      const c = m.chars[k]
      const ow = inlineW.get(k)
      if (ow !== undefined) { x += ow; continue }
      if (!c.tab) { x += charW(c, styles, m.chars[k - 1]); continue }
      const saved = tabAdvance(x, i === 0, geom, c.tabW)
      const adv = c.tabRight ? rightTabAdvance(m, styles, inlineW, start, Math.min(end, m.chars.length), k, seg.horzsize - x, saved) : saved
      tabs.set(k, adv)
      x += adv
      fixedTo = k + 1
    }
    if (fixedTo > start) fixedW = lineNaturalWidth(m, styles, start, fixedTo).text + [...tabs.values()].reduce((a, b) => a + b, 0)
    // 줄 끝 공백 제외 — 어절 줄바꿈은 줄마다 끝에 공백이 걸린다. 넣고 늘이면 글이 오른쪽 끝에 못 닿는다
    // 강제 줄바꿈 앞 공백도 줄 끝 공백이다(같은 판 한컴 PDF: "… 아시아 ⏎" 가운데 정렬 제목이 공백 빼고 가운데 — 넣으면 공백 반 폭 6.4pt 왼쪽)
    let textEnd = Math.min(end, m.chars.length)
    while (textEnd > fixedTo && m.chars[textEnd - 1].br) textEnd--
    while (textEnd > fixedTo && m.chars[textEnd - 1].ch === " ") textEnd--
    const nat = lineNaturalWidth(m, styles, fixedTo, textEnd)
    // 소프트 하이픈 자리에서 나뉜 줄(문단 끝 줄 말고)은 끝에 "-" 를 그리고 그 폭까지 줄 폭에 맞춘다
    // (rhwp issue7993 soft-hyphen 한컴 2020 PDF: "… Rastede-Entscheidung Gesetz-" 줄의 "-" 끝이 본문 오른쪽 끝)
    const shyC = i + 1 < m.segs.length && textEnd > fixedTo && m.chars[textEnd - 1].shy ? m.chars[textEnd - 1] : undefined
    const shyG = shyC ? drawnWidth("-", (shyC.prId != null ? styles.charPr.get(shyC.prId) : undefined) ?? DEFAULT_CHAR) : undefined
    if (shyG) nat.text += shyG.w
    for (const o of m.objs) if (o.inline && o.index >= textEnd && o.index < end) nat.obj += o.omL + o.width + o.omR
    nat.obj += fixedW
    for (const o of m.objs) if (o.inline && o.index >= start && o.index < fixedTo) nat.obj += o.omL + o.width + o.omR
    // 강제 줄바꿈(lineBreak)으로 끝난 줄도 마지막 줄처럼 늘이지 않는다 — 한컴 PDF: 양쪽 정렬 문단의 줄바꿈 줄이 자연 폭(114pt, 늘였다면 131pt)
    let brEnd = false
    for (let k = start; k < end && k < m.chars.length; k++) if (m.chars[k].br) brEnd = true
    const isLast = i === m.segs.length - 1 || brEnd
    let xoff = 0
    const lineW = seg.horzsize - lead
    const avail = lineW - nat.obj
    // 줄 끝 글자 뒤에는 자간을 두지 않는다 — 정렬·늘이기 폭에서 마지막 글자의 자간 몫을 뺀다(조판 넘침 판정과 같다)
    // (같은 판이 저장·인쇄한 한컴 PDF: 자간 −16% 26pt 가운데 정렬 제목 줄의 끝 글자 전진폭 25.19pt, 다른 한글 21.23pt)
    let lastSp = 0
    if (fixedTo === start) {
      let k = textEnd - 1
      while (k >= start && m.chars[k].ch === "") k--
      if (k >= start) {
        const c = m.chars[k], st = (c.prId != null ? styles.charPr.get(c.prId) : undefined) ?? DEFAULT_CHAR
        const cps = [...c.ch]
        lastSp = drawnWidth(cps[cps.length - 1], st).sp
      }
      if (shyG) lastSp = shyG.sp
    }
    // 늘이기는 양쪽 정렬의 중간 줄·배분 정렬만 — 왼쪽·가운데·오른쪽 정렬은 줄마다 자연 폭으로 그 자리에 맞춘다
    // (한컴 PDF: 가운데 정렬 문단의 첫 줄이 가운데, 종전엔 중간 줄을 정렬과 무관하게 줄 폭에 늘였다)
    const stretch = align === "JUSTIFY" || align === "DISTRIBUTE" || align === "DISTRIBUTE_SPACE"
    let spaceAdd = 0, charAdd = 0, spFrom = fixedTo
    const extra = avail - nat.text + lastSp
    // 줄 앞 빈칸은 늘이지 않는다 — 컨트롤(누름틀·떠 있는 개체 앵커)이 앞에 있으면 그 뒤 빈칸은 줄 앞이 아니다
    // (같은 판 한컴 PDF: 누름틀로 시작하는 양쪽 정렬 줄의 첫 빈칸이 다른 빈칸처럼 늘어난다)
    // 넘친 줄에서도 제 폭 그대로인데(한컴 PDF 43줄), 한 줄로 입력하는 칸·문단은 앞 빈칸도 함께 줄인다(21줄)
    // 글자처럼 취급하는 개체가 맨 앞이면 그 뒤 빈칸도 줄 앞이 아니다(한컴 PDF: gumi-public-work-notice-2026 1·4쪽, 36388711 4쪽)
    while (!(oneLine && extra < 0) && spFrom < textEnd && (m.chars[spFrom].ch === " " || m.chars[spFrom].ch === "") && !m.chars[spFrom].ctrl && !inlineW.has(spFrom)) spFrom++
    // 배분 정렬은 개체도 글자 하나로 쳐서 벌린다(rhwp basic/request.hwp 의 라디오 단추 네 줄). 양쪽 정렬과 넘친 줄은 아니다
    // (textbox_tac_tables_two_lines, moe-digital-safety-2026 4쪽)
    const objs = align === "DISTRIBUTE" && extra >= 0 ? inlineW : undefined
    // 늘이고 줄이는 몫은 글자 사이에만 든다: 줄 끝 글자 뒤에는 없다(한컴 PDF 넘친 줄 587개: 글자 몫 = 나머지 / (글자 수 − 1))
    let nSp = 0, nG = 0, cap = 0, tail = -1
    for (let k = spFrom; k < textEnd; k++) {
      const c = m.chars[k]
      if (isFixedBlank(c)) continue
      if (objs?.has(k)) { nG++; tail = k; continue }
      if (c.ch === " ") { nSp++; cap += charW(c, styles, m.chars[k - 1]) * 0.2 } else if ((c.ch || c.ctrlText || (shyG && k === textEnd - 1)) && !c.tab && !joinsJamo(m.chars[k - 1]?.ch.codePointAt(0) ?? 0, c.ch.codePointAt(0) ?? 0)) { nG++; tail = k }
    }
    if (m.objs.some(o => o.inline && o.index > tail && o.index < end)) tail = -1
    const gaps = nG - (tail < 0 ? 0 : 1)
    if (nat.text > 0 && extra < 0) {
      // 넘친 줄(자연 폭 > 줄 폭)은 정렬과 공백 최소값(condense)에 상관없이 빈칸을 제 폭의 20% 까지만 줄이고 나머지는 글자마다 똑같이 줄인다.
      // 같은 판 한컴 PDF(글자마다 전진 − 자연 폭): 양쪽 정렬 3296·빈칸 7·글자 37 → 빈칸 −140(14pt 빈칸 700 의 20%)·글자 −62,
      // 왼쪽 정렬 3252·빈칸 13·글자 38 → −44. 모자람이 빈칸 몫 안이면 빈칸만(536·빈칸 10 → −54). 저장 줄 나눔이 그렇게 한 줄에 넣은 것이다
      if (nSp > 0) spaceAdd = Math.max(extra, -cap) / nSp
      if (-extra > cap && gaps > 0) charAdd = Math.max((extra + cap) / gaps, -0.75 * nat.text / (nG + nSp))
    } else if ((nat.text > 0 || objs) && stretch && (!isLast || align !== "JUSTIFY")) {
      // 줄바꿈이 고정된 중간 줄·배분·나눔 정렬은 줄 폭에 맞춘다. 양쪽·나눔 정렬은 남는 폭을 빈칸에만 나누고(한컴 PDF: 양쪽 정렬 줄 30개 모두 빈칸 아닌
      // 글자의 늘임 0~5 HWPUNIT), 배분 정렬은 빈칸도 글자처럼 모든 글자 사이에, 빈칸 없는 양쪽 정렬 줄은 글자 사이에 똑같이 나눈다
      // (배분 정렬 24문서 324줄·빈칸 없는 중간 줄 48문서 178줄의 글자 자리 차이 0.05~0.2pt). 나눔 정렬 마지막 줄에 빈칸이 없으면 제 폭 그대로다
      if (align === "DISTRIBUTE") { if (gaps + nSp > 0) spaceAdd = charAdd = extra / (gaps + nSp) }
      else if (nSp > 0) spaceAdd = extra / nSp
      else if (!isLast && gaps > 0) charAdd = extra / gaps
    } else if (nat.text + nat.obj > 0) {
      const w = nat.text + nat.obj - lastSp
      if (align === "CENTER") xoff = Math.max(0, (lineW - w) / 2)
      else if (align === "RIGHT") xoff = Math.max(0, lineW - w)
    }
    plans.push({ seg, xoff: xoff + lead, spaceAdd, charAdd, spFrom, tail, objs, start, end, tabs, fixedTo, textEnd, ...(i === 0 && bu ? { bullet: { ch: bu.ch, w: head!.w - head!.at, prId: bu.charPrId ?? firstPr, image: bu.image } } : {}), ...(shyG ? { shy: true } : {}) })
  }
  return plans
}

/** 묶음 빈칸·고정폭 빈칸: 줄 맞춤에서 늘지도 줄지도 않는다(한컴 PDF: exam_eng 의 묶음 빈칸은 다른 빈칸이 4.4~8.8pt 인 줄마다 5.4pt.
 *  글자 사이로 벌리는 줄에서도 앞 글자의 몫만 든다: 고정폭 빈칸 156775822 2쪽·배분 정렬 36361137 3쪽, 묶음 빈칸은 편람의 눌린 줄) */
const isFixedBlank = (c: ParaChar): boolean => !!c.nb || c.ch === "\u2005"

/** 줄 맞춤이 글자 i 뒤에 더하는 몫 */
function spreadAfter(plan: LinePlan, c: ParaChar, i: number): number {
  if (i < plan.spFrom || i >= plan.textEnd || i === plan.tail || isFixedBlank(c)) return 0
  return c.ch === " " ? plan.spaceAdd : c.ch || c.ctrlText || plan.objs?.has(i) ? plan.charAdd : 0
}

/** 줄 안 [start, upto) 구간의 전진폭 (글자 폭 + 줄 맞춤 몫 + 인라인 개체 — TAC 표는 outMargin 좌/우 포함) */
function advanceTo(m: ParaModel, styles: RenderStyles, plan: LinePlan, upto: number): number {
  let x = 0
  for (let i = plan.start; i < upto && i < m.chars.length; i++) {
    const c = m.chars[i]
    x += c.tab ? plan.tabs.get(i) ?? 0 : charW(c, styles, m.chars[i - 1]) + spreadAfter(plan, c, i)
  }
  for (const o of m.objs) if (o.inline && o.index >= plan.start && o.index < upto) x += o.omL + o.width + o.omR
  return x
}

// ─── 글 조각 그리기 ────────────────────────────────

/** 토막 하나 → `<text>`(또는 벡터 기호). 폭을 맞추지 않은 토막은 앞 조각과 묶을 수 있게 x 밖 속성(head)과 `<tspan>` 도 낸다. 그릴 것이 없으면 null */
function runText(part: TextPart, x: number, y: number, st: RenderCharStyle, spread: RunSpread): { svg: string; head?: string; span?: string } | null {
  const size = partSize(part, st)
  // 크기 0 글자는 그리지 않는다(한컴 인쇄에 없다. 쪽 글 뽑기·나란히 비교에 안 보이는 글이 잡혔다)
  if (!(size > 0) || !part.text.trim()) return null
  if (part.mark) {
    const family = partFamily(part, st)
    return { svg: puaMarkSvg(part.mark, x, y + partShift(part, st), size, part.w, partRatio(part, st), escapeXml(st.color ?? "#000000"), family && escapeXml(family), st.bold) }
  }
  const { attrs, fit } = partAttrs(part, x, y, st, spread, escapeXml), body = escapeXml(part.text)
  const svg = `<text ${attrs.join(" ")}>${body}</text>`
  return fit ? { svg } : { svg, head: attrs.slice(1).join(" "), span: `<tspan ${attrs[0]}>${body}</tspan>` }
}

/** 그림자·양각·음각: 같은 글을 옮긴 자리에 먼저 찍는다. 연속 그림자는 글 하나를 수십 번 찍으므로 본문 몫(MAX_SVG_CHARS)과 따로 세고, 다 쓰면 본문만 그린다 */
function drawCopies(ctx: Ctx, parts: TextPart[], x: number, y: number, st: RenderCharStyle, spread: RunSpread): void {
  if (!st.shadow && !st.relief) return
  let out = "", px = x
  for (const part of parts) {
    for (const c of effectCopies(part, st)) out += runText(part, px + c.dx, y + c.dy, { ...st, color: c.color }, spread)?.svg ?? ""
    px += part.w
  }
  if (!out) return
  if ((ctx.svgBudget.copies -= out.length) < 0) { warnOnce(ctx, "copies", "글자 그림자가 너무 많아 일부를 그리지 않음"); return }
  ctx.pages[ctx.page].push(`<g aria-hidden="true">${out}</g>`)
}

/** 한 줄 맞춤을 받지 않는 글(자동 번호·글머리·쪽 번호)을 그린다. 폭을 돌려준다 */
export function drawText(ctx: Ctx, text: string, x: number, y: number, st: RenderCharStyle): number {
  let px = x
  const parts = textParts(text, st)
  drawCopies(ctx, parts, x, y, st, NO_SPREAD)
  for (const part of parts) {
    const t = runText(part, px, y, st, NO_SPREAD)
    if (t) { emit(ctx, t.svg); ctx.stats.texts++ }
    px += part.w
  }
  const deco = decoLines(st, x, px, y)
  if (deco) emit(ctx, deco)
  return px - x
}

/** 글 조각의 밑줄·취소선. 밑줄 가운데는 기준선 아래 0.17·크기, 굵기 0.04·크기, 가운데 밑줄·취소선은 기준선 위 0.35·크기
 *  (rhwp issue10416 character-lines 한컴 2024 PDF 10pt: +1.68·−3.47pt 에 0.36pt). 빈칸에도 긋는다(서식의 밑줄 친 빈 자리) */
function decoLines(st: RenderCharStyle, x0: number, x1: number, y: number): string {
  if (!st.underline && !st.strike || !(st.height > 0) || x1 - x0 < 1) return ""
  const h = st.height, wOf = (shape: string): number => h / 100 * (shape === "DOUBLE_SLIM" ? 0.11 : /THICK/.test(shape) ? 0.195 : 0.04)
  const line = (shape: string, color: string | undefined, dy: number): string => {
    const w = wOf(shape)
    return lineSvg(x0, y + dy, x1, y + dy, { type: shape, widthPt: w, color: escapeXml(color ?? st.color ?? "#000000") })
  }
  let out = ""
  if (st.underline) {
    const shape = st.ulShape ?? "SOLID", pos = st.ulPos ?? "BOTTOM", w = wOf(shape) * 100
    // 아래 밑줄은 글자 상자 아래(기준선 아래 0.15·크기)에 윗변을 맞추고, 물결은 기준선 아래 0.1·크기가 가운데다
    out += line(shape, st.ulColor, pos === "CENTER" ? -h * 0.35 : pos === "TOP" ? -h * 0.85 - w / 2 : /WAVE/.test(shape) ? h * (shape === "WAVE" ? 0.103 : 0.21) : h * 0.15 + w / 2)
  }
  if (st.strike) out += line(st.strike.shape, st.strike.color, -h * 0.35)
  return out
}

// ─── 문단 드로잉 ───────────────────────────────────

/**
 * @param segPages 최상위 문단 전용 — seg 인덱스별 페이지 배정 (vertpos 리셋 감지 결과).
 *   셀/중첩 콘텐츠는 전달하지 않아 호스트의 ctx.page 를 상속한다.
 */
export function drawPara(p: Element, ox: number, oy: number, areaW: number, ctx: Ctx, depth: number, segPages?: number[]): void {
  // 그리기 깊이(표 하나 = 표 + 칸 문단 2) 상한. 요소 깊이는 읽을 때 MAX_XML_DEPTH 로 이미 잘렸다. 표를 아홉 번 중첩한 칸 글(깊이 19)을
  // 16 에서 잘라 한컴 PDF 네 쪽 글이 빈 칸 틀로 나왔다(docs1094 73498)
  if (depth > 64) { warnOnce(ctx, "depth", "중첩 깊이 64 초과: 이하 생략"); return }
  ctx.fillPageFields?.(p, segPages?.[0] ?? ctx.page)
  const m = buildPara(p), geom = m.paraPrId != null ? ctx.styles.paraGeom.get(m.paraPrId) : undefined
  dropFieldGuides(m)
  const head = nextParaHead(ctx.nums, geom, p)
  if (m.segs.length === 0) {
    // 조판 캐시 없는 문단 — 개체만이라도 문단 원점에 배치. 텍스트는 무음 생략 금지
    if (m.chars.some(c => c.ch !== "")) {
      warnOnce(ctx, "no-lineseg", "조판 캐시 없는 문단 텍스트 생략 — reflow 옵션으로 합성 가능")
    }
    for (const o of m.objs) {
      const { x, y } = o.inline ? { x: ox, y: oy } : anchorObject(o, ox, oy, 0, areaW, ctx)
      drawObject(o, x, y, 0, areaW, ctx, depth)
    }
    return
  }
  const plans = planLines(m, ctx.styles, head, !!geom?.squeeze || (p.parentNode as Element | null)?.getAttribute?.("lineWrap") === "SQUEEZE")
  const baseV = m.segs[0].vertpos
  drawParaBorder(p, m.segs, ox, oy, areaW, ctx, depth, segPages)
  /** 글자 자리 → 그 자리 인라인 개체 전진폭 합. 빈 자리마다 개체 목록을 다시 훑으면 개체 수의 제곱이었다(한 문단 떠 있는 표 1만6천 개) */
  const inlineAdv = new Map<number, number>()
  for (const o of m.objs) if (o.inline) inlineAdv.set(o.index, (inlineAdv.get(o.index) ?? 0) + o.omL + o.width + o.omR)

  // 문단 region — 실문자가 있는 문단만. 줄(lineseg) 영역의 페이지별 합집합, 페이지가 바뀌면 조각을 나눈다.
  // SVG 는 페이지 버퍼별로 <g data-kordoc-*> 래퍼를 열고 닫는다(개체는 별도 region, parentId=문단).
  const hasText = m.chars.some(c => c.ch !== "" && c.ch.trim() !== "")
  let paraRegionId: string | null = null
  let gOpenOn = -1

  for (let li = 0; li < plans.length; li++) {
    const plan = plans[li]
    if (segPages && segPages[li] !== undefined) ctx.page = segPages[li]
    ctx.probe?.line(p, ctx.pageBase + ctx.page, li)
    const { seg } = plan
    if (hasText) {
      const lineBox = bboxOf(ctx, ox + seg.horzpos, oy + seg.vertpos, seg.horzsize, seg.textheight)
      // sourceId = 문단 id(있을 때) — 생성기 목차 쪽 번호가 장 머리 문단의 쪽을 찾는다(fillTocPages)
      if (paraRegionId === null) paraRegionId = ctx.regions.add("paragraph", lineBox, { parentId: parentId(ctx), sourceId: p.getAttribute("id") || undefined })
      else ctx.regions.addFragment(paraRegionId, lineBox)
      if (gOpenOn !== ctx.page) {
        if (gOpenOn >= 0) ctx.pages[gOpenOn].push("</g>")
        emit(ctx, regionOpenTag(paraRegionId, "paragraph", pageNo(ctx)))
        gOpenOn = ctx.page
      }
    }
    // charPr 단위 조각으로 분할
    let i = plan.start
    let cursor = ox + seg.horzpos + plan.xoff
    const y = oy + seg.vertpos + seg.baseline
    // 문단 세로 정렬 가운데·아래 — 저장 baseline 은 줄 가운데(높이/2)·줄 바닥이고, 한컴은 글자 상자(기준선 85%)를 거기에 맞춘다:
    // 가운데면 기준선 = 줄 가운데 + 0.35·글자 크기, 아래면 줄 바닥 − 0.15·글자 크기(한컴 PDF: 가운데 정렬 칸 숫자가 3.9pt 아래)
    const pva = m.paraPrId != null ? ctx.styles.paraGeom.get(m.paraPrId)?.vertAlign : undefined
    const glyphY = (h: number): number => y + (pva === "CENTER" ? Math.round(h * 0.35) : pva === "BOTTOM" ? -Math.round(h * 0.15) : 0)
    if (plan.bullet) {
      const bs = (plan.bullet.prId != null ? ctx.styles.charPr.get(plan.bullet.prId) : undefined) ?? DEFAULT_CHAR
      const hx = cursor - plan.bullet.w, hy = glyphY(bs.height), image = plan.bullet.image
      if (image && ctx.images.has(image.brush!.image!.ref)) emit(ctx, boxFillSvg(image, { x: hx, y: hy - bs.height * 0.85, w: bs.height, h: bs.height }, ctx.paint))
      // 문단 머리는 그 글자 모양으로 찍되 밑줄·취소선·음영은 글에만 건다
      else drawText(ctx, plan.bullet.ch, hx, hy, { ...bs, underline: false, strike: undefined, shade: undefined })
    }
    // 확장 평면 글자(서로게이트 쌍, 뒤 슬롯이 빈 자리)는 빈 자리에서 조각이 끊겨 글자마다 <text> 하나였다(확장 B 한자 59KB HWPX 가
    // SVG 2.5억 바이트). 서로게이트 빈 자리로만 갈린 잇단 조각은 꼴(x 밖 속성)이 같으면 한 <text> 안에 조각마다 <tspan x> 로 묶는다.
    // 글자 자리는 조각마다 x 를 주던 때와 같다. 조각이 하나면 종전 그대로 낸다
    let group: { head: string; one: string; spans: string[] } | null = null
    /** 지금 조각이 앞 조각과 서로게이트 빈 자리로만 갈렸다 */
    let joinable = false
    const flush = (): void => {
      if (!group) return
      emit(ctx, group.spans.length === 1 ? group.one : `<text ${group.head}>${group.spans.join("")}</text>`)
      group = null
    }
    while (i < plan.end && i < m.chars.length) {
      if (i >= plan.textEnd && m.chars[i].ch === " ") {
        joinable = false
        // 문단 끝 빈칸에도 밑줄은 긋는다(서식의 밑줄 친 빈 자리, rhwp basic/request 1쪽 "※접수자:" 뒤). 줄 오른쪽 끝을 넘지 않는다
        const prId = m.chars[i].prId, st = (prId != null ? ctx.styles.charPr.get(prId) : undefined) ?? DEFAULT_CHAR, x0 = cursor
        if (li < plans.length - 1 || (!st.underline && !st.strike)) { cursor += charW(m.chars[i++], ctx.styles); continue }
        for (; i < plan.end && i < m.chars.length && m.chars[i].ch === " " && m.chars[i].prId === prId; i++) cursor += charW(m.chars[i], ctx.styles)
        flush()
        emit(ctx, decoLines(st, x0, Math.min(cursor, ox + seg.horzpos + seg.horzsize), glyphY(st.height)))
        continue
      }
      // 필러 슬롯(컨트롤·서로게이트 자리)은 그리지 않고 건너뛴다 —
      // 인라인 개체의 폭 전진은 개체 첫 슬롯에서 1회 수행
      if (m.chars[i].ch === "") {
        // 서로게이트 뒤 빈 자리(그리는 것·폭 없음)면 앞뒤 조각을 묶을 수 있다
        const prevCh = i > 0 ? m.chars[i - 1].ch : ""
        joinable = !m.chars[i].ctrlText && !m.chars[i].tab && (prevCh.codePointAt(0) ?? 0) > 0xffff && !inlineAdv.has(i)
        if (!joinable) flush()
        // 글을 그리는 컨트롤(주석 머리 번호 "1)"·각주·미주 본문 참조 번호) — reflow 와 같은 폭으로 그 자리에 그린다(참조 번호는 위첨자 크기·위로)
        const ct = m.chars[i].ctrlText
        if (ct) {
          const cs0 = (m.chars[i].prId != null ? ctx.styles.charPr.get(m.chars[i].prId!) : undefined) ?? DEFAULT_CHAR
          const sup = !!m.chars[i].ctrlSup, cs = ctrlTextStyle(cs0, sup)
          if (m.chars[i].compose) {
            drawCompose(m.chars[i].compose!, cursor, glyphY(cs0.height), cs0, ctx.styles.charPr, (t, tx, ty, ts) => drawText(ctx, t, tx, ty, ts))
            cursor += charW(m.chars[i], ctx.styles)
          } else if (m.chars[i].ruby) cursor += drawRuby(m.chars[i].ruby!, ct, cursor, glyphY(cs0.height), cs0, ctx.styles, (t, tx, ty, ts) => drawText(ctx, t, tx, ty, ts))
          else cursor += drawText(ctx, ct, cursor, glyphY(cs0.height) - (sup ? Math.round(cs0.height * 0.21) : 0), cs)
          cursor += spreadAfter(plan, m.chars[i], i)
        }
        if (m.chars[i].tab) {
          const st = (m.chars[i].prId != null ? ctx.styles.charPr.get(m.chars[i].prId!) : undefined) ?? DEFAULT_CHAR, fill = m.chars[i].tabFill, x1 = cursor + (plan.tabs.get(i) ?? 0)
          // 밑줄·취소선은 탭 폭에도 긋는다(rhwp 1382000 설문지 21쪽 "자녀수/성별/연령:" 뒤 밑줄 빈칸의 탭 17.5·27.9pt)
          emit(ctx, decoLines(st, cursor, x1, glyphY(st.height)))
          if (fill) emit(ctx, tabLeader(fill, cursor, x1, glyphY(st.height), st))
          cursor = x1
        }
        // 소프트 하이픈 자리에서 나뉜 줄 끝의 "-"
        if (plan.shy && i === plan.textEnd - 1) {
          const hs = (m.chars[i].prId != null ? ctx.styles.charPr.get(m.chars[i].prId!) : undefined) ?? DEFAULT_CHAR
          cursor += drawText(ctx, "-", cursor, glyphY(hs.height), hs)
        }
        cursor += (inlineAdv.get(i) ?? 0) + (plan.objs?.has(i) ? spreadAfter(plan, m.chars[i], i) : 0)
        i++
        continue
      }
      const prId = m.chars[i].prId
      let j = i
      let piece = ""
      // 필러에서 멈추므로 piece 안은 실문자뿐 — 개체 경계 절단이 자연 발생
      while (j < plan.end && j < m.chars.length && m.chars[j].prId === prId && m.chars[j].ch !== "" && !(j >= plan.textEnd && m.chars[j].ch === " ")) { piece += m.chars[j].ch; j++ }
      // 연속 공백(2+) 경계 절단 — 공백 폭 오차(한컴 0.5em 고정 vs 뷰어 폰트)를
      // 공백 구간에 가둔다 (공무원 스페이스 정렬 원문에서 글자 벌어짐 방지)
      // (문자열 인덱스를 슬롯 오프셋으로 쓴다 — 서로게이트 쌍이 섞이면 1슬롯 오차, 무시)
      {
        const cut = piece.search(/ {2,}/)
        if (cut > 0) { piece = piece.slice(0, cut); j = i + cut }
        else if (cut === 0) {
          const runEnd = piece.match(/^ +/)![0].length
          piece = piece.slice(0, runEnd); j = i + runEnd
        }
      }
      const st = (prId != null ? ctx.styles.charPr.get(prId) : undefined) ?? DEFAULT_CHAR

      // 텍스트 세그먼트 1개(at: 조각 안 시작 글자)를 렌더하고 전진폭 반환. hit=true 면 형광펜 배경 rect 를
      // 텍스트 앞에 깐다. 세그먼트마다 자체 textLength 를 쓰므로 rect(hit)와 글자가
      // 완전히 같은 폭·위치로 계산돼 형광펜이 어긋나지 않는다.
      const renderSeg = (text: string, at: number, cx: number, hit: boolean): number => {
        // 토막 폭 = 글자마다 한컴 폭(charW 와 같다: 양쪽 정렬 계획과 그리기가 같은 폭을 쓴다). 줄 앞 빈칸(spFrom 앞)은 늘이지 않는다
        // 마지막 탭 앞(부호 등)은 늘이지 않는다 — 탭 뒤 내용 시작이 정지점에 정확히 선다
        // 묶음 빈칸은 보통 빈칸과 폭이 달라지는 줄에서만 따로 놓는다
        const nb = plan.spaceAdd || plan.charAdd || st.fontSpace ? (k: number): boolean => !!m.chars[i + at + k]?.nb : undefined
        const spread = i >= plan.fixedTo ? { spaceAdd: plan.spaceAdd, charAdd: plan.charAdd, skipLead: Math.max(0, plan.spFrom - i - at), tail: plan.tail - i - at, nb } : { ...NO_SPREAD, nb }
        const parts = textParts(text, st, spread), sw = parts.reduce((a, p) => a + p.w, 0), by = glyphY(st.height)
        // 앞 조각과 이어 묶을 수 있는 것은 이 조각의 첫 마디뿐(형광펜으로 나뉜 뒤 마디는 아니다)
        let join = joinable
        joinable = false
        if (st.shade || hit || st.shadow || st.relief) flush()
        // 글자 음영 — 글자 상자(기준선 위 0.85·크기부터 크기만큼, 한컴 PDF 13pt 글자의 음영 상자 13.07pt)
        if (st.shade) emit(ctx, `<rect x="${pt(cx)}" y="${pt(by - Math.round(st.height * 0.85))}" width="${pt(sw)}" height="${pt(st.height)}" fill="${escapeXml(st.shade)}"/>`)
        if (hit) {
          emit(ctx, `<rect x="${pt(cx)}" y="${pt(oy + seg.vertpos)}" width="${pt(sw)}" height="${pt(seg.textheight)}" fill="#ffd54f" fill-opacity="0.45"/>`)
        }
        drawCopies(ctx, parts, cx, by, st, spread)
        let px = cx
        for (const part of parts) {
          const t = runText(part, px, by, st, spread)
          px += part.w
          if (!t) { join = false; continue }
          // 폭 맞춤(textLength)은 <text> 전체에 걸려 묶지 않는다
          if (!t.span || hit) { flush(); emit(ctx, t.svg) }
          else if (group && join && group.head === t.head) group.spans.push(t.span)
          else { flush(); group = { head: t.head!, one: t.svg, spans: [t.span] } }
          join = false
          ctx.stats.texts++
        }
        const deco = decoLines(st, cx, cx + sw, by)
        if (deco) { flush(); emit(ctx, deco) }
        return sw
      }

      // 형광펜 매치 구간 수집 → 병합(겹침 제거) → [평문·매치·평문…] 분할 렌더
      const merged: Array<[number, number]> = []
      if (ctx.highlights.length > 0 && piece.trim().length > 0) {
        const found: Array<[number, number]> = []
        const lower = piece.toLowerCase()
        for (const term of ctx.highlights) {
          for (let f = lower.indexOf(term); f !== -1; f = lower.indexOf(term, f + term.length)) {
            found.push([f, f + term.length])
          }
        }
        found.sort((a, b) => a[0] - b[0])
        for (const [s, e] of found) {
          const tail = merged[merged.length - 1]
          if (tail && s <= tail[1]) tail[1] = Math.max(tail[1], e)
          else merged.push([s, e])
        }
      }

      if (merged.length === 0) {
        cursor += renderSeg(piece, 0, cursor, false)
      } else {
        let segCur = cursor
        let last = 0
        for (const [s, e] of merged) {
          segCur += renderSeg(piece.slice(last, s), last, segCur, false)
          segCur += renderSeg(piece.slice(s, e), s, segCur, true)
          last = e
        }
        segCur += renderSeg(piece.slice(last), last, segCur, false)
        cursor = segCur
      }
      i = j
      joinable = false
    }
    flush()
  }
  if (gOpenOn >= 0) ctx.pages[gOpenOn].push("</g>")

  // 개체 배치 — 인라인은 소속 줄 위치, 앵커는 hp:pos 해석. 개체 region 의 부모는 문단(없으면 상위)
  if (paraRegionId) ctx.parentStack.push(paraRegionId)
  /** 위아래 배치 개체 쌓기 — 개체마다 문단 영역 위에서 센 위치 */
  let tbStack: Map<Element, number> | undefined
  let tbStackTop: number | undefined
  if (depth === 0) {
    const top = ctx.paraTops?.get(p)
    ctx.escOrigin = top !== undefined ? { x: ox, y: oy + top, w: areaW } : undefined
  }
  /** 문단에 떠 있는 개체가 있을 때 한 번만 구하는 값: 문단 기준 위아래 배치 개체 수, 글도 인라인 개체도 없는 문단인가, 마지막 글자 자리(개체마다 문단 전체를
   *  다시 훑으면 개체 수의 제곱이다. 한 문단에 떠 있는 표 4천 개 8초) */
  let tbFloats = 0, noInk = false, lastInk = -1
  if (m.objs.some(q => !q.inline)) {
    tbFloats = m.objs.filter(q => !q.inline && (q.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") === "TOP_AND_BOTTOM" && (findChildByLocalName(q.el, "pos")?.getAttribute("vertRelTo") ?? "PARA") === "PARA").length
    noInk = !m.objs.some(q => q.inline) && !m.chars.some(c => c.ch !== "" && !c.nb && c.ch.trim() !== "")
    m.chars.forEach((c, i) => { if (c.ch.trim() !== "") lastInk = i })
  }
  for (const o of m.objs) {
    if (o.inline) {
      let planIdx = 0
      for (let k = 0; k < plans.length; k++) {
        const pl = plans[k]
        if (pl.start <= o.index && (o.index < pl.end || k === plans.length - 1)) planIdx = k
      }
      const plan = plans[planIdx]
      if (segPages && segPages[planIdx] !== undefined) ctx.page = segPages[planIdx]
      // TAC 표 괘선은 pen + outMargin좌 (advanceTo는 o.index 앞까지라 자신의 om 미포함)
      const x = ox + plan.seg.horzpos + plan.xoff + advanceTo(m, ctx.styles, plan, o.index) + o.omL
      // 개체가 줄보다 낮으면 baseline 위에 얹고, 줄을 채우는 개체(th==h)는 줄 상단
      // 수식은 제 기준선(높이 × baseLine%)을 줄 기준선에 맞춘다
      // 그림은 높이의 85% 가 기준선 위, 15% 는 아래(한컴 PDF: 기준선 2960 줄의 그림 2834·3276·3482 위가 줄 위 아래 551·175·0 — reflow 기준선 모델과 같다)
      // 그림자가 있으면 그림자가 번진 데까지 든 상자를 그렇게 얹는다
      const [above, below] = o.tag === "pic" ? shadowReach(o.el) : [0, 0]
      // 표는 그려질 높이(칸 글로 자란 실효 높이)로 얹는다 — reflow 가 그 높이로 줄을 짜는데 저장 sz 로 얹으면 자란 만큼 아래로 내려가
      // 위에 빈 자리가 생기고 뒤 문단과 겹쳤다(패치로 칸 글만 늘어난 표, sz 10601 → 그려진 표 20534)
      const eqAsc = o.tag === "equation" && Number(o.el.getAttribute("baseLine")) > 0 ? Math.round(o.height * Number(o.el.getAttribute("baseLine")) / 100) : o.tag === "pic" ? Math.round((above + o.height + below) * 0.85) - above
        : o.tag === "tbl" ? Math.max(o.height, measureTableHeight(o.el, ctx.extentMemo)) : o.height
      // 바깥 여백: 개체(+아래 여백)는 기준선 위에 얹되 줄 위 + 위 여백보다 위로는 안 간다(한컴 PDF: 줄을 채우는 인라인 표 = 줄 위 + outMargin 위)
      const iom = findChildByLocalName(o.el, "outMargin"), iomT = num(iom, "top"), iomB = num(iom, "bottom")
      // 표는 바깥 여백까지 든 높이의 85% 가 기준선 위다(reflow 기준선 모델과 같다 — 같은 판 한컴 PDF: 기준선 9841 줄에 나란한 인라인 표 11578·8452 중
      // 작은 표 위가 줄 위 아래 26.6pt = 9841 − 0.85 × 8452 + 140, 바닥을 기준선에 두면 13.9pt)
      const capX = captionExtra(o.el)
      const yTop = oy + plan.seg.vertpos + Math.max(iomT, o.tag === "tbl" && capX === 0 ? plan.seg.baseline - Math.round((eqAsc + iomT + iomB) * 0.85) + iomT : plan.seg.baseline - eqAsc - iomB - capX)
      drawObject(o, x, yTop, baseV, areaW, ctx, depth)
    } else {
      // 앵커 좌표는 첫 seg(baseV) 기준이므로 첫 seg 의 페이지에 귀속
      if (segPages && segPages[0] !== undefined) ctx.page = segPages[0]
      // 칸 안 개체가 쪽 영역 안으로 제한을 끄면(flowWithText 0) 칸을 벗어나 표를 담은 최상위 문단·본문 기준이다
      // (한컴 PDF: 칸 문단의 vertOffset 10436 그림이 본문 위 + 104.4pt·본문 왼쪽, 표는 그 그림 아래로 밀린 줄에)
      const posE = findChildByLocalName(o.el, "pos")
      if (depth > 0 && ctx.escOrigin && posE?.getAttribute("flowWithText") === "0" && (posE.getAttribute("vertRelTo") ?? "PARA") === "PARA") {
        const { x, y } = anchorObject(o, ctx.escOrigin.x, ctx.escOrigin.y, 0, ctx.escOrigin.w, ctx, undefined, 0)
        drawObject(o, x, y, baseV, areaW, ctx, depth)
        continue
      }
      // 다단 본문의 단·문단 기준 개체는 앵커 첫 줄이 든 단을 영역으로(한컴 PDF 실측: 오른쪽 단 문단의 CENTER 개체 = 오른쪽 단 + (단 폭 − 폭)/2 + 오프셋)
      let ax = ox, aw = areaW
      if (depth === 0 && ctx.cols && plans[0]) {
        const col = Math.floor((plans[0].seg.horzpos + 1) / (ctx.cols.w + ctx.cols.gap))
        ax = ox + col * (ctx.cols.w + ctx.cols.gap); aw = ctx.cols.w
      }
      // 문단 기준(horzRelTo PARA) 가로 위치는 문단 왼쪽·오른쪽 여백 안에서 잰다(같은 판 한컴 PDF: 왼쪽 여백 1500 문단의 표가 본문 왼쪽 + 15pt + 바깥 여백)
      if (findChildByLocalName(o.el, "pos")?.getAttribute("horzRelTo") === "PARA" && m.paraPrId != null) {
        const g = ctx.styles.paraGeom.get(m.paraPrId)
        if (g) { ax += g.marginLeft; aw -= g.marginLeft + g.marginRight }
      }
      // 어울림(SQUARE) 개체 위 = max(문단 위 + vertOffset, 앵커 줄 위) — reflow 의 zoneStart 와 같은 규칙
      let anchorLineV: number | undefined
      let anchorLineH = 0
      let anchorSeg: Seg | undefined
      let anchorK = -1
      plans.forEach((pl, k) => { if (pl.start <= o.index) { anchorLineV = pl.seg.vertpos; anchorLineH = pl.seg.textheight; anchorSeg = pl.seg; anchorK = k } })
      // 첫 줄이 개체 아래로 밀려 저장된 문단(줄이 문단 영역 위 + 위 간격보다 아래) — 글을 밀지 않는 개체는 문단 시작 기준
      let objBaseV = baseV
      const pTop = depth === 0 ? ctx.paraTops?.get(p) : undefined
      const wrapA = o.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM"
      const top0 = pTop ?? (depth > 0 && wrapA !== "TOP_AND_BOTTOM" ? cellParaTop(p, ctx.styles.paraGeom) : undefined)
      if (top0 !== undefined && wrapA !== "TOP_AND_BOTTOM") {
        const start = top0 + (m.paraPrId != null ? ctx.styles.paraGeom.get(m.paraPrId)?.spaceBefore ?? 0 : 0)
        if (baseV > start + 100) { objBaseV = start; if (anchorLineV === baseV) anchorLineV = start }
        // 칸 안 문단의 글 뒤·앞·어울림 개체는 위 간격 앞(칸 안 문단 영역 위)이 원점이다(같은 판 한컴 PDF: 위 간격 500 칸 문단의 vertOffset 0 글 뒤 그림이 줄보다 5pt 위)
        else if (depth > 0 && start > top0 && Math.abs(baseV - start) <= 100) { objBaseV = top0; if (anchorLineV === baseV) anchorLineV = top0 }
      }
      let stay = tbFloats < 2 && noInk
      // 제자리 줄 문단의 개체는 문단 영역 위(위 간격 앞)에 놓인다 — reflow 와 같다(한컴 PDF: 위 간격 1000 문단의 표가 줄보다 10pt 위)
      const sbA = m.paraPrId != null ? ctx.styles.paraGeom.get(m.paraPrId)?.spaceBefore ?? 0 : 0
      // 줄이 개체만큼 밀려 저장됐으면 제자리가 아니다 — 줄 자리에 두면 그림이 쪽 밖으로 밀려났다
      // 칸 안 문단은 칸 안 앞 문단 끝과 견준다(한컴 PDF: 칸 안 빈 문단 줄 31301 = 앞 문단 끝 7920 + 바깥 여백 + 표 23099 — 표는 줄 위)
      const flowTop = pTop ?? (depth > 0 ? cellParaTop(p, ctx.styles.paraGeom) : undefined)
      if (stay && wrapA === "TOP_AND_BOTTOM" && linePushedBy(o, anchorLineV ?? baseV, flowTop)) stay = false
      const leadA = wrapA === "TOP_AND_BOTTOM" ? spaceAboveLine(anchorLineV ?? baseV, sbA, flowTop, paraVertOffset(findChildByLocalName(o.el, "pos"))) : sbA
      // 앵커 줄이 다음 쪽 첫 줄로 넘어간 문단의 위아래 개체는 앞 쪽, 그 줄이 앞 쪽에 이어졌을 자리(앞 줄 끝 + 줄 간격)에 남는다
      // (한컴 PDF: 인라인 표 줄 64153 뒤 둘째 줄(저장 vertpos 0, 다음 쪽)에 앵커한 글상자가 앞 쪽 표 줄 아래 — 다음 쪽 줄 자리를 앞 쪽에 쓰면 쪽 맨 위)
      let carried: number | undefined
      /** 앞 쪽에 들지 않아 앵커 줄 쪽에 둘 개체의 쪽 */
      let ownPage: number | undefined
      if (segPages && anchorK > 0 && segPages[anchorK] !== segPages[0] && segPages[anchorK - 1] === segPages[0] && wrapA === "TOP_AND_BOTTOM" &&
        (findChildByLocalName(o.el, "pos")?.getAttribute("vertRelTo") ?? "PARA") === "PARA") {
        const s0 = plans[anchorK - 1].seg
        carried = s0.vertpos + s0.textheight + (s0.spacing ?? 0)
        // 앞 쪽 남은 자리에 개체(오프셋·바깥 여백·캡션 포함)가 들지 않으면 앞 쪽으로 끌어오지 않는다: 앵커 줄 쪽에서 그 쪽 맨 위를 문단 위로 본다
        // (한컴 PDF: 쪽을 넘긴 문단 10째 줄에 오프셋 8400 으로 앵커한 363pt 그림이 다음 쪽 본문 위 + 84pt. 앞 쪽에 두면 캡션까지 용지 밖)
        const posK = findChildByLocalName(o.el, "pos"), omK = findChildByLocalName(o.el, "outMargin")
        const need = paraVertOffset(posK) + num(omK, "top") + o.height + captionExtra(o.el) + num(omK, "bottom")
        if (carried + need > ctx.geom.BODY_H && need <= ctx.geom.BODY_H) { carried = undefined; ownPage = segPages[anchorK] }
      }
      const firstLine = anchorLineV === undefined || anchorLineV === baseV
      let { x, y } = anchorObject(o, ax, oy, objBaseV, aw, ctx, anchorLineV, stay ? leadA : false, (firstLine || wrapA === "SQUARE") && pTop !== undefined && pTop < baseV ? pTop : undefined, anchorLineH, firstLine ? leadA : 0,
        // 문단 중간 글자 앵커인데 첫 줄부터 앵커 줄만큼 좁게 저장됐으면 개체는 문단 위에 있다(같은 판 한컴 PDF: 둘째 줄 앵커 사진, 네 줄 모두 34602)
        lastInk >= o.index && !!anchorSeg && plans.length > 0 && plans[0].seg !== anchorSeg &&
          Math.abs(plans[0].seg.horzsize - anchorSeg.horzsize) <= 100 && anchorSeg.horzpos + anchorSeg.horzsize < aw - 1000 ? "top" : lastInk >= o.index ? "mid" : "end")
      if (carried !== undefined) {
        y = oy + carried + num(findChildByLocalName(o.el, "outMargin"), "top") + paraVertOffset(findChildByLocalName(o.el, "pos"))
      }
      if (ownPage !== undefined) {
        ctx.page = ownPage
        y = oy + num(findChildByLocalName(o.el, "outMargin"), "top") + paraVertOffset(findChildByLocalName(o.el, "pos"))
      }
      // 같은 문단의 위아래 배치 개체 둘 이상은 문단 영역 위부터 겹치지 않고 차례로 쌓인다 — reflow 와 같은 규칙
      // (한컴 PDF: 보도자료 머리 표 셋 3481·2797·12846 이 쪽 위부터 차례로, 첫 줄 20822 는 그 아래)
      // 칸 안 문단도 같다 — 문단 위는 칸 안 앞 문단 끝(같은 판 한컴 PDF: 칸 첫 문단의 vertOffset 2072·6986·17070 표 셋이 칸 위부터 그 자리에)
      let stackTop = depth === 0 ? pTop ?? 0 : cellParaTop(p, ctx.styles.paraGeom)
      if (tbFloats >= 2 && wrapA === "TOP_AND_BOTTOM" && stackTop !== undefined) {
        if (!tbStack) {
          // 문서 순서로, 가로로 겹치는 앞 개체 아래로만 쌓는다(stackedFloatTops — 쪽 앞 패스와 같은 자리)
          // (한컴 PDF: 겹침 허용 글상자 둘은 같은 자리에 겹친다, 옆에 나란한 개체(가로 오프셋 24181, 세로 −1630)는 제 오프셋 자리)
          const st = stackedFloatTops(m, ctx.extentMemo, depth > 0)
          tbStack = st.tops
          // 칸 안: 줄이 쌓은 개체 아래로 밀려 저장됐으면 문단 위 = 줄 − 쌓은 높이 — 앞 문단의 떠 있는 표가 칸 안 앞 문단 끝보다 아래로 뻗었다
          // (같은 판 PDF: 앞 문단 끝 1600, 줄 4532 − 쌓은 1700 = 2832 에 두 표)
          if (depth > 0 && st.bottoms.length) tbStackTop = Math.max(stackTop, baseV - maxOf(st.bottoms))
        }
        if (depth > 0 && tbStackTop !== undefined) stackTop = tbStackTop
        const st = tbStack.get(o.el)
        if (st !== undefined) y = oy + stackTop + st
      }
      const moved = ctx.objPlace?.get(o.el)
      if (moved) {
        const pg = ctx.page
        ctx.page = moved.page
        drawObject(o, x + (moved.dx ?? 0), moved.y, baseV, areaW, ctx, depth)
        ctx.page = pg
      } else drawObject(o, x, y, baseV, areaW, ctx, depth)
    }
  }
  if (paraRegionId) ctx.parentStack.pop()
}

/** hp:pos 기준계 해석 → 개체 좌상단 절대좌표 (tac=0) */
/** 칸 안 문단의 영역 위 — 앞 문단 끝 줄(vertpos + 높이 + 간격) + 앞 문단 아래 간격, 첫 문단은 0. 앞 문단 줄이 없으면 모른다.
 *  글을 밀지 않는 개체가 첫 줄을 덮어 줄이 개체 아래로 저장된 칸 문단도 개체는 문단 위 기준이다(한컴 PDF: 칸 안 글 뒤 앵커 그림 −80 이 칸 위에, 글 줄 2551 은 그 아래) */
export function cellParaTop(p: Element, geom: RenderStyles["paraGeom"]): number | undefined {
  let prev = p.previousSibling as Element | null
  while (prev && ln(prev) !== "p") prev = prev.previousSibling as Element | null
  if (!prev) return 0
  const lsa = findChildByLocalName(prev, "linesegarray")
  const segs = lsa ? elements(lsa).filter(e => ln(e) === "lineseg") : []
  if (!segs.length) return undefined
  const last = segs[segs.length - 1]
  return num(last, "vertpos") + num(last, "vertsize") + num(last, "spacing") + (geom.get(prev.getAttribute("paraPrIDRef") ?? "")?.spaceAfter ?? 0)
}


function drawObject(o: ParaObj, x: number, y: number, baseV: number, areaW: number, ctx: Ctx, depth: number): void {
  ctx.probe?.obj(o.el, ctx.pageBase + ctx.page)
  if (!o.inline && depth === 0 && ctx.paintJobs) {
    const wrap = o.el.getAttribute("textWrap")
    const layer = wrap === "BEHIND_TEXT" ? -1 : wrap === "IN_FRONT_OF_TEXT" ? 1 : 0
    const page = ctx.page, parents = [...ctx.parentStack], esc = ctx.escOrigin, flow = ctx.colFlow
    ctx.paintJobs.push({ page, layer, z: num(o.el, "zOrder"), body: !!ctx.bodyDx, draw: () => {
      ctx.page = page
      const saved = ctx.parentStack
      ctx.parentStack = parents
      ctx.escOrigin = esc
      ctx.colFlow = flow
      drawObject(o, x, y, baseV, areaW, ctx, depth)
      ctx.colFlow = undefined
      ctx.parentStack = saved
    } })
    return
  }
  if (depth === 0) ctx.hosts?.set(o.el, new Map([[ctx.page, y + o.height]]))
  // 캡션 — 위 캡션은 개체를 캡션 높이 + 간격만큼 내리고, 아래 캡션은 개체 바닥 + 간격에, 왼쪽·오른쪽은 옆에 그린다
  const cap = captionOf(o.el), under = !!cap && !/^(TOP|LEFT|RIGHT)$/.test(cap.side)
  const caption = (cx: number, cy: number): void => { for (const cp of elements(cap!.sub)) if (ln(cp) === "p") drawPara(cp, cx, cy, cap!.width, ctx, depth + 1) }
  if (cap?.side === "TOP") { caption(x, y); y += cap.h + cap.gap }
  else if (cap?.side === "LEFT") { caption(x, y); x += cap.width + cap.gap }
  else if (cap?.side === "RIGHT") caption(x + o.width + cap.gap, y)
  else if (cap && o.tag !== "tbl") caption(x, y + o.height + cap.gap)
  if (o.tag === "tbl") {
    const end = ctx.draw.table(o.el, x, y, ctx, depth + 1), page = ctx.page
    // 쪽이나 단을 넘은 표의 아래 캡션은 표가 끝난 쪽의 마지막 행 아래다(rhwp hwpspec 20쪽 "표 6 제어 문자")
    if (end && under) { ctx.page = end.page; caption(x + end.dx, end.y + cap.gap); ctx.page = page }
    else if (under) caption(x, y + Math.max(o.height, measureTableHeight(o.el, ctx.extentMemo)) + cap.gap)
  } else if (o.tag === "pic") ctx.draw.pic(o.el, x, y, ctx)
  else if (o.tag === "container") {
    if (drawGroupByMatrix(o, x, y, baseV, areaW, ctx, depth)) return
    // 그리기개체 묶음(행렬 없음 — HWP5 장면) — 자식 개체를 컨테이너 원점 기준으로 재귀 배치
    for (const ch of elements(o.el)) {
      const tag = ln(ch)
      if (!OBJ_TAGS.has(tag)) continue
      const sz = findChildByLocalName(ch, "sz")
      const off = findChildByLocalName(ch, "offset")
      const sub: ParaObj = { el: ch, tag, index: 0, inline: true, width: num(sz, "width"), height: num(sz, "height"), omL: 0, omR: 0 }
      drawObject(sub, x + num(off, "x"), y + num(off, "y"), baseV, areaW, ctx, depth + 1)
    }
  } else if (o.tag === "equation") {
    // 수식 — 수식 조판 대신 스크립트를 한 줄 유니코드 글(a/b·√·첨자)로 상자 폭에 맞춰 그린다. 기준선 = 상자 위 + 높이 × baseLine%
    const script = findChildByLocalName(o.el, "script")?.textContent ?? ""
    const latex = script ? hwpEquationToLatex(script) : ""
    const text = latex ? latexToPlain(latex) : ""
    const frac = text && o.width > 0 && o.height > 0 ? layoutFractions(latex) : null
    if (frac) {
      // 분수가 든 수식 — 분자·가로선·분모로 쌓아 상자에 맞춘다(배율은 폭·높이 가운데 작은 쪽, 기준선은 상자의 baseLine)
      const bl = Number(o.el.getAttribute("baseLine")), size = num(o.el, "baseUnit", 1000)
      const k = Math.min(o.width / (frac.w * size), o.height / ((frac.a + frac.d) * size)), em = size * Math.max(0.5, Math.min(1.5, k))
      const by = y + Math.round(o.height * (Number.isFinite(bl) && bl > 0 ? bl / 100 : frac.a / (frac.a + frac.d)))
      const x0 = x + Math.max(0, (o.width - frac.w * em) / 2)
      // 글색은 #RRGGBB 만(docColor). 칠 속성에 url(…) 이 그대로 나가면 쪽 SVG 를 연 브라우저가 바깥 주소를 받아 간다
      const color = docColor(o.el.getAttribute("textColor")), fill = color && color !== "#000000" ? escapeXml(color) : null
      for (const op of frac.ops) {
        const ox = x0 + op.x * em, oy = by - op.y * em
        if (op.rule) emit(ctx, `<line x1="${pt(ox)}" y1="${pt(oy)}" x2="${pt(ox + op.rule * em)}" y2="${pt(oy)}" stroke="${fill ?? "#000"}" stroke-width="${pt(em * 0.05)}"/>`)
        else if (op.text) {
          emit(ctx, `<text x="${pt(ox)}" y="${pt(oy)}" font-size="${pt(em)}" font-family="'Times New Roman','HCR Batang','Noto Serif KR',serif"${fill ? ` fill="${fill}"` : ""}>${escapeXml(op.text)}</text>`)
          ctx.stats.texts++
        }
      }
    } else if (text && o.width > 0) {
      const bl = Number(o.el.getAttribute("baseLine")), size = num(o.el, "baseUnit", 1000)
      const by = y + Math.round(o.height * (Number.isFinite(bl) && bl > 0 ? bl / 100 : 0.85))
      const color = docColor(o.el.getAttribute("textColor"))
      const attrs = [`x="${pt(x)}"`, `y="${pt(by)}"`, `font-size="${pt(size)}"`, `font-family="'Times New Roman','HCR Batang','Noto Serif KR',serif"`]
      if ([...text].length > 1) attrs.push(`textLength="${pt(o.width)}"`, `lengthAdjust="spacingAndGlyphs"`)
      if (color && color !== "#000000") attrs.push(`fill="${escapeXml(color)}"`)
      emit(ctx, `<text ${attrs.join(" ")}>${escapeXml(text)}</text>`)
      ctx.stats.texts++
    }
  } else if (SHAPE_TAGS.has(o.tag)) {
    drawShape(o, x, y, ctx, depth)
  } else if (FORM_TAGS.has(o.tag)) {
    const { svg, label } = formDrawing(o, x, y, ctx.styles.charPr)
    if (svg) emit(ctx, svg)
    if (!label) return
    if (label.clip) {
      const cid = `cclip${ctx.defs.length}`, [cx, cy, cw, ch] = label.clip.map(pt)
      ctx.defs.push(`<clipPath id="${cid}"><rect x="${cx}" y="${cy}" width="${cw}" height="${ch}"/></clipPath>`)
      emit(ctx, `<g clip-path="url(#${cid})">`)
    }
    drawText(ctx, label.text, label.x, label.y, label.st)
    if (label.clip) emit(ctx, "</g>")
  } else {
    warnOnce(ctx, `shape:${o.tag}`, `개체(${o.tag}) 렌더 미지원 — 생략`)
  }
}

/**
 * 묶음(hp:container) — 안쪽 개체마다 renderingInfo 행렬로 원본 좌표를 최상위 묶음 상자에 놓는다(배율·회전·중첩 묶음 한 번에).
 * 최상위 묶음 자기 행렬이 그리는 상자를 묶음 자리(x, y)에 맞춘다. 종전엔 offset 만 더해 배율 묶음(지도·도식)의 그림이 작게,
 * 곡선·도형이 엉뚱한 자리에 크게 그려졌다(#116). 행렬 없는 묶음(HWP5 장면)은 false — 종전 offset 경로
 */
function drawGroupByMatrix(o: ParaObj, x: number, y: number, baseV: number, areaW: number, ctx: Ctx, depth: number): boolean {
  const top = renderingMatrix(o.el)
  const leaves: Array<[Element, [number, number]]> = []
  const collect = (el: Element, up?: [number, number]): boolean => {
    const flips = flipSigns(el, up)
    for (const ch of elements(el)) {
      const tag = ln(ch)
      if (!OBJ_TAGS.has(tag)) continue
      if (tag === "container") { if (!collect(ch, flips)) return false }
      else if (renderingMatrix(ch)) leaves.push([ch, flips])
      else return false
    }
    return true
  }
  if (!top || !collect(o.el)) return false
  const org = findChildByLocalName(o.el, "orgSz")
  const box = rotatedBounds({ x: 0, y: 0, w: num(org, "width"), h: num(org, "height") }, [top])
  const base: Affine = [1, 0, 0, 1, x - box.x, y - box.y]
  for (const [leaf, flips] of leaves) {
    const m = mulAffine(base, renderingMatrix(leaf)!)
    const tag = ln(leaf), lorg = findChildByLocalName(leaf, "orgSz")
    const w = num(lorg, "width") || num(findChildByLocalName(leaf, "curSz"), "width")
    const h = num(lorg, "height") || num(findChildByLocalName(leaf, "curSz"), "height")
    const sub: ParaObj = { el: leaf, tag, index: 0, inline: true, width: w, height: h, omL: 0, omR: 0 }
    // 도형은 배율을 곱한 틀에 바로 그린다: 선 굵기·글은 묶음 배율을 받지 않는다
    if (SHAPE_TAGS.has(tag)) { drawShape(sub, 0, 0, ctx, depth + 1, m, flips); continue }
    ctx.regionRotations.push(m)
    emit(ctx, `<g transform="matrix(${m.slice(0, 4).map(v => Math.round(v * 1e6) / 1e6).join(" ")} ${pt(m[4])} ${pt(m[5])})">`)
    if (tag === "pic") ctx.draw.picFrame(leaf, 0, 0, w, h, "", ctx)
    else drawObject(sub, 0, 0, baseV, areaW, ctx, depth + 1)
    emit(ctx, "</g>")
    ctx.regionRotations.pop()
  }
  return true
}

// ─── 그리기 도형 ───────────────────────────────────
/** page·up: 묶음 안 도형의 원본 → 쪽 행렬과 그 묶음들의 뒤집기(shapeFrame) */
function drawShape(o: ParaObj, x: number, y: number, ctx: Ctx, depth: number, page?: Affine, up?: [number, number]): void {
  const geometry = shapeFrame(o, x, y, page, up)
  // Transform original corners through every ancestor and this shape's rotation
  // before bounding once. An intermediate axis-aligned box inflates nested crops.
  const b = geometry
  if (geometry.rotation) ctx.regionRotations.push(geometry.rotation)
  ctx.stats.shapes++
  const shapeId = ctx.regions.add("shape", bboxOf(ctx, b.x, b.y, b.w, b.h), { parentId: parentId(ctx) })
  emit(ctx, regionOpenTag(shapeId, "shape", pageNo(ctx)))
  ctx.parentStack.push(shapeId)
  if (geometry.transform) emit(ctx, `<g transform="${geometry.transform}">`)
  emit(ctx, shapeSvg(o, geometry, ctx.paint))
  const dt = findChildByLocalName(o.el, "drawText")
  const sub = dt ? findChildByLocalName(dt, "subList") : null
  // 글은 틀 자리에서(돌린 도형은 외접 상자 안으로 옮긴 틀). 글 줄 배치(lineseg)는 묶음 배율 뒤 단위라 틀 좌표에 그대로 맞는다
  // (한컴: 묶음 크기를 바꿔도 글자 크기는 그대로)
  if (sub) {
    // 글상자 안 여백(drawText textMargin) — 글은 틀 안쪽 여백만큼 들어간 자리에서(한컴 PDF: 여백 283 글상자의 로고 표 x = 틀 + 2.83pt)
    const tm = dt ? findChildByLocalName(dt, "textMargin") : null
    const mL = num(tm, "left"), mR = num(tm, "right"), mT = num(tm, "top"), mB = num(tm, "bottom")
    // 글상자 세로 정렬(subList vertAlign) — 칸과 같이 안쪽 높이에서 내용 높이를 뺀 나머지의 절반(가운데)·전부(아래)만큼 내린다
    // (한컴 PDF: 안쪽 6804 에 내용 5860 인 가운데 정렬 글상자의 글이 4.7pt 아래)
    const va = sub.getAttribute("vertAlign") ?? "TOP"
    let yoff = 0
    // 내용 높이는 떠 있는 개체의 바닥까지다(rhwp textbox_stored_center_front_v0 한컴 PDF: 안쪽 29434 에 표 바닥 12635 인 글상자의 글이 84.0pt 아래)
    if (va === "CENTER" || va === "BOTTOM") {
      const extent = cellContentExtent({ el: dt!, ca: 0, ra: 0, cs: 1, rs: 1, w: 0, h: 0, bfId: null, sub, marginL: 0, marginR: 0, marginT: 0, marginB: 0 }, ctx.extentMemo)
      const free = geometry.h - mT - mB - extent
      yoff = Math.max(0, va === "CENTER" ? free / 2 : free)
    }
    // 안 여백·세로 정렬 몫은 묶음 배율을 받지 않는다
    // (한컴 PDF: 세로 3.68배로 늘린 묶음 글상자의 글이 안 위 여백 283 만큼만 아래, 배율을 곱하면 7.8pt 더 내려갔다)
    for (const p of elements(sub)) if (ln(p) === "p") drawPara(p, geometry.x + mL, geometry.y + mT + yoff, geometry.w - mL - mR, ctx, depth + 1)
  }
  if (geometry.rotation) ctx.regionRotations.pop()
  if (geometry.transform) emit(ctx, "</g>")
  ctx.parentStack.pop()
  emit(ctx, "</g>")
}
