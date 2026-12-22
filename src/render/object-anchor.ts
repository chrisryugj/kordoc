/** 떠 있는 개체의 기준계와 문단 원점 해석. 그리기 문맥에서 필요한 기하만 받는다. */
import { findChildByLocalName } from "../hwpx/parser-shared.js"
import { num, measureTableHeight, captionExtra, captionOf, type ParaObj, type ParaModel, type ExtentMemo } from "./para-model.js"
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

/**
 * 같은 문단의 위아래 배치 개체 둘 이상은 문단 영역 위부터 겹치지 않고 차례로 쌓인다 — 개체마다 문단 위에서 잰 자리(바깥 위 여백 포함)와 바닥.
 * 문서 순서(앵커 글자 순)로, 가로로 겹치는 앞 개체 아래로만 쌓는다(옆에 나란한 개체는 제 오프셋 자리). 겹침 허용(allowOverlap=1) 개체는 쌓지 않는다.
 * 칸 안(cell)에선 위로 올린 오프셋이 문단 위에서 멈춘다. 쌓을 개체가 둘 미만이면 빈 목록
 */
export function stackedFloatTops(m: ParaModel, memo: ExtentMemo, cell = false): { tops: Map<Element, number>; bottoms: number[]; objs: ParaObj[] } {
  const tops = new Map<Element, number>(), bottoms: number[] = [], objs: ParaObj[] = []
  const placed = rangeFloors()
  const stackable = m.objs.filter(q => !q.inline && (q.el.getAttribute("textWrap") ?? "TOP_AND_BOTTOM") === "TOP_AND_BOTTOM" && (findChildByLocalName(q.el, "pos")?.getAttribute("vertRelTo") ?? "PARA") === "PARA" && findChildByLocalName(q.el, "pos")?.getAttribute("allowOverlap") !== "1")
  for (const q of stackable.length >= 2 ? stackable.sort((a, b) => a.index - b.index) : []) {
    const posQ = findChildByLocalName(q.el, "pos"), omQ = findChildByLocalName(q.el, "outMargin"), raw = num(posQ, "vertOffset")
    const x0 = num(posQ, "horzOffset"), x1 = x0 + num(omQ, "left") + q.width + num(omQ, "right")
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
 * paraTop = 앞 줄 끝으로 잰 문단 위, floor = 같은 쪽 앞 문단 위아래 배치 표 바닥(모르면 0), lineV = 첫 줄 자리, bodyH = 본문 높이. span(el, y) 은 표가 본문 로컬 y 에서 시작할 때 넘는 쪽 수와 끝(본문 로컬).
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
 * 쌓을 개체가 둘 미만이면 빈 목록
 */
export function flowStackedFloats(m: ParaModel, memo: ExtentMemo, paraTop: number, floor: number, lineV: number, bodyH: number,
  span: (el: Element, y: number) => { pages: number; endY: number }, floorAhead?: { pages: number; y: number }): Map<Element, { page: number; y: number; pages: number; endY: number }> {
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
    if (k === objs.length || lineV + whole(k) > bodyH) { top0 = Math.max(paraTop, cand); onPage = k; break }
  }
  // 줄과 맞지 않아도 앞 표 바닥 위로는 쌓지 않는다(겹침 금지 개체는 앞 개체와 겹치지 않는다). 거기서 첫 개체가 안 들면 다음 쪽
  if (onPage < 0 && floor > paraTop + 100) { top0 = floor; onPage = 0 }
  /** 쌓은 자리(문단 위 기준)에서 지금 쪽 본문 위까지 */
  let page = 0, shift = -top0
  // 앞 문단의 위아래 배치 표가 앵커 쪽 뒤 쪽에서 끝났으면 그 바닥부터 쌓는다. 흐름은 앞 개체 위로 되돌아가지 않는다(rhwp 쪽 나눔도 흐름 높이에 차례로 쌓는다.
  // 앞 문단 쌓인 표가 다음 쪽으로 넘어간 뒤 쪽 바닥 아래 78050 에 줄을 둔 저장본: 그 문단 표 셋을 앞 표 셋과 같은 쪽에 겹쳐 그렸다)
  if (floorAhead && floorAhead.pages > 0) { page = floorAhead.pages; shift = -floorAhead.y; onPage = 0 }
  objs.forEach((q, k) => {
    const omT = num(findChildByLocalName(q.el, "outMargin"), "top"), omB = num(findChildByLocalName(q.el, "outMargin"), "bottom")
    let y = tops.get(q.el)! - shift
    if ((k > 0 || (onPage === 0 && whole(0) <= bodyH)) && q.tag === "tbl" && bottoms[k] - shift > bodyH && y - omT > 0) { page++; shift = tops.get(q.el)! - omT; y = omT }
    const sp = q.tag === "tbl" ? span(q.el, y) : { pages: 0, endY: y + q.height }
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
  // 표는 더하지 않는다: 캡션 달린 표에 더하면 제자리 줄 표를 밀린 줄로 보아 82pt 위로 올렸다(한컴 PDF 는 종전 자리)
  const cap = o.tag === "pic" ? captionExtra(o.el) : 0
  return Math.abs(lineV - (vo + num(om, "top") + o.height + cap + num(om, "bottom")) - paraTop) <= 10 || topCaptionPush(o, lineV, paraTop) > 0
}

/**
 * 표 위 캡션 몫(캡션 줄 + 간격): 글 없는 문단 줄이 그 몫까지 더해 표에 밀려 저장됐을 때만, 아니면 0. 밀린 줄에서 표 자리를 되짚을 때 뺀다
 * (rhwp issue9833 농업 직업교육 보고서 한컴 2020 PDF 291쪽: 쪽 나누기 빈 문단 줄 37636 = 바깥 위 141 + 위 캡션 3100 + 표 34254 + 바깥 아래 141, 표는
 * 쪽 맨 위. 캡션 몫을 빼고 보면 줄 아래에 표를 그려 다음 쪽으로 넘쳤다). 아래 캡션 표는 더하지 않는다(hwpspec 35쪽 표가 82pt 올라갔다)
 */
export function topCaptionPush(o: ParaObj, lineV: number, paraTop: number | undefined): number {
  if (paraTop === undefined || o.tag !== "tbl") return 0
  const capT = captionOf(o.el)
  if (!capT || capT.side !== "TOP") return 0
  const om = findChildByLocalName(o.el, "outMargin"), pos = findChildByLocalName(o.el, "pos")
  const vo = (pos?.getAttribute("vertRelTo") ?? "PARA") === "PARA" ? paraVertOffset(pos) : 0
  const base = vo + num(om, "top") + o.height + num(om, "bottom")
  return Math.abs(lineV - base - paraTop) > 10 && Math.abs(lineV - (base + capT.h + capT.gap) - paraTop) <= 10 ? capT.h + capT.gap : 0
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
    const pushed = lineV - (vo + omT + h + omB) - topCaptionPush(o, lineV, paraStartV)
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
    // 문단 끝(뒤 글 없음)에 앵커한 것만 그 줄 기준. 문단 중간 글자 앵커는 앵커 줄보다 위로 못 가지만, 첫 줄부터 앵커 줄만큼 좁게 저장된
    // 문단(anchorAt "top")은 문단 위 기준(같은 판 한컴 PDF: 둘째 줄 글자에 앵커한 vertOffset 0 사진이 첫 줄 자리)
    const later = vrel === "PARA" && wrap === "SQUARE" && anchorAt === "end" && anchorLineV !== undefined && anchorLineV > baseV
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
    const h = num(om, "top") + (q.tag === "tbl" ? Math.max(q.height, measureTableHeight(q.el, memo)) : q.height) + num(om, "bottom")
    // 앵커 쪽은 문단 위 + 제 오프셋, 넘어간 쪽은 본문 맨 위. 그 쪽에 가로로 겹치는 앞 개체가 있으면 그 아래
    const own0 = paraTop + paraVertOffset(pos), key = `${x0},${x1},${h},${own0}`
    let page = lastPage.get(key) ?? 0, top = own0
    for (;; page++) {
      const own = page === 0 ? own0 : 0
      top = Math.max(placed[page]?.below(x0, x1, Number.NEGATIVE_INFINITY) ?? Number.NEGATIVE_INFINITY, own)
      if (!(top > own && top + h > bodyH)) break
    }
    lastPage.set(key, page)
    if (page > 0 || top > own0) out.set(q.el, { page, y: top + num(om, "top") })
    ;(placed[page] ??= rangeFloors()).add(x0, x1, top + h)
  }
  return out
}
