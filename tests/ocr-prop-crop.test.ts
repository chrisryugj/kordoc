/** 읽을 자리를 정하는 규칙: 줄 그림 자르기, 검출 상자 되팽창, 사진 속 종이 세우기, 옵션 거르기, 벡터 쪽의 괘선 */

import assert from "node:assert/strict"
import sharp from "sharp"
import { lineCrop } from "../src/ocr/crop.js"
import { estimateWideSkew, rotateQuarter, rotateRgbaExpand, straightenPhoto } from "../src/ocr/deskew.js"
import { DEFAULT_OCR_TUNING, OcrEngine } from "../src/ocr/engine.js"
import { validateOcrOptions } from "../src/ocr/options.js"
import { builtinOcrConfig } from "../src/ocr/raster-ocr.js"
import { extractLines } from "../src/pdf/line-extract.js"
import { OPS } from "../src/pdf/ops.js"
import { type Gen, prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"

const H = 48

/** 화소마다 빛깔이 다른 그림 */
function confetti(g: Gen, w: number, h: number): Paper {
  const p = new Paper(w, h)
  for (let i = 0; i < p.rgba.length; i++) if (i % 4 < 3) p.rgba[i] = g.int(0, 255)
  return p
}

function boxIn(g: Gen, p: Paper, w = g.int(1, p.w), h = g.int(1, p.h)) {
  return { x: g.int(0, p.w - w), y: g.int(0, p.h - h), w, h }
}

prop("줄 높이가 모델 입력과 같은 상자는 화소가 그대로 옮겨진다", 40, g => {
  const p = confetti(g, g.int(20, 90), g.int(H, 70)), b = boxIn(g, p, g.int(16, p.w), H), { rgb, w } = lineCrop(p.rgba, p.w, b, 0)
  assert.equal(w, b.w)
  for (let y = 0; y < H; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) {
    assert.equal(rgb[(y * w + x) * 3 + c], p.rgba[((b.y + y) * p.w + b.x + x) * 4 + c], `(${x}, ${y})`)
  }
})

prop("돌려 자른 줄은 쪽을 먼저 돌리고 바로 자른 줄과 같다", 90, (g, i) => {
  const p = confetti(g, g.int(4, 60), g.int(4, 60)), b = boxIn(g, p), rot = ([90, 180, 270] as const)[i % 3]
  const turned = rotateQuarter(p.rgba, p.w, p.h, rot), right = p.w - b.x - b.w, below = p.h - b.y - b.h
  // 돌린 쪽에서 그 상자가 놓이는 자리
  const box = { 90: { x: b.y, y: right, w: b.h, h: b.w }, 180: { x: right, y: below, w: b.w, h: b.h }, 270: { x: below, y: b.x, w: b.h, h: b.w } }[rot]
  assert.deepEqual(lineCrop(p.rgba, p.w, b, rot), lineCrop(turned.rgba, turned.width, box, 0))
})

prop("밝기가 고르게 변하는 그림은 늘리거나 줄여도 그 자리의 밝기를 지킨다", 60, g => {
  const p = new Paper(g.int(12, 120), g.int(8, 120)), [a, b] = [g.num(-1, 1), g.num(-1, 1)], light = (x: number, y: number) => 128 + a * (x - p.w / 2) + b * (y - p.h / 2)
  for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) p.rgba.fill(Math.round(light(x, y)), (y * p.w + x) * 4, (y * p.w + x) * 4 + 3)
  const { rgb, w } = lineCrop(p.rgba, p.w, { x: 0, y: 0, w: p.w, h: p.h }, 0), at = (i: number, n: number, size: number) => Math.min(size - 1, Math.max(0, (i + 0.5) * size / n - 0.5))
  for (let y = 0; y < H; y++) for (let x = 0; x < w; x++) {
    const want = light(at(x, w, p.w), at(y, H, p.h))
    assert.ok(Math.abs(rgb[(y * w + x) * 3] - want) <= 1.01, `(${x}, ${y}) ${rgb[(y * w + x) * 3]} 기대 ${want.toFixed(2)}`)
  }
})

prop("검출 상자는 덩어리의 변마다 넓이 × 배율 ÷ 둘레 만큼 되팽창하고 쪽 안에 머문다", 40, async g => {
  // 검출기는 어두운 화소를 글자로 본다. 쪽과 검출 입력의 크기가 같다
  const side = 320, p = new Paper(side, side), w = g.int(12, 200), h = g.int(8, 60), x = g.int(0, side - w), y = g.int(0, side - h), ratio = g.pick([1, 1.5, 2])
  p.rect(x, y, w, h)
  const engine = Object.assign(Object.create(OcrEngine.prototype), {
    sharp, ort: { Tensor: class { constructor(readonly type: string, readonly data: Float32Array) {} } },
    det: { inputNames: ["in"], outputNames: ["out"], run: async (given: { in: { data: Float32Array } }) => ({ out: { data: Float32Array.from({ length: side * side }, (_, k) => given.in.data[k] < 0 ? 0.9 : 0) } }) },
  })
  const [b, ...rest] = await engine.detect(p.rgba, side, side, { ...DEFAULT_OCR_TUNING, detLongSide: side, detUnclip: ratio }), grow = w * h * ratio / (2 * (w + h))
  assert.equal(rest.length, 0)
  const near = (got: number, want: number) => assert.ok(Math.abs(got - Math.max(0, Math.min(side, want))) <= 1, `${got} 기대 ${want.toFixed(1)}`)
  near(b.x, x - grow)
  near(b.y, y - grow)
  near(b.x + b.w, x + w + grow)
  near(b.y + b.h, y + h + grow)
})

prop("어두운 책상 위 종이는 테두리가 아니라 글줄의 각으로 세우고, 종이보다 작게 글자 둘레만 남긴다", 8, (g, i) => {
  const desk = g.int(40, 80), angle = (i % 2 ? 1 : -1) * g.num(3, 25), page = new Paper(1000, 1200, desk).rect(300, 250, 400, 700, g.int(238, 252))
  for (let y = 290; y + 14 < 920; y += 30) for (let x = 330; x < 670; x++) if (x % 14 <= 10) page.rect(x, y, 1, 14, 20)
  for (let k = 3; k < page.rgba.length; k += 4) page.rgba[k] = 254 // 돌리며 넓힌 귀퉁이(255)와 가른다
  const shot = rotateRgbaExpand(page.rgba, 1000, 1200, -angle)
  for (let k = 0; k < shot.rgba.length; k += 4) if (shot.rgba[k + 3] === 255) shot.rgba.fill(desk, k, k + 3)
  const seen = estimateWideSkew(shot.rgba, shot.width, shot.height).angle, out = straightenPhoto(shot.rgba, shot.width, shot.height)
  assert.ok(Math.abs(seen - angle) <= 0.3, `${seen} 기대 ${angle.toFixed(2)}`)
  assert.ok(out && out.width >= 340 && out.width < 420 && out.height >= 600 && out.height < 720, `${out?.width}×${out?.height}`)
})

prop("잘못된 OCR 옵션은 어느 것이든 엔진 설정을 만들 때 까닭을 담아 던진다", 40, g => {
  const bad = g.pick([
    { ocrDetLongSide: g.pick([0, 31, 4097, 960.5, "960"]) }, { ocrDet: g.pick(["big", null, 3]) }, { ocrRec: "손글씨" }, { ocrWatermark: "yes" },
    { ocrRecDict: g.pick(["dict.txt", {}, []]) }, { ocrLines: "some" }, { ocrLines: true, ocrChars: g.pick([-1, 6, 1.5]) }, { ocrLines: true, ocrLineCandidates: g.pick([-1, 6, 0.5]) },
  ]) as object, options = { ...bad, ocr: g.pick([true, undefined]) }, why = validateOcrOptions(options)
  assert.ok(why)
  assert.throws(() => builtinOcrConfig(options), (e: Error) => e.message === why)
})

prop("칠한 사각형은 어떤 배율·뒤집기·직각 회전을 건 좌표로 그려도 쪽에 놓인 크기로만 괘선인지 면인지 갈린다", 150, g => {
  // 쪽 위의 사각형. 얇은 띠, 문턱(4pt) 언저리, 넓은 면을 섞는다
  const x = g.int(50, 200), y = g.int(50, 200), w = g.pick([0.5, 1, 3, 5, 40, 160]), h = g.pick([0.5, 1, 3, 5, 40, 160])
  const [sx, sy] = [g.pick([-1, 1]) * g.pick([0.1, 0.75, 1, 4]), g.pick([-1, 1]) * g.pick([0.1, 0.75, 1, 4])], turned = g.chance(0.5), [e, f] = [g.int(0, 300), g.int(0, 300)]
  const ctm = turned ? [0, sx, sy, 0, e, f] : [sx, 0, 0, sy, e, f]
  // 그 배율에서 같은 자리에 그려지는 좌표
  const rect = turned ? [(y - f) / sx, (x - e) / sy, h / sx, w / sy] : [(x - e) / sx, (y - f) / sy, w / sx, h / sy]
  const draw = (m: number[], box: number[]) => {
    const { horizontals, verticals, fillRects } = extractLines([OPS.transform, OPS.setFillRGBColor, OPS.constructPath, OPS.fill], [m, [0, 0, 0], [[OPS.rectangle], box], []])
    const tidy = (l: Array<{ x1: number; y1: number; x2: number; y2: number }>) => l.map(s => [Math.min(s.x1, s.x2), Math.min(s.y1, s.y2), Math.max(s.x1, s.x2), Math.max(s.y1, s.y2)].map(v => Math.round(v * 100) / 100)).sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2])
    return [tidy(horizontals), tidy(verticals), tidy(fillRects)]
  }
  assert.deepEqual(draw(ctm, rect), draw([1, 0, 0, 1, 0, 0], [x, y, w, h]))
})

prop("15pt 이상인 획은 괘선이고 그보다 짧은 획은 짧은 조각으로 따로 모인다", 60, g => {
  const length = 15 + g.pick([-1, -0.25, 0, 0.25, 0.75, 1, 30]), x = g.int(50, 200), y = g.int(50, 200), flat = g.chance(0.5)
  const { horizontals, verticals, shortH, shortV } = extractLines([OPS.constructPath, OPS.stroke], [[[OPS.moveTo, OPS.lineTo], [x, y, flat ? x + length : x, flat ? y : y + length]], []])
  const [long, short] = flat ? [horizontals, shortH] : [verticals, shortV]
  assert.deepEqual([long.length, short.length, horizontals.length + verticals.length], length >= 15 ? [1, 0, 1] : [0, 1, 0], `${length}pt`)
})
