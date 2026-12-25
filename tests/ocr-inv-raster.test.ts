/** 래스터 준비와 워터마크의 숨은 불변조건 — 식으로 닫히는 것은 bench/ocr-proofs/raster.smt2, 여기는 진짜 함수를 돌려 본다 */
import assert from "node:assert/strict"
import { it, mock } from "node:test"
import sharp from "sharp"
import { type Gen, prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"
import { scanPdf } from "./fixtures/scan-pdf.js"
import { encodePng } from "../src/image/transcode.js"
import { parse } from "../src/index.js"
import { deskewPage, dewarpRows, estimateSkew, estimateSkewField, estimateWideSkew, fieldAngle, rotateOcrPage, rotateQuarter, rotateRgba, rotateRgbaExpand } from "../src/ocr/deskew.js"
import { OcrEngine, type OcrItem } from "../src/ocr/engine.js"
import type { LineJob } from "../src/ocr/engine-params.js"
import { decodeToRgba, layOnWhite } from "../src/ocr/image-ocr.js"
import { builtinOcrConfig, ocrOnePage, pageLines, runPdfOcr } from "../src/ocr/pdf-ocr.js"
import { aroundStroke, grid } from "../src/ocr/watermark-gray.js"
import { restoreWatermarkLeads } from "../src/ocr/watermark-lines.js"
import { WatermarkFilter } from "../src/ocr/watermark.js"

const buffer = (b: Uint8Array) => Uint8Array.from(b).buffer
const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a.buffer, a.byteOffset, a.length).equals(b)
/** 토막 난 글줄이 가로로 놓인 쪽 — tilt 는 높이마다의 기울기(°) */
function textPage(g: Gen, w: number, h: number, tilt: (y: number) => number): Paper {
  const p = new Paper(w, h), pitch = g.int(24, 34)
  for (let y = 30; y < h - 30; y += pitch) {
    const slope = Math.tan(tilt(y) * Math.PI / 180)
    for (let x = 20; x < w - 30; x += g.int(12, 18)) p.rect(x, y + (x - w / 2) * slope, 9, 10)
  }
  return p
}
/** 실제 훑기가 잰 각(°) — 투영은 각마다 Math.cos 를 한 번 부른다 */
function scanned<T>(run: () => T): { out: T; degs: number[] } {
  const spy = mock.method(Math, "cos")
  try { return { out: run(), degs: spy.mock.calls.map(c => Number(c.arguments[0]) * 180 / Math.PI) } } finally { spy.mock.restore() }
}

// ── 그림 읽기

prop("투명한 바탕의 어두운 글은 흰 종이에 쓴 글과 같은 래스터가 된다. 불투명한 그림과 밝은 글은 한 바이트도 바뀌지 않는다", 40, g => {
  const w = g.int(20, 60), h = g.int(20, 60), glyph = new Uint8Array(w * h * 4), want = new Uint8Array(w * h * 4).fill(255), dark = g.chance(0.6), ink = g.times(3, () => dark ? g.int(0, 120) : g.int(140, 255))
  for (let p = 0; p < glyph.length; p += 4) {
    const a = g.pick([0, 0, 0, 255, 255, g.int(1, 254)])
    if (a) glyph.set([...ink, a], p)
    for (let c = 0; c < 3; c++) want[p + c] = Math.round((ink[c] * a + 255 * (255 - a)) / 255)
  }
  const out = glyph.slice(), solid = new Paper(w, h, ink[0]).rgba, kept = solid.slice()
  layOnWhite(out, w)
  layOnWhite(solid, w)
  assert.ok(same(out, dark ? want : glyph))
  assert.ok(same(solid, kept))
}) // raster-02

prop("투명한 바탕에 짙은 도형과 흰 글이 함께 있으면 글을 보고 정한다 — 도형이 아무리 넓어도 흰 글이 흰 종이에 묻히지 않는다", 30, g => {
  const w = 200, h = 120, art = new Uint8Array(w * h * 4), dark = g.chance(0.5), fill = (x: number, y: number, bw: number, bh: number, v: number) => { for (let j = y; j < y + bh; j++) art.fill(v, (j * w + x) * 4, (j * w + x + bw) * 4) }
  // 도형과 글의 밝기가 반대다. 채운 뒤 알파를 255 로 한다
  fill(5, 10, g.int(30, 90), g.int(60, 100), dark ? 230 : 25)
  for (let x = 110; x < 190; x += 6) for (let y = 10; y < 110; y += 22) fill(x, y, 2, 16, dark ? 25 : 230)
  for (let p = 3; p < art.length; p += 4) if (art[p]) art[p] = 255
  const before = art.slice()
  layOnWhite(art, w)
  assert.equal(same(art, before), !dark)
  assert.equal(art[0], dark ? 255 : 0)
}) // raster-02

prop("짙은 그림자나 외곽선을 두른 밝은 글과, 투명한 화소에 밝은 색이 적힌 그림은 한 바이트도 바뀌지 않는다", 40, g => {
  const w = 160, h = 90, art = new Uint8Array(w * h * 4), t = g.int(2, 6), off = g.int(1, 6), all = g.chance(0.5), light = g.int(200, 255), dark = g.int(0, 60)
  const fill = (x: number, y: number, bw: number, bh: number, v: number, a = 255) => { for (let j = Math.max(0, y); j < Math.min(h, y + bh); j++) for (let i = x; i < x + bw; i++) art.set([v, v, v, a], (j * w + i) * 4) }
  const strokes = Array.from({ length: 10 }, (_, i) => [12 + i * 14, 10 + g.int(0, 8)] as const)
  // 외곽선은 네 방향, 그림자는 오른쪽 아래로만 번진다
  for (const [x, y] of strokes) all ? fill(x - off, y - off, t + off * 2, 60 + off * 2, dark) : fill(x + off, y + off, t, 60, dark, g.int(150, 255))
  for (const [x, y] of strokes) fill(x, y, t, 60, light)
  const halo = art.slice()
  layOnWhite(art, w)
  assert.ok(same(art, halo))
  // 어두운 글이라도 투명한 화소가 이미 밝으면 흰 종이에 쓴 것처럼 읽힌다
  const paper = new Uint8Array(w * h * 4)
  for (let p = 0; p < paper.length; p += 4) paper.set(g.chance(0.2) ? [dark, dark, dark, 255] : [light, light, light, 0], p)
  const before = paper.slice()
  layOnWhite(paper, w)
  assert.ok(same(paper, before))
}) // raster-02

it("내장 OCR 은 투명한 PNG 의 바탕을 잉크로 읽지 않고, 읽은 래스터는 불투명하다", async () => {
  const page = textPage({ int: (a: number) => a } as Gen, 300, 400, () => 0).rgba
  for (let p = 0; p < page.length; p += 4) if (page[p]) page.fill(0, p, p + 4)
  const engine = Object.create(OcrEngine.prototype), create = OcrEngine.create, file = { path: "/없는/모델.onnx", sha256: "0".repeat(64) }, seen: Uint8Array[] = []
  engine.recognizePage = async (rgba: Uint8Array) => { seen.push(rgba); return [] }
  OcrEngine.create = async () => engine
  try { await parse(buffer(encodePng(300, 400, page)), { ocr: true, ocrDet: file, ocrRec: file, ocrRecDict: file }) } finally { OcrEngine.create = create }
  assert.equal(seen.length, 1)
  assert.deepEqual([seen[0].filter((v, i) => i % 4 === 3 && v < 255).length, seen[0][0], estimateSkew(seen[0], 300, 400).lines], [0, 255, 15])
}) // raster-02

prop("푼 그림의 래스터 길이는 늘 가로×세로×4 다", 12, async (g, i) => {
  const width = g.int(1, 90), height = g.int(1, 90), img = sharp({ create: { width, height, channels: i % 2 ? 4 : 3, background: g.pick(["#fff", "#123456"]) } })
  const file = await (i % 3 === 0 ? img.png() : i % 3 === 1 ? img.jpeg() : img.tiff()).toBuffer(), px = await decodeToRgba(buffer(file))
  assert.deepEqual([px.width, px.height, px.data.length], [width, height, width * height * 4])
}) // raster-03

// ── 기울기

prop("쪽 기울기는 굵게 51각과 그 봉우리 둘레 21각을 재고 ±5.2° 를 넘지 않는다. 0° 보다 뾰족하지 않으면 각도 0 이다", 51, (g, i) => {
  const tilt = (i - 25) / 5, page = textPage(g, 320, 320, () => i % 10 === 9 ? tilt * 3 : tilt).rgba, { out, degs } = scanned(() => estimateSkew(page, 320, 320)), fine = degs.slice(52)
  assert.equal(degs.slice(0, 52).filter(d => d < 5 + 1e-7).length, 51)
  assert.equal(fine.filter(d => d < fine[0] + 0.4 + 1e-7).length, 21)
  assert.ok(Math.abs(out.angle) <= 5.2 && out.gain >= 1 && (out.gain === 1) === (out.angle === 0), JSON.stringify(out))
}) // raster-07 raster-08 raster-09

/** 아래 규칙이 만난 보정의 갈래 */
const kinds = new Set<string>()
prop("바로 세운 결과는 넣은 화소만으로 정해지고 넣은 그림은 그대로다. 보정하지 않으면 같은 버퍼, 회전과 펴기가 겹치면 회전이 먼저다", 8, (g, i) => {
  const [w, h] = [g.int(420, 520), g.int(700, 800)], turn = i % 4 > 1 ? 3.4 : 0, [top, foot] = i % 2 ? [g.num(2.4, 3), -g.num(1, 1.6)] : [0, 0], tilt = (y: number) => top + (foot - top) * y / h
  const flat = textPage(g, w, h, tilt).rgba, page = turn ? rotateRgba(flat, w, h, -turn) : flat, odd = new Uint8Array(page.length + 1), before = page.slice(), out = deskewPage(page, w, h)
  estimateSkew(textPage(g, 200, 300, () => 2).rgba, 200, 300) // 공용 히스토그램을 다른 쪽이 쓰고 간다
  odd.set(page, 1)
  const again = deskewPage(odd.subarray(1), w, h), turned = out.angle ? rotateRgba(page, w, h, out.angle) : page
  assert.ok(same(page, before) && same(out.rgba, again.rgba))
  assert.deepEqual([again.angle, again.dewarp], [out.angle, out.dewarp])
  kinds.add(`${out.angle ? "돌림" : ""}${out.dewarp ? "폄" : ""}`)
  if (!out.angle && !out.dewarp) assert.equal(out.rgba, page)
  else assert.ok(same(out.rgba, out.dewarp ? dewarpRows(turned, w, h, out.dewarp) : turned))
  const field = estimateSkewField(page, w, h)
  assert.ok(!field || field.knots.length >= 2)
}) // raster-14 raster-26 raster-27 raster-94
it("위 입력에 그대로 둔 쪽, 돌린 쪽, 편 쪽, 돌리고 편 쪽이 모두 있다", { skip: !!process.env.PROP_CASE }, () => assert.deepEqual([...kinds].sort(), ["", "돌림", "돌림폄", "폄"]))

it("기준점 없는 펴기는 각을 지어내지 않고 던진다", () => assert.throws(() => fieldAngle({ cx: 0, knots: [] }, 0))) // raster-14

it("0° 로 돌리거나 펴면 섞을 이웃이 없는 끝 행과 끝 열만 희어진다", () => {
  for (let w = 1; w <= 7; w++) for (let h = 1; h <= 7; h++) {
    const black = new Paper(w, h, 0).rgba, white = (rgba: Uint8Array) => rgba.filter((v, i) => i % 4 === 0 && v).length
    assert.deepEqual([rotateRgba(black, w, h, 0), rotateRgbaExpand(black, w, h, 0).rgba, dewarpRows(black, w, h, { cx: 0, knots: [[0, 0], [h, 0]] })].map(white), [w + h - 1, w + h - 1, w])
  }
}) // raster-18 raster-19

prop("한 채널이 고른 불투명한 그림은 돌려도 그 채널과 불투명도가 그대로다 (값 256개 모두)", 256, (g, i) => {
  const v = i % 256, page = new Paper(9, 8, v), deg = g.num(-80, 80)
  for (let p = 1; p < page.rgba.length; p += 4) page.rgba[p] = g.int(0, 255)
  const { rgba } = rotateRgbaExpand(page.rgba, 9, 8, deg)
  for (let p = 0; p < rgba.length; p += 4) assert.ok(rgba[p + 3] === 255 && (rgba[p] === v || rgba[p] === 255 && rgba[p + 1] === 255 && rgba[p + 2] === 255), `${deg}° ${rgba.subarray(p, p + 4)}`)
}) // raster-20

it("4분의 1 바퀴 돌리기는 화소를 옮기기만 하고, 90° 뒤 270° 와 180° 두 번은 제자리다. 인식 입력은 원본과 같은 버퍼였을 때만 같은 버퍼다", () => {
  for (let w = 1; w <= 6; w++) for (let h = 1; h <= 34; h++) {
    const px = Uint32Array.from({ length: w * h }, (_, i) => i + 1), page = new Uint8Array(px.buffer), turn = (r: { rgba: Uint8Array; width: number; height: number }, rot: 90 | 180 | 270) => rotateQuarter(r.rgba, r.width, r.height, rot), start = { rgba: page, width: w, height: h }
    for (const rot of [90, 180, 270] as const) {
      const once = turn(start, rot), copy = rotateOcrPage(page, page.slice(), w, h, rot), shared = rotateOcrPage(page, page, w, h, rot)
      assert.deepEqual([...new Uint32Array(once.rgba.buffer)].sort((a, b) => a - b), [...px])
      assert.ok(same(turn(once, rot === 180 ? 180 : rot === 90 ? 270 : 90).rgba, page))
      assert.ok(shared.input === shared.rgba && copy.input !== copy.rgba && same(copy.input, copy.rgba))
    }
  }
}) // raster-24 raster-25

/** 두 단 영수증 — 단은 col° 로 서고 글줄은 거기서 lean° 더 기운다(비스듬히 찍은 사진) */
function receipt(g: Gen, col: number, lean: number): Paper {
  const p = new Paper(640, 640), t = col * Math.PI / 180, cos = Math.cos(t), sin = Math.sin(t), rows = g.int(12, 18)
  for (let r = 0; r < rows; r++) for (const c of [0, 1]) for (let k = 0, u = c ? 90 : -90; k < 4; k++) {
    const wide = g.int(6, 12)
    if (c) u -= wide + 3
    for (let a = u; a < u + wide; a += 0.7) for (let v = r * 560 / rows - 280 + a * Math.tan(lean * Math.PI / 180), end = v + 9; v < end; v += 0.7) p.rect(320 + cos * a - sin * v, 320 + sin * a + cos * v, 1, 1)
    if (!c) u += wide + 3
  }
  return p
}

prop("글줄이 단과 직각이 아닌 영수증도 글줄 각을 찾는다. 직각 쪽 ±10° 는 빠짐없이 1° 씩 재고, 각은 늘 ±90° 안의 유한한 값이다", 16, g => {
  const col = g.int(-30, 30), lean = -g.int(4, 8), { out, degs } = scanned(() => estimateWideSkew(receipt(g, col, lean).rgba, 640, 640)), side = degs.slice(233, 254)
  side.forEach((d, j) => assert.ok(Math.abs(d - side[0] - j) < 1e-7, `${j}번째 각 ${d} (처음 ${side[0]})`))
  assert.ok(Math.abs(out.angle - col - lean) < 1.5, `${out.angle} (기대 ${col + lean})`)
  assert.ok(out.gain > 0 && out.gainNear >= 1)
  const upright = g.int(0, 3), lying = estimateWideSkew(rotateQuarter(receipt(g, upright, lean).rgba, 640, 640, 90).rgba, 640, 640).angle
  assert.ok(Math.abs(lying) <= 90 && Math.abs(Math.abs(lying - upright - lean) - 90) < 1.5, `눕힌 영수증 ${lying}`)
}) // raster-32 raster-34 raster-35

// ── 워터마크

/** 회색이나 유색 사선 획 몇 개와 본문·괘선을 섞은 쪽 */
function marked(g: Gen): Paper {
  const p = new Paper(g.int(300, 640), g.int(300, 640), g.chance(0.15) ? g.int(225, 250) : 255), tone = g.int(140, 238), rgb = g.chance(0.5) ? [tone, tone, tone] : g.shuffle([tone, g.int(tone, 255), 255])
  for (let k = g.int(1, 4); k--;) {
    const x = g.int(20, p.w - 120), y = g.int(40, p.h - 40), len = g.int(30, 260), slope = g.pick([-1, 1]) * g.num(0.3, 1.2), wide = g.int(8, 26)
    for (let i = 0; i < len; i++) for (let j = 0; j < wide; j++) {
      const at = (Math.round(y + i * slope + j) * p.w + x + i) * 4
      if (at >= 0 && at < p.rgba.length && x + i < p.w) p.rgba.set(rgb.map(v => Math.min(255, v + g.int(0, 3))), at)
    }
  }
  for (let y = 50; y < p.h - 20; y += 34) for (let x = 30; x < p.w - 30; x += 14) if (g.chance(0.6)) p.rect(x, y, 7, 9, 20)
  if (g.chance(0.3)) p.rect(20, g.int(60, p.h - 60), p.w - 40, 2, 40)
  return p
}

let reduced = 0
prop("보정은 넣은 그림을 바꾸지 않고 사본을 많아야 한 번 떠 그것을 돌려준다. 돌려준 그림이 다른 버퍼면 화소도 다르다", 60, g => {
  const filter = new WatermarkFilter(), target = g.pick(["builtin", "builtin", "provider", "export"] as const)
  for (const page of [marked(g), marked(g)]) {
    const before = page.rgba.slice(), copies: Uint8Array[] = [], out = filter.apply(page.rgba, page.w, page.h, target, from => { copies.push(new Uint8Array(from)); return copies[0] })
    assert.ok(same(page.rgba, before) && copies.length <= 1)
    assert.equal(out, copies[0] ?? page.rgba)
    if (copies.length) { reduced++; assert.ok(!same(out, before)) }
  }
}) // raster-46 raster-47
it("위 입력의 4분의 1 넘게 실제로 보정된다", { skip: !!process.env.PROP_CASE }, () => assert.ok(reduced > 30, `${reduced}`))

prop("획 둘레 화소는 위에서부터 온 획 칸이 아무리 겹쳐도 한 번씩만, 빠짐없이 본다", 60, g => {
  const w = g.int(20, 60), h = g.int(20, 60), step = g.int(2, 5), pad = g.int(1, 2), sheet = grid(new Uint8Array(w * h * 4), w, h, step), cells = Array.from({ length: sheet.n }, (_, i) => i).filter(() => g.chance(0.15)), seen: number[] = [], want = new Set<number>()
  aroundStroke(sheet, cells, pad, p => seen.push(p / 4))
  for (const i of cells) for (let y = -2 * step; y <= 2 * step; y++) for (let x = -2 * step; x <= 2 * step; x++) {
    const px = i % sheet.cols * step + sheet.mid + x, py = Math.floor(i / sheet.cols) * step + sheet.mid + y
    if (px >= pad && py >= pad && px < w - pad && py < h - pad) want.add(py * w + px)
  }
  assert.deepEqual(seen.sort((a, b) => a - b), [...want].sort((a, b) => a - b))
}) // raster-74 raster-88

prop("보정한 쪽의 줄은 잃거나 늘지 않고, 읽은 차례와 상관없이 같은 순서로 나온다", 150, g => {
  const items: OcrItem[] = g.shuffle(Array.from({ length: g.int(0, 12) }, (_, i) => i)).map(i => ({ text: `${i}`, x: i * 25 + g.int(0, 20), y: g.int(0, 60), w: g.int(5, 90), h: g.int(8, 24), confidence: 1 }))
  const read = (list: OcrItem[]) => pageLines(1, 600, 800, 1, 0, list, [], false, undefined, true).lines, out = read(items)
  assert.deepEqual(out.map(l => l.text).sort(), items.map(l => l.text).sort())
  assert.deepEqual(read(g.shuffle(items)), out)
}) // raster-77 raster-78

it("줄 머리 고리를 되살리면 ⑩~⑳ 이 제 번호로 나오고, 옛 글에 딸린 글자 자리와 읽기 후보는 함께 떨어진다", () => {
  const page = new Paper(100, 32)
  for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) if (Math.abs(Math.hypot(x - 14, y - 16) - 13) < 0.65) page.rect(x, y, 1, 1)
  const read = (text: string) => {
    const line: OcrItem = { text, x: 0, y: 0, w: 100, h: 32, confidence: 0.9, chars: [], candidates: [{ text, probability: 0.9 }] }
    restoreWatermarkLeads([line], page.rgba, 100)
    return [line.text, line.chars, line.candidates]
  }
  assert.deepEqual(read("ㅇ본문"), ["○본문", undefined, undefined])
  assert.deepEqual(read("본문"), ["본문", [], [{ text: "본문", probability: 0.9 }]])
  page.rect(8, 9, 1, 15).rect(20, 9, 1, 15)
  "⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳".split("").forEach((mark, k) => assert.deepEqual(read(`${k + 10})본문`), [`${mark}본문`, undefined, undefined]))
}) // raster-80 raster-81

prop("워터마크 보정은 쪽 번호 차례로, 앞쪽을 다 읽은 뒤에 불린다", 4, async g => {
  const log: string[] = [], apply = mock.method(WatermarkFilter.prototype, "apply", (data: Uint8Array) => { log.push("보정"); return data }), count = g.int(2, 4)
  try { await runPdfOcr(scanPdf(count), new Set(g.shuffle([1, 2, 3, 4].slice(0, count))), async (_png, page) => { log.push(`${page}쪽`); return "글" }, [], undefined, true, undefined, undefined, builtinOcrConfig({ ocrWatermark: true })) } finally { apply.mock.restore() }
  assert.deepEqual(log, [1, 2, 3, 4].slice(0, count).flatMap(p => ["보정", `${p}쪽`]))
}) // raster-45

prop("쪽에서 읽은 줄 상자는 버린 줄까지 모두 쪽 안의 정수 상자다", 20, async g => {
  const w = g.int(80, 130) * 3, h = g.int(80, 130) * 3, page = textPage(g, w, h, () => 0).frame(12, 12, w - 24, h - 24).rect(w >> 1, 12, 2, h - 24), engine = Object.create(OcrEngine.prototype)
  for (let x = 40; x < w - 120; x++) for (let y = 0; y < 14; y++) page.rect(x, h - x - y - 30, 1, 1, 200)
  engine.detect = async () => g.times(g.int(1, 9), () => { const x = g.int(0, w - 40), y = g.int(0, h - 40); return { x, y, w: g.int(12, w - x), h: g.int(12, Math.min(70, h - y)) } })
  engine.recognizeJobs = async (_rgba: Uint8Array, _w: number, jobs: LineJob[]) => jobs.map(({ box }) => {
    const text = g.pick(["11)가나", "ㅇ다라", "가 나 다라", "1,234", "마", ""])
    return text ? { text, confidence: g.pick([0.3, 0.8, 0.98]), steps: [...text].map((_, i) => i), stepPx: box.w / text.length } : null
  })
  const { lines } = await ocrOnePage({ getOriginalSize: () => ({ originalWidth: w / 3, originalHeight: h / 3 }), render: async () => ({ data: page.rgba, width: w, height: h }) } as unknown as Parameters<typeof ocrOnePage>[0], 1, "builtin", engine, [], true, undefined, undefined, builtinOcrConfig({ ocrRec: "printed", ocrLines: "all", ocrWatermark: true }), false, new WatermarkFilter())
  for (const { box: b } of lines!.lines) assert.ok([b.x, b.y, b.w, b.h].every(Number.isInteger) && b.x >= 0 && b.y >= 0 && b.w > 0 && b.h > 0 && b.x + b.w <= w && b.y + b.h <= h, JSON.stringify(b))
}) // raster-82
