/**
 * OCR 줄·행 가장자리 표지 찾기(engine.ts 에서 나눔): 행 머리 줄표·행 끝 상자·리더 틈 잇기·행 머리 상자,
 * 행 사이 골짜기·빈 행, 자리표시 네모, 바닥글 잉크 상자, 닫는 괄호
 */

import { type Band, type InkStats, type Span, chain, count, grayCrop, inkMap, inkStats, leaderRuns, lowest, median, seek, spans } from "./line-split.js"
import type { Box } from "./crop.js"
import { type OcrItem, LEADER_MIN_DOTS } from "./engine-params.js"
import { absorb, inside, isLeaderJunk, leftmost, neighbor, sameLine, shareY, union } from "./postprocess.js"

/** 쪽 그림에서 휘도가 limit 보다 어둡고 skip 상자 밖인 픽셀 */
type Ink = { rgba: Uint8Array; width: number; limit: number; skip?: Box[] }

/** 쪽 그림 p 번째 바이트부터의 휘도(ink.ts grayCrop 과 같은 식) */
const luma = (rgba: Uint8Array, p: number) => (rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8
const covered = (boxes: Box[], x: number, y: number) => boxes.some(b => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h)
const isInk = ({ rgba, width, limit, skip }: Ink, x: number, y: number) => luma(rgba, (y * width + x) * 4) < limit && !(skip && covered(skip, x, y))
const pageHeight = ({ rgba, width }: Pick<Ink, "rgba" | "width">) => Math.floor(rgba.length / 4 / width)

/** 상자 [x0, x1)×[y0, y1) 에서 틈이 gap 이하인 잉크 열끼리 묶은 무리의 외곽들. 열 안 잉크가 걸친 높이가 minH 미만이면 세지 않는다 */
function inkGroups({ rgba, width, limit, skip }: Ink, x0: number, x1: number, y0: number, y1: number, gap: number, minH = 1): Box[] {
  const columns: Band[] = []
  for (let x = x0; x < x1; x++) {
    let top = y1, bottom = 0
    for (let y = y0, p = (y0 * width + x) * 4; y < y1; y++, p += width * 4) if (luma(rgba, p) < limit && !(skip && covered(skip, x, y))) {
      if (top === y1) top = y
      bottom = y + 1
    }
    if (bottom - top >= minH) columns.push({ x0: x, x1: x + 1, y0: top, y1: bottom })
  }
  return chain(columns, gap).map(g => ({ x: g.x0, y: g.y0, w: g.x1 - g.x0, h: g.y1 - g.y0 }))
}
/** 표 세로 테두리·틀 선인가 — 띠 밖 위아래로 이어져 무리 위·아래 2px 밖에 잉크가 있다(부천 예산서 표 오른끝·나라배움터 목차 틀) */
const isRule = (ink: Ink, { x, y, w, h }: Box) => {
  const below = y + h + 1 < pageHeight(ink)
  return seek(0, w, i => (y > 1 && isInk(ink, x + i, y - 2)) || (below && isInk(ink, x + i, y + h + 1))) < w
}
/** 네 쪽에 여백을 두고 쪽 끝에서 자른 상자 — 쪽 밖 화소는 검은 잉크로 읽힌다 */
const padded = (ink: Ink, { x, y, w, h }: Box, pad: number): Box => {
  const left = Math.max(0, x - pad), top = Math.max(0, y - pad)
  return { x: left, y: top, w: Math.min(ink.width, x + w + pad) - left, h: Math.min(pageHeight(ink), y + h + pad) - top }
}

/** 같은 높이 띠의 아이템 줄들과 그 세로 범위 — 한글이 두 자 이상인 줄만(한 자씩 벌린 칸은 아이템마다 한 자). near = 띠에 2px 안으로 닿는 아이템 */
function hangulRows(items: OcrItem[]) {
  const done = new Set<OcrItem>()
  return items.flatMap(it => {
    if (done.has(it) || it.h < 12) return []
    const row = items.filter(o => shareY(o, it) >= Math.min(o.h, it.h) * 0.6)
    for (const o of row) done.add(o)
    // 영문 그림의 축 눈금 줄에서 숫자를 지어냈다(ODL 137)
    if (!/[가-힣][^]*[가-힣]/.test(row.map(o => o.text).join())) return []
    const { y, h } = row.reduce<Box>(union, it)
    return [{ row, first: leftmost(row)!, y0: y, y1: y + h, near: items.filter(o => o.y < y + h + 2 && o.y + o.h > y - 2) }]
  })
}

/**
 * 검출기가 놓친 줄 머리 대시 — 목차 하위 항목 "–  영농지원과" 의 짧은 가로 막대는 상자 밖에 홀로 남아 빠졌다(함평 목차). 줄의
 * 가장 왼쪽 아이템 앞(띠 높이 2.5배 안), 띠 안 상자 밖 잉크가 가로 막대 하나뿐이면(높이 띠의 0.2배 이하·폭
 * 0.3~1.2배·세로 가운데 30~70%), 첫 아이템이 한글로 열면 그 자리에 "-" 아이템을 낸다
 */
export function rowHeadDashes(rgba: Uint8Array, width: number, items: OcrItem[]): OcrItem[] {
  const faint = { rgba, width, limit: 230 }
  return hangulRows(items).flatMap(({ row, first, y0, y1, near }) => {
    // 한글로 여는 항목만 — 제목 "【목차】" 앞 장식 막대를 대시로 넣었다(나라배움터 계획)
    // 숫자 칸이 둘 이상인 표 줄은 뺀다 — 예산표 "—전기요금 5,600,000원 5,600 …" 의 줄표를 "-" 로 넣었다(부천 예산서)
    if (!/^[가-힣]/.test(first.text) || row.filter(o => /\d/.test(o.text)).length > 1) return []
    const h = y1 - y0, from = Math.max(0, Math.round(first.x - 2.5 * h))
    const [bar, more] = inkGroups({ rgba, width, limit: 160, skip: near }, from, first.x - 2, y0, y1, 2)
    if (!bar || more || bar.h > h * 0.2 || bar.w < h * 0.3 || bar.w > h * 1.2) return []
    const middle = (bar.y + (bar.h - 1) / 2 - y0) / h, end = bar.x + bar.w - 1
    // 막대 양끝 2~4px(1px 은 막대 자신의 번짐)에 연한 잉크도 없어야 — 조직도 연결선은 줄기·흐려진 상자 테두리에 닿는다(web068 흐림 판)
    const touches = (y: number) => [2, 3, 4].some(d => (bar.x >= d && isInk(faint, bar.x - d, y)) || isInk(faint, end + d, y))
    if (middle < 0.3 || middle > 0.7 || bar.x <= from || count(bar.y, bar.y + bar.h, touches)) return []
    // 따로 "-" 아이템으로 — 첫 아이템 글에 붙이면 한 자씩 벌린 낱말("영 농 지 원 과") 합치기가 깨진다
    // 붙임표·줄표는 막대 길이로 못 가른다(부천 예산서 줄표 "—" 0.48배 < 함평 목차 "–" 0.67배, 글꼴마다 다르다) — "-"
    return [{ text: "-", x: bar.x, y: y0, w: bar.w, h, confidence: first.confidence }]
  })
}

/**
 * 줄 끝 상자 밖 잉크 무리 — 줄(같은 높이 띠)의 가장 오른쪽 아이템 뒤에서 쪽 오른 여백(폭 95%) 앞까지, 띠 안 잉크 열이 한
 * 무리뿐이고 그 무리가 띠 높이 0.5배 이상·폭 4배 이하면 그 외곽(여백 4px)을 낸다. 다른 무리가 섞이면(표 칸·글) 내지 않는다
 */
export function rowTailBoxes(rgba: Uint8Array, width: number, items: OcrItem[]): Box[] {
  const ink = { rgba, width, limit: 160 }
  return hangulRows(items).flatMap(({ row, y0, y1 }) => {
    const last = [...row].sort((a, b) => b.x + b.w - a.x - a.w)[0], h = y1 - y0, from = last.x + last.w + 4, to = Math.floor(width * 0.95)
    // 이미 숫자로 끝난 줄은 뺀다 — 기울인 목차에서 리더 조각이 읽은 쪽 번호 잉크가 상자 밖으로 삐져 한 번 더 넣었다(khs 예산서 기울임 판)
    if (/\d\s*$/.test(last.text) || to - from < h) return []
    // 글자 사이 틈(띠 높이 안)은 한 무리 — 다른 무리는 높이보다 멀리 떨어진 것. 잉크 높이가 띠의 0.3배 안 되는 열(리더 점)은 무리에 넣지
    // 않는다 — 상자가 제목에서 끊긴 목차 줄은 점 줄과 쪽 번호가 한 무리로 이어져 폭 상한에 걸렸다(나라배움터 계획 "1. 운영 개요 ····· 1")
    const [group, more] = inkGroups(ink, from, to, y0, y1, h, h * 0.3).filter(g => !isRule(ink, g))
    return group && !more && group.h >= h * 0.5 && group.w <= h * 4 ? [padded(ink, group, 4)] : []
  })
}

/** 목차 줄 끝의 쪽 번호("…… 17", "17p", "17쪽"). "p" 가 붙은 수의 1 은 l·I 로 읽히기도 한다("1lp"). 쪽 번호 꼴이 아니면 빈 글 */
export function tocPageNumber(text: string): string {
  const m = /^[\s.:·…]*(?:(\d{1,4})|(\d{1,4})\s?(쪽|면)|(?=[lI]{0,2}\d)([\dlI]{1,4})\s?([pP]))$/.exec(text)
  return !m ? "" : m[1] ?? (m[2] ? m[2] + m[3] : m[4].replace(/[lI]/g, "1") + m[5])
}

/**
 * 상자 사이 리더로 갈린 목차 줄 — 잡음·흐림 판에서 리더 점이 끊기면 검출기가 [제목] [쪽 번호] 두 상자를 내고, 쪽 번호 열이 클러스터 표를
 * 불러 목차를 열 단위로 섞었다(제안요청서 목차 잡음 판, 원본 판은 리더까지 한 상자라 "제목 … 2"). 숫자만 든 아이템의 같은 줄 왼쪽 이웃과의
 * 틈(줄 높이 3배 이상)을 양쪽 줄 높이만큼 넓혀 잘라 리더 점 무리(line-split leaderRuns, 점 4개+)가 틈의 60% 넘게 덮으면 한 아이템으로 잇는다
 */
export function joinGapLeaders(rgba: Uint8Array, width: number, items: OcrItem[]): OcrItem[] {
  const gone = new Set<OcrItem>()
  for (const num of [...items].sort((a, b) => a.x - b.x)) {
    const no = gone.has(num) ? "" : tocPageNumber(num.text)
    if (!no) continue
    const left = neighbor(items, gone, num, true)
    if (!left || /…/.test(left.text) || !/[가-힣A-Za-z]/.test(left.text)) continue
    const h = Math.max(left.h, num.h), g0 = left.x + left.w, g1 = num.x
    if (g1 - g0 < h * 3) continue
    // 위아래로도 줄 높이 0.25배 넓힌다 — 띠 높이만큼 큰 글자 성분은 괘선으로 빠진다(components)
    const both = union(left, num), pad = Math.round(h * 0.25), x = Math.max(0, g0 - h), y = Math.max(0, both.y - pad)
    const box = { x, y, w: Math.min(width, g1 + h) - x, h: Math.min(pageHeight({ rgba, width }), both.y + both.h + pad) - y }
    const gray = grayCrop(rgba, width, box), runs = leaderRuns(gray, box.w, box.h, inkStats(gray), LEADER_MIN_DOTS)
    if (runs.reduce((k, [a, b]) => k + Math.max(0, Math.min(b, g1 - x) - Math.max(a, g0 - x)), 0) < (g1 - g0) * 0.6) continue
    // 틈 안에 읽힌 리더 점 조각("·", "…:")은 리더로 지운다
    for (const o of items) if (isLeaderJunk(o) && sameLine(o, num) && o.x >= g0 - 2 && o.x + o.w <= g1 + 2) gone.add(o)
    // 탭으로 잇는다 — 따로 남은 두 아이템도 줄 묶기에서 탭으로 붙었고 텍스트층도 목차 탭 리더를 탭으로 준다. 순서만 바로잡는다
    absorb(left, num, left.text.trimEnd() + "\t" + no, left.x)
    gone.add(num)
  }
  return items.filter(it => !gone.has(it))
}

/**
 * 줄 머리 상자 밖 잉크 무리 — 한글·숫자로 여는 줄의 가장 왼쪽 아이템 앞(줄 높이 4배 안), 띠 안 상자 밖 잉크 열이 한 무리뿐이고
 * 그 무리가 줄 높이(아이템 높이 중앙값) 0.5배 이상·폭 3배 이하면 그 외곽을 낸다. 무늬 바탕 목차의 장 번호 "Ⅱ."·"Ⅲ." 는
 * 검출기가 상자를 치지 않았다(함평 계획 — 같은 열 "Ⅰ." 는 잡힘). 받을지는 인식 결과가 번호 꼴인지로 정한다(recognizePage)
 */
export function rowHeadBoxes(rgba: Uint8Array, width: number, items: OcrItem[]): Box[] {
  return hangulRows(items).flatMap(({ row, first, y0, y1, near }) => {
    const h = median(row.map(o => o.h)), from = Math.max(0, Math.round(first.x - 4 * h)), to = first.x - 2, ink = { rgba, width, limit: 160, skip: near }
    // 숫자로 여는 제목("2026년 군정목표")도 — 받을지는 인식 결과로 거른다
    if (!/^[가-힣\d]/.test(first.text) || to - from < h) return []
    const [group, more] = inkGroups(ink, from, to, y0, y1, h)
    if (!group || more || group.x <= from || group.h < h * 0.5 || group.w > h * 3 || isRule(ink, group)) return []
    // 여백은 무리 높이 0.3배 — 4px 로 바투 자르면 인식기가 가장자리 Ⅱ·Ⅲ 를 버리고 "." 만 읽었다
    return [padded(ink, group, Math.max(4, Math.round(group.h * 0.3)))]
  })
}

/** 두 줄이 맞닿아 빈 행이 없는 상자의 가를 자리 — 가운데 30~70% 띠에서 잉크가 가장 적은 행이 잉크 있는 행 중앙값의 20% 이하일 때 그 행 */
export function valleyRow(gray: Uint8Array, w: number, h: number, ink: InkStats): [number, number] | null {
  if (h < 24) return null
  const { rows } = inkMap(gray, w, h, ink), y = lowest(Math.floor(h * 0.3), Math.ceil(h * 0.7), i => rows[i])
  return rows[y] <= median(rows.filter(n => n > 0)) * 0.2 ? [y, y + 1] : null
}

/**
 * 두 줄 상자의 가운데 빈 행 — 높이 30~70% 안에서 잉크가 폭 2% 이하인 행이 이어진 구간 중 가운데에 가장 가까운 것 [시작, 끝). 세로 괘선
 * (높이 85% 이상 잉크인 열)은 세지 않는다. splitRowBands 는 띠 잉크 폭을 글자 크기로 보아(세로쓰기 칸) 가로로 긴 두 줄을 한 띠로 합친다.
 * 한쪽으로 치우친 한 줄이면 빈 구간이 상자 끝에 닿아 한 조각의 높이가 0 이다. 버린 상자는 그 나머지로 줄을 조여 다시 읽으므로 그대로 낸다
 */
export function midBlankRow(gray: Uint8Array, w: number, h: number, ink: InkStats): [number, number] | null {
  if (h < 24) return null
  const { text } = inkMap(gray, w, h, ink), off = ([a, b]: Span) => Math.abs((a + b) / 2 - h / 2)
  const blanks = spans(h, y => text(y) <= Math.max(1, w * 0.02)).filter(([a, b]) => b > Math.floor(h * 0.3) && a < Math.ceil(h * 0.7))
  return blanks.sort((p, q) => off(p) - off(q))[0] ?? null
}

/**
 * 검출기가 놓친 서식 빈칸 네모 — 코드 입력 칸 "□□□"·"□□-□□□" 는 글이 아니라 가는 테두리 네모만 늘어서 검출 지도에 글줄로 잡히지
 * 않는다(법령 별지서식 건축허가 신청서 "지역 □□□ 지구 □□□"). 검출 상자에 들지 않은 잉크 성분 가운데 속 빈 정사각(한 변 12~60px —
 * 조직도의 3pt 표시 네모는 뺀다,
 * 가로세로 0.75~1.33배, 네 변이 80% 넘게 차고 안쪽 25% 테두리 안은 비었다)을 같은 줄에서 한 변 길이 안 틈으로 이어 "□" 무리로
 * 내고, 무리 사이 짧은 가로 막대(두 변 길이 안)는 "-" 로 잇는다
 */
export function placeholderSquares(rgba: Uint8Array, width: number, height: number, items: OcrItem[]): OcrItem[] {
  // 1 = 아직 성분에 넣지 않은 잉크, 2 = 넣은 잉크. 초록이 219 이상이면 휘도가 128 이상이라 나머지 채널을 읽지 않는다(배열 밖은 잉크다)
  const ink = new Uint8Array(width * height), dark: number[] = [], squares: Box[] = [], bars: Box[] = []
  for (let p = 0, i = 0; p < ink.length; p++, i += 4) if (!(rgba[i + 1] >= 219) && luma(rgba, i) < 128) { ink[p] = 1; dark.push(p) }
  for (const start of dark) {
    if (ink[start] === 2) continue
    let x0 = width, y0 = height, x1 = 0, y1 = 0, n = 0
    const stack = [start], push = (q: number) => { if (ink[q] === 1) { ink[q] = 2; stack.push(q) } }
    ink[start] = 2
    // 4000 화소를 넘는 성분은 끊는다 — 남은 조각이 새 성분이 되므로 꺼내는 차례도 결과의 일부다
    while (stack.length && n <= 4000) {
      const p = stack.pop()!, y = (p / width) | 0, x = p - y * width
      n++
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x + 1)
      y0 = Math.min(y0, y)
      y1 = Math.max(y1, y + 1)
      if (x > 0) push(p - 1)
      if (x < width - 1) push(p + 1)
      push(p - width)
      push(p + width)
    }
    const w = x1 - x0, h = y1 - y0, bar = h >= 2 && h <= 6 && w >= 4 && w <= 30 && n >= w * h * 0.7
    const square = () => {
      if (w < 12 || h < 12 || w > 60 || h > 60 || w > h * 1.33 || h > w * 1.33) return false
      const { on, rows, cols } = inkMap(grayCrop(rgba, width, { x: x0, y: y0, w, h }), w, h, { threshold: 127, darkInk: true }), mx = Math.ceil(w * 0.25), my = Math.ceil(h * 0.25)
      const sides = (v: Uint32Array, n: number) => Math.max(v[0], v[1]) / n >= 0.8 && Math.max(v.at(-1)!, v.at(-2)!) / n >= 0.8
      return sides(rows, w) && sides(cols, h) && !count(my, h - my, y => count(mx, w - mx, x => on(x, y)))
    }
    if ((bar || square()) && !items.some(b => inside({ x: (x0 + x1 - 1) >> 1, y: (y0 + y1 - 1) >> 1, w: 1, h: 1 }, b))) (bar ? bars : squares).push({ x: x0, y: y0, w, h })
  }
  squares.sort((a, b) => a.y - b.y || a.x - b.x)
  const out: OcrItem[] = []
  while (squares.length) {
    const first = squares.shift()!, side = first.h, cy = first.y + (side - 1) / 2, level = (b: Box) => Math.abs(b.y + (b.h - 1) / 2 - cy) <= side * 0.3
    let text = "□", end = first.x + first.w
    for (;;) {
      const i = squares.findIndex(q => level(q) && q.x >= end && q.x - end < side * 2), next = squares[i]
      if (!next) break
      // 잡티가 붙은 막대는 막대 꼴 판정을 못 넘는다(잡음 판 "□□-□-□□□" → "□□□-□□□") — 틈 가운데 띠의 가로 잉크 줄 길이로도 본다
      const stroke = (y: number) => spans(next.x - end, k => ink[y * width + end + k]).some(([a, b]) => b - a >= Math.max(4, side * 0.25))
      if (bars.some(b => level(b) && b.x >= end && b.x + b.w <= next.x) || count(Math.round(cy - side * 0.15), Math.round(cy + side * 0.15) + 1, stroke)) text += "-"
      else if (next.x - end >= side) break
      text += "□"
      squares.splice(i, 1)
      end = next.x + next.w
    }
    out.push({ text, x: first.x, y: first.y, w: end - first.x, h: side, confidence: 0.9 })
  }
  return out
}

/**
 * 검출기가 놓친 쪽 번호 꼬리말 — 띄엄띄엄 얇은 "-   1   -" 는 DB 검출 지도에서 글줄로 이어지지 않아 상자가 아예 없다(국회 예산 검토
 * 보고서·연구 보고서·업무보고 첫 쪽). 쪽 아래 12%·가운데 40% 띠에서 검출 상자에 들지 않은 잉크의 외곽이 쪽 높이 0.5~2.5% 면
 * 그 외곽(여백 4px)을 인식 상자로 하나 더 낸다 — 결과가 쪽 번호 꼴("- 1 -"·"3"·"- ii -")이 아니면 버린다
 */
export function footerInkBox(rgba: Uint8Array, width: number, height: number, boxes: Box[]): Box | null {
  const top = Math.floor(height * 0.88), ink = { rgba, width, limit: 128, skip: boxes.filter(b => b.y + b.h > top) }
  const [g] = inkGroups(ink, Math.floor(width * 0.3), width * 0.7, top, height, Infinity)
  return g && g.h >= height * 0.005 && g.h <= height * 0.025 && g.w <= width * 0.2 ? padded(ink, g, 4) : null
}

/**
 * 서식 칸에서 멀리 떨어진 닫는 괄호 — "(전화 :            )" 처럼 빈칸 뒤 홀로 선 ")" 는 검출기가 상자로 잡지 않는다(법령 별지서식
 * 신청서 주소 칸). 닫히지 않은 "(" 로 끝나는 줄 박스 오른쪽, 같은 높이 띠에서 다음 박스 앞까지 잉크가 좁고 키 큰 조각 하나뿐이면
 * 그 자리에 ")" 아이템을 낸다(폭 ≤ 띠 높이 0.5·높이 ≥ 0.6, 박스 높이 16배 안 — 건축허가신청서 전화 칸은 14배)
 */
export function closingParens(rgba: Uint8Array, width: number, items: OcrItem[]): OcrItem[] {
  const dark = { rgba, width, limit: 128 }, height = pageHeight(dark)
  return items.flatMap(it => {
    const { text, y, h } = it, x0 = it.x + it.w + 2, bottom = y + h
    if (text.split("(").length <= text.split(")").length || !/\([^()]*$/.test(text)) return []
    const limit = Math.max(x0, Math.min(width, x0 + h * 16, ...items.filter(o => o !== it && o.x >= x0 && shareY(o, it) > 0).map(o => o.x)))
    // 칸 세로 테두리(띠 높이 90% 넘게 잉크인 열)에서 끊는다 — ")" 바로 뒤 테두리를 둘째 무리로 세어 놓쳤다(대리인선임허가신청서 "(전화:      )│")
    const filled = (x: number) => count(y, bottom, j => isInk(dark, x, j)) / h, wall = seek(x0, limit, x => filled(x) >= 0.9)
    const x1 = wall < limit ? seek(wall, x0, x => filled(x - 1) < 0.5, -1) : limit
    // 상자가 문 칸 가로 괘선 줄(그 구간 80% 넘게 잉크)은 빼고 본다 — 위 칸 괘선까지 문 상자는 띠 전체가 한 무리가 됐다
    // 괘선 줄 위아래 한 줄도 — 테두리와 만나는 모서리 번짐이 따로 한 무리가 됐다
    const rules: Box[] = []
    for (let j = y; j < bottom; j++) if (count(x0, x1, x => isInk(dark, x, j)) > (x1 - x0) * 0.8) rules.push({ x: x0, y: j - 1, w: x1 - x0, h: 3 })
    const ink = { ...dark, skip: rules }, [g, more] = inkGroups(ink, x0, x1, y, bottom, 1)
    if (!g || more || g.w > h * 0.5 || g.h < h * 0.6) return []
    // 칸 세로 테두리는 띠 밖으로 멀리 이어진다 — 위아래로 이어진 잉크 줄이 띠 높이 0.6배를 넘으면 뺀다(괄호는 한글 상자보다 몇 px
    // 삐져나올 뿐이다, 건축허가신청서 "(전화번호:            )")
    const end = g.y + g.h, blank = (j: number) => !count(g.x, g.x + g.w, x => isInk(ink, x, j))
    if (g.y - 1 - seek(g.y - 1, -1, blank, -1) + seek(end, Math.max(end, height), blank) - end > h * 0.6) return []
    // ")" 는 가운데가 오른쪽으로 휜다 — 위·아래 20% 줄의 잉크 x 평균보다 가운데 줄이 오른쪽
    const meanX = (from: number, to: number) => {
      let sum = 0, n = 0
      for (let j = from; j < to; j++) for (let x = g.x; x < g.x + g.w; x++) if (isInk(dark, x, j)) { sum += x; n++ }
      return sum / n
    }
    const band = Math.max(1, Math.round(g.h * 0.2)), middle = meanX(g.y + Math.floor(g.h * 0.4), g.y + Math.ceil(g.h * 0.6))
    return middle - (meanX(g.y, g.y + band) + meanX(end - band, end)) / 2 >= 0.8 ? [{ text: ")", ...g, confidence: it.confidence }] : []
  })
}
