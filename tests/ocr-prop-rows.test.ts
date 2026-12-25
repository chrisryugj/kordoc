/** OCR 줄·칸 규칙: 검출이 놓친 잉크 되살리기, 줄 가르기와 합치기, 상자 외곽, 숫자와 칸 다시 읽기 */

import { it } from "node:test"
import assert from "node:assert/strict"
import { type Gen, prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"
import {
  DEFAULT_OCR_TUNING, OcrEngine, type OcrItem, badThousands, closingParens, footerInkBox, joinGapLeaders, midBlankRow, placeholderSquares,
  rereadDecimalPair, rereadNumberText, rowHeadBoxes, rowHeadDashes, rowTailBoxes, singleNumberText, valleyRow,
} from "../src/ocr/engine.js"
import {
  circledAt, edgeTrim, grayCrop, inkBounds, inkStats, type InkStats, leaderRuns, leadingBullet, ringBullet, splitRowBands, stackedGlyphBands, tallInkCount,
  valleyBands,
} from "../src/ocr/line-split.js"
import { mergeRowOverlaps, mergedParts } from "../src/ocr/row-merge.js"
import { copyOcrTextGaps, findOcrTextGaps, ocrTextGaps, rememberOcrTextGaps } from "../src/ocr/text-gaps.js"
import { ocrItemsToBlocks } from "../src/ocr/pdf-ocr.js"
import { rescueEmptyCells } from "../src/ocr/empty-cell-rescue.js"
import { type LineReader, rereadStackedCells } from "../src/ocr/stacked-cell-lines.js"

const box = (x: number, y: number, w: number, h: number) => ({ x, y, w, h })
type Box = ReturnType<typeof box>
const grow = (b: Box, by: number) => box(b.x - by, b.y - by, b.w + 2 * by, b.h + 2 * by)
const read = (text: string, x: number, y: number, w: number, h: number, confidence = 0.95): OcrItem => ({ text, x, y, w, h, confidence })
/** 줄 가르기 함수들이 받는 앞 네 인자 */
const crop = (p: Paper) => { const gray = p.gray(); return [gray, p.w, p.h, inkStats(gray)] as const }

/** 글씨 대신 쓰는 빗금 무늬: 행마다 잉크 열이 엇갈려 세로 괘선으로 보이지 않는다 */
function hatch(p: Paper, x: number, y: number, w: number, h: number) {
  for (let r = 0; r < h; r++) for (let c = r % 3; c < w; c += 3) p.rect(x + c, y + r, 1, 1)
}

/** 검출 상자와 읽은 글을 정해 둔 인식기 */
const fakeEngine = (boxes: Box[], reader: (at: Box, stretch?: number) => [text: string, confidence: number] | null): OcrEngine =>
  Object.assign(Object.create(OcrEngine.prototype), {
    detect: async () => boxes,
    recognizeJobs: async (_rgba: Uint8Array, _width: number, jobs: { box: Box; stretch?: number }[]) => jobs.map(job => {
      const got = reader(job.box, job.stretch)
      return got && { text: got[0], confidence: got[1], steps: [...got[0]].map((_, i) => i), stepPx: job.box.w / got[0].length }
    }),
  })

// ─── 검출기가 상자를 치지 않은 잉크 ───

prop("쪽 아래 가운데에서 쪽 번호 크기인 상자 밖 잉크만 그 외곽에 4px 을 두른 상자로 나온다", 90, g => {
  const p = new Paper(400, 600), w = g.int(20, 96), h = g.int(1, 18), x = g.int(120, 280 - w), y = g.int(528, 600 - h), taken = g.chance(0.2)
  p.rect(x, y, 5, h).rect(x + w - 5, y, 5, h)
  p.rect(112, y, 6, 3).rect(282, y, 6, 3).rect(x, 520, 9, 6) // 띠 밖 잉크
  const sized = w <= 80 && h >= 3 && h <= 15 // 폭 20%, 높이 0.5~2.5%
  const want = sized && !taken ? box(x - 4, y - 4, w + 8, Math.min(600, y + h + 4) - y + 4) : null
  assert.deepEqual(footerInkBox(p.rgba, 400, 600, taken ? [box(x, y, w, h)] : []), want)
}) // 187b5b35

/** 높이 h 인 줄 옆 빈자리에 세운 두 획. 사이 빈 열이 줄 높이보다 좁아야 한 무리다 */
function strokes(g: Gen, p: Paper, x: number, y: number, h: number) {
  const tall = g.int(Math.ceil(h * 0.6), h - 4), top = y + g.int(2, h - tall - 2), apart = g.pick([g.int(1, h - 2), h - 1, h])
  p.rect(x, top, 3, tall).rect(x + 3 + apart, top, 3, tall)
  return { ink: box(x, top, apart + 6, tall), one: apart < h }
}

prop("한글 줄 뒤에 홀로 선 글자 크기 잉크 무리만 4px 을 두른 상자로 나온다", 120, g => {
  const h = g.int(20, 44), y = g.int(8, 30), p = new Paper(1000, y + h + 30), x = g.int(650, 820), word = g.word(4)
  const miss = g.pick(["", "", "", "영문", "숫자 끝", "괘선"]), text = miss === "영문" ? "Overview" : miss === "숫자 끝" ? `${word} ${g.int(1, 99)}` : word
  const line = g.chance(0.5) ? [read(text, 20, y, 8 * h, h)] : [...text].map((c, i) => read(c, 20 + i * h, y, h - 4, h)) // 한 상자 또는 글자마다
  const { ink, one } = miss === "괘선" ? { ink: box(x, 0, 2, p.h), one: false } : strokes(g, p, x, y, h)
  if (miss === "괘선") p.rect(x, 0, 2, p.h)
  if (g.chance(0.5)) for (let dot = 30 + 8 * h; dot < x - 8; dot += 12) p.rect(dot, y + h * 0.6, 3, 3) // 리더 점
  if (g.chance(0.5)) p.rect(x + ink.w + h + g.int(2, 20), 0, 2, p.h) // 오른쪽 틀 선
  assert.deepEqual(rowTailBoxes(p.rgba, p.w, line), one && !miss ? [grow(ink, 4)] : [])
}) // e58b9ec6 c1dc1091 60c5e89e 26d46231

prop("한글이나 숫자로 여는 줄 앞에 홀로 선 글자 크기 잉크 무리만 그 높이 0.3배를 두른 상자로 나온다", 90, g => {
  const h = g.int(20, 40), y = g.int(16, 30), x = 5 * h, p = new Paper(x + 9 * h, y + h + 30), miss = g.pick(["", "", "", "영문", "괘선", "읽힘"])
  const { ink, one } = strokes(g, p, g.int(x - 4 * h + 1, x - h - 9), y, h)
  if (miss === "괘선") p.rect(ink.x, 0, 2, p.h)
  const line = [read(miss === "영문" ? "Overview" : g.pick(["", "2026년 "]) + g.word(4), x, y, 8 * h, h)]
  if (miss === "읽힘") line.push(read("Ⅱ.", ink.x, ink.y, ink.w, ink.h))
  assert.deepEqual(rowHeadBoxes(p.rgba, p.w, line), one && !miss ? [grow(ink, Math.max(4, Math.round(ink.h * 0.3)))] : [])
}) // 87cf5842

prop("한글로 여는 줄 앞에 아무것도 닿지 않고 홀로 선 짧은 가로 막대만 그 자리 - 가 된다", 90, g => {
  const h = g.int(20, 44), y = g.int(8, 30), x = 3 * h + 10, p = new Paper(x + 9 * h, y + h + 20), miss = g.pick(["", "", "닿음", "괄호 제목", "숫자 칸"])
  const w = g.int(Math.ceil(h * 0.32), Math.floor(h * 1.1)), at = g.int(x - Math.floor(2.5 * h) + 2, x - w - 8)
  const top = y + Math.round(h * g.num(0.35, 0.6)), far = g.int(2, 4)
  p.rect(at, top, w, g.int(1, Math.max(1, Math.floor(h * 0.15))))
  if (miss === "닿음") p.rect(g.pick([at - far, at + w - 1 + far]), top - 6, 1, 13, g.int(165, 225)) // 막대 끝 옆의 연한 잉크
  const line = [read(miss === "괄호 제목" ? "【목차】" : g.word(4), x, y, 4 * h, h)]
  if (miss === "숫자 칸") line.push(...[5, 7].map(k => read("5,600", x + k * h, y, h, h)))
  assert.deepEqual(rowHeadDashes(p.rgba, p.w, line), miss ? [] : [read("-", at, y, w, h)])
}) // c1dc1091 60c5e89e

prop("닫히지 않은 ( 로 끝난 줄 뒤 16배 안에 홀로 선 오른쪽으로 휜 획만 그 자리 ) 가 된다", 120, g => {
  const h = g.int(24, 44), y = 50, p = new Paper(130 + 18 * h, y + h + 50), miss = g.pick(["", "", "", "획 없음", "곧은 획", "닫힌 글"])
  // 획은 줄보다 조금 짧거나 위아래로 삐져나온다
  const x = 122 + g.int(h, 15 * h), out = g.int(-Math.floor(h * 0.15), Math.floor(h * 0.2)), tall = h + 2 * out
  const bend = miss === "곧은 획" ? 0 : Math.max(4, Math.round(h * 0.18)), after = x + bend + g.int(4, h >> 1), next = g.pick(["", "테두리", "다음 상자"])
  if (miss !== "획 없음") for (let k = 0; k < tall; k++) p.rect(x + Math.round(bend * Math.sin(k / (tall - 1) * Math.PI)), y - out + k, 2, 1)
  const line = [read(miss === "닫힌 글" ? "(전화)" : g.pick(["(전화 :", "가(나)(다"]), 20, y, 100, h)]
  if (next === "테두리") p.rect(after, 0, 2, p.h)
  if (next === "다음 상자") { p.rect(after, y + 4, 20, h - 8); line.push(read("다음", after, y, 20, h)) }
  if (g.chance(0.5)) p.rect(0, y + g.int(0, 1), next ? after : p.w, 1) // 위 칸 가로 괘선
  const got = closingParens(p.rgba, p.w, line)
  assert.deepEqual(got.map(r => [r.text, r.x + r.w]), miss ? [] : [[")", x + bend + 2]]) // 줄보다 삐져나온 끝은 상자에 넣지 않아 왼끝은 조금 안쪽일 수 있다
  assert.ok(got.every(r => r.x >= x && r.y >= y - 1 && r.y + r.h <= y + h), JSON.stringify(got))
}) // e17432cf 2f230e67 897c9a8e

prop("한 줄에 선 빈 네모는 한 변 안쪽 틈이면 □□ 로, 막대가 낀 틈이면 □-□ 로 이어져 나온다", 60, g => {
  const s = g.int(12, 48), t = g.int(1, Math.max(1, Math.floor(s * 0.12))), y = 10, p = new Paper(24 * s, s + 40), want: OcrItem[] = []
  let x = 4
  g.times(g.int(1, 7), i => {
    const joint = i ? g.pick(["", "-", " "]) : " ", bar = Math.max(5, Math.ceil(s * 0.4)), mid = y + (s >> 1) - 1
    if (joint === "-") p.rect(x + 3, mid, bar, 2).rect(x + 3 + (bar >> 1), mid, 1, g.pick([2, 8])) // 잡티가 붙기도 한다
    if (i) x += joint === "-" ? bar + 6 : joint ? g.int(s, 2 * s - 1) : g.int(2, s - 1)
    p.frame(x, y, s, s, t)
    if (joint === " ") want.push(read("□", x, y, s, s, 0.9))
    else Object.assign(want.at(-1)!, { text: want.at(-1)!.text + joint + "□", w: x + s - want.at(-1)!.x })
    x += s
  })
  p.frame(x + 3, y, s, s, t).frame(4, s + 20, 8, 8, 1) // 이미 읽힌 네모와 작은 표시 네모
  assert.deepEqual(placeholderSquares(p.rgba, p.w, p.h, [read("가", x + 3, y, s, s)]), want)
}) // e820e93e 60c5e89e

prop("제목과 쪽 번호 사이를 리더 점이 채울 때만 탭으로 이은 한 아이템이 두 상자를 덮는다", 60, g => {
  const h = g.int(16, 40), w = g.int(2, 6) * h, gap = g.int(4 * h, 14 * h), x = 5 + w + gap, p = new Paper(x + 2 * h, 3 * h), filled = g.pick([0, 0.45, 1, 1])
  const d = Math.max(2, Math.round(h / 9)), pitch = d * g.int(3, 4), half = h >> 1
  p.rect(5, h, w, h, 40).rect(x, h, half, h, 40)
  for (let at = 5 + w + pitch; at + d < 5 + w + gap * filled - 2; at += pitch) p.rect(at, 2 * h - d - 1, d, d, 40)
  const title = read(g.word(3), 5, h, w, h), no = String(g.int(1, 999)), page = read(g.pick(["", "…"]) + no, x, h, half, h, 0.8), crumb = read("·", x - 2 * h, h, h, h)
  const want = filled === 1 ? [{ ...title, text: `${title.text}\t${no}`, w: x + half - 5, confidence: 0.8 }] : [page, title, crumb].map(o => ({ ...o }))
  assert.deepEqual(joinGapLeaders(p.rgba, p.w, [page, title, crumb]), want)
}) // 41127c2a

prop("검출이 놓치거나 한데 묶은 글도 쪽을 읽으면 저마다 한 번씩 나온다", 6, async g => {
  const p = new Paper(900, 1000), h = g.int(24, 32), [paren, squares, dash, leader, touching, stack, pairs] = g.shuffle(g.times(7, i => 30 + 110 * i))
  const [body, title, top, bottom] = [5, 3, 4, 4].map(g.word), no = String(g.int(1, 999)), lost = `${g.int(10, 39)}.${g.int(1, 9)}/18.1`
  /** 검출된 상자와 놓친 자리마다 인식기가 읽는 글 */
  const found: [text: string, at: Box, confidence?: number][] = [["(전화 :", box(16, paren - 4, 108, h + 8)], [body, box(196, dash - 4, 158, h + 8)]]
  const missed: typeof found = [[`- ${no} -`, box(396, 926, 78, 23)], [top, box(16, touching - 4, 308, h + 5)], [bottom, box(16, touching + h + 1, 308, h + 5)]]
  hatch(p, 400, 930, 70, 15) // 쪽 번호 꼬리말
  hatch(p, 20, paren, 100, h)
  p.ring(300, paren + h / 2, h / 2, 3).rect(300 - h, paren, 1.25 * h, h + 1, 255) // 오른쪽만 남긴 고리가 닫는 괄호다
  for (const k of [0, 1, 2]) p.frame(400 + k * (h + 4), squares, h, h, 2) // 서식 빈칸 네모
  hatch(p, 200, dash, 150, h)
  p.rect(160, dash + h / 2, 14, 2) // 줄 머리 줄표
  p.rect(20, leader, 100, h, 40).rect(500, leader, 30, h, 40)
  for (let x = 130; x < 490; x += 10) p.rect(x, leader + h - 5, 3, 3, 40) // 제목과 쪽 번호 사이 리더 점
  found.push([title, box(16, leader - 4, 108, h + 8)], [no, box(496, leader - 4, 38, h + 8)])
  hatch(p, 20, touching, 300, h)
  hatch(p, 20, touching + h + 2, 300, h)
  p.rect(150, touching + h, 12, 2) // 두 줄을 잇는 획
  found.push([g.word(5), box(16, touching - 4, 308, 2 * h + 10), 0.6], ["", box(591, stack - 4, 42, 59)])
  // 세로로 쌓은 낱말과, 첫 수의 점이 빠져 읽힌 소수 짝들
  for (const [i, c] of ["서", "울"].entries()) { hatch(p, 600, stack + 27 * i, 24, 24); missed.push([c, box(595, stack - 3 + 27 * i, 34, 29)]) }
  for (const k of [0, 1, 2, 3, 4]) { hatch(p, 20 + 170 * k, pairs, 120, h); found.push([k ? "12.1/18.1" : lost.replace(".", ""), box(16 + 170 * k, pairs - 4, 128, h + 8)]) }
  const off = (a: Box, b: Box) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y) + Math.abs(a.w - b.w) + Math.abs(a.h - b.h)
  const engine = fakeEngine(found.map(f => f[1]), (at, stretch) => {
    const [text, , confidence = 0.95] = [...found, ...missed].reduce((a, b) => off(b[1], at) < off(a[1], at) ? b : a)
    return text ? [stretch ? lost : text, confidence] : null
  })
  const want = [`- ${no} -`, "(전화 :", ")", "□□□", "-", body, `${title}\t${no}`, top, bottom, "서울", lost, ...Array(4).fill("12.1/18.1")]
  assert.deepEqual((await engine.recognizePage(p.rgba, p.w, p.h)).map(r => r.text).sort(), want.sort())
}) // 187b5b35 e17432cf e820e93e c1dc1091 41127c2a 9c5f0d71 fe7b3a1e f6afd727

// ─── 줄 가르기 ───

prop("두 줄을 문 상자를 가르는 자리는 줄 사이 빈 틈 전체이고 획이 틈을 이으면 그 안의 가장 옅은 행이다", 80, g => {
  const low = g.chance(0.2), a = low ? 4 : g.int(14, 40), gap = g.int(1, low ? 3 : 12), w = g.int(120, 300), top = 6 + a
  const p = new Paper(w, 2 * a + gap + 12), tie = g.pick([0, 2, Math.ceil(w * 0.03)]), single = g.chance(0.25)
  if (single) for (let x = 10; x < w - 10; x += 3) p.rect(x, 6, 1, Math.round(p.h * g.num(0.7, 0.84))) // 세로획이 이어진 한 줄
  else {
    hatch(p, 10, 6, w - 20, a)
    hatch(p, 10, top + gap, w - 20, a)
    p.rect(w >> 1, top, tie, gap)
  }
  if (g.chance(0.5)) p.rect(2, 0, 2, p.h) // 칸 세로 테두리
  const cuttable = !single && !low, cut = valleyRow(...crop(p))
  assert.deepEqual(midBlankRow(...crop(p)), cuttable && tie <= 2 ? [top, top + gap] : null)
  assert.ok(cuttable ? cut && cut[0] >= top && cut[1] === cut[0] + 1 && cut[1] <= top + gap : !cut, `${cut}`)
}) // 9119c2f2 9c5f0d71

prop("맞닿은 k 줄 상자는 줄 경계가 옅을 때만 그 경계에서 빈틈없는 k 띠로 갈린다", 45, g => {
  const k = g.int(2, 4), line = g.int(18, 40), w = g.int(80, 200), p = new Paper(w, k * line), soft = Math.max(2, Math.round(line * 0.1)), seam = g.pick([1, 3, w >> 1])
  hatch(p, 10, 0, w - 20, p.h)
  for (let j = 0; j <= k; j++) p.rect(0, j * line - soft, w, 2 * soft, 255).rect(10, j * line - soft, seam, 2 * soft)
  if (g.chance(0.5)) p.rect(2, 0, 1, p.h) // 높이를 꿰는 칸 괘선은 띠에 들지 않는다
  const bands = valleyBands(...crop(p), k)
  if (seam > 3) return assert.equal(bands, null)
  assert.deepEqual(bands!.map(b => b.y0), [0, ...bands!.map(b => b.y1)].slice(0, k))
  assert.equal(bands!.at(-1)!.y1, p.h)
  bands!.forEach((b, i) => assert.ok(Math.abs(b.y1 - (i + 1) * line) <= soft + 1 && b.x0 >= 10, JSON.stringify(b)))
}) // 950a827f

prop("세로로 쌓인 글자는 괘선과 끝에 걸린 이웃 줄 조각을 빼고 글자마다 한 띠이고 글자가 없으면 상자 전체가 한 띠다", 80, g => {
  const n = g.int(0, 5), s = g.int(16, 30), gap = g.int(5, 12), foot = g.pick([0, 12]), x = g.int(6, 30), w = x + s + g.int(6, 50)
  const p = new Paper(w, n ? 12 + n * (s + gap) - gap + foot : 40), tops = g.times(n, i => 12 + i * (s + gap))
  for (const y of tops) {
    hatch(p, x, y, s, s)
    p.rect(x, y, 1, s) // 같은 열에 선 세로획
    if (g.chance(0.5)) p.rect(x, y + (s >> 1) - 1, s, 2, 255) // 글자 안 빈 행
  }
  if (g.chance(0.5)) p.rect(g.int(0, 1), 0, 2, p.h)
  if (n && g.chance(0.5)) p.rect(x, 0, s, 3).rect(x, p.h - 3, s, foot && 3)
  const want = tops.map(y => ({ y0: y, y1: y + s, x0: n > 1 ? x : 0, x1: n > 1 ? x + s : w }))
  assert.deepEqual(splitRowBands(...crop(p), 0.45), n ? want : [{ y0: 0, y1: p.h, x0: 0, x1: w }])
})

prop("글자 둘에서 넷이 쌓여 잉크 키가 폭의 1.6배를 넘을 때만 세로쓰기로 보고 글자마다 띠를 낸다", 60, g => {
  const n = g.int(1, 5), s = g.int(20, 30), gap = g.int(9, 14), tall = n * (s + gap) - gap, wide = n === 2 ? Math.round(tall / g.num(1.25, 2.4)) : s
  const p = new Paper(wide + 20, tall + 16), tops = g.times(n, i => 8 + i * (s + gap))
  for (const y of tops) hatch(p, 10, y, wide, s)
  assert.deepEqual(stackedGlyphBands(...crop(p)), n > 1 && n < 5 && tall >= 1.6 * wide ? tops.map(y => ({ y0: y, y1: y + s, x0: 10, x1: 10 + wide })) : null)
}) // fe7b3a1e

// ─── 상자 외곽과 테두리 ───

type Bounds = { x0: number; x1: number; y0: number; y1: number }
/** 조각을 그대로, 또는 반 바퀴 돌려 재고 답을 되돌린다. 왼쪽·위에서 선 규칙은 오른쪽·아래에서도 서야 한다 */
function either(turn: boolean, p: Paper, measure: (gray: Uint8Array, w: number, h: number, ink: InkStats) => Bounds | null): Bounds | null {
  const gray = turn ? p.gray().reverse() : p.gray(), b = measure(gray, p.w, p.h, inkStats(gray))
  return b && turn ? { x0: p.w - b.x1, x1: p.w - b.x0, y0: p.h - b.y1, y1: p.h - b.y0 } : b
}

prop("잉크 외곽은 괘선과 그 옆 번짐·잡티, 점선 너머 이웃 칸 조각을 뺀 글자의 네 끝이다", 160, g => {
  const w = g.int(60, 160), h = g.int(40, 70), p = new Paper(w, h), top = Math.ceil(h * 0.25) + g.int(5, 8), end = g.int(w >> 1, w - 6), low = h - g.int(1, 8)
  const beside = g.pick(["", "괘선", "번짐", "잡티", "이어진 획"])
  const above = beside ? g.pick(["", "가로 괘선"]) : g.pick(["", "가로 괘선", "점선", "점선 너머", "작은 글줄"])
  const specks = g.int(1, 2), blank = g.int(1, 6), left = beside === "이어진 획" ? 1 : beside === "잡티" ? 1 + specks + blank : g.int(8, 20)
  const want = { x0: left, x1: end, y0: top, y1: low }, on = g.int(1, 3), period = on + g.int(1, 3), dots = above === "작은 글줄" ? 2 : g.int(4, h >> 2)
  hatch(p, left, top, end - left, low - top)
  if (left > 7 && g.chance(0.5)) p.rect(left, top, 1, low - top) // 첫 글자의 곧은 세로획
  if (beside) p.rect(0, 0, 1, h)
  if (beside === "번짐") for (let y = g.int(0, 2); y < h; y += 3) p.rect(1, y, 1, 2)
  if (beside === "잡티") {
    for (let k = 1; k <= specks; k++) p.rect(k, top + g.int(0, 8), 1, g.int(1, 4))
    if (blank < 3) want.x0 = 1 // 글에 바짝 붙은 잡티는 글이다
  }
  if (above === "가로 괘선") p.rect(0, g.int(0, 2), w, 1)
  if (/점선|작은/.test(above)) for (let x = 0; x < w; x += period) p.rect(x, dots, on, above === "작은 글줄" ? 8 : 1)
  if (/너머|작은/.test(above)) p.rect(g.int(left, end - 4), 0, 4, 2)
  // 너머가 빈 점선과 작은 글줄은 외곽에 든다
  if (/점선$|작은/.test(above)) {
    const last = Math.min(w, Math.floor((w - 1) / period) * period + on)
    Object.assign(want, { x0: 0, x1: Math.max(end, last), y0: above === "점선" ? dots : 0 })
  }
  assert.deepEqual(either(g.chance(0.5), p, inkBounds), want)
  assert.deepEqual(inkBounds(...crop(new Paper(w, h))), { x0: 0, y0: 0, x1: w, y1: h })
}) // dc284027 1de0a59b 7b93e753

prop("상자 좌우 끝의 실선·겹선·점선 테두리는 글과 떨어져 있을 때만 마지막 선 바로 안쪽까지 잘린다", 160, g => {
  const h = g.int(36, 60), w = g.int(140, 240), p = new Paper(w, h), space = Math.round(h * 0.1), at = g.int(1, 6), top = g.int(10, 13)
  const edge = g.pick(["", "실선", "겹선", "점선", "이웃 글자", "글자 줄기"]), room = g.pick([space - 1, space, space + 4])
  let inner = 0 // 마지막 테두리 다음 열
  if (edge === "실선") { inner = at + g.int(1, 3); p.rect(at, 0, inner - at, h) }
  if (edge === "겹선") { inner = at + 1 + g.int(2, space); p.rect(at, 0, 1, h).rect(inner - 1, 0, 1, h) }
  if (edge === "점선") { for (let y = g.int(0, 2); y < h; y += 4) p.rect(at, y, 1, 2); inner = at + 1 }
  if (edge === "이웃 글자") { p.rect(0, 14, 3, 12).rect(at + 4, 0, 1, h); inner = at + 5 } // 괘선 너머 이웃 칸 글자
  if (edge === "글자 줄기") p.rect(at, top, 3, Math.floor(h * 0.8))
  g.times(g.int(1, 4), k => hatch(p, (inner || 9) + room + 30 * k, top, 22, h - 5 - top))
  if (edge !== "글자 줄기" && g.chance(0.4)) p.rect(0, g.int(0, 2), w, 1) // 상자가 문 칸 가로 괘선
  assert.deepEqual(either(g.chance(0.5), p, edgeTrim), inner && room >= space ? { x0: inner, x1: w, y0: 0, y1: h } : null)
}) // 7fe511ea

prop("상자 위아래 끝에 걸린 이웃 줄 조각은 글자가 둘 이상일 때만 글과의 빈 틈 가운데까지 잘린다", 120, g => {
  const n = g.int(1, 4), h = g.int(36, 60), w = 30 * n + 40, p = new Paper(w, h), [over, under] = g.times(2, () => g.pick([0, 3, 4])), edge = g.chance(0.5)
  // 조각이 위아래에 다 걸렸는데 틈이 높이의 15% 안이면 조각까지 이어진 글자 획이 점선 테두리로 보인다
  const far = Math.ceil(h * 0.15) + 1, [top, foot] = [over, under].map(piece => piece + (over && under || !piece ? far : g.int(3, far)))
  const draw = g.pick([(x: number) => hatch(p, x, top, 22, h - top - foot), (x: number) => p.rect(x, top, 22, h - top - foot)])
  g.times(n, k => draw(10 + 30 * k))
  p.rect(10, 0, 30 * n - 8, over).rect(10, h - under, 30 * n - 8, under)
  if (edge) p.rect(w - 3, 0, 1, h) // 칸 세로 테두리
  const cut = (piece: number, pad: number) => piece && n > 1 ? (piece + pad) >> 1 : 0, want = { x0: 0, x1: edge ? w - 3 : w, y0: cut(over, top), y1: h - cut(under, foot) }
  if (want.y0 > 5 && g.chance(0.4)) p.rect(0, 5, w, 1) // 조각과 글 사이 칸 가로 괘선
  assert.deepEqual(either(g.chance(0.5), p, edgeTrim), edge || want.y0 || want.y1 < h ? want : null)
})

prop("글자 옆에 한 줄로 고르게 늘어선 작은 점 넷 이상만 첫 점부터 끝 점까지 한 리더로 나온다", 120, g => {
  const tall = g.int(24, 40), size = Math.floor(tall * 0.3), miss = g.pick(["", "", "", "셋", "큰 점", "성긴 점", "글자 위", "두 행 사이", "가는 점 섞임", "키 큰 점 둘", "없음"])
  const n = miss === "셋" ? 3 : g.int(4, 12), d = miss === "큰 점" ? size + 1 : g.int(2, miss === "키 큰 점 둘" ? Math.floor(size / 3) : size), step = d + (miss === "성긴 점" ? tall + 1 : g.int(2, tall))
  const x = 40 + g.int(1, 2 * tall), p = new Paper(x + n * step + 60, 2 * tall + 30), split = g.chance(0.5) // 두 조각으로 된 한 글자
  const y = miss === "두 행 사이" ? tall + 8 : miss === "글자 위" ? 1 : 20 + g.int(split ? Math.ceil(tall * 0.6) + 2 : 0, tall - d)
  p.rect(14, 20, 26, tall)
  if (split) p.rect(14, 20 + tall * 0.6, 26, 2, 255)
  if (miss === "두 행 사이") p.rect(14, 0, 26, 20 + tall, 255).rect(14, 0, 26, tall).rect(14, tall + 20, 26, 10)
  if (g.chance(0.5)) p.rect(4, 0, 2, p.h) // 칸 세로 괘선
  if (miss !== "없음") for (let k = 0; k < n; k++) {
    if (miss === "가는 점 섞임" && k % 2) p.rect(x + k * step, y, 1, Math.min(size, 3 * d))
    else if (miss === "키 큰 점 둘" && k < 2) p.rect(x + k * step, y - d, d, 3 * d)
    else p.rect(x + k * step, y, d, d)
  }
  if (!miss && g.chance(0.5)) p.rect(x + n * step + 8, 20, 12, tall) // 쪽 번호
  assert.deepEqual(leaderRuns(...crop(p), 4), miss ? [] : [[x, x + (n - 1) * step + d]])
})

prop("키 큰 덩어리 수는 점·쉼표·괘선을 뺀 글자 수이고 잉크는 두 밝기 가운데 좁게 덮은 쪽이다", 40, g => {
  const n = g.int(1, 6), v = g.int(0, 120), bg = g.int(150, 255), dark = g.chance(0.7), p = new Paper(20 + 30 * n, 60, dark ? bg : v), ink = dark ? v : bg
  for (let k = 0; k < n; k++) p.stroke(24 + 30 * k, 12, 16 + 30 * k, 44, 3, ink).rect(30 + 30 * k, 40, 4, 5, ink)
  if (g.chance(0.5)) p.rect(2, 0, 2, 60, ink)
  const { darkInk, contrast } = inkStats(p.gray())
  assert.deepEqual([tallInkCount(...crop(p)), darkInk, Math.round(contrast)], [n, dark, bg - v])
})

it("줄 머리의 가운뎃점·속 빈 원·원문자는 글머리 기호가 아니고, 고리 속 숫자는 원문자이며, 한쪽이 두꺼운 고리도 ○ 다", () => {
  const paper = () => new Paper(140, 40).rect(60, 6, 50, 28) // 뒤 글자
  /** 가운데 (cx, 20)·반지름 r 고리. 왼쪽과 오른쪽 두께가 다를 수 있다 */
  const ring = (p: Paper, cx: number, r: number, left: number, right = left) => {
    for (let x = -r; x <= r; x++) for (let y = -r; y <= r; y++) { const d = Math.hypot(x, y); if (d <= r && d >= r - (x < 0 ? left : right)) p.rect(cx + x, 20 + y, 1, 1) }
    return p
  }
  const marks: [Paper, firstX: number][] = [[paper().rect(18, 18, 6, 6), 80], [ring(paper(), 22, 12, 2), 23], [ring(paper(), 22, 12, 2).rect(21, 13, 3, 14), 23]]
  for (const [p, firstX] of marks) assert.equal(leadingBullet(...crop(p), firstX), null)
  // ①, 맨 1, (1), 한글 글자
  const digits = ring(new Paper(140, 40), 20, 13, 2).rect(19, 12, 3, 16).rect(60, 8, 3, 24).rect(90, 6, 2, 28).rect(99, 10, 3, 20).rect(109, 6, 2, 28).rect(120, 6, 18, 28)
  assert.deepEqual(circledAt(...crop(digits), [20, 61, 100]), [true, false, false])
  assert.equal(ringBullet(...crop(ring(paper(), 22, 16, 3, 5)), 22), "○")
})

// ─── 숫자와 글자 사이 ───

/** 천 단위로 묶은 수, 둘째 묶음부터 한 자리가 빠진 같은 수, 수에 붙는 부호·괄호와 단위 */
function amounts(g: Gen) {
  const groups = [`${g.int(1, 999)}`, ...g.times(g.int(1, 2), () => `${g.int(1000, 1999)}`.slice(1))], at = g.int(1, groups.length - 1), cut = g.int(0, 2)
  const [open, close] = g.pick([["", ""], ["-", ""], ["−", ""], ["△", ""], ["▲", ""], ["(", ")"]]), unit = g.pick(["", "원", " 원", "천원", "%"])
  const short = groups.map((s, i) => i === at ? s.slice(0, cut) + s.slice(cut + 1) : s).join(",")
  return { right: groups.join(","), short, unit, dress: (n: string) => open + n + close + unit }
}

prop("천 단위 수는 첫 묶음이 세 자리를 넘거나 뒤 묶음 하나라도 세 자리가 아닐 때만 틀린 수다", 60, g => {
  const { right, short } = amounts(g)
  for (const t of [right, `합계 ${right}원`, `${right} (2.5%)`, `3.${short}`, `${g.int(1000, 99999)}`]) assert.equal(badThousands(t), false, t)
  for (const t of [short, `합계 ${short}원`, `${right},,00`, `${g.int(1000, 9999)}${right.slice(right.indexOf(","))}`]) assert.equal(badThousands(t), true, t)
}) // c4cbdffd

prop("수 하나에 부호나 괄호·소수·두 자 단위가 붙은 글만 수 하나로 본다", 120, g => {
  const { short, dress } = amounts(g), one = dress(short + g.pick(["", ".8", ".25"]))
  assert.equal(singleNumberText(one), true, one)
  for (const t of [`${one} ${one}`, `${g.word(2)} ${one}`, one + g.word(3)]) assert.equal(singleNumberText(t), false, t)
}) // 6c81c8a7 c207d452

prop("다시 읽은 글이 원래 숫자를 차례로 품고 빠진 자리를 채울 때만 부호와 단위는 두고 수가 바뀐다", 80, g => {
  const { right, short, unit, dress } = amounts(g), other = [..."0123456789"].find(d => !short.includes(d))!, point = g.pick(["", ".8"])
  assert.equal(rereadNumberText(dress(short + point), dress(right + point)), dress(right + point))
  assert.equal(rereadNumberText(dress(short), right + unit + g.pick(["|", "]"])), dress(right)) // 부호를 놓치고 칸 테두리를 붙여 읽었다
  for (const t of [`|${short}`, `|${right.slice(0, -2)}`, `|${right.replace(/\d/g, other)}`, `${right}|00`]) assert.equal(rereadNumberText(dress(short), t), null, t)
}) // 6c81c8a7

prop("점이 빠진 소수 짝은 원래 숫자를 차례로 품고 한 자까지만 늘어난 소수 짝으로 읽혔을 때 바뀐다", 80, g => {
  const pair = g.times(2, () => `${g.pick(["", "", "-"])}${g.int(1, 39)}.${g.int(0, 9)}`).join("/"), at = pair.indexOf("."), lost = pair.slice(0, at) + pair.slice(at + 1)
  for (const t of [lost, lost.replace(".", ""), lost.replace(/\d/, "")]) assert.equal(rereadDecimalPair(t, ` ${pair} `), pair, t)
  for (const [was, now] of [[lost, lost], [lost, pair.replace(/\d/, "x")], [lost, pair.replace("/", "77/")], [`${lost}5`, pair]]) assert.equal(rereadDecimalPair(was, now), null, now)
}) // f6afd727

prop("이웃한 두 글자 사이 빈 열은 상자 높이 1/4 을 넘을 때만 그 구간이 통째로 틈이 된다", 90, g => {
  const h = g.int(20, 36), chars = [...g.word(g.int(2, 6))], bx = g.int(0, 9), by = g.int(0, 9), miss = g.pick(["", "", "", "다른 글", "흐림"]), ink = miss === "흐림" ? 230 : 0
  const gaps = chars.map(() => g.pick([1, 2, Math.ceil(h / 4) - 1, Math.ceil(h / 4), g.int(h, 3 * h)]))
  const xs = chars.map((_, i) => 4 + 12 * i + gaps.slice(0, i).reduce((a, b) => a + b, 0))
  const line = box(bx, by, xs.at(-1)! + 20, h), p = new Paper(bx + line.w + 5, by + h + 5)
  for (const x of xs) hatch(p, bx + x, by + Math.ceil(h / 4), 12, h >> 1)
  if (ink) for (let i = 0; i < p.rgba.length; i++) p.rgba[i] = Math.max(p.rgba[i], ink)
  const every = g.pick([2, 5]), rules = g.pick([[], [0], [h - 2], [0, h - 2]]) // 상자 위아래에 걸친 실선(2px 마다)이나 점선(5px 마다 2px)
  for (const y of rules) for (let x = 0; x < p.w; x += every) p.rect(x, by + y, 2, 2, ink)
  const spaced = () => chars.map((c, i) => (i && g.chance(0.4) ? " " : "") + c).join(""), got = spaced(), text = miss === "다른 글" ? g.word(chars.length) + "끝" : spaced()
  const steps = [...got].map((_, i) => { const k = got.slice(0, i + 1).replace(/ /g, "").length; return (xs[Math.max(0, k - 1)] + 5) / 4 })
  const want = xs.slice(1).flatMap((x, i) => !miss && gaps[i] >= h / 4 ? [{ at: text.indexOf(chars[i + 1]), left: bx + xs[i] + 12, right: bx + x }] : [])
  assert.deepEqual(findOcrTextGaps(p.rgba, p.w, line, got, text, steps, 4), want)
}) // f4ce0570

it("찾은 틈은 줄을 옮기면 좌표가 따라가고 글이 바뀌면 사라지며 결과 JSON 에는 나오지 않는다", () => {
  const line = read("가 나", 0, 0, 100, 20), moved = (scale?: number, offset?: number) => { const it = { ...line }; copyOcrTextGaps(line, it, scale, offset); return ocrTextGaps(it) }
  rememberOcrTextGaps(line, [{ at: 2, left: 40, right: 60 }])
  assert.deepEqual([moved(), moved(0.5), moved(1, 100)], [[40, 60], [20, 30], [140, 160]].map(([left, right]) => [{ at: 2, left, right }]))
  assert.ok(!JSON.stringify(line).includes("left"))
  line.text = "가 … 나"
  assert.deepEqual(ocrTextGaps(line), [])
})

it("영수증 머리에 붙어 읽힌 두 열은 본문 두 행이 같은 자리를 비울 때만 갈린다", () => {
  /** 틈은 [글 위치, 왼쪽, 오른쪽] */
  const line = (text: string, x: number, y: number, w: number, ...gaps: number[][]) => {
    const it = read(text, x, y, w, 36)
    rememberOcrTextGaps(it, gaps.map(([at, left, right]) => ({ at, left, right })))
    return it
  }
  const page = (head: number[][], first: number[][], second: number[][], tables = true) => ocrItemsToBlocks([
    line("상품코드", 20, 100, 193), line("단 가수량", 360, 100, 193, ...head), line("금액", 626, 100, 102), line("001 품목 이름", 20, 140, 500),
    line("1000000000001", 20, 200, 247), line("1,300  2", 375, 200, 156, ...first), line("2,600", 638, 200, 89),
    line("1000000000002", 20, 260, 247), line("2,500  10", 372, 260, 157, ...second), line("25,000", 619, 260, 107), line("This is an ordinary paragraph below the table.", 20, 460, 700),
  ], 1, 398, 300, 2, undefined, tables)
  const table = (blocks: ReturnType<typeof page>) => blocks.find(b => b.table)!.table!, head = [[1, 390, 436], [3, 458, 496]], wide = [[5, 456, 516]]
  const split = [["상품코드", "단 가", "수량", "금액"], ["001 품목 이름"], ["1000000000001", "1,300", "2", "2,600"], ["1000000000002", "2,500", "10", "25,000"]]
  // 둘째는 머리 틈 가운데와 어긋난 공통 틈이다
  for (const [first, second] of [[wide, [[5, 456, 501]]], [[[5, 458, 470]], [[5, 460, 472]]]]) {
    const blocks = page(head, first, second), { cols, cells } = table(blocks)
    assert.deepEqual(cells.map(row => row.filter(c => c.text).map(c => c.text)), split)
    assert.deepEqual([cols, cells[1][0].colSpan, blocks.filter(b => b.text?.includes("paragraph")).length], [4, 4, 1])
  }
  for (const [top, second] of [[head, []], [head, [[5, 510, 524]]], [[], wide]]) assert.equal(table(page(top, wide, second)).cols, 3)
  assert.deepEqual(page(head, wide, wide, false), page([], [], [], false)) // 표를 끄면 틈이 결과를 바꾸지 않는다
})

// ─── 한 줄을 나눠 문 상자 ───

prop("이웃한 상자가 같은 줄 글자 하나를 높이 절반 넘게 함께 물 때만 모두 덮는 상자 하나로 먼저 나온 자리에 합쳐진다", 120, g => {
  const n = g.int(4, 7), k = g.int(1, n - 3), m = g.int(k + 1, n - 2), wide = g.int(24, 34), step = wide + g.int(8, 14), y = 30, p = new Paper(n * step + 40, 110)
  const miss = g.pick(["", "", "", "조금", "괘선", "포개짐", "큰 글자", "낮은 조각", "어긋난 줄", "세로 상자"]), at = (i: number) => 14 + i * step
  /** 글자 i 부터 l 까지를 여백을 두고 문 상자. cut 은 끝 글자를 문 폭 */
  const span = (i: number, l: number, cut = wide) => { const x = at(i) - g.int(3, 5); return box(x, y - 8, at(l) + cut + (cut === wide ? g.int(3, 5) : 0) - x, 46) }
  const bite = miss === "조금" ? g.int(3, 14) : miss === "포개짐" ? wide : miss === "세로 상자" ? 15 : g.pick([15, wide]), parts = [span(0, k, bite), span(k, n - 1)]
  g.times(n, i => hatch(p, at(i), y, wide, 30))
  if (!miss) parts.splice(1, 1, span(k, m), span(m, n - 1))
  if (miss === "포개짐") parts[1] = span(k, k)
  if (miss === "세로 상자") parts[1] = { ...span(k, k), y: 10, h: 72 }
  if (miss === "괘선") p.rect(at(k) + g.pick([-5, wide + 3]), 0, 2, p.h)
  if (miss === "큰 글자") { hatch(p, at(n - 1), y - 12, wide, 54); parts[1] = { ...parts[1], y: y - 14, h: 58 } }
  if (miss === "낮은 조각") p.rect(0, y, p.w, 20, 255)
  if (miss === "어긋난 줄") { parts[0].h = 42; parts[1].y += 40; g.times(n - k, i => hatch(p, at(k + i), y + 36, wide, 30)) }
  const speck = box(0, 80, 8, 8), boxes = g.shuffle([speck, ...parts]), first = boxes.findIndex(b => b !== speck), x = parts[0].x
  const whole = box(x, y - 8, parts.at(-1)!.x + parts.at(-1)!.w - x, 46), merged = mergeRowOverlaps(p.rgba, p.w, boxes)
  assert.deepEqual(merged, miss ? boxes : boxes.flatMap((b, i) => b === speck ? [b] : i === first ? [whole] : []))
  assert.deepEqual([...mergedParts(boxes, merged)], miss ? [] : [[whole, boxes.filter(b => b !== speck)]])
  const page = box(-9, -9, p.w + 18, p.h + 18)
  assert.deepEqual([...mergedParts(boxes, [page, whole])], [[page, boxes], [whole, []]]) // 원 상자는 먼저 덮은 합친 상자 하나에만 든다
}) // 6fb9e936

prop("합쳐 읽은 글이 이음매 글자 말고도 잃으면 원래 두 상자로 돌아가고 다른 줄은 그대로 나온다", 15, async g => {
  const p = new Paper(270, 140), [left, right, other] = [box(10, 22, 160, 46), box(130, 22, 130, 46), box(10, 84, 120, 46)], a = g.word(4), b = g.word(3)
  for (let i = 0; i < 9; i++) hatch(p, 14 + 40 * (i % 6), i < 6 ? 30 : 92, 30, 30)
  // 이음매에 든 "를" 은 g.word 가 내지 않는 음절이다. 끝 글자를 잃은 글은 어느 상자보다 또렷해도 받지 않는다
  const lost = g.pick(["", "이음매 앞 글자", "끝 글자"]), [whole, sure] = lost === "끝 글자" ? [`${a}를${b.slice(0, 2)}`, 0.95] : [`${lost ? a.slice(0, 3) : a}를${b}`, 0.8]
  const reads: Record<number, [text: string, confidence: number]> = { [left.w]: [`${a}ㄴ`, 0.7], [right.w]: [`ㅏ${b}`, 0.9], [other.w]: ["다른 줄", 0.99], 250: [whole, sure] }
  const items = await fakeEngine(g.shuffle([left, right, other]), at => reads[at.w]).recognizePage(p.rgba, p.w, p.h)
  assert.deepEqual(items.map(it => it.text), [...(lost ? [`${a}ㄴ`, `ㅏ${b}`] : [whole]), "다른 줄"])
}) // 6fb9e936

// ─── 칸 다시 읽기 ───

const seg = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2, thicknessPx: 1 })

prop("네 변이 닫히고 잉크가 칸의 1% 를 넘는데 읽힌 글이 없는 칸만 한 번씩 60칸까지 읽어 쪽 좌표로 낸다", 40, async (g, i) => {
  const [cols, rows] = i ? [g.int(1, 4), g.int(1, 4)] : [9, 8], w = i ? g.int(50, 100) : 40, h = i ? g.int(40, 90) : 30, p = new Paper(600, 450), x = g.int(5, 20), y = g.int(5, 20)
  const items: OcrItem[] = [], want: OcrItem[] = [], open = i && cols > 1 && g.chance(0.3)
  const ruling = {
    horizontals: g.times(rows + 1, k => seg(x, y + k * h, x + cols * w, y + k * h)),
    verticals: g.times(cols + 1, k => seg(x + k * w, y, x + k * w, y + (open && k === 1 ? 5 : rows * h))), // 첫 두 열 사이가 트이기도 한다
  }
  for (const { x1, y1, x2, y2 } of [...ruling.horizontals, ...ruling.verticals]) p.rect(x1, y1, x2 - x1 + 1, y2 - y1 + 1)
  const chars = g.chance(0.7), found = (at: Box): OcrItem => ({ ...read("글", at.x, at.y, at.w, at.h), ...(chars && { chars: [{ text: "글", confidence: 1, box: at }] }) })
  for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) {
    const at = box(x + c * w + g.int(6, 12), y + r * h + g.int(6, 9), g.int(12, 20), g.int(7, 14)), state = i ? g.pick(["빈 칸", "티끌", "읽힌 글", "못 읽은 글"]) : "못 읽은 글"
    if (state === "티끌") p.rect(at.x, at.y, 3, g.int(1, 13)) // 40px 이 안 된다
    if (state === "읽힌 글") items.push(read("글", at.x, at.y, at.w, at.h))
    if (/글/.test(state)) p.rect(at.x, at.y, at.w, at.h)
    if (state === "못 읽은 글" && !(open && c < 2) && want.length < 60) want.push(found(at))
  }
  // 받은 그림에서 잉크가 선 네모를 돌려주는 인식기
  const recognizePage: OcrEngine["recognizePage"] = async (rgba, w2, h2) => {
    const gray = grayCrop(rgba, w2, box(0, 0, w2, h2)), { x0, y0, x1, y1 } = inkBounds(gray, w2, h2, inkStats(gray))
    return [found(box(x0, y0, x1 - x0, y1 - y0))]
  }
  assert.deepEqual(await rescueEmptyCells({ recognizePage }, DEFAULT_OCR_TUNING, p.rgba, p.w, p.h, ruling, items), want)
}) // 52166be5

prop("되살린 칸에서 다른 글에 든 조각이 그 글과 겹치면 한 번만 남고, 떨어져 있거나 다른 글자면 모두 남는다", 60, async g => {
  const p = new Paper(900, 900).frame(40, 40, 200, 120, 2).rect(60, 60, 60, 20).rect(60, 100, 60, 20)
  const ruling = { horizontals: [41, 159].map(y => ({ x1: 40, x2: 240, y1: y, y2: y, thicknessPx: 2 })), verticals: [41, 239].map(x => ({ x1: x, x2: x, y1: 40, y2: 160, thicknessPx: 2 })) }
  const word = g.word(g.int(2, 4)), at = g.int(0, word.length - 1), size = 20, whole = { text: word, x: 40, y: 40, w: word.length * size, h: size, confidence: 0.99 }
  const kind = g.pick(["겹침", "떨어짐", "다른 글자"] as const), piece = { ...whole, text: kind === "다른 글자" ? "☑" : word[at], x: 40 + at * size, w: size, y: 40 + (kind === "떨어짐" ? g.int(16, 40) : g.int(-8, 8)) }
  const found = await rescueEmptyCells({ recognizePage: async () => g.shuffle([whole, piece]) }, DEFAULT_OCR_TUNING, p.rgba, p.w, p.h, ruling, [])
  assert.deepEqual(found.map(it => it.text).sort(), (kind === "겹침" ? [word] : [word, piece.text]).sort())
}) // 잡음 표 "담당당부서서"

/** 쪽 한 줄 높이(26px)를 정하는 상자 밖 본문 줄들 */
const BODY = Array.from({ length: 8 }, (_, i) => read("본문 글줄입니다", 250, 40 + i * 32, 200, 26, 0.99))
/** 폭 80 닫힌 상자 하나와, 그 안 높이 y 에 26px 줄로 쌓인 글씨 */
function stackedCell(ys: number[], tie = 0, end = ys.at(-1)! + 34, x = 112, w = 56) {
  const p = new Paper(480, 300)
  for (const y of ys) hatch(p, x, y, w, 26)
  if (tie) p.rect(138, ys[0], tie, ys.at(-1)! - ys[0]) // 줄끼리 맞닿은 획
  return { p, ruling: { horizontals: [seg(100, 100, 180, 100), seg(100, end, 180, end)], verticals: [seg(100, 100, 100, end), seg(180, 100, 180, end)] } }
}
/** 상자 안 원래 줄 */
const cellLine = (text: string, row: number, confidence = 1, x = 112, w = 56) => read(text, x, 108 + 30 * row, w, 26, confidence)
/** 상자 안 원래 줄 had 를 두고 띠마다 got 으로 읽었을 때 더한 글과 뺀 줄 */
async function reread({ p, ruling }: ReturnType<typeof stackedCell>, had: OcrItem[], got: (string | [string, number])[], body = BODY) {
  let asked = 0
  const recognizeLines: LineReader["recognizeLines"] = async (_rgba, _width, lines) => {
    assert.ok(lines.length && asked + lines.length <= got.length, "띠가 있을 때만, 띠마다 한 번씩만 묻는다")
    return lines.map(b => { const [text, confidence] = [got[asked++], 1].flat() as [string, number]; return read(text, b.x, b.y, b.w, b.h, confidence) })
  }
  const { add, drop } = await rereadStackedCells({ recognizePage: async () => [], recognizeLines }, DEFAULT_OCR_TUNING, p.rgba, p.w, p.h, ruling, [...body, ...had])
  return { add: add.map(it => it.text), drop: [...drop], asked, at: add.map(it => it.y + it.h / 2) }
}

prop("좁은 닫힌 상자에 쌓인 줄은 놓치거나 흐린 줄이 있을 때만 띠마다 다시 읽어 저마다 한 번씩 나온다", 60, async g => {
  const k = g.int(2, 4), tie = g.pick([0, 0, 2]), ys = [108]
  while (ys.length < k) ys.push(ys.at(-1)! + 26 + (tie ? 4 : g.int(3, 8)))
  const cell = stackedCell(ys, tie), texts = ys.map(() => g.word(g.int(2, 3))), { horizontals, verticals } = cell.ruling
  const had = ys.flatMap((y, i) => g.pick([[], [read(texts[i], 112, y, 56, 26)], [read(texts[i], 112, y, 56, 26)], [read("운열", 112, y, 56, 26, 0.7)]]))
  if (g.chance(0.4)) { verticals.push({ ...verticals[1], x1: 182, x2: 182 }); for (const line of horizontals) line.x2 = 182 } // 겹선
  cell.ruling = { horizontals: g.shuffle(horizontals), verticals: g.shuffle(verticals) }
  // 띠 하나를 흐리게 읽거나, 확신하던 글을 다르게 읽으면 그대로 둔다
  const wrong = g.pick([-1, -1, -1, g.int(0, k - 1)]), kept = had.find(it => it.y === ys[wrong] && it.text === texts[wrong])
  const got = texts.map((t, i): [string, number] => i !== wrong ? [t, 1] : kept ? ["딴글자", 1] : [t, 0.8])
  const out = await reread(cell, had, got), ask = had.length < k || had.some(it => it.text === "운열"), swap = ask && wrong < 0
  assert.deepEqual([out.asked, out.add, out.drop], [ask ? k : 0, swap ? texts : [], swap ? had : []])
  out.at.forEach((mid, i) => assert.ok(Math.abs(mid - ys[i] - 13) <= 4, `${out.at}`))
}) // 0772fa25

it("상자를 다시 읽어 바꿀 때 부호·표시 기호·이웃 칸 글을 잃지 않는다", async () => {
  const at = cellLine, table: [name: string, had: OcrItem[], got: (string | [string, number])[], add: string[], dropped?: number][] = [
    ["원래 줄과 같은 글은 흐려도 받는다", [at("(6)", 2, 0.86)], ["지방", "노동청", ["(6)", 0.86]], ["지방", "노동청", "(6)"]],
    ["부호가 늘면 바꾼다", [at("연장", 0), at("(m", 1, 0.85)], ["연장", "(m)"], ["연장", "(m)"]],
    ["쉼표를 잃으면 그대로다", [at("연장", 0), at("3,395,868,000", 1, 0.85)], ["연장", "3,395,868000"], []],
    ["같은 글이면 그대로다", [at("연장", 0), at("(m)", 1, 0.85)], ["연장", "(m)"], []],
    ["놓친 빼기표는 되살린다", [at("-4.1", 0, 0.85), at("이", 1, 0.7)], ["4.1", "0"], ["-4.1", "0"]],
    ["흐린 줄의 군더더기 부호는 버린다", [at("'8.7.", 0, 0.8), at("이", 1, 0.7)], ["8.7", "0"], ["8.7", "0"]],
    ["새로 읽은 부호는 쓴다", [at("4.1", 0), at("이", 1, 0.7)], ["-4.1", "0"], ["-4.1", "0"]],
    ["확신하던 쉼표는 지킨다", [at("36,653", 0), at("2,240", 1, 0.98)], ["36,653", "2.240", "34,413"], ["36,653", "2,240", "34,413"]],
    ["옆 행 부호는 옮기지 않는다", [at("0.0", 0, 0.99), { ...at("(0.O)", 1, 0.6), y: 128, h: 48 }], ["0.0", "(0.0)"], ["0.0", "(0.0)"]],
    ["글자가 안 읽힌 띠의 기호 줄은 남는다", [at("●", 0, 0.89)], [".", "완료", "보고"], ["완료", "보고"], 0],
    ["기호를 글자로 읽으면 그대로다", [at("●", 0, 0.89)], ["0", "완료", "보고"], []],
    ["새 줄이 기호까지 읽으면 기호 줄은 뺀다", [at("□", 1, 1, 112, 18)], ["■ 남", "□ 여"], ["■ 남", "□ 여"]],
    ["이웃 칸에 걸친 줄은 지킨다", [at("지원과 1,250", 1, 0.85, 112, 120)], ["운영", "지원과", "팀"], []],
    ["여백만 걸친 흐린 줄은 바꾼다", [at("지원과 1,250", 1, 0.85, 112, 86)], ["운영", "지원과", "팀"], ["운영", "지원과", "팀"]],
    ["여러 줄이 눌린 글은 바꾼다", [at("저", 1, 0.69, 112, 120)], ["운영", "지원과", "팀"], ["운영", "지원과", "팀"]],
    ["이웃 줄 끝을 문 줄은 바꾼다", [at("나정책관", 2, 0.81, 74, 94), at("정책관", 2, 1, 20)], ["고용", "서비스", "정책관"], ["고용", "서비스", "정책관"], 1],
    ["이웃 줄이 없으면 지킨다", [at("나정책관", 2, 0.81, 74, 94)], ["고용", "서비스", "정책관"], []],
    ["확신하던 줄은 같은 행이 담아야 한다", [at("1", 2)], ["15", "27", "7"], []],
    ["두 줄에 갈린 글은 담은 것이 아니다", [at("100", 0)], ["10", "050"], []],
    ["끝 글자가 잘린 띠는 읽지 않는다", [at("9,114", 0), at("11,457", 1, 0.85, 112, 68)], ["9,114", "11,45/", "3,085"], []],
    ["남은 줄이 원래 행보다 적으면 그대로다", [at("지원가능", 0), at("의관대학", 1), at("(별표)", 2, 0.89)], ["지원 가능", "의관대학", "."], []],
  ]
  for (const [name, had, got, add, dropped = add.length && had.length] of table) {
    const out = await reread(stackedCell(got.map((_, i) => 108 + 30 * i)), had, got)
    assert.deepEqual([out.add, out.drop], [add, had.slice(0, dropped)], name)
  }
  const narrow = stackedCell([108, 138, 168], 0, 202, 118, 14)
  assert.deepEqual((await reread(narrow, [at("지원과 1", 2, 1, 60, 78)], ["15", "27", "1"])).add, [], "이웃 줄이 이 칸 글까지 읽었으면 그대로다")
})

it("겹친 칸은 한쪽만 바꾸고 칸이 60개를 넘는 표도 끝 칸까지 다시 읽는다", async () => {
  const nested = stackedCell([108, 162], 0, 200), grid = {
    p: new Paper(620, 500),
    ruling: { horizontals: [...Array(11)].map((_, i) => seg(20, 10 + i * 48, 580, 10 + i * 48)), verticals: [...Array(15)].map((_, i) => seg(20 + i * 40, 10, 20 + i * 40, 490)) },
  }
  hatch(nested.p, 112, 180, 56, 14)
  nested.p.rect(112, 176, 56, 4, 255)
  nested.ruling.horizontals.push(seg(140, 150, 180, 150))
  nested.ruling.verticals.push(seg(140, 150, 140, 200))
  hatch(grid.p, 548, 446, 24, 18)
  hatch(grid.p, 548, 468, 24, 18)
  const once = await reread(nested, [], ["통합", "정책국", "정책", "국"])
  assert.deepEqual([once.asked, once.add], [4, ["통합", "정책국"]])
  assert.deepEqual((await reread(grid, [], ["행위자", "비율"])).add, ["행위자", "비율"])
})

it("넓은 상자, 한 줄 상자, 줄 높이를 모르는 쪽, 원래 행보다 띠가 적은 상자는 다시 읽지 않는다", async () => {
  const wide = stackedCell([108, 138]), stuck = stackedCell([108, 148]), two = stackedCell([108, 138])
  wide.ruling = { horizontals: wide.ruling.horizontals.map(line => ({ ...line, x2: 400 })), verticals: [wide.ruling.verticals[0], seg(400, 100, 400, 172)] }
  hatch(stuck.p, 112, 157, 56, 26) // 두 줄이 한 띠로 붙었다
  const rows = [cellLine("지원가능", 0), { ...cellLine("의관대학", 1), y: 148, h: 18 }, { ...cellLine("(별표)", 2, 0.89), y: 166, h: 18 }]
  const cases: [ReturnType<typeof stackedCell>, OcrItem[], OcrItem[]][] = [
    [wide, [], BODY.map(b => ({ ...b, y: b.y + 200 }))], [stackedCell([108]), [], BODY], [two, [], BODY.slice(1)], [stuck, rows, BODY],
  ]
  for (const [cell, had, body] of cases) assert.equal((await reread(cell, had, ["가", "나"], body)).asked, 0)
  // 줄 읽기를 못 하는 인식기
  assert.deepEqual((await rereadStackedCells({ recognizePage: async () => [] }, DEFAULT_OCR_TUNING, two.p.rgba, two.p.w, two.p.h, two.ruling, BODY)).add, [])
})

it("수만 읽힌 줄은 앞 △ 를 모양으로 되살리고, 못 읽은 키 큰 덩어리가 남으면 버린다", async () => {
  // 잉크를 왼쪽부터 그린다: t 속 빈 삼각형, | 세로 획, w 괄호에 △ 가 붙은 넓은 덩어리
  const table: [text: string, shapes: string, want: string | null, steps?: number[]][] = [
    ["674", "t|||", "△674"], ["674", "|||", "674"], ["12명", "t||||", "△12명"], ["0.4%p", "t||||", "△0.4%p"],
    ["(42)", "|t|||", null], ["267", "||||", null], ["4%p", "||||", null],
    ["3세대", "||||||", "3세대"], ["3세대", "||||||", null, [9, 14, 19]], ["(3명)", "|t||||", null, [2, 13, 18, 24]], ["(8개", "||||", "(8개", [2, 8, 13]], ["(1명)", "w|||", null, [2, 8, 13, 18]],
  ]
  for (const [text, shapes, want, steps = [...text].map((_, i) => i)] of table) {
    const p = new Paper(200, 40), engine: OcrEngine = Object.create(OcrEngine.prototype)
    Object.assign(engine, { recognizeJobs: async () => [{ text, confidence: 0.99, steps, stepPx: 5 }] })
    ;[...shapes].forEach((c, i) => {
      const x = 10 + i * 26
      if (c === "t") p.stroke(x, 31, x + 10, 12).stroke(x + 10, 12, x + 20, 31).stroke(x, 31, x + 20, 31)
      else p.rect(x, 10, c === "w" ? 24 : 10, 22)
    })
    assert.equal((await engine.recognizeLines(p.rgba, 200, [box(0, 0, 200, 40)]))[0]?.text ?? null, want, `${text} ${shapes}`)
  }
}) // 0772fa25
