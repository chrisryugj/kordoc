/** 떠 있는 개체의 기준계와 문단 원점 해석. 그리기 문맥에서 필요한 기하만 받는다. */
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import type { RenderStyles } from "./head-styles.js"
import { ln, elements, num, columnAt, columnLeft, columnWidth, measureTableHeight, captionExtra, captionOf, type ParaObj, type ParaModel, type Seg, type ExtentMemo } from "./para-model.js"
import { maxOf } from "./layout.js"

interface AnchorContext {
  geom: { PW: number; PH: number; ML: number; MT: number; BODY_W: number; BODY_H: number }
  extentMemo: ExtentMemo
  bodyDx?: (page: number) => number
  page: number
  /** 용지 기준(PAPER) 개체가 재는 상자. 머리말·꼬리말을 그릴 때만 그 영역이고, 없으면 용지 */
  paper?: { x: number; y: number; w: number; h: number }
}

/**
 * 문단 기준 개체의 세로 오프셋. 위로 올린 오프셋(부호 없는 32비트로 저장된 음수)은 쪽 영역 안으로 제한한 개체(flowWithText 1·생략)만
 * 문단 위에서 멈춘다(꼬리말 글상자 −12126 이 꼬리말 위 121pt 로 뜨던 것). 제한을 끈 개체(flowWithText 0)는 오프셋대로 문단 위로 올라간다
 * (#389 글 앞 로고 −2967 이 제목을 덮던 것. 한컴 PDF: 글 앞 글상자 −1346 이 문단 위 13.5pt, 위아래 표 −18 아래 글이 0.18pt 위. 칸 안에서도
 * 제한을 끈 개체는 칸을 벗어난다)
 */
export function paraVertOffset(pos: Element | null): number {
  const vo = num(pos, "vertOffset")
  return pos?.getAttribute("flowWithText") === "0" ? vo : Math.max(0, vo)
}

/** 글을 밀지 않는 문단 기준 개체(글 앞·글 뒤)인가 */
export const isOverText = (el: Element): boolean =>
  /^(IN_FRONT_OF_TEXT|BEHIND_TEXT)$/.test(el.getAttribute("textWrap") ?? "") && (findChildByLocalName(el, "pos")?.getAttribute("vertRelTo") ?? "PARA") === "PARA"

/**
 * 글을 밀지 않는 문단 기준 개체의 세로 기준(줄 vertpos 좌표): 개체 글자가 든 줄 k 의 위, 첫 줄이면 거기서 위 간격만큼 위(문단 영역 위 areaTop 까지).
 * 그 줄이 위아래 배치 개체에 밀렸으면 쪽 영역 제한을 끈(flowWithText 0, free) 개체는 밀린 자리, 켠 개체는 밀리기 전 자리가 기준이다.
 * 칸 안에서 제한을 끈 개체는 표 글자가 든 최상위 문단의 줄로 같은 셈을 한다.
 * 한글 맥 12.30 화면: 위 간격 20pt 문단의 개체는 문단 영역 위, 둘째 줄 개체는 뒤에 글이 있어도 둘째 줄 위. 위아래 그림에 밀린 줄에서는 제한을 끈 개체만
 * 밀린 줄 위고, 문단 안 차례는 상관없다
 */
export function overTextOrigin(m: ParaModel, k: number, areaTop: number | undefined, spaceBefore: number, free: boolean): number {
  const v = m.segs[k].vertpos, prev = m.segs[k - 1]
  // 새 쪽·새 단 첫 줄은 areaTop 이 앞 쪽·앞 단 끝이라 줄보다 아래다: 쓰지 않는다
  const top = areaTop !== undefined && areaTop <= v ? areaTop : undefined
  if (!prev) return free ? Math.max(top ?? 0, v - spaceBefore) : top ?? Math.max(0, v - spaceBefore)
  const end = prev.vertpos + prev.textheight + (prev.spacing ?? 0)
  return free || v < prev.vertpos ? v : Math.min(v, end)
}

/**
 * 앞에 놓인 개체 가운데 가로로 겹치는 것의 바닥 최댓값(없으면 init). 가로 범위가 같은 개체는 한 칸(바닥 최댓값)으로 모아, 같은 자리 개체가
 * 이어지는 문단(한 문단 떠 있는 표 1만6천 개)에서 개체 수의 제곱으로 늘지 않는다. 결과는 앞 개체를 모두 훑는 셈과 같다
 */
function rangeFloors(): { below: (x0: number, x1: number, init: number) => number; add: (x0: number, x1: number, bottom: number) => void } {
  const byRange = new Map<string, { x0: number; x1: number; bottom: number }>()
  return {
    below: (x0, x1, init) => {
      let m = init
      for (const r of byRange.values()) if (r.x0 < x1 && x0 < r.x1 && r.bottom > m) m = r.bottom
      return m
    },
    add: (x0, x1, bottom) => {
      const key = `${x0},${x1}`, r = byRange.get(key)
      if (!r) byRange.set(key, { x0, x1, bottom })
      else if (bottom > r.bottom) r.bottom = bottom
    },
  }
}

const wrapOf = (q: ParaObj): string => q.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM"
/** 개체가 차지하는 가로 범위(바깥 여백 포함, 가로 오프셋 기준) */
const spanX = (q: ParaObj): [number, number] => {
  const om = findChildByLocalName(q.el, "outMargin"), x0 = num(findChildByLocalName(q.el, "pos"), "horzOffset")
  return [x0, x0 + num(om, "left") + q.width + num(om, "right")]
}

/**
 * 본문 문단의 위아래 배치 개체와 가로로 겹치는 어울림 개체(문단 기준, 겹침 금지). 배치가 달라도 서로 겹치지 않으므로 위아래 배치 개체와 함께 쌓는다
 * (rhwp issue9038 sme_announcement 한컴 2020 PDF 17~24쪽: 한 문단의 18행 어울림 표가 23쪽에서 끝나고 9행 위아래 배치 표는 24쪽 맨 위. 두 표를 같은
 * 쪽에 겹쳐 그리고 24쪽이 비었다)
 */
export function squareInStack(m: ParaModel): ParaObj[] {
  const own = m.objs.filter(q => {
    const pos = findChildByLocalName(q.el, "pos")
    return !q.inline && pos?.getAttribute("allowOverlap") === "0" && (pos.getAttribute("vertRelTo") ?? "PARA") === "PARA"
  })
  const tb = own.filter(q => wrapOf(q) === "TOP_AND_BOTTOM").map(spanX)
  return tb.length ? own.filter(q => wrapOf(q) === "SQUARE" && (([a, b]) => tb.some(([x0, x1]) => a < x1 && x0 < b))(spanX(q))) : []
}

/**
 * 같은 문단의 위아래 배치 개체 둘 이상은 문단 영역 위부터 겹치지 않고 차례로 쌓인다 — 개체마다 문단 위에서 잰 자리(바깥 위 여백 포함)와 바닥.
 * 문서 순서(앵커 글자 순)로, 가로로 겹치는 앞 개체 아래로만 쌓는다(옆에 나란한 개체는 제 오프셋 자리). 겹침 허용(allowOverlap=1) 개체는 쌓지 않는다.
 * 칸 안(cell)에선 위로 올린 오프셋이 문단 위에서 멈춘다. 본문에서는 가로로 겹치는 어울림 개체도 함께 쌓는다(squareInStack). 쌓을 개체가 둘 미만이면 빈 목록
 */
export function stackedFloatTops(m: ParaModel, memo: ExtentMemo, cell = false): { tops: Map<Element, number>; bottoms: number[]; objs: ParaObj[] } {
  const tops = new Map<Element, number>(), bottoms: number[] = [], objs: ParaObj[] = []
  const placed = rangeFloors()
  const stackable = m.objs.filter(q => !q.inline && (q.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") === "TOP_AND_BOTTOM" && (findChildByLocalName(q.el, "pos")?.getAttribute("vertRelTo") ?? "PARA") === "PARA" && findChildByLocalName(q.el, "pos")?.getAttribute("allowOverlap") !== "1")
  if (!cell) stackable.push(...squareInStack(m))
  for (const q of stackable.length >= 2 ? stackable.sort((a, b) => a.index - b.index) : []) {
    const posQ = findChildByLocalName(q.el, "pos"), omQ = findChildByLocalName(q.el, "outMargin"), raw = wrapOf(q) === "SQUARE" ? paraVertOffset(posQ) : num(posQ, "vertOffset")
    const [x0, x1] = spanX(q)
    // 쪽 영역 제한을 끈(flowWithText="0") 개체는 쌓지 않고 제 오프셋 자리다(rhwp issue1510 coanchored_float_tables 한컴 2020 PDF: 한 문단의 표 B(오프셋
    // −2000)·C(0)가 위에서 겹치고 A(16996)는 제자리. 쌓으면 셋이 차례로 내려갔다)
    const below = posQ?.getAttribute("flowWithText") === "0" ? Number.NEGATIVE_INFINITY : placed.below(x0, x1, 0)
    const top = Math.max(below, cell ? Math.max(0, raw) : raw)
    tops.set(q.el, top + num(omQ, "top"))
    const bottom = top + num(omQ, "top") + (q.tag === "tbl" ? Math.max(q.height, measureTableHeight(q.el, memo)) : q.height) + num(omQ, "bottom")
    placed.add(x0, x1, bottom); bottoms.push(bottom); objs.push(q)
  }
  return { tops, bottoms, objs }
}

/**
 * 본문 문단의 쌓인 위아래 배치 개체(stackedFloatTops)를 쪽에 흘린 자리. 개체마다 앵커 쪽에서 센 쪽 차이·본문 로컬 위(바깥 위 여백 뒤)·표가 거기서 넘는 쪽(span).
 * paraTop = 앞 줄 끝으로 잰 문단 위, floor = 같은 쪽 앞 문단 위아래 배치 표 바닥(모르면 0), lineV = 첫 줄 자리, limit(el, page) = 표 el 이 그 쪽에서 내려갈 수 있는 바닥(본문 높이 − 각주 영역). span(el, y, page) 는 표가 page 쪽 본문 로컬 y 에서 시작할 때 넘는 쪽 수와 끝(본문 로컬).
 * floorAhead = 앞 문단 위아래 배치 표가 앵커 쪽 뒤 쪽에서 끝났을 때 그 쪽 차이와 바닥.
 * - 문단 위: 앞 문단의 떠 있는 표가 제 줄 끝보다 아래로 뻗었으면 문단 위는 그 표 아래다. 한컴은 줄을 앵커 쪽에 든 쌓인 개체 아래에 저장하니
 *   줄 − 앞에서 k 개 쌓은 높이가 앞 표 바닥(floor, 앞 줄 끝보다 아래일 때)과 맞고, k 번째 다음 개체가 그 아래 남은 자리에 안 들면(또는 다 쌓았으면)
 *   그 자리가 문단 위다(#399 제안요청서 한컴 저장본: PER-004 표 제자리 줄 31015 아래 문단의 표 셋 중 PER-005 만 앵커 쪽, 줄 72305 = 표 바닥 52062
 *   + PER-005 20243. 앞 줄 끝 33267 에서 쌓아 PER-004 위에 겹쳐 그렸다). k = 0 이면 첫 개체부터 남은 자리에 안 들어 줄만 앵커 쪽 바닥에 남은 것이다
 *   (한컴 PDF: 연구 노트 끝 문단 줄 76450 = 앞 문단 표 바닥, 표 셋 모두 2쪽 맨 위부터). 맞는 k 가 없으면 앞 줄 끝(한컴 PDF: 외교부 인사 보도자료 끝
 *   문단의 표 둘은 앞 줄 끝부터, 줄 67819 = 둘 바닥. 맞는지 보지 않고 앞 표 하나만 앵커 쪽으로 보면 둘째 표를 다음 쪽으로 넘긴다), 다만 앞 표 바닥 위로는 쌓지 않는다
 * - 앞 개체 아래 남은 자리에 안 드는 뒤 표는 다음 쪽 맨 위(바깥 위 여백 뒤, coAnchoredFollower 와 같다), 그 뒤 개체는 그 쪽에서 그 표 아래로 이어 쌓는다.
 *   쪽을 넘는 표 뒤 개체는 표가 끝난 쪽에서 표 아래로(같은 판: PER-006 은 다음 쪽 맨 위, PER-007 은 그 아래, 뒤 빈 문단 줄 58658 = 두 표 바닥.
 *   종전엔 두 표를 다음 쪽 맨 위에 겹쳐 그렸다). rhwp 쪽 나눔(MIT)도 같은 문단의 표를 흐름 높이에 차례로 쌓아 쪽을 넘긴다
 * - 첫 개체부터 안 드는데 갈리지 않는 표면 본문보다 조금 커도 다음 쪽 맨 위다(입법예고문 42565 한컴 PDF 9·10쪽: 글자처럼 놓은 표 39057 뒤에 앵커한
 *   21행 표 44240 이 본문 43258 을 넘지만 10쪽 맨 위에 통째로, 뒤 표 둘은 11·12쪽. 9쪽에 앞 표와 겹쳐 그렸다)
 * 쌓을 개체가 둘 미만이면 빈 목록
 */
export function flowStackedFloats(m: ParaModel, memo: ExtentMemo, paraTop: number, floor: number, lineV: number, limit: (el: Element, page: number) => number,
  span: (el: Element, y: number, page: number) => { pages: number; endY: number }, floorAhead?: { pages: number; y: number }): Map<Element, { page: number; y: number; pages: number; endY: number }> {
  const out = new Map<Element, { page: number; y: number; pages: number; endY: number }>()
  const { tops, bottoms, objs } = stackedFloatTops(m, memo)
  if (objs.length < 2) return out
  const whole = (k: number): number => bottoms[k] - (tops.get(objs[k].el)! - num(findChildByLocalName(objs[k].el, "outMargin"), "top"))
  let top0 = paraTop
  /** 줄과 맞춘 앵커 쪽 개체 수(0 이면 첫 개체도 다음 쪽) */
  let onPage = -1
  const target = Math.max(paraTop, floor)
  for (let k = objs.length; k >= 0; k--) {
    const cand = lineV - (k > 0 ? bottoms[k - 1] : 0)
    if (Math.abs(cand - target) > 100) continue
    if (k === objs.length || lineV + whole(k) > limit(objs[k].el, 0)) { top0 = Math.max(paraTop, cand); onPage = k; break }
  }
  // 줄과 맞지 않아도 앞 표 바닥 위로는 쌓지 않는다(겹침 금지 개체는 앞 개체와 겹치지 않는다). 거기서 첫 개체가 안 들면 다음 쪽
  if (onPage < 0 && floor > paraTop + 100) { top0 = floor; onPage = 0 }
  /** 쌓은 자리(문단 위 기준)에서 지금 쪽 본문 위까지 */
  let page = 0, shift = -top0
  // 앞 문단의 위아래 배치 표가 앵커 쪽 뒤 쪽에서 끝났으면 그 바닥부터 쌓는다. 흐름은 앞 개체 위로 되돌아가지 않는다(rhwp 쪽 나눔도 흐름 높이에 차례로 쌓는다.
  // 앞 문단 쌓인 표가 다음 쪽으로 넘어간 뒤 쪽 바닥 아래 78050 에 줄을 둔 저장본: 그 문단 표 셋을 앞 표 셋과 같은 쪽에 겹쳐 그렸다)
  if (floorAhead && floorAhead.pages > 0) { page = floorAhead.pages; shift = -floorAhead.y; onPage = 0 }
  /** 밀리지 않은 첫 줄에 글자처럼 놓은 개체가 첫 개체 앞에 있나: 쪽 맨 위라도 그 줄이 자리를 차지한다 */
  const inlineAhead = Math.abs(lineV - paraTop) <= 100 && m.objs.some(q => q.inline && q.index < objs[0].index)
  objs.forEach((q, k) => {
    const omT = num(findChildByLocalName(q.el, "outMargin"), "top"), omB = num(findChildByLocalName(q.el, "outMargin"), "bottom")
    let y = tops.get(q.el)! - shift
    if ((k > 0 || (onPage === 0 && (whole(0) <= limit(q.el, page + 1) || span(q.el, y, page).pages === 0))) && q.tag === "tbl" && bottoms[k] - shift > limit(q.el, page) && (y - omT > 0 || (k === 0 && inlineAhead))) { page++; shift = tops.get(q.el)! - omT; y = omT }
    const sp = q.tag === "tbl" ? span(q.el, y, page) : { pages: 0, endY: y + q.height }
    out.set(q.el, { page, y, pages: sp.pages, endY: sp.endY })
    if (sp.pages > 0) { page += sp.pages; shift = bottoms[k] - (sp.endY + omB) }
  })
  return out
}

/**
 * 글 없는 문단(위아래 개체 하나)의 줄이 개체에 밀려 저장됐는가 — 줄 = 문단 영역 위 + 바깥 위 + 저장 높이 + 바깥 아래.
 * 그런 줄은 제자리가 아니라 밀어내기 규칙을 따른다(한컴 저장본: 빈 문단 줄 68081 = 앞 문단 끝 7365 + 그림 60716)
 */
export function linePushedBy(o: ParaObj, lineV: number, paraTop: number | undefined): boolean {
  if (paraTop === undefined) return false
  const om = findChildByLocalName(o.el, "outMargin")
  // 문단 기준 아래 오프셋도 개체 몫이다(한컴 저장본: vertOffset 750 표에 밀린 빈 문단 줄 33738 = 앞 문단 끝 29540 + 750 + 바깥 여백 + 표 2882)
  const pos = findChildByLocalName(o.el, "pos")
  const vo = (pos?.getAttribute("vertRelTo") ?? "PARA") === "PARA" ? paraVertOffset(pos) : 0
  // 그림의 위·아래 캡션도 개체 몫이다(한컴 저장본: 아래 캡션 그림에 밀린 쪽 첫 줄 39136 = 바깥 위 852 + 그림 35580 + 바깥 아래 852 + 캡션 줄 1000 + 간격 852).
  // 표는 캡션 몫까지 더한 값과 줄이 맞을 때만 더한다(tableCaptionPush)
  const cap = o.tag === "pic" ? captionExtra(o.el) : 0
  return Math.abs(lineV - (vo + num(om, "top") + o.height + cap + num(om, "bottom")) - paraTop) <= 10 || tableCaptionPush(o, lineV, paraTop) > 0
}

/**
 * 표 위·아래 캡션 몫(캡션 줄 + 간격): 글 없는 문단 줄이 그 몫까지 더해 표에 밀려 저장됐을 때만, 아니면 0. 밀린 줄에서 표 자리를 되짚을 때 뺀다
 * (rhwp issue9833 농업 직업교육 보고서 한컴 2020 PDF 291쪽: 쪽 나누기 빈 문단 줄 37636 = 바깥 위 141 + 위 캡션 3100 + 표 34254 + 바깥 아래 141, 표는
 * 쪽 맨 위. 캡션 몫을 빼고 보면 줄 아래에 표를 그려 다음 쪽으로 넘쳤다. 아래 캡션도 같다: issue9817 성남 교통계획 한컴 2020 PDF 9쪽 빈 문단 줄
 * 65916 = 앞 문단 끝 42480 + 문단 기준 아래 225 + 바깥 위 141 + 표 21079 + 아래 캡션 1850 + 바깥 아래 141, 표는 앞 문단 바로 아래)
 */
export function tableCaptionPush(o: ParaObj, lineV: number, paraTop: number | undefined): number {
  if (paraTop === undefined || o.tag !== "tbl") return 0
  const capT = captionOf(o.el)
  if (!capT || (capT.side !== "TOP" && capT.side !== "BOTTOM")) return 0
  const om = findChildByLocalName(o.el, "outMargin"), pos = findChildByLocalName(o.el, "pos")
  const vo = (pos?.getAttribute("vertRelTo") ?? "PARA") === "PARA" ? paraVertOffset(pos) : 0
  const base = vo + num(om, "top") + o.height + num(om, "bottom")
  return Math.abs(lineV - base - paraTop) > 10 && Math.abs(lineV - (base + capT.h + capT.gap) - paraTop) <= 10 ? capT.h + capT.gap : 0
}

/**
 * 글 있는 문단의 위아래 배치 개체가 저장 줄 바로 위가 아니라 문단 위에 놓이나. 줄에서 제 높이를 빼 되짚은 자리(pushed)가 맞지 않는 두 경우다.
 * - 줄이 밀리지 않고 문단 위 제자리에 저장됐는데 줄과 겹칠 개체가 본문 아래 끝에 들지 않는다: 개체만 다음 쪽으로 갔다(rhwp issue8485 police_university_plan 한컴 2020 PDF
 *   50·51쪽: 줄 49827 = 앞 문단 끝, 표 6257 은 51쪽 맨 위, 뒤 문단 첫 줄 6257. 줄 위 43570 에 두어 앞 표와 겹쳤다)
 * - 같은 문단의 더 아래까지 뻗은 어울림 개체가 줄을 밀었다(rhwp issue6870 repro_floating_table 한컴 PDF 1쪽: 표 3700 은 문단 위, 줄 39759 는 오프셋 4937 의
 *   46행 어울림 표 아래. 줄 위에 두어 그 표 위에 겹쳤다)
 * 오프셋이 줄 높이(lineH) 이상인 개체는 줄 아래라 줄을 밀지 않으므로 첫 경우가 아니다
 */
export function atParaTop(o: ParaObj, m: ParaModel, lineV: number, lineH: number, paraTop: number | undefined, spaceBefore: number, bodyH: number): boolean {
  if (paraTop === undefined || wrapOf(o) !== "TOP_AND_BOTTOM") return false
  /** 문단 위에서 잰 개체 바닥(바깥 여백까지) */
  const reach = (q: ParaObj): number => {
    const om = findChildByLocalName(q.el, "outMargin")
    return paraVertOffset(findChildByLocalName(q.el, "pos")) + num(om, "top") + q.height + num(om, "bottom")
  }
  const own = reach(o), up = lineV - own - paraTop
  if (up < -100) return Math.abs(lineV - paraTop - spaceBefore) <= 10 && paraTop + own > bodyH && paraVertOffset(findChildByLocalName(o.el, "pos")) + num(findChildByLocalName(o.el, "outMargin"), "top") < lineH
  return up > 100 && m.objs.some(q => q !== o && !q.inline && wrapOf(q) === "SQUARE" && (findChildByLocalName(q.el, "pos")?.getAttribute("vertRelTo") ?? "PARA") === "PARA" && reach(q) > own)
}

/**
 * 위아래 배치 개체 자리를 구할 때 앵커 줄에서 뺄 몫. 문단 영역 위는 줄 − 위 간격이고 개체는 거기서 세로 오프셋만큼 아래다. 앞 표의 바닥에 밀려 저장된
 * 줄은 그 바닥이 줄 자리라, 개체는 앞 표와 겹치지 않게 줄 자리까지만 올라간다(오프셋이 위 간격보다 작으면 줄 자리).
 * hwpspec 한컴 2020 PDF 의 아래 캡션 표 107개(오프셋 0): 앞 문단 끝에 이어진 72개는 줄 − 위 간격 500, 앞 표 바닥에 밀린 35개는 줄 자리.
 * rhwp issue9817 156488864 한컴 PDF: 앞 표 바닥 20384 에 밀린 줄, 오프셋 1966 인 표는 줄 − 위 간격 1000 + 1966.
 * paraTop = 같은 쪽 앞 문단 끝(아래 간격 포함), 모르면 undefined
 */
export function spaceAboveLine(lineV: number, spaceBefore: number, paraTop: number | undefined, vertOffset: number): number {
  const top = lineV - spaceBefore
  return paraTop === undefined || Math.abs(top - paraTop) <= 100 || Math.abs(top) <= 100 ? spaceBefore : Math.min(spaceBefore, vertOffset)
}

/**
 * 길이 box 인 영역에 맞춘 개체의 자리. 한컴은 바깥 여백(앞 before, 뒤 after)까지 합친 상자를 맞춘다. 한컴 PDF: 바깥 왼쪽 283 인 왼쪽 맞춤 표는
 * 왼 여백 + 2.83pt, 쪽 기준 위 맞춤 표와 글상자는 13문서 모두 위 여백만큼 아래(rhwp issue6101 36501883 여백 138), 아래 맞춤은 아래 여백만큼 위
 * (exam_science 바탕쪽 표 141), 가운데 맞춤은 앞뒤 여백 차의 절반만큼 옆(Hyper(hwp2010) 왼쪽·위 283, 오른쪽·아래 0)
 */
const alignIn = (align: string, box: number, size: number, offset: number, before: number, after: number): number =>
  align === "RIGHT" || align === "BOTTOM" ? box - size - after - offset : align === "CENTER" ? (box - size + before - after) / 2 + offset : before + offset

export function anchorObject(o: ParaObj, ox: number, oy: number, baseV: number, areaW: number, ctx: AnchorContext, anchorLineV?: number, stayLine: number | false = false, paraStartV?: number, lineH?: number, lineSB = 0, anchorAt: "end" | "mid" | "top" = "end"): { x: number; y: number } {
  const { PW, PH, ML, MT, BODY_W, BODY_H } = ctx.geom, paper = ctx.paper ?? { x: 0, y: 0, w: PW, h: PH }
  const pos = findChildByLocalName(o.el, "pos")
  const om = findChildByLocalName(o.el, "outMargin")
  const omT = num(om, "top"), omB = num(om, "bottom")
  // 표는 셀 콘텐츠 성장으로 선언 sz보다 커질 수 있다 — reflow가 실효높이로 밀어낸 만큼
  // 되돌려야 표가 뒤 문단 위에 겹치지 않는다 (한컴 저장본은 sz가 실높이라 차이 없음)
  const w = o.width, h = o.tag === "tbl" ? Math.max(o.height, measureTableHeight(o.el, ctx.extentMemo)) : o.height
  if (!pos) return { x: ox, y: oy + baseV }
  const voRaw = num(pos, "vertOffset"), voS = voRaw >= 2 ** 31 ? voRaw - 2 ** 32 : voRaw
  // 문단 기준 개체를 위로 올린 오프셋은 쪽 영역 안으로 제한한 개체만 문단 위에서 멈춘다(paraVertOffset)
  const vo = (pos.getAttribute("vertRelTo") ?? "PARA") === "PARA" ? paraVertOffset(pos) : voS
  const ho = num(pos, "horzOffset")
  const vrel = pos.getAttribute("vertRelTo") ?? "PARA"
  const hrel = pos.getAttribute("horzRelTo") ?? "PARA"
  const va = pos.getAttribute("vertAlign") ?? "TOP"
  const ha = pos.getAttribute("horzAlign") ?? "LEFT"
  const wrap = o.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM"

  let y: number
  if (vrel === "PAPER") {
    y = paper.y + alignIn(va, paper.h, h, vo, omT, omB)
  } else if (vrel === "PAGE") {
    y = MT + alignIn(va, BODY_H, h, vo, omT, omB)
  } else if (wrap === "TOP_AND_BOTTOM") {
    // PARA 밀어내기 역산 — 호스트 문단 vp가 개체(여백 포함)만큼 밀렸다는 모델 (실측 일치).
    // 음수면 밀지 않은 개체(빈 호스트 줄 등)로 보고 현재 흐름 y 사용.
    // 앵커 글자가 든 줄 기준 — 첫 줄 뒤에 앵커된 개체는 그 줄 위에 끼어 있다(reflow 와 같은 규칙, 한컴 저장본 연락처 표)
    const lineV = anchorLineV ?? baseV
    // 줄을 민 개체는 줄 바로 위에서 끝난다 — 아래 오프셋도 줄 위쪽 몫이다(문단 위 + 오프셋 + 바깥 위 + 높이 + 바깥 아래 = 줄)
    const pushed = lineV - (vo + omT + h + omB) - tableCaptionPush(o, lineV, paraStartV)
    // 글 없는 문단(위아래 개체 하나)의 줄은 제자리 — 개체는 줄 위치에서 시작한다(reflow 와 같은 규칙, 저장본 178/181). 꼬리말 글상자가 꼬리말 위로 뜨던 것
    // 글을 밀지 않은(줄 아래에 놓인) 첫 줄 앵커 개체는 문단 영역 위(앞 문단 끝, 위 간격 앞) 기준 — 한컴 PDF: 위 간격 뒤 줄 20056 의
    // 표가 앞 문단 끝 18856 + vertOffset 에 찍힌다(줄 기준이면 12pt 아래)
    // 첫 줄 뒤 앵커 개체가 세로 오프셋으로 앵커 줄보다 아래 놓이면 줄을 밀지 않는다 — 개체 위 = 앵커 줄 위 + 오프셋
    // (한컴 PDF: 인라인 표 줄 다음 줄에 앵커한 vertOffset 8455 로고 표가 그 줄 위 + 84.55pt + 바깥 위, 미는 모델이면 42.5pt 위)
    // 첫 줄에 앵커한 개체도 오프셋이 그 줄 높이 이상이면 줄 아래 — 줄을 밀지 않고 문단 영역 위(줄 − 위 간격) + 오프셋(한컴 저장본: 글 뒤에 앵커한
    // vertOffset 1877 표 아래 문단이 줄 24922 + 1877 + 표 높이, 미는 모델이면 앞 표 위에 겹쳐 그렸다). 앞 문단 줄 끝이 아니라 줄 자리에서 잰다 —
    // 앞 문단의 떠 있는 표 아래로 밀려 저장된 줄(한컴 저장본: 표 끝 34181 에 저장된 그림 문단 줄, 그림은 그 아래 783)
    // 줄이 바로 이 개체에 밀려 저장됐으면(문단 위 + 오프셋 + 개체 = 줄) 줄 아래가 아니다
    const below = lineH !== undefined && vo + omT >= lineH && !(paraStartV !== undefined && Math.abs(pushed - paraStartV) <= 10)
    const anchor = below ? lineV - lineSB : stayLine !== false ? lineV - stayLine : pushed >= -100 ? pushed : paraStartV !== undefined ? paraStartV : lineV
    y = oy + anchor + omT + vo
  } else {
    // BEHIND_TEXT/IN_FRONT/SQUARE — 문단을 밀지 않는 개체는 문단 원점 흐름 배치(어울림은 앵커 줄보다 위로 못 간다), 바깥 위 여백만큼 아래
    // (한컴 PDF: 바깥 위 850 인 어울림 사진이 vertOffset 자리보다 8.5pt 아래 — 가로가 바깥 왼쪽을 더하는 것과 같다)
    const origin = vrel === "PARA" && wrap === "SQUARE" ? paraStartV ?? baseV : baseV
    // 첫 줄 뒤 줄에 앵커한 어울림 개체는 그 줄 위 + 오프셋(위아래 배치의 나중 줄 앵커와 같다 — 같은 판 한컴 PDF: 여섯째 줄 24640 에 앵커한
    // vertOffset 2080 사진이 24640 + 2080, 문단 위 + 오프셋이면 20.5pt 위)
    // 글 앞·글 뒤 개체는 floatPlacer 가 overTextOrigin 으로 놓는다
    // 문단 끝(뒤 글 없음)에 앵커한 것만 그 줄 기준. 문단 중간 글자 앵커는 앵커 줄보다 위로 못 가지만, 첫 줄부터 앵커 줄만큼 좁게 저장된
    // 문단(anchorAt "top")은 문단 위 기준(같은 판 한컴 PDF: 둘째 줄 글자에 앵커한 vertOffset 0 사진이 첫 줄 자리)
    const later = vrel === "PARA" && anchorAt === "end" && anchorLineV !== undefined && anchorLineV > baseV
    const midLater = vrel === "PARA" && wrap === "SQUARE" && anchorAt === "top" && anchorLineV !== undefined && anchorLineV > baseV
    y = later ? oy + anchorLineV + vo + omT : oy + Math.max(origin + vo, wrap === "SQUARE" && !midLater && anchorLineV !== undefined ? anchorLineV : -Infinity) + omT
  }

  let x: number
  const omL = num(om, "left"), omR = num(om, "right")
  if (hrel === "PAGE") {
    x = ML + alignIn(ha, BODY_W, w, ho, omL, omR)
  } else if (hrel === "PAPER") {
    // 용지 기준은 맞쪽 이동 묶음 밖 좌표 — 묶음 이동만큼 되돌린다
    x = paper.x + alignIn(ha, paper.w, w, ho, omL, omR) - (ctx.bodyDx?.(ctx.page) ?? 0)
  } else {
    // PARA/COLUMN — 현재 텍스트 영역 기준 (셀 안이면 셀 내부 폭. COLUMN을 페이지
    // 단으로 읽으면 셀 안 개체가 페이지 왼쪽으로 튄다 — 사진대지 우측 셀 실측)
    x = ox + alignIn(ha, areaW, w, ho, omL, omR)
  }
  return { x, y }
}

/** 칸 안 문단의 영역 위: 앞 문단 끝 줄(vertpos + 높이 + 간격) + 앞 문단 아래 간격, 첫 문단은 0. 앞 문단 줄이 없으면 모른다.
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

/** 떠 있는 개체 자리를 구하는 데 쓰는 그리기 문맥 */
export interface FloatContext extends AnchorContext {
  styles: Pick<RenderStyles, "paraGeom">
  /** 본문 문단마다 문단 영역 위 */
  paraTops?: Map<Element, number>
  /** 다단 본문의 단 폭과 간격 */
  cols?: { w: number; gap: number; xs?: number[]; ws?: number[] }
}

/**
 * 문단 p(줄이 있는 문단)에 앵커한 떠 있는 개체마다 왼쪽 위(쪽 좌표)를 주는 함수. (ox, oy)·areaW 는 문단이 든 본문·칸·글상자 영역, depth 0 이 본문,
 * segPages 는 본문 문단의 줄마다 쪽이다. page 는 문단 첫 줄 쪽이 아닌 데 놓일 때만 준다. 쪽 나눔(svg-section)과 그리기(drawPara)가 함께 쓴다
 */
export function floatPlacer(p: Element, m: ParaModel, ox: number, oy: number, areaW: number, ctx: FloatContext, depth: number, segPages?: number[]): (o: ParaObj) => { x: number; y: number; page?: number } {
  const baseV = m.segs[0].vertpos
  /** 위아래 배치 개체 쌓기: 개체마다 문단 영역 위에서 내려온 거리 */
  let tbStack: Map<Element, number> | undefined
  let tbStackTop: number | undefined
  // 문단에 한 번만 구하는 값: 문단 기준 위아래 배치 개체 수, 글도 인라인 개체도 없는 문단인가, 마지막 글자 자리(개체마다 문단 전체를
  // 다시 훑으면 개체 수의 제곱이다. 한 문단에 떠 있는 표 4천 개 8초)
  let tbFloats = 0, noInk = false, lastInk = -1
  if (m.objs.some(q => !q.inline)) {
    tbFloats = m.objs.filter(q => !q.inline && (q.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") === "TOP_AND_BOTTOM" && (findChildByLocalName(q.el, "pos")?.getAttribute("vertRelTo") ?? "PARA") === "PARA").length
    noInk = !m.objs.some(q => q.inline) && !m.chars.some(c => c.ch !== "" && !c.nb && c.ch.trim() !== "")
    m.chars.forEach((c, i) => { if (c.ch.trim() !== "") lastInk = i })
  }
  return o => {
    // 다단 본문의 단·문단 기준 개체는 앵커 첫 줄이 든 단을 영역으로(한컴 PDF 실측: 오른쪽 단 문단의 CENTER 개체 = 오른쪽 단 + (단 폭 − 폭)/2 + 오프셋)
    let ax = ox, aw = areaW
    if (depth === 0 && ctx.cols) {
      const col = ctx.cols.xs ? columnAt(ctx.cols, m.segs[0].horzpos) : Math.floor((m.segs[0].horzpos + 1) / (ctx.cols.w + ctx.cols.gap))
      ax = ox + columnLeft(ctx.cols, col); aw = columnWidth(ctx.cols, col)
    }
    // 문단 기준(horzRelTo PARA) 가로 위치는 문단 왼쪽·오른쪽 여백 안에서 잰다(같은 판 한컴 PDF: 왼쪽 여백 1500 문단의 표가 본문 왼쪽 + 15pt + 바깥 여백)
    if (findChildByLocalName(o.el, "pos")?.getAttribute("horzRelTo") === "PARA" && m.paraPrId != null) {
      const g = ctx.styles.paraGeom.get(m.paraPrId)
      if (g) { ax += g.marginLeft; aw -= g.marginLeft + g.marginRight }
    }
    // 어울림(SQUARE) 개체 위 = max(문단 위 + vertOffset, 앵커 줄 위). reflow 의 zoneStart 와 같은 규칙
    let anchorLineV: number | undefined
    let anchorLineH = 0
    let anchorSeg: Seg | undefined
    let anchorK = -1
    m.segs.forEach((sg, k) => { if (sg.textpos <= o.index) { anchorLineV = sg.vertpos; anchorLineH = sg.textheight; anchorSeg = sg; anchorK = k } })
    // 첫 줄이 개체 아래로 밀려 저장된 문단(줄이 문단 영역 위 + 위 간격보다 아래)에서 글을 밀지 않는 개체는 문단 시작 기준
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
    // 제자리 줄 문단의 개체는 문단 영역 위(위 간격 앞)에 놓인다. reflow 와 같다(한컴 PDF: 위 간격 1000 문단의 표가 줄보다 10pt 위)
    const sbA = m.paraPrId != null ? ctx.styles.paraGeom.get(m.paraPrId)?.spaceBefore ?? 0 : 0
    // 줄이 개체만큼 밀려 저장됐으면 제자리가 아니다. 줄 자리에 두면 그림이 쪽 밖으로 밀려났다
    // 칸 안 문단은 칸 안 앞 문단 끝과 견준다(한컴 PDF: 칸 안 빈 문단 줄 31301 = 앞 문단 끝 7920 + 바깥 여백 + 표 23099. 표는 줄 위)
    const flowTop = pTop ?? (depth > 0 ? cellParaTop(p, ctx.styles.paraGeom) : undefined)
    if (stay && wrapA === "TOP_AND_BOTTOM" && linePushedBy(o, anchorLineV ?? baseV, flowTop)) stay = false
    const leadA = wrapA === "TOP_AND_BOTTOM" ? spaceAboveLine(anchorLineV ?? baseV, sbA, flowTop, paraVertOffset(findChildByLocalName(o.el, "pos"))) : sbA
    // 앵커 줄이 다음 쪽 첫 줄로 넘어간 문단의 위아래 개체는 앞 쪽, 그 줄이 앞 쪽에 이어졌을 자리(앞 줄 끝 + 줄 간격)에 남는다
    // (한컴 PDF: 인라인 표 줄 64153 뒤 둘째 줄(저장 vertpos 0, 다음 쪽)에 앵커한 글상자가 앞 쪽 표 줄 아래. 다음 쪽 줄 자리를 앞 쪽에 쓰면 쪽 맨 위)
    let carried: number | undefined
    /** 앞 쪽에 들지 않아 앵커 줄 쪽에 둘 개체의 쪽 */
    let ownPage: number | undefined
    if (segPages && anchorK > 0 && segPages[anchorK] !== segPages[0] && segPages[anchorK - 1] === segPages[0] && wrapA === "TOP_AND_BOTTOM" &&
      (findChildByLocalName(o.el, "pos")?.getAttribute("vertRelTo") ?? "PARA") === "PARA") {
      const s0 = m.segs[anchorK - 1]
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
      lastInk >= o.index && !!anchorSeg && m.segs[0] !== anchorSeg &&
        Math.abs(m.segs[0].horzsize - anchorSeg.horzsize) <= 100 && anchorSeg.horzpos + anchorSeg.horzsize < aw - 1000 ? "top" : lastInk >= o.index ? "mid" : "end")
    // rhwp issue7482 margin1034 한컴 2020 PDF: 줄을 채운 표 뒤 빈칸이 간 둘째 줄에 앵커한 글 앞 결재 표가 앞 표 아래
    if (isOverText(o.el)) {
      const k = Math.max(0, anchorK), page = segPages && segPages[k] !== segPages[0] ? segPages[k] : undefined
      const pos = findChildByLocalName(o.el, "pos")
      return { x, y: oy + overTextOrigin(m, k, flowTop, sbA, pos?.getAttribute("flowWithText") === "0") + num(findChildByLocalName(o.el, "outMargin"), "top") + paraVertOffset(pos), page }
    }
    if (depth === 0 && tbFloats === 1 && !noInk && atParaTop(o, m, anchorLineV ?? baseV, anchorLineH, pTop, sbA, ctx.geom.BODY_H)) y = oy + pTop! + num(findChildByLocalName(o.el, "outMargin"), "top") + paraVertOffset(findChildByLocalName(o.el, "pos"))
    if (carried !== undefined) {
      y = oy + carried + num(findChildByLocalName(o.el, "outMargin"), "top") + paraVertOffset(findChildByLocalName(o.el, "pos"))
    }
    // 글을 밀지 않는 개체의 앵커 줄이 다음 쪽이면 개체도 그 쪽, 그 줄 자리다(rhwp task1725 text_footnote_tail 한컴 PDF 201쪽: 셋째 줄 35328 에 앵커한 오프셋
    // 1796 어울림 표가 그 줄 아래. cgmp_evaluation_table 45쪽: 둘째 줄 0 에 앵커한 글 뒤 표. 첫 줄 쪽에 두어 앞 표와 겹쳤다)
    if (segPages && anchorK > 0 && segPages[anchorK] !== segPages[0] && wrapA !== "TOP_AND_BOTTOM" &&
      (findChildByLocalName(o.el, "pos")?.getAttribute("vertRelTo") ?? "PARA") === "PARA") {
      return { x, y: oy + anchorLineV! + num(findChildByLocalName(o.el, "outMargin"), "top") + paraVertOffset(findChildByLocalName(o.el, "pos")), page: segPages[anchorK] }
    }
    if (ownPage !== undefined) {
      y = oy + num(findChildByLocalName(o.el, "outMargin"), "top") + paraVertOffset(findChildByLocalName(o.el, "pos"))
    }
    // 같은 문단의 위아래 배치 개체 둘 이상은 문단 영역 위부터 겹치지 않고 차례로 쌓인다(reflow 와 같은 규칙)
    // (한컴 PDF: 보도자료 머리 표 셋 3481·2797·12846 이 쪽 위부터 차례로, 첫 줄 20822 는 그 아래)
    // 칸 안 문단도 같다. 문단 위는 칸 안 앞 문단 끝(같은 판 한컴 PDF: 칸 첫 문단의 vertOffset 2072·6986·17070 표 셋이 칸 위부터 그 자리에)
    let stackTop = depth === 0 ? pTop ?? 0 : cellParaTop(p, ctx.styles.paraGeom)
    if (tbFloats >= 2 && wrapA === "TOP_AND_BOTTOM" && stackTop !== undefined) {
      if (!tbStack) {
        // 문서 순서로, 가로로 겹치는 앞 개체 아래로만 쌓는다(stackedFloatTops, 쪽 앞 패스와 같은 자리)
        // (한컴 PDF: 겹침 허용 글상자 둘은 같은 자리에 겹친다, 옆에 나란한 개체(가로 오프셋 24181, 세로 −1630)는 제 오프셋 자리)
        const st = stackedFloatTops(m, ctx.extentMemo, depth > 0)
        tbStack = st.tops
        // 칸 안: 줄이 쌓은 개체 아래로 밀려 저장됐으면 문단 위 = 줄 − 쌓은 높이. 앞 문단의 떠 있는 표가 칸 안 앞 문단 끝보다 아래로 뻗었다
        // (같은 판 PDF: 앞 문단 끝 1600, 줄 4532 − 쌓은 1700 = 2832 에 두 표)
        if (depth > 0 && st.bottoms.length) tbStackTop = Math.max(stackTop, baseV - maxOf(st.bottoms))
      }
      if (depth > 0 && tbStackTop !== undefined) stackTop = tbStackTop
      const st = tbStack.get(o.el)
      if (st !== undefined) y = oy + stackTop + st
    }
    return { x, y, page: ownPage }
  }
}

/**
 * 한 문단의 겹침 금지(allowOverlap 0) 문단 기준 어울림 개체 둘 이상 — 앵커 글자 순으로, 가로로 겹치는 앞 개체 아래로 쌓은 위(문단 영역 위 기준, 바깥 위 여백 앞).
 * 앞 개체에 밀려 내려간 개체만 담는다(제 오프셋 자리에 드는 개체는 종전 배치)
 */
export function squareStackTops(m: ParaModel, memo: ExtentMemo): Map<Element, number> {
  const out = new Map<Element, number>()
  const sq = m.objs.filter(q => {
    const pos = findChildByLocalName(q.el, "pos")
    return !q.inline && q.el.getAttribute("textWrap") === "SQUARE" && pos?.getAttribute("allowOverlap") === "0" && (pos.getAttribute("vertRelTo") ?? "PARA") === "PARA"
  }).sort((a, b) => a.index - b.index)
  if (sq.length < 2) return out
  const placed = rangeFloors()
  for (const q of sq) {
    const pos = findChildByLocalName(q.el, "pos"), om = findChildByLocalName(q.el, "outMargin")
    const x0 = num(pos, "horzOffset"), x1 = x0 + num(om, "left") + q.width + num(om, "right")
    // 앞 개체에 밀린 것만 담는다. 위로 올린 제 오프셋(쪽 영역 제한을 끈 개체)은 앞 개체가 없으면 그대로
    const own = paraVertOffset(pos)
    const below = placed.below(x0, x1, Number.NEGATIVE_INFINITY)
    const top = Math.max(below, own)
    if (below > own) out.set(q.el, top)
    placed.add(x0, x1, top + num(om, "top") + (q.tag === "tbl" ? Math.max(q.height, measureTableHeight(q.el, memo)) : q.height) + num(om, "bottom"))
  }
  return out
}

/**
 * squareStackTops 의 쌓기를 쪽에 흘린 자리. 문단 위(paraTop, 본문 좌표)에서 쌓다가 앞 개체에 밀린 개체가 본문 아래 끝(bodyH)을 넘으면
 * 다음 쪽 본문 맨 위에서 이어 쌓는다. 앞 개체에 밀린 개체만 담는다: 앵커 쪽에서 센 쪽 수와 본문 위 기준 위(바깥 위 여백 뒤)
 */
export function flowSquareStack(m: ParaModel, memo: ExtentMemo, paraTop: number, bodyH: number): Map<Element, { page: number; y: number }> {
  const out = new Map<Element, { page: number; y: number }>()
  const sq = m.objs.filter(q => {
    const pos = findChildByLocalName(q.el, "pos")
    return !q.inline && q.el.getAttribute("textWrap") === "SQUARE" && pos?.getAttribute("allowOverlap") === "0" && (pos.getAttribute("vertRelTo") ?? "PARA") === "PARA"
  }).sort((a, b) => a.index - b.index)
  if (sq.length < 2) return out
  /** 쪽마다 놓은 개체(앵커 쪽 0) */
  const placed: Array<ReturnType<typeof rangeFloors>> = []
  /** 같은 범위·높이·오프셋 개체가 마지막으로 놓인 쪽. 그 앞 쪽들은 뒤 개체도 받지 않는다(쪽은 채워지기만 한다): 쪽마다 한 장씩 넘어가는
   *  같은 그림 수천 장도 처음 쪽부터 다시 훑지 않는다 */
  const lastPage = new Map<string, number>()
  for (const q of sq) {
    const pos = findChildByLocalName(q.el, "pos"), om = findChildByLocalName(q.el, "outMargin")
    const x0 = num(pos, "horzOffset"), x1 = x0 + num(om, "left") + q.width + num(om, "right")
    const tbl = q.tag === "tbl", h = num(om, "top") + (tbl ? Math.max(q.height, measureTableHeight(q.el, memo)) : q.height + captionExtra(q.el)) + num(om, "bottom")
    // 첫 개체도 안 들면 다음 쪽 맨 위다(혼자 앵커한 그림과 같다). 표는 그 자리에서 갈리고, 쪽 영역 제한을 끈 개체는 넘친 채 제자리다
    const stays = tbl || pos?.getAttribute("flowWithText") === "0"
    // 앵커 쪽은 문단 위 + 제 오프셋, 넘어간 쪽은 본문 맨 위. 그 쪽에 가로로 겹치는 앞 개체가 있으면 그 아래
    const own0 = paraTop + paraVertOffset(pos), key = `${x0},${x1},${h},${own0}`
    let page = lastPage.get(key) ?? 0, top = own0
    for (;; page++) {
      const own = page === 0 ? own0 : 0
      top = Math.max(placed[page]?.below(x0, x1, Number.NEGATIVE_INFINITY) ?? Number.NEGATIVE_INFINITY, own)
      if (top + h <= bodyH || (stays ? top <= own : top <= 0)) break
    }
    lastPage.set(key, page)
    if (page > 0 || top > own0) out.set(q.el, { page, y: top + num(om, "top") })
    ;(placed[page] ??= rangeFloors()).add(x0, x1, top + h)
  }
  return out
}
