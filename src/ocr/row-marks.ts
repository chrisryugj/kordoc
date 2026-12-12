/**
 * OCR 줄·행 가장자리 표지 찾기(engine.ts 에서 나눔): 행 머리 줄표·행 끝 상자·리더 틈 잇기·행 머리 상자,
 * 행 사이 골짜기·빈 행, 자리표시 네모, 바닥글 잉크 상자, 닫는 괄호
 */

import { grayCrop, inkStats, leaderRuns } from "./line-split.js"
import type { InkStats } from "./line-split.js"
import type { Box } from "./crop.js"
import { type OcrItem, LEADER_MIN_DOTS } from "./engine-params.js"

/**
 * 검출기가 놓친 줄 머리 대시 — 목차 하위 항목 "–  영농지원과" 의 짧은 가로 막대는 상자 밖에 홀로 남아 빠졌다(함평 목차). 한글이 두 자
 * 이상인 줄(한 자씩 벌린 칸은 아이템마다 한 자)의 가장 왼쪽 아이템 앞(띠 높이 2.5배 안), 띠 안 상자 밖 잉크가 가로 막대 하나뿐이면(높이 띠의 0.2배 이하·폭
 * 0.3~1.2배·세로 가운데 30~70%), 첫 아이템이 한글로 열면 그 자리에 "-" 아이템을 낸다
 */
export function rowHeadDashes(rgba: Uint8Array, width: number, items: OcrItem[]): OcrItem[] {
  const out: OcrItem[] = []
  const dark = (x: number, y: number) => { const p = (y * width + x) * 4; return ((rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8) < 160 }
  const inBox = (x: number, y: number) => items.some(b => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h)
  const done = new Set<OcrItem>()
  for (const it of [...items]) {
    if (done.has(it) || it.h < 12) continue
    const row = items.filter(o => Math.min(o.y + o.h, it.y + it.h) - Math.max(o.y, it.y) >= Math.min(o.h, it.h) * 0.6)
    for (const o of row) done.add(o)
    if (row.reduce((k, o) => k + (o.text.match(/[가-힣]/g)?.length ?? 0), 0) < 2) continue
    const first = row.reduce((m, o) => (o.x < m.x ? o : m))
    // 한글로 여는 항목만 — 제목 "【목차】" 앞 장식 막대를 대시로 넣었다(나라배움터 계획)
    if (!/^[가-힣]/.test(first.text)) continue
    // 숫자 칸이 둘 이상인 표 줄은 뺀다 — 예산표 "—전기요금 5,600,000원 5,600 …" 의 줄표를 "-" 로 넣었다(부천 예산서)
    if (row.filter(o => /\d/.test(o.text)).length >= 2) continue
    const y0 = Math.min(...row.map(o => o.y)), y1 = Math.max(...row.map(o => o.y + o.h)), h = y1 - y0
    const x0 = Math.max(0, Math.round(first.x - 2.5 * h)), x1 = first.x - 2
    let minX = -1, maxX = -1, minY = Infinity, maxY = -1, groups = 0
    for (let x = x0; x < x1; x++) {
      let on = false
      for (let y = y0; y < y1; y++) if (dark(x, y) && !inBox(x, y)) { on = true; if (y < minY) minY = y; if (y > maxY) maxY = y }
      if (!on) continue
      if (maxX < 0 || x - maxX > 2) { groups++; if (groups === 1) minX = x }
      maxX = x
    }
    const bw = maxX - minX + 1, bh = maxY - minY + 1, cy = ((minY + maxY) / 2 - y0) / h
    if (groups !== 1 || bh > h * 0.2 || bw < h * 0.3 || bw > h * 1.2 || cy < 0.3 || cy > 0.7) continue
    // 막대 양끝 2~4px(1px 은 막대 자신의 번짐)에 연한 잉크도 없어야 — 조직도 연결선은 줄기·흐려진 상자 테두리에 닿는다(web068 흐림 판)
    const faint = (x: number, y: number) => { const p = (y * width + x) * 4; return ((rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8) < 230 }
    let touch = minX <= x0
    for (let y = minY; y <= maxY && !touch; y++) for (let d = 2; d <= 4 && !touch; d++) touch = (minX - d >= 0 && faint(minX - d, y)) || faint(maxX + d, y)
    if (touch) continue
    // 따로 "-" 아이템으로 — 첫 아이템 글에 붙이면 한 자씩 벌린 낱말("영 농 지 원 과") 합치기가 깨진다
    // 붙임표·줄표는 막대 길이로 못 가른다(부천 예산서 줄표 "—" 0.48배 < 함평 목차 "–" 0.67배, 글꼴마다 다르다) — "-"
    out.push({ text: "-", x: minX, y: y0, w: bw, h, confidence: first.confidence })
  }
  return out
}

/**
 * 줄 끝 상자 밖 잉크 무리 — 한글이 두 자 이상인 줄(같은 높이 띠)의 가장 오른쪽 아이템 뒤에서 쪽 오른 여백(폭 95%) 앞까지, 띠 안 잉크 열이 한
 * 무리뿐이고 그 무리가 띠 높이 0.5배 이상·폭 4배 이하면 그 외곽(여백 4px)을 낸다. 다른 무리가 섞이면(표 칸·글) 내지 않는다
 */
export function rowTailBoxes(rgba: Uint8Array, width: number, items: OcrItem[]): Box[] {
  const out: Box[] = []
  const dark = (x: number, y: number) => { const p = (y * width + x) * 4; return ((rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8) < 160 }
  const done = new Set<OcrItem>()
  for (const it of items) {
    if (done.has(it) || it.h < 12) continue
    const row = items.filter(o => Math.min(o.y + o.h, it.y + it.h) - Math.max(o.y, it.y) >= Math.min(o.h, it.h) * 0.6)
    for (const o of row) done.add(o)
    // 한글 목차·본문 줄만 — 영문 그림의 축 눈금 줄에서 숫자를 지어냈다(ODL 137)
    if (row.reduce((k, o) => k + (o.text.match(/[가-힣]/g)?.length ?? 0), 0) < 2) continue
    const last = row.reduce((m, o) => (o.x + o.w > m.x + m.w ? o : m))
    // 이미 숫자로 끝난 줄은 뺀다 — 기울인 목차에서 리더 조각이 읽은 쪽 번호 잉크가 상자 밖으로 삐져 한 번 더 넣었다(khs 예산서 기울임 판)
    if (/\d$/.test(last.text.trim())) continue
    const y0 = Math.min(...row.map(o => o.y)), y1 = Math.max(...row.map(o => o.y + o.h)), h = y1 - y0
    const x0 = last.x + last.w + 4, x1 = Math.floor(width * 0.95)
    if (x1 - x0 < h) continue
    // 글자 사이 틈(띠 높이 안)은 한 무리 — 다른 무리는 높이보다 멀리 떨어진 것. 잉크 높이가 띠의 0.3배 안 되는 열(리더 점)은 무리에 넣지
    // 않는다 — 상자가 제목에서 끊긴 목차 줄은 점 줄과 쪽 번호가 한 무리로 이어져 폭 상한에 걸렸다(나라배움터 계획 "1. 운영 개요 ····· 1")
    const groups: { minX: number; maxX: number; minY: number; maxY: number }[] = []
    for (let x = x0; x < x1; x++) {
      let top = -1, bot = -1
      for (let y = y0; y < y1; y++) if (dark(x, y)) { if (top < 0) top = y; bot = y }
      if (top < 0 || bot - top + 1 < h * 0.3) continue
      const g = groups[groups.length - 1]
      if (!g || x - g.maxX > h) groups.push({ minX: x, maxX: x, minY: top, maxY: bot })
      else { g.maxX = x; g.minY = Math.min(g.minY, top); g.maxY = Math.max(g.maxY, bot) }
    }
    // 표 세로 테두리·틀 선은 띠 밖 위아래로 이어진다 — 무리 위·아래 2px 밖에 잉크가 있으면 무리로 세지 않는다(부천 예산서 표 오른끝·나라배움터 목차 틀)
    const height = Math.floor(rgba.length / 4 / width)
    const rule = (g: typeof groups[number]) => { for (let x = g.minX; x <= g.maxX; x++) if ((g.minY > 1 && dark(x, g.minY - 2)) || (g.maxY + 2 < height && dark(x, g.maxY + 2))) return true; return false }
    const ink = groups.filter(g => !rule(g))
    if (ink.length !== 1) continue
    const { minX, maxX, minY, maxY } = ink[0]
    if (maxY - minY + 1 < h * 0.5 || maxX - minX + 1 > h * 4) continue
    const pad = 4
    out.push({ x: Math.max(0, minX - pad), y: Math.max(0, minY - pad), w: maxX - minX + 1 + 2 * pad, h: maxY - minY + 1 + 2 * pad })
  }
  return out
}

/**
 * 상자 사이 리더로 갈린 목차 줄 — 잡음·흐림 판에서 리더 점이 끊기면 검출기가 [제목] [쪽 번호] 두 상자를 내고, 쪽 번호 열이 클러스터 표를
 * 불러 목차를 열 단위로 섞었다(제안요청서 목차 잡음 판, 원본 판은 리더까지 한 상자라 "제목 … 2"). 숫자만 든 아이템의 같은 줄 왼쪽 이웃과의
 * 틈(줄 높이 3배 이상)을 양쪽 줄 높이만큼 넓혀 잘라 리더 점 무리(line-split leaderRuns, 점 4개+)가 틈의 60% 넘게 덮으면 한 아이템으로 잇는다
 */
export function joinGapLeaders(rgba: Uint8Array, width: number, items: OcrItem[]): OcrItem[] {
  const gone = new Set<OcrItem>()
  const sameLine = (a: OcrItem, b: OcrItem) => Math.abs(a.y + a.h / 2 - (b.y + b.h / 2)) <= Math.max(a.h, b.h) / 2
  // 리더 점 조각만 읽힌 아이템("·", "…:")은 이웃으로 보지 않고, 틈 안에 있으면 리더로 지운다
  const junk = (o: OcrItem) => /^[\s.:\u00b7\u2022\u2026]+$/u.test(o.text)
  for (const num of [...items].sort((a, b) => a.x - b.x)) {
    if (gone.has(num) || !/^[\s.:\u00b7\u2026]*\d{1,4}$/u.test(num.text)) continue
    let left: OcrItem | null = null
    for (const o of items) if (o !== num && !gone.has(o) && !junk(o) && sameLine(o, num) && o.x + o.w <= num.x + 2 && (!left || o.x + o.w > left.x + left.w)) left = o
    if (!left || /\u2026/.test(left.text) || !/[가-힣A-Za-z]/.test(left.text)) continue
    const h = Math.max(left.h, num.h), g0 = left.x + left.w, g1 = num.x
    if (g1 - g0 < h * 3) continue
    // 위아래로도 줄 높이 0.25배 넓힌다 — 띠 높이만큼 큰 글자 성분은 괘선으로 빠진다(components)
    const pad = Math.round(h * 0.25), y = Math.max(0, Math.min(left.y, num.y) - pad), x = Math.max(0, Math.round(g0 - h))
    const box = { x, y, w: Math.min(width, Math.round(g1 + h)) - x, h: Math.min(Math.floor(rgba.length / 4 / width), Math.max(left.y + left.h, num.y + num.h) + pad) - y }
    const gray = grayCrop(rgba, width, box)
    const runs = leaderRuns(gray, box.w, box.h, inkStats(gray), LEADER_MIN_DOTS)
    const cover = runs.reduce((k, [a, b]) => k + Math.max(0, Math.min(b, g1 - box.x) - Math.max(a, g0 - box.x)), 0)
    if (cover < (g1 - g0) * 0.6) continue
    for (const o of items) if (junk(o) && sameLine(o, num) && o.x >= g0 - 2 && o.x + o.w <= g1 + 2) gone.add(o)
    // 탭으로 잇는다 — 따로 남은 두 아이템도 줄 묶기에서 탭으로 붙었고 텍스트층도 목차 탭 리더를 탭으로 준다. 순서만 바로잡는다
    left.text = left.text.trimEnd() + "\t" + num.text.replace(/^[\s.:\u00b7\u2026]+/u, "")
    const x2 = Math.max(left.x + left.w, num.x + num.w), y2 = Math.max(left.y + left.h, num.y + num.h)
    left.y = Math.min(left.y, num.y); left.w = x2 - left.x; left.h = y2 - left.y
    left.confidence = Math.min(left.confidence, num.confidence)
    gone.add(num)
  }
  return items.filter(it => !gone.has(it))
}

/**
 * 줄 머리 상자 밖 잉크 무리 — 한글·숫자로 여는 줄(한글 두 자 이상)의 가장 왼쪽 아이템 앞(줄 높이 4배 안), 띠 안 상자 밖 잉크 열이 한 무리뿐이고
 * 그 무리가 줄 높이(아이템 높이 중앙값) 0.5배 이상·폭 3배 이하면 그 외곽(여백 4px)을 낸다. 무늬 바탕 목차의 장 번호 "Ⅱ."·"Ⅲ." 는
 * 검출기가 상자를 치지 않았다(함평 계획 — 같은 열 "Ⅰ." 는 잡힘). 받을지는 인식 결과가 번호 꼴인지로 정한다(recognizePage)
 */
export function rowHeadBoxes(rgba: Uint8Array, width: number, items: OcrItem[]): Box[] {
  const out: Box[] = []
  const dark = (x: number, y: number) => { const p = (y * width + x) * 4; return ((rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8) < 160 }
  const inBox = (x: number, y: number) => items.some(b => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h)
  const height = Math.floor(rgba.length / 4 / width)
  const done = new Set<OcrItem>()
  for (const it of items) {
    if (done.has(it) || it.h < 12) continue
    const row = items.filter(o => Math.min(o.y + o.h, it.y + it.h) - Math.max(o.y, it.y) >= Math.min(o.h, it.h) * 0.6)
    for (const o of row) done.add(o)
    if (row.reduce((k, o) => k + (o.text.match(/[가-힣]/g)?.length ?? 0), 0) < 2) continue
    const first = row.reduce((m, o) => (o.x < m.x ? o : m))
    // 숫자로 여는 제목("2026년 군정목표")도 — 받을지는 인식 결과로 거른다
    if (!/^[가-힣\d]/.test(first.text)) continue
    const hs = row.map(o => o.h).sort((a, b) => a - b), h = hs[hs.length >> 1]
    const y0 = Math.min(...row.map(o => o.y)), y1 = Math.max(...row.map(o => o.y + o.h))
    const x0 = Math.max(0, Math.round(first.x - 4 * h)), x1 = first.x - 2
    if (x1 - x0 < h) continue
    let groups = 0, minX = -1, maxX = -1, minY = Infinity, maxY = -1
    for (let x = x0; x < x1; x++) {
      let on = false
      for (let y = y0; y < y1; y++) if (dark(x, y) && !inBox(x, y)) { on = true; if (y < minY) minY = y; if (y > maxY) maxY = y }
      if (!on) continue
      if (maxX < 0 || x - maxX > h) { groups++; if (groups === 1) minX = x }
      maxX = x
    }
    if (groups !== 1 || minX <= x0 || maxY - minY + 1 < h * 0.5 || maxX - minX + 1 > h * 3) continue
    // 표 세로 테두리·상자 변은 띠 밖으로 이어진다 — 무리 위·아래 2px 밖에 잉크가 있으면 뺀다
    let rule = false
    for (let x = minX; x <= maxX && !rule; x++) rule = (minY > 1 && dark(x, minY - 2) && !inBox(x, minY - 2)) || (maxY + 2 < height && dark(x, maxY + 2) && !inBox(x, maxY + 2))
    if (rule) continue
    // 여백은 무리 높이 0.3배 — 4px 로 바투 자르면 인식기가 가장자리 Ⅱ·Ⅲ 를 버리고 "." 만 읽었다
    const pad = Math.max(4, Math.round((maxY - minY + 1) * 0.3))
    out.push({ x: Math.max(0, minX - pad), y: Math.max(0, minY - pad), w: maxX - minX + 1 + 2 * pad, h: maxY - minY + 1 + 2 * pad })
  }
  return out
}

/**
 * 두 줄 상자의 가운데 빈 행 — 높이 30~70% 안에서 잉크가 폭 2% 이하인 행이 이어진 구간 중 가운데에 가장 가까운 것 [시작, 끝). 세로 괘선
 * (높이 85% 이상 잉크인 열)은 세지 않는다. splitRowBands 는 띠 잉크 폭을 글자 크기로 보아(세로쓰기 칸) 가로로 긴 두 줄을 한 띠로 합친다
 */
/** 두 줄이 맞닿아 빈 행이 없는 상자의 가를 자리 — 가운데 30~70% 띠에서 잉크가 가장 적은 행이 잉크 있는 행 중앙값의 20% 이하일 때 그 행 */
export function valleyRow(gray: Uint8Array, w: number, h: number, ink: InkStats): [number, number] | null {
  if (h < 24) return null
  const isInk = (v: number) => (ink.darkInk ? v <= ink.threshold : v > ink.threshold)
  const rows: number[] = []
  for (let y = 0; y < h; y++) { let n = 0; for (let x = 0; x < w; x++) if (isInk(gray[y * w + x])) n++; rows.push(n) }
  const nz = rows.filter(n => n > 0).sort((p, q) => p - q)
  if (!nz.length) return null
  const med = nz[nz.length >> 1]
  let best = -1
  for (let y = Math.floor(h * 0.3); y < Math.ceil(h * 0.7); y++) if (best < 0 || rows[y] < rows[best]) best = y
  return best >= 0 && rows[best] <= med * 0.2 ? [best, best + 1] : null
}

export function midBlankRow(gray: Uint8Array, w: number, h: number, ink: InkStats): [number, number] | null {
  if (h < 24) return null
  const isInk = (v: number) => (ink.darkInk ? v <= ink.threshold : v > ink.threshold)
  const colInk = new Uint32Array(w)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (isInk(gray[y * w + x])) colInk[x]++
  const blank = (y: number) => { let n = 0; for (let x = 0; x < w; x++) if (colInk[x] < h * 0.85 && isInk(gray[y * w + x])) n++; return n <= Math.max(1, w * 0.02) }
  let best: [number, number] | null = null
  for (let y = Math.floor(h * 0.3); y < Math.ceil(h * 0.7); y++) {
    if (!blank(y)) continue
    let a = y, b = y + 1
    while (a > 0 && blank(a - 1)) a--
    while (b < h && blank(b)) b++
    if (!best || Math.abs((a + b) / 2 - h / 2) < Math.abs((best[0] + best[1]) / 2 - h / 2)) best = [a, b]
    y = b
  }
  return best
}

/**
 * 검출기가 놓친 서식 빈칸 네모 — 코드 입력 칸 "□□□"·"□□-□□□" 는 글이 아니라 가는 테두리 네모만 늘어서 검출 지도에 글줄로 잡히지
 * 않는다(법령 별지서식 건축허가 신청서 "지역 □□□ 지구 □□□"). 검출 상자에 들지 않은 잉크 성분 가운데 속 빈 정사각(한 변 12~60px —
 * 조직도의 3pt 표시 네모는 뺀다,
 * 가로세로 0.75~1.33배, 네 변이 80% 넘게 차고 안쪽 25% 테두리 안은 비었다)을 같은 줄에서 한 변 길이 안 틈으로 이어 "□" 무리로
 * 내고, 무리 사이 짧은 가로 막대(두 변 길이 안)는 "-" 로 잇는다
 */
export function placeholderSquares(rgba: Uint8Array, width: number, height: number, items: OcrItem[]): OcrItem[] {
  const dark = new Uint8Array(width * height)
  for (let p = 0, i = 0; p < dark.length; p++, i += 4) dark[p] = ((rgba[i] * 77 + rgba[i + 1] * 150 + rgba[i + 2] * 29) >> 8) < 128 ? 1 : 0
  const covered = (x: number, y: number) => items.some(b => x >= b.x - 2 && x < b.x + b.w + 2 && y >= b.y - 2 && y < b.y + b.h + 2)
  const seen = new Uint8Array(width * height)
  type C = { x0: number; y0: number; x1: number; y1: number; n: number; px: number[] }
  const squares: C[] = [], bars: C[] = []
  const stack: number[] = []
  for (let start = 0; start < dark.length; start++) {
    if (!dark[start] || seen[start]) continue
    const c: C = { x0: width, y0: height, x1: -1, y1: -1, n: 0, px: [] }
    stack.push(start); seen[start] = 1
    while (stack.length) {
      const p = stack.pop()!, x = p % width, y = (p - x) / width
      c.n++; if (c.px.length < 4000) c.px.push(p)
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y
      for (const q of [p - 1, p + 1, p - width, p + width]) if (q >= 0 && q < dark.length && !seen[q] && dark[q] && Math.abs((q % width) - x) <= 1) { seen[q] = 1; stack.push(q) }
      if (c.n > 4000) break
    }
    while (stack.length) { const p = stack.pop()!; seen[p] = 1 }
    const w = c.x1 - c.x0 + 1, h = c.y1 - c.y0 + 1
    if (c.n > 4000 || covered((c.x0 + c.x1) >> 1, (c.y0 + c.y1) >> 1)) continue
    if (h >= 2 && h <= 6 && w >= 4 && w <= 30 && c.n >= w * h * 0.7) { bars.push(c); continue }
    if (w < 12 || h < 12 || w > 60 || h > 60 || w > h * 1.33 || h > w * 1.33) continue
    const at = (x: number, y: number) => dark[y * width + x] === 1
    const row = (y: number) => { let k = 0; for (let x = c.x0; x <= c.x1; x++) if (at(x, y)) k++; return k / w }
    const col = (x: number) => { let k = 0; for (let y = c.y0; y <= c.y1; y++) if (at(x, y)) k++; return k / h }
    const edge = (vals: number[]) => Math.max(...vals) >= 0.8
    const top = edge([row(c.y0), row(c.y0 + 1)]), bottom = edge([row(c.y1), row(c.y1 - 1)]), left = edge([col(c.x0), col(c.x0 + 1)]), right = edge([col(c.x1), col(c.x1 - 1)])
    let inner = 0
    for (let y = c.y0 + Math.ceil(h * 0.25); y <= c.y1 - Math.ceil(h * 0.25); y++) for (let x = c.x0 + Math.ceil(w * 0.25); x <= c.x1 - Math.ceil(w * 0.25); x++) if (at(x, y)) inner++
    if (top && bottom && left && right && inner === 0) squares.push(c)
  }
  squares.sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0)
  const out: OcrItem[] = []
  const used = new Set<C>()
  for (const s0 of squares) {
    if (used.has(s0)) continue
    const run: C[] = [s0]
    used.add(s0)
    const side = s0.y1 - s0.y0 + 1, cy = (s0.y0 + s0.y1) / 2
    let text = "\u25a1"
    for (;;) {
      const last = run[run.length - 1]
      const next = squares.find(q => !used.has(q) && Math.abs((q.y0 + q.y1) / 2 - cy) <= side * 0.3 && q.x0 > last.x1 && q.x0 - last.x1 <= side * 2)
      if (!next) break
      const gap = next.x0 - last.x1
      const bar = bars.find(b => b.x0 > last.x1 && b.x1 < next.x0 && Math.abs((b.y0 + b.y1) / 2 - cy) <= side * 0.3)
      // 잡티가 붙은 막대는 막대 꼴 판정을 못 넘는다(잡음 판 "□□-□-□□□" → "□□□-□□□") — 틈 가운데 띠의 가로 잉크 줄 길이로도 본다
      let stroke = 0
      if (!bar) for (let y = Math.round(cy - side * 0.15); y <= Math.round(cy + side * 0.15); y++) {
        let k = 0
        for (let x = last.x1 + 1; x < next.x0; x++) { k = dark[y * width + x] ? k + 1 : 0; if (k > stroke) stroke = k }
      }
      if (bar || stroke >= Math.max(4, side * 0.25)) text += "-"
      else if (gap > side) break
      text += "\u25a1"
      used.add(next); run.push(next)
    }
    const x0 = run[0].x0, x1 = run[run.length - 1].x1
    out.push({ text, x: x0, y: s0.y0, w: x1 - x0 + 1, h: side, confidence: 0.9 })
  }
  return out
}

/**
 * 검출기가 놓친 쪽 번호 꼬리말 — 띄엄띄엄 얇은 "-   1   -" 는 DB 검출 지도에서 글줄로 이어지지 않아 상자가 아예 없다(국회 예산 검토
 * 보고서·연구 보고서·업무보고 첫 쪽). 쪽 아래 12%·가운데 40% 띠에서 검출 상자에 들지 않은 잉크의 외곽이 쪽 높이 0.5~2.5% 면
 * 그 외곽(여백 4px)을 인식 상자로 하나 더 낸다 — 결과가 쪽 번호 꼴("- 1 -"·"3"·"- ii -")이 아니면 버린다
 */
export function footerInkBox(rgba: Uint8Array, width: number, height: number, boxes: Box[]): Box | null {
  const y0 = Math.floor(height * 0.88), x0 = Math.floor(width * 0.3), x1 = Math.ceil(width * 0.7)
  let minX = Infinity, maxX = -1, minY = Infinity, maxY = -1
  for (let y = y0; y < height; y++) for (let x = x0; x < x1; x++) {
    const p = (y * width + x) * 4
    if ((rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8 >= 128) continue
    if (boxes.some(b => x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h)) continue
    if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y
  }
  if (maxX < 0) return null
  const bh = maxY - minY + 1
  if (bh < height * 0.005 || bh > height * 0.025 || maxX - minX + 1 > width * 0.2) return null
  const pad = 4, bx = Math.max(0, minX - pad), by = Math.max(0, minY - pad)
  return { x: bx, y: by, w: Math.min(width, maxX + pad + 1) - bx, h: Math.min(height, maxY + pad + 1) - by }
}

/**
 * 서식 칸에서 멀리 떨어진 닫는 괄호 — "(전화 :            )" 처럼 빈칸 뒤 홀로 선 ")" 는 검출기가 상자로 잡지 않는다(법령 별지서식
 * 신청서 주소 칸). 닫히지 않은 "(" 로 끝나는 줄 박스 오른쪽, 같은 높이 띠에서 다음 박스 앞까지 잉크가 좁고 키 큰 조각 하나뿐이면
 * 그 자리에 ")" 아이템을 낸다(폭 ≤ 띠 높이 0.5·높이 ≥ 0.6, 박스 높이 16배 안 — 건축허가신청서 전화 칸은 14배)
 */
export function closingParens(rgba: Uint8Array, width: number, items: OcrItem[]): OcrItem[] {
  const out: OcrItem[] = []
  const dark = (x: number, y: number) => { const p = (y * width + x) * 4; return ((rgba[p] * 77 + rgba[p + 1] * 150 + rgba[p + 2] * 29) >> 8) < 128 }
  for (const it of items) {
    const t = it.text.replace(/\s+$/, "")
    if ((t.match(/\(/g)?.length ?? 0) <= (t.match(/\)/g)?.length ?? 0) || !/\([^()]*$/.test(t)) continue
    const x0 = it.x + it.w + 2
    const next = items.filter(o => o !== it && o.x >= x0 && o.y < it.y + it.h && o.y + o.h > it.y).reduce((m, o) => Math.min(m, o.x), Infinity)
    let x1 = Math.min(width, next, x0 + it.h * 16)
    // 칸 세로 테두리(띠 높이 90% 넘게 잉크인 열)에서 끊는다 — ")" 바로 뒤 테두리를 둘째 무리로 세어 놓쳤다(대리인선임허가신청서 "(전화:      )│")
    const pageH = Math.floor(rgba.length / 4 / width)
    const colInk = (x: number) => { let k = 0; for (let y = it.y; y < it.y + it.h; y++) if (dark(x, y)) k++; return k }
    for (let x = x0; x < x1; x++) if (colInk(x) >= it.h * 0.9) { x1 = x; while (x1 > x0 && colInk(x1 - 1) >= it.h * 0.5) x1--; break }
    // 상자가 문 칸 가로 괘선 줄(그 구간 80% 넘게 잉크)은 빼고 본다 — 위 칸 괘선까지 문 상자는 띠 전체가 한 무리가 됐다
    const ruleRow = new Set<number>()
    // 괘선 줄 위아래 한 줄도 — 테두리와 만나는 모서리 번짐이 따로 한 무리가 됐다
    for (let y = it.y; y < it.y + it.h; y++) { let k = 0; for (let x = x0; x < x1; x++) if (dark(x, y)) k++; if (k > (x1 - x0) * 0.8) for (const d of [-1, 0, 1]) ruleRow.add(y + d) }
    let minX = Infinity, maxX = -1, minY = Infinity, maxY = -1, cols = 0, prevOn = false, runs = 0
    for (let x = x0; x < x1; x++) {
      let on = false
      for (let y = it.y; y < it.y + it.h; y++) if (!ruleRow.has(y) && dark(x, y)) { on = true; if (y < minY) minY = y; if (y > maxY) maxY = y }
      if (on) { cols++; if (!prevOn) runs++; if (x < minX) minX = x; maxX = x }
      prevOn = on
    }
    if (runs !== 1 || maxX - minX + 1 > it.h * 0.5 || maxY - minY + 1 < it.h * 0.6) continue
    // 칸 세로 테두리는 띠 밖으로 멀리 이어진다 — 위아래로 이어진 잉크 줄이 띠 높이 0.6배를 넘으면 뺀다(괄호는 한글 상자보다 몇 px
    // 삐져나올 뿐이다, 건축허가신청서 "(전화번호:            )")
    const inkRow = (y: number) => { for (let x = minX; x <= maxX; x++) if (dark(x, y)) return true; return false }
    let over = 0
    for (let y = minY - 1; y >= 0 && !ruleRow.has(y) && inkRow(y) && over <= it.h; y--) over++
    for (let y = maxY + 1; y < pageH && !ruleRow.has(y) && inkRow(y) && over <= it.h; y++) over++
    if (over > it.h * 0.6) continue
    // ")" 는 가운데가 오른쪽으로 휜다 — 위·아래 20% 줄의 잉크 x 평균보다 가운데 줄이 오른쪽
    const meanX = (ya: number, yb: number) => { let sx = 0, k = 0; for (let y = ya; y < yb; y++) for (let x = minX; x <= maxX; x++) if (dark(x, y)) { sx += x; k++ } return k ? sx / k : NaN }
    const ch = maxY - minY + 1, band = Math.max(1, Math.round(ch * 0.2))
    const ends = (meanX(minY, minY + band) + meanX(maxY + 1 - band, maxY + 1)) / 2, mid = meanX(minY + Math.floor(ch * 0.4), minY + Math.ceil(ch * 0.6))
    if (!(mid - ends >= 0.8)) continue
    out.push({ text: ")", x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1, confidence: it.confidence })
  }
  return out
}
