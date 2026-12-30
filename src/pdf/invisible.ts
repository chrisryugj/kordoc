/**
 * PDF 보이지 않게 적힌 글 찾기 (invisible-text.ts): 3pt 미만 글자, 그리지 않는 글자(글 렌더 모드 3, 다 비치는 글자), 흰 바탕의 흰 글자.
 * PDF 는 칸·문단의 바탕을 따로 적지 않으므로, 흰 글자 줄의 자리에 흰색이 아닌 칠(채움·그림·무늬·굵은 선)이 있으면 보이는 글로 본다.
 * 같은 글자를 보이는 색으로 살짝 비껴 한 번 더 그린 것은 그림자·양각 글자 효과의 흰 겹이고, 쪽 밖의 글자는 출력에도 없다.
 * 스캔 PDF 는 쪽 그림 위에 OCR 로 읽은 글을 그리지 않는 글자로 얹는다(글자를 윤곽선으로 바꾼 PDF 의 검색용 글도 같다). 그것은 숨긴 글이 아니라서,
 * 그림 위의 글과 보이는 글자가 하나도 없는 쪽의 글은 세지 않는다. 코퍼스 PDF 1,911건에서 렌더 모드 3 은 두 쪽뿐이고 둘 다 쪽 그림 위다
 */

import { addInvisible, isWhitish, type InvisibleLog, type InvisibleReason } from "../invisible-text.js"
import { EV, eventLength, fillBounds, glyphInvisibility, type HayroTextPage } from "./hayro-text.js"
import { transformedRect, type ImageRegion } from "./image-regions.js"
import { turnedTransform } from "./page-rotation.js"
import { isBlankGlyph } from "./quality.js"

/** 글 층인지 볼 때 견주는 그림 수: 큰 것부터. 그림 조각 수만 개와 글 수만 줄을 함께 적은 쪽이 곱절로 늘지 않게 */
const MAX_IMAGES = 1000
/** 흰 글자 줄에서 바탕을 보는 자리 수(줄 안쪽을 고르게)와, 그 가운데 칠 위여야 보이는 글로 보는 수 */
const GROUND_SPOTS = 9, GROUND_MIN = 4
/** 흰 글자 자리를 칠·보이는 글자와 견주는 수 상한(쪽 하나). 넘으면 그 쪽의 흰 글자는 알리지 않는다: 칠 수만 개와 흰 글 수만 줄을 함께 적은 쪽 */
const MAX_GROUND_TESTS = 20_000_000

/** 스캔에 얹은 글자층으로 보는 조건: 그리지 않는 글자가 보이는 글자(쪽 번호·표시 문구)의 이 배수를 넘고, 그림 하나가 쪽 넓이의 이 비율을 넘게 덮는다 */
const SCAN_LAYER_MIN = 9, SCAN_IMAGE_MIN = 0.7

/** 그린 자리가 이어지는 한 줄. up: 글자의 위쪽 벡터(글자 크기만큼), glyphs: 흰 글자 줄의 글자 사건 자리 */
interface FaintLine { text: string; reason: InvisibleReason; x: number; y: number; endX: number; endY: number; up: [number, number]; goesOn: boolean; glyphs: number[] }

/**
 * 흰색이 아닌 색을 칠한 자리의 둘레 사각형. 그림·무늬·음영은 색을 모르니 칠한 것으로 본다. 비치는 색은 흰 종이에 비친 색으로 본다.
 * 긋기는 굵은 선 하나로 띠를 그린 것만이다: 표 테두리 사각형은 그 안을 칠하지 않는다.
 * 음영(sh)은 지금 클립(clip)을 다 칠한다: 엔진은 쪽 크기를 모르고 해석해서 그 넓이를 1×1 안의 상자로 적는다
 */
function paintedBox(ev: ArrayLike<number>, i: number, clip: ImageRegion): ImageRegion | undefined {
  const at = (k: number): number => ev[i + k]!
  if (at(0) === EV.IMAGE) return transformedRect([3, 4, 5, 6, 7, 8].map(at), 0, 0, at(1), at(2))
  // 6 은 채움에 딸린 긋기다: 채움은 바로 앞 사건에 있다
  if (at(0) !== EV.PATH || at(1) === 6) return undefined
  const over = (v: number): number => 255 - (255 - v) * at(5) / 255
  if (at(2) >= 0 && isWhitish(over(at(2)), over(at(3)), over(at(4)))) return undefined
  const ctm = [7, 8, 9, 10, 11, 12].map(at), box = at(13) === -1 ? transformedRect(ctm, at(14), at(15), at(16), at(17)) : fillBounds(ev, i + 13, ctm)
  if (box && at(2) < 0 && box.x2 - box.x1 <= 1 && box.y2 - box.y1 <= 1) return clip
  if (!box || at(1) !== 3) return box
  const half = at(6) * Math.sqrt(Math.abs(ctm[0] * ctm[3] - ctm[1] * ctm[2])) / 2
  return Math.min(box.x2 - box.x1, box.y2 - box.y1) <= half ? { x1: box.x1 - half, y1: box.y1 - half, x2: box.x2 + half, y2: box.y2 + half } : undefined
}

/**
 * 흰 글자 줄 가운데 칠한 자리에 적은 것. 줄 안 아홉 곳 가운데 네 곳 넘게 칠의 둘레 사각형에 들면 칠한 자리로 본다: 클립에 잘렸거나
 * 사각형이 아닌 칠은 둘레가 실제보다 넓지만, 보이는 글을 숨긴 글로 알리는 것보다 낫다. 칠한 차례도 보지 않는다(가린 글은 occluded-text.ts 가 뺀다).
 * 한 곳만 닿아도 칠한 자리로 보면 로고 그림 바로 뒤에 이어 적은 흰 글("고용노동부")을 놓친다: 줄의 첫머리가 그림의 오른쪽 변이다.
 * PDF 2,111건의 흰 줄은 칠 위가 아예 없거나 아홉 곳 가운데 네 곳 이상이었다
 */
function linesOnPaint(ev: ArrayLike<number>, lines: FaintLine[]): Set<FaintLine> {
  const spots = lines.flatMap(line => Array.from({ length: GROUND_SPOTS }, (_, n) => {
    const k = (n + 0.5) / GROUND_SPOTS
    return { line, on: false, x: line.x + (line.endX - line.x) * k + line.up[0] * 0.35, y: line.y + (line.endY - line.y) * k + line.up[1] * 0.35 }
  })).sort((a, b) => a.y - b.y)
  const found = new Set<FaintLine>(), painted = new Map<FaintLine, number>()
  const clips: ImageRegion[] = [{ x1: -Infinity, y1: -Infinity, x2: Infinity, y2: Infinity }]
  let mask = 0, tests = 0
  for (let i = 0; i < ev.length && found.size < lines.length; i += eventLength(ev, i)) {
    const clip = clips[clips.length - 1]
    if (ev[i] === EV.SMASK_BEGIN) mask++
    else if (ev[i] === EV.SMASK_END) mask--
    else if (ev[i] === EV.CLIP_PUSH) {
      const own = fillBounds(ev, i + 2, [1, 0, 0, 1, 0, 0]) ?? clip
      clips.push({ x1: Math.max(clip.x1, own.x1), y1: Math.max(clip.y1, own.y1), x2: Math.min(clip.x2, own.x2), y2: Math.min(clip.y2, own.y2) })
    } else if (ev[i] === EV.CLIP_POP && clips.length > 1) clips.pop()
    const box = mask ? undefined : paintedBox(ev, i, clip)
    if (!box) continue
    let lo = 0
    for (let hi = spots.length; lo < hi;) { const mid = (lo + hi) >> 1; if (spots[mid].y < box.y1) lo = mid + 1; else hi = mid }
    for (; lo < spots.length && spots[lo].y <= box.y2; lo++) {
      if (++tests > MAX_GROUND_TESTS) return new Set(lines)
      const s = spots[lo]
      if (s.on || s.x < box.x1 || s.x > box.x2) continue
      s.on = true
      const n = (painted.get(s.line) ?? 0) + 1
      painted.set(s.line, n)
      if (n >= GROUND_MIN) found.add(s.line)
    }
  }
  return found
}

/**
 * 글자 효과(그림자·양각)의 흰 겹: 글자 절반 넘게가 같은 글자를 글자 크기 1/10 안에 보이는 색으로 한 번 더 그렸다.
 * 한컴 PDF 는 그림자 글자를 짙은 색·흰색·글자 색 차례로 0.5pt 쯤 비껴 세 번 그린다
 */
function effectCopies(ev: ArrayLike<number>, lines: FaintLine[]): Set<FaintLine> {
  const key = (cp: number, x: number, y: number): string => `${cp},${Math.round(x / 4)},${Math.round(y / 4)}`
  const at = new Map<string, Array<{ i: number; line: FaintLine }>>(), twins = new Map<FaintLine, number>()
  for (const line of lines) for (const i of line.glyphs) {
    const k = key(ev[i + 1]!, ev[i + 7]!, ev[i + 8]!), cell = at.get(k)
    if (cell) cell.push({ i, line }); else at.set(k, [{ i, line }])
  }
  let tests = 0
  for (let i = 0; i < ev.length; i += eventLength(ev, i)) {
    if (ev[i] !== EV.GLYPH || glyphInvisibility(ev, i)) continue
    const x = ev[i + 7]!, y = ev[i + 8]!, near = Math.hypot(ev[i + 5]!, ev[i + 6]!) * 100
    for (const dx of [-4, 0, 4]) for (const dy of [-4, 0, 4]) {
      const cell = at.get(key(ev[i + 1]!, x + dx, y + dy))
      if (!cell) continue
      if ((tests += cell.length) > MAX_GROUND_TESTS) return new Set(lines)
      for (let k = cell.length - 1; k >= 0; k--) {
        const g = cell[k]
        if (Math.abs(ev[g.i + 7]! - x) > near || Math.abs(ev[g.i + 8]! - y) > near) continue
        cell.splice(k, 1); twins.set(g.line, (twins.get(g.line) ?? 0) + 1)
      }
    }
  }
  return new Set(lines.filter(l => (twins.get(l) ?? 0) * 2 > l.glyphs.length))
}

/**
 * 쪽(1부터) 하나의 보이지 않는 글을 줄마다 모은다. 줄은 블록과 같은 좌표(세운 쪽, 왼쪽 아래 원점)로 적는다.
 * isShape: 글자가 아니라 양식 개체의 상자 조각을 그리는 글꼴인가(글꼴 열쇠로 묻는다, symbol-fonts.ts).
 * 쪽을 덮는 그림 위에 그리지 않는 글자만 얹은 쪽(스캔에 다른 프로그램의 OCR 글을 붙인 것)이면 true 를 돌려준다
 */
export function notePdfInvisible(log: InvisibleLog, { events: ev, strings, view, turn }: HayroTextPage, page: number, isShape: (font: string) => boolean): boolean {
  const lines: FaintLine[] = [], images: ImageRegion[] = [], fonts: string[] = []
  // seen: 보이는 글자가 있는 쪽인가. apart: 마지막 줄 뒤에 보이는 글이 나왔다
  let seen = false, apart = true, mask = 0, font = "", drawn = 0, hidden = 0
  for (let i = 0; i < ev.length; i += eventLength(ev, i)) {
    const type = ev[i]
    if (type === EV.SMASK_BEGIN) mask++
    else if (type === EV.SMASK_END) mask--
    if (mask) continue
    if (type === EV.IMAGE) images.push(transformedRect([3, 4, 5, 6, 7, 8].map(k => ev[i + k]!), 0, 0, ev[i + 1]!, ev[i + 2]!))
    if (type === EV.SAVE || type === EV.FORM_BEGIN) fonts.push(font)
    else if (type === EV.RESTORE || type === EV.FORM_END) font = fonts.pop() ?? ""
    else if (type === EV.FONT) font = `hy_${strings[ev[i + 1]!] ?? ""}`
    else if (type === EV.FONT_KEY) font = strings[ev[i + 1]!] || font
    if (type !== EV.GLYPH || isShape(font)) continue
    if (Math.max(ev[i + 7]!, ev[i + 9]!) < view[0]! || Math.min(ev[i + 7]!, ev[i + 9]!) > view[2]! || ev[i + 8]! < view[1]! || ev[i + 8]! > view[3]!) continue
    const cp = ev[i + 1]!, text = isBlankGlyph(cp) ? " " : cp > 0 && cp < 0x110000 ? String.fromCodePoint(cp) : cp < 0 ? strings[-cp - 1] ?? "" : ""
    const reason = glyphInvisibility(ev, i), last = lines[lines.length - 1]
    if ((!reason || reason === "size") && text.trim()) seen = true
    if (text.trim()) { if (reason === "mode") hidden++; else drawn++ }
    if (!reason) { if (text.trim()) apart = true; continue }
    const x = ev[i + 7]!, y = ev[i + 8]!, size = Math.hypot(ev[i + 5]!, ev[i + 6]!) * 1000, gap = last ? Math.hypot(x - last.endX, y - last.endY) : Infinity
    if (last && !apart && last.reason === reason && gap <= size * 1.5) last.text += (gap > size * 0.2 ? " " : "") + text
    else { lines.push({ text, reason, x, y, endX: x, endY: y, up: [ev[i + 5]! * 1000, ev[i + 6]! * 1000], goesOn: !apart, glyphs: [] }); apart = false }
    const line = lines[lines.length - 1]
    if (reason === "color" && text.trim()) line.glyphs.push(i)
    line.endX = ev[i + 9]!; line.endY = ev[i + 10]!
  }
  const area = (r: ImageRegion): number => (r.x2 - r.x1) * (r.y2 - r.y1)
  if (images.length > MAX_IMAGES) images.sort((a, b) => area(b) - area(a)).length = MAX_IMAGES
  const layer = (l: FaintLine): boolean => l.reason === "mode" && (!seen || images.some(r => l.x >= r.x1 - 2 && l.x <= r.x2 + 2 && l.y >= r.y1 - 2 && l.y <= r.y2 + 2))
  const white = lines.filter(l => l.reason === "color"), visible = white.length ? linesOnPaint(ev, white) : new Set<FaintLine>()
  if (visible.size) seen = true
  if (visible.size < white.length) for (const l of effectCopies(ev, white.filter(l => !visible.has(l)))) visible.add(l)
  let between = false
  for (const l of lines) {
    if (visible.has(l)) { between = true; continue }
    if (layer(l)) continue
    const goesOn = l.goesOn && !between
    between = false
    const at = turn ? turnedTransform([1, 0, 0, 1, l.x, l.y], turn) : [1, 0, 0, 1, l.x - view[0]!, l.y - view[1]!]
    addInvisible(log, { text: l.text, reason: l.reason, page, context: l.text, para: log.paras++, at: { x: at[4]!, y: at[5]! }, goesOn })
  }
  return hidden > drawn * SCAN_LAYER_MIN && images.some(r => area(r) >= (view[2]! - view[0]!) * (view[3]! - view[1]!) * SCAN_IMAGE_MIN)
}
