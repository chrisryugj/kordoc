import assert from "node:assert/strict"
import { describe, it } from "node:test"
import { parse, type ParseOptions } from "../src/index.js"
import { encodePng } from "../src/image/transcode.js"
import { PageImageSink } from "../src/ocr/page-images.js"
import { cliOcrEngineOptions } from "../src/cli/convert.js"
import { builtinOcrConfig } from "../src/ocr/pdf-ocr.js"
import { validateOcrOptions } from "../src/ocr/options.js"
import { rotateQuarter } from "../src/ocr/deskew.js"
import { WatermarkFilter } from "../src/ocr/watermark.js"
import { makePdf, text } from "./review65-pdf-helpers.js"
import { figurePdf, imagePdf } from "./fixtures/sdk-docs.js"

const side = 600
const allTargets = ["builtin", "provider", "export"] as const
const pos = (x: number, y: number) => (y * side + x) * 4

function sheetWithBleed(ink: number[], data = new Uint8Array(side * side * 4).fill(255)) {
  const tint = [226, 236, 255]
  for (let x = 210; x < 348; x += 6) {
    for (let y = 60; y < 84; y++) {
      data.set(tint, pos(x, y))
      data.set(ink, pos(x + 1, y))
      data.set(tint, pos(x + 2, y))
    }
  }
  return data
}

function sheet(tint = [196, 196, 196], length = 200) {
  const data = new Uint8Array(side * side * 4).fill(255)
  for (let x = 150; x < 150 + length; x++) {
    for (let y = 450 - x; y < 450 - x + 12; y++) data.set(tint, pos(x, y))
  }
  // 얇은 검은 획과 점이 연한 획을 지난다.
  for (let x = 20; x < 580; x++) data.set([15, 15, 15], pos(x, 255))
  data.set([32, 32, 32], pos(200, 252))
  return data
}

async function loadSharp(pdf: boolean) {
  const sharp = await import("sharp").then(m => m.default).catch(() => null)
  if (sharp && pdf && !await import("@hyzyla/pdfium").catch(() => null)) return null
  return sharp
}

async function scanFixture(pdf: boolean) {
  const sharp = await loadSharp(pdf)
  if (!sharp) return
  const img = sharp(sheet(), { raw: { width: side, height: side, channels: 4 } })
  const buf = pdf ? imagePdf(await img.jpeg({ quality: 98 }).toBuffer(), side / 2, side / 2) : await img.png().toBuffer()
  return { sharp, buf }
}

async function pagePair(input: ArrayBuffer | Buffer, options: ParseOptions = { ocr: false }, original: true | "png" = "png") {
  const raw = await parse(input, { ...options, pageImages: original })
  const reduced = await parse(input, { ...options, pageImages: "watermark-reduced" })
  if (!raw.success) assert.fail(raw.error)
  if (!reduced.success) assert.fail(reduced.error)
  const { pageImages: originals, ...before } = raw
  const { pageImages: pages, ...after } = reduced
  assert.deepEqual(after, before)
  assert.ok(originals?.length === 1 && pages?.length === 1)
  assert.deepEqual(pages[0], { ...originals[0], data: pages[0].data })
  return { original: originals[0], page: pages[0], doc: after }
}

describe("pageImages: watermark-reduced", () => {
  for (const pdf of [false, true]) it(`${pdf ? "스캔 PDF" : "PNG"}에서 OCR 여부와 무관하게 내보내는 쪽 그림만 밝힌다`, async t => {
    const fixture = await scanFixture(pdf)
    if (!fixture) return t.skip("optional dependencies")
    const { sharp, buf } = fixture
    const input = Uint8Array.from(buf).buffer
    for (const mode of ["off", "provider", "filtered"]) {
      const seen: Uint8Array[] = []
      const options: ParseOptions = {
        ocr: mode === "off" ? false : async bytes => { seen.push(bytes.slice()); return "본문" },
        ocrWatermark: mode === "filtered", ocrLines: true,
      }
      const { original, page, doc } = await pagePair(input, options, true)
      assert.deepEqual(Buffer.from(input), buf)
      if (mode === "off") {
        assert.deepEqual(doc.ocrLines, [])
        if (pdf) assert.ok(doc.warnings?.some(w => w.code === "NEEDS_OCR"))
      } else {
        assert.equal(seen.length, 2)
        assert.deepEqual(seen[1], seen[0])
      }
      assert.equal((await sharp(page.data).metadata()).format, "png")
      const at = (x: number, y: number) => (Math.round(y * page.height / side) * page.width + Math.round(x * page.width / side)) * 4
      const src = await sharp(original.data).ensureAlpha().raw().toBuffer()
      const out = await sharp(page.data).ensureAlpha().raw().toBuffer()
      assert.ok(src[at(250, 205)] < 210 && out[at(250, 205)] > 240)
      assert.ok(src[at(200, 255)] < 100 && src[at(200, 252)] < 100)
      for (let i = 0; i < src.length; i += 4) if (src[i] < 100) assert.equal(out[i], src[i])
    }
  })

  for (const [title, scale, captionY, rotate, keep, calls] of [
    ["본문과 분리된 삽화는 영역 OCR을 켜도 보존한다", 1, undefined, false, true, 2],
    ["작은 삽화는 보존하되 영역 OCR 대상으로 늘리지 않는다", 0.2, undefined, false, true, 0],
    ["가장자리에만 설명이 걸친 삽화를 보존한다", 1, 28, false, true, 0],
    ["그림 안쪽에 본문이 있으면 사선을 계속 보정한다", 1, 81, false, false, 0],
    ["원점을 옮기고 90도 돌려 저장한 삽화도 보존한다", 1, undefined, true, true, 0],
  ] as const) it(title, async t => {
    const sharp = await loadSharp(true)
    if (!sharp) return t.skip("optional dependencies")
    const diagram = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="840" height="260">
      <rect width="840" height="260" fill="white"/>
      <path d="M 120 180 L 360 60 L 520 130" stroke="#bcbcbc" stroke-width="${scale === 1 ? 16 : 48}" fill="none"/>
    </svg>`)
    const pdf = figurePdf(await sharp(diagram).jpeg({ quality: 98 }).toBuffer(), scale, captionY, rotate)
    const seen: Uint8Array[] = []
    for (const ocr of [false, async (bytes: Uint8Array) => { seen.push(bytes.slice()); return "그림" }] as const) {
      const { original, page } = await pagePair(pdf, { ocr, images: false })
      assert.equal(Buffer.from(original.data).equals(page.data), keep)
    }
    assert.equal(seen.length, calls)
    if (seen.length) assert.deepEqual(seen[1], seen[0])
  })

  it("규칙적인 간격으로 표본을 이은 차트는 남기고 곁의 사선은 보정한다", async t => {
    const sharp = await loadSharp(true)
    if (!sharp) return t.skip("optional dependencies")
    const samples = Array.from({ length: 31 }, (_, i) => ({
      y: 90 + 4 * i, w: 2 + 9 * Math.sin(i * Math.PI / 10) ** 4,
    }))
    const left = samples.map(({ y, w }) => [130 - w, y])
    const right = samples.map(({ y, w }) => [130 + w, y]).reverse()
    const path = [...left, ...right].map(([x, y], i) => `${x.toFixed(2)} ${y} ${i ? "l" : "m"}`).join(" ")
    const content = text(25, 256, "Measured response for two devices") +
      `q 0.74 0.84 0.91 rg ${path} h f Q\n` +
      text(30, 32, "Test conditions and frequency range")
    // 일정한 간격으로 잘라 반올림한 사선은 차트 표본처럼 보여도 가운데 두께가 일정하다.
    const line = Array.from({ length: 21 }, (_, i) => [203 + 4.75 * i, 101 + Math.round(4.75 * i)])
    const strip = [...line, ...line.map(([x, y]) => [x + 8, y - 8]).reverse()]
    const stripe = "q 0.73 g " + strip.map(([x, y], i) => `${x} ${y} ${i ? "l" : "m"}`).join(" ") + " h f Q\n"
    for (const extra of ["", stripe]) {
      const pdf = makePdf([{ w: 360, h: 290, content: content + extra }])
      const { original, page } = await pagePair(pdf)
      if (!extra) {
        assert.ok(Buffer.from(original.data).equals(page.data))
        continue
      }
      const before = await sharp(original.data).ensureAlpha().raw().toBuffer()
      const after = await sharp(page.data).ensureAlpha().raw().toBuffer()
      const offset = (x: number, y: number) => 4 * (Math.round((290 - y) * original.height / 290) * original.width + Math.round(x * original.width / 360))
      const plot = offset(130, 150), diagonal = offset(254, 144)
      assert.ok(before[plot] < 210)
      for (let y = 90; y <= 210; y++) {
        const start = offset(118, y), end = offset(142, y)
        assert.ok(before.subarray(start, end).equals(after.subarray(start, end)))
      }
      assert.ok(before[diagonal] < 210 && after[diagonal] > 240)
    }
  })

  it("글자로 끊긴 둥근 글상자 끝은 남기고 바로 붙은 같은 농도의 사선을 밝힌다", () => {
    const box = new Uint8Array(side * side * 4).fill(255)
    for (let y = 220; y < 280; y++) for (let x = 150; x < 316; x++) {
      const dx = Math.max(156.5 - x, x - 309.5, 0), dy = Math.max(226.5 - y, y - 273.5, 0)
      if (dx * dx + dy * dy > 36) continue
      const u = x - 167, v = y - 220
      const ink = u >= 0 && x < 271 && v >= 13 && v <= 48 && (u % 14 <= 5 || (v % 10 < 2 && u % 14 <= 10))
      box.fill(ink ? 38 : 226, pos(x, y), pos(x, y) + 3)
    }
    const marked = box.slice()
    for (let i = 0; i < 75; i++) for (let j = 0; j < 12; j++) {
      const p = pos(316 + i, 260 - Math.round(i / 2) + j)
      marked.fill(226, p, p + 3)
    }
    for (const target of allTargets) {
      assert.ok(Buffer.from(new WatermarkFilter().apply(box, side, side, target)).equals(box))
      const out = new WatermarkFilter().apply(marked, side, side, target)
      assert.ok(out[pos(346, 250)] > 245)
      assert.equal(out[pos(300, 250)], 226)
    }
  })

  it("사선 보정이 옆 칸까지 번지면 실제 바탕색이 맞는 칸만 되돌린다", () => {
    const data = sheet()
    for (let y = 194; y < 206; y++) for (let x = 245; x < 275; x++) {
      const p = pos(x, y)
      if (data[p] === 255) data.fill(187, p, p + 3)
    }
    const before = data.slice()
    for (const rgb of [0xbbbbbb, 0x999999]) {
      const art = new PageImageSink("watermark-reduced").beginArtwork(side, side)!
      art.fill({ x1: 245, x2: 275, y1: 394, y2: 406 }, rgb, 1)
      assert.ok(art.prepare([]))
      const out = new WatermarkFilter().apply(data, side, side, "export", undefined, art)
      assert.equal(out[pos(274, 205)], rgb === 0xbbbbbb ? 187 : 255)
      assert.ok(out[pos(320, 135)] > 225)
      assert.deepEqual(data, before)
    }
  })

  it("나란히 그린 채움 사각형은 보존하고 바탕을 가로지르는 다른 색의 사선만 밝힌다", async t => {
    const sharp = await loadSharp(true)
    if (!sharp) return t.skip("optional dependencies")
    const content = text(28, 347, "Address and delivery charges for each region", 11) +
      [76, 148.9].map(x => `q 0.92 0.92 1 rg ${x} 177 72 22 re f Q\n` + text(x + 2, 182, "Period", 14)).join("") +
      text(28, 55, "Expenses, funds and local sales", 12)
    const band = "q 0.76 G 9 w 110 120 m 320 245 l S Q\n"
    for (const stroke of ["", band]) {
      const pdf = makePdf([{ w: 420, h: 390, content: content + stroke }])
      const { original, page } = await pagePair(pdf)
      if (!stroke) {
        assert.ok(Buffer.from(original.data).equals(page.data))
        continue
      }
      const before = await sharp(original.data).ensureAlpha().raw().toBuffer()
      const after = await sharp(page.data).ensureAlpha().raw().toBuffer()
      const offset = (x: number, y: number) => 4 * (Math.round((390 - y) * original.height / 390) * original.width + Math.round(x * original.width / 420))
      const header = offset(86, 196), diagonal = offset(246, 201)
      assert.ok(before[header] < 240 && after[header] === before[header])
      assert.ok(before[diagonal] < 210 && after[diagonal] > 240)
    }
  })

  it("삽화를 가로지르는 사선과 여러 그림으로 나뉜 스캔은 계속 보정한다", async () => {
    const sink = new PageImageSink("watermark-reduced")
    const raster = { data: sheet(), width: side, height: side }
    const plain = encodePng(side, side, raster.data)
    const reduced = (await sink.encode(1, raster)).data
    assert.ok(!Buffer.from(reduced).equals(plain))
    // PDF 좌하단 기준. 2쪽은 한 그림 안의 획, 3쪽은 그림을 벗어나는 획이다.
    const figure = { x1: 140, y1: 280, x2: 360, y2: 510 }
    sink.protectFigures(2, sink.beginArtwork(side, side)!, [figure])
    sink.protectFigures(3, sink.beginArtwork(side, side)!, [{ ...figure, x2: 270 }])
    sink.protectFigures(4, sink.beginArtwork(side, side)!, [figure, { x1: 0, y1: 0, x2: side, y2: 280 }])
    // 회전·기울기 보정 후에는 같은 크기라도 PDF 원래 위치를 쓰지 않는다.
    assert.deepEqual((await sink.encode(2, { ...raster, transformed: true })).data, reduced)
    for (const p of [2, 3, 4, 1]) {
      assert.deepEqual((await sink.encode(p, raster)).data, p === 2 ? plain : reduced)
    }
  })

  it("내보낸 그림에서 두 겹 원형 테두리는 보존하고 같은 농도의 사선은 밝힌다", () => {
    const examples = [{ ink: [178, 178, 178], scale: 1 }, { ink: [228, 166, 187], scale: 1.12 }]
    for (const { ink, scale } of examples) {
      const data = sheet(ink)
      for (let y = 300; y < 550; y++) for (let x = 300; x < 550; x++) {
        const r = Math.hypot(x - 419, (y - 401) / scale)
        if (Math.abs(r - 80) < 6 || Math.abs(r - 60) < 3) data.set(ink, pos(x, y))
      }
      // 가는 활자가 원을 가로지른다.
      for (let x = 300; x < 550; x++) data.set([18, 18, 18], pos(x, 432))
      const original = data.slice()
      const out = new WatermarkFilter().apply(data, side, side, "export")
      assert.deepEqual(data, original)
      assert.ok(out[pos(222, 234) + 1] > data[pos(222, 234) + 1])
      for (let y = 301; y < 550; y++) assert.deepEqual(out.subarray(pos(300, y), pos(550, y)), data.subarray(pos(300, y), pos(550, y)))
    }
  })

  it("둥근 글자 한 획과 농도가 고른 긴 획은 두 겹 테두리나 번짐으로 보지 않는다", () => {
    const data = new Uint8Array(side * side * 4).fill(255)
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const round = Math.abs(Math.hypot(x - 299, (y - 323) * 0.85) - 75) < 9
      const slanted = Math.abs(y - 300) < 120 && Math.abs(x - 538 - (y - 300) * 0.22) < 7
      if (round || slanted) data.set([190, 190, 190], pos(x, y))
      if (x >= 123 && x < 411 && (x - 123) % 12 < 9 && y >= 66 && y < 81) data.set([223, 189, 201], pos(x, y))
    }
    const out = new WatermarkFilter().apply(data, side, side, "export")
    for (const [x, y] of [[344, 394], [538, 300], [126, 72]]) {
      assert.ok(out[pos(x, y) + 1] > data[pos(x, y) + 1])
    }
  })

  it("보정본은 번진 가로 괘선과 여백 그림자를 두고 선명한 사선을 밝힌다", () => {
    for (const horizontal of [true, false]) {
      const data = sheet()
      for (let i = 0; i < 288; i++) {
        if (i % 12 >= 9) continue
        for (let j = 0; j < 15; j++) {
          const v = 195 + (i % 24 < 6 ? 0 : (i + j) % 2 * 10)
          const p = horizontal ? pos(123 + i, 66 + j) : pos(549 + j, 123 + i)
          data.set(horizontal ? [v + 32, v, v + 26] : [v, v + 6, v + 2], p)
        }
      }
      const out = new WatermarkFilter().apply(data, side, side, "export")
      assert.equal(out[pos(222, 234) + 1], 255)
      for (let i = 0; i < 288; i++) {
        const p = horizontal ? pos(123 + i, 72) : pos(555, 123 + i)
        assert.deepEqual(out.subarray(p, p + 4), data.subarray(p, p + 4))
      }
    }
  })

  it("내보낸 PNG에서 유색 워터마크 곁의 회색 점을 보존한다", async t => {
    const sharp = await loadSharp(false)
    if (!sharp) return t.skip("sharp 미설치")
    const data = sheet([248, 156, 158])
    const dot = pos(200, 248)
    data.set([190, 192, 191], dot)
    data.set([250, 240, 240], dot + 4)
    const page = await new PageImageSink("watermark-reduced").encode(1, { data, width: side, height: side })
    const out = await sharp(page.data).ensureAlpha().raw().toBuffer()
    assert.deepEqual([...out.subarray(dot, dot + 3)], [190, 192, 191])
    assert.equal(out[dot + 5], 255)
    assert.equal(out[pos(250, 205) + 1], 255)
    assert.deepEqual([...data.subarray(dot, dot + 3)], [190, 192, 191])
  })

  it("쪽 순서와 재시도에 상관없이 작은 회색 획과 원본을 보존한다", async () => {
    const raster = { data: sheet([195, 195, 195], 22), width: side, height: side }
    const png = new PageImageSink("png")
    const original = await png.encode(1, raster)
    const sink = new PageImageSink("watermark-reduced")
    for (const page of [2, 1, 1]) assert.deepEqual((await sink.encode(page, raster)).data, original.data)
    const marked = { ...raster, data: sheet() }
    const raw = await png.encode(3, marked)
    assert.notDeepEqual((await sink.encode(3, marked)).data, raw.data)
    assert.deepEqual(marked.data, sheet())
  })
})

describe("어두운 사선 워터마크", () => {
  // 3×5 글꼴로 DRAFT COPY를 찍어 외부 글꼴 없이 서로 다른 획과 간격을 만든다.
  const glyphs = [
    [6, 5, 5, 5, 6], [6, 5, 6, 5, 5], [2, 5, 7, 5, 5], [7, 4, 6, 4, 4], [7, 2, 2, 2, 2],
    [3, 4, 4, 4, 3], [2, 5, 5, 5, 2], [6, 5, 6, 4, 4], [5, 5, 2, 2, 2],
  ]
  function scan(shape: "letters" | "line" | "rails" | "triple" | "hatch" | "plain",
                dir = 1, ink: "text" | "dense" | "isolated" | "rules" | "none" = "text") {
    const data = new Uint8Array(side * side * 4).fill(255)
    for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) {
      const u = x - 300 + dir * (y - 300), v = x - 300 - dir * (y - 300)
      if (u < -450 || u >= 450 || Math.abs(v) > 44) continue
      const glyph = glyphs[Math.floor((u + 450) / 100)], mask = 4 >> Math.floor((u + 450) % 100 / 25)
      const d = Math.abs(v)
      const stroke = shape === "letters" ? d < 40 && (glyph[Math.floor((v + 40) / 16)] & mask) !== 0 :
        shape === "hatch" ? Math.abs((u + 640) % 64 - 32) < 9 :
        shape === "line" ? d < 12 :
        shape === "rails" ? d >= 24 && d <= 36 :
        shape === "triple" && (d <= 5 || d >= 28 && d <= 40)
      if (stroke) data.set([127, 127, 127], pos(x, y))
    }
    if (ink !== "none") for (let y = 112; y < 496; y += 24) {
      for (let x = 24; x < 576; x++) {
        // 짧은 줄 사이에 한 줄만 사선 양쪽으로 길게 뻗는다.
        if (ink === "isolated" && y !== 304 && x >= 200) continue
        if (ink === "rules" || x % (ink === "dense" ? 13 : 26) < 8) data.set([24, 24, 24], pos(x, y))
      }
    }
    return data
  }

  it("등록한 삽화 안의 짙은 사선 문구를 보존하고 밖의 획은 보정한다", async () => {
    const sink = new PageImageSink("watermark-reduced")
    const art = sink.beginArtwork(300, 300)!
    sink.protectFigures(1, art, [{ x1: 50, y1: 60, x2: 250, y2: 260 }])
    for (const data of [scan("letters"), sheetWithBleed([26, 46, 145], scan("letters"))]) {
      const out = new WatermarkFilter().apply(data, side, side, "export", undefined, art)
      for (let y = 80; y < 480; y++) {
        const begin = pos(100, y), end = pos(500, y)
        assert.deepEqual(out.subarray(begin, end), data.subarray(begin, end))
      }
      assert.ok(out.some((v, i) => data[i] === 127 && v > 127))
      const png = await sink.encode(1, { width: side, height: side, data })
      assert.deepEqual(png.data, encodePng(side, side, out))
    }
  })

  it("양쪽 기울기에서 긴 문구만 약하게 하고 원본과 교차한 본문은 보존한다", () => {
    const clean = scan("plain")
    for (const dir of [1, -1]) for (const mode of ["provider", "export"] as const) {
      const data = scan("letters", dir)
      const out = new WatermarkFilter().apply(data, side, side, mode)
      assert.deepEqual(data, scan("letters", dir))
      let before = 0, after = 0
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] === clean[i]) assert.equal(out[i], data[i])
        before += Math.abs(clean[i] - data[i])
        after += Math.abs(clean[i] - out[i])
      }
      assert.ok(after < before / 4, `${mode}: ${before} → ${after}`)
    }
  })

  it("고른 격자가 없는 인쇄 번짐은 짙은 사선 검사를 막지 않는다", () => {
    const data = sheetWithBleed([26, 46, 145], scan("letters"))
    const out = new WatermarkFilter().apply(data, side, side, "export")
    assert.ok(out.some((v, i) => data[i] === 127 && v > 127))
    assert.equal(out[pos(240, 72)], 226)
  })

  it("원래 읽던 글자가 달라질 수 있는 내장 OCR은 짙은 사선에 손대지 않는다", () => {
    for (const dir of [1, -1]) for (const ink of ["text", "dense", "isolated"] as const) {
      const data = scan("letters", dir, ink)
      assert.ok(new WatermarkFilter().apply(data, side, side, "export") !== data)
      assert.ok(new WatermarkFilter().apply(data, side, side, "builtin") === data)
    }
  })

  it("유색 글자 옆의 회색 윤곽은 채널 순서에 상관없이 보존한다", () => {
    for (const ink of [[235, 15, 32], [32, 15, 235]]) {
      const data = scan("letters")
      data.set(ink, pos(293, 294))
      data.set([190, 190, 190], pos(294, 294))
      const out = new WatermarkFilter().apply(data, side, side, "export")
      assert.equal(out[pos(294, 294)], 190)
    }
  })

  it("색지에서 기울어진 회색·유색 문구를 내보낼 때만 바탕색으로 되돌린다", () => {
    for (const [paper, ink] of [
      [[249, 241, 210], [0, 0, 0]], [[224, 237, 245], [0, 0, 0]],
      [[249, 241, 210], [38, 70, 170]], [[224, 237, 245], [194, 32, 62]],
    ]) {
      const shade = paper.map((c, i) => Math.round(c * 0.77 + ink[i] * 0.23))
      function tint(data: Uint8Array) {
        for (let p = 0; p < data.length; p += 4) {
          if (data[p] === 255) data.set(paper, p)
          else if (data[p] === 127) data.set(shade, p)
        }
        data.set([206, 123, 164], pos(300, 300))
        // 문구와 녹색 채널 값만 같은 유색 본문은 바탕색으로 덮지 않는다.
        data.set([206, shade[1], 92], pos(293, 294))
        return data
      }
      for (const dir of [1, -1]) {
        const data = tint(scan("letters", dir)), clean = tint(scan("plain"))
        const filter = new WatermarkFilter()
        for (const target of ["builtin", "provider"] as const) assert.ok(filter.apply(data, side, side, target) === data)
        const out = filter.apply(data, side, side, "export")
        assert.deepEqual(data, tint(scan("letters", dir)))
        let marks = 0, restored = 0
        for (let p = 0; p < data.length; p++) {
          if (data[p] === clean[p]) assert.equal(out[p], data[p])
          else {
            marks++
            if (out[p] === clean[p]) restored++
          }
        }
        assert.ok(restored > marks * 0.85, `${restored} / ${marks}`)
      }
      const staircase = scan("plain")
      for (let i = 0; i < 10; i++) {
        for (let y = 0; y < 52; y++) for (let x = 0; x < 24; x++) {
          staircase.set([127, 127, 127], pos(100 + i * 40 + x, 130 + i * 26 + y))
        }
      }
      assert.ok(new WatermarkFilter().apply(tint(staircase), side, side, "export") === staircase)
      for (const shape of ["line", "rails", "triple", "hatch"] as const) {
        const data = tint(scan(shape))
        assert.ok(new WatermarkFilter().apply(data, side, side, "export") === data, shape)
      }
    }
  })

  function onPaper(shape: Parameters<typeof scan>[0], paper: number[]) {
    const data = scan(shape)
    const shade = paper.map(v => Math.round(v * 0.77))
    for (let p = 0; p < data.length; p += 4) {
      if (data[p] === 255) data.set(paper, p)
      else if (data[p] === 127) data.set(shade, p)
    }
    return data
  }

  it("한 채널만 어두운 밝은 종이에서는 내보낼 그림의 굵은 문구 안쪽만 보정한다", () => {
    for (const paper of [[230, 210, 180], [180, 210, 230], [220, 180, 210]]) {
      const data = onPaper("letters", paper), clean = onPaper("plain", paper)
      const filter = new WatermarkFilter()
      for (const mode of ["provider", "builtin"] as const) assert.ok(filter.apply(data, side, side, mode) === data)
      const out = filter.apply(data, side, side, "export")
      assert.deepEqual(data, onPaper("letters", paper))
      let marks = 0, restored = 0
      for (let p = 0; p < data.length; p += 4) {
        if (data[p] !== clean[p]) marks++
        if (data[p] === out[p]) continue
        restored++
        assert.deepEqual(out.subarray(p, p + 4), clean.subarray(p, p + 4))
        // 본문과 접한 획 가장자리는 원래대로 둔다.
        for (const d of [-2, 2, -2 * side, 2 * side]) assert.equal(data[p + d * 4], data[p])
      }
      assert.ok(restored > marks / 4, `${restored} / ${marks}`)
      for (const shape of ["plain", "line", "rails", "triple", "hatch"] as const) {
        const sample = onPaper(shape, paper)
        assert.ok(filter.apply(sample, side, side, "export") === sample, shape)
      }
    }
    for (const paper of [[184, 178, 145], [246, 233, 145]]) {
      const data = onPaper("letters", paper)
      assert.ok(new WatermarkFilter().apply(data, side, side, "export") === data)
    }
  })

  it("색지의 너비와 버퍼 시작점이 홀수여도 불투명한 사선만 보정한다", () => {
    const w = side - 1, h = side - 3
    const paper = [230, 210, 180]
    const page = onPaper("letters", paper)
    const buffer = new Uint8Array(w * h * 4 + 4).fill(37)
    const pixels = buffer.subarray(1, -3)
    for (let y = 0; y < h; y++) pixels.set(page.subarray(pos(0, y), pos(w, y)), y * w * 4)
    const before = buffer.slice()
    const reduce = (data: Uint8Array) => new WatermarkFilter().apply(data, w, h, "export")
    const expected = reduce(pixels.slice())
    assert.ok(expected.some((value, i) => value !== pixels[i]))
    assert.ok(Buffer.from(expected).equals(reduce(pixels)))
    assert.ok(Buffer.from(before).equals(buffer))
    const shade = Math.round(paper[0] * 0.77)
    for (let p = 0; p < pixels.length; p += 4) if (pixels[p] === shade) pixels[p + 3] = 254
    assert.ok(reduce(pixels) === pixels)
  })

  it("색지의 가는 회색 선은 보존하면서 유색 사선 문구를 보정한다", () => {
    const paper = [240, 226, 212], shade = [164, 174, 207]
    const filter = new WatermarkFilter()
    for (const dir of [1, -1]) {
      const data = scan("letters", dir)
      for (let p = 0; p < data.length; p += 4) {
        if (data[p] === 255) data.set(paper, p)
        else if (data[p] === 127) data.set(shade, p)
      }
      const clean = filter.apply(data, side, side, "export")
      assert.notEqual(clean, data)
      const ruled = data.slice()
      // 바탕과 같은 비율로 어두운 선이 종종 있어도 글자 획만큼 굵지는 않다.
      for (let y = 24; y < 27; y++) for (let x = 50; x < 550; x++) ruled.set([180, 170, 159], pos(x, y))
      const out = filter.apply(ruled, side, side, "export")
      assert.deepEqual(out.subarray(0, pos(0, 40)), ruled.subarray(0, pos(0, 40)))
      assert.ok(out.subarray(pos(0, 40)).every((v, i) => v === clean[pos(0, 40) + i]))
      // 글자 안쪽에서 그림 경계에 비슷한 혼합색이 한 점만 있어도 획과 떨어져 있으면 보존한다.
      for (let y = 299; y <= 301; y++) for (let x = 299; x <= 301; x++) ruled.set(paper, pos(x, y))
      ruled.set([202, 200, 210], pos(300, 300))
      const edge = filter.apply(ruled, side, side, "export")
      assert.equal(edge[pos(300, 300)], 202)
    }
  })

  it("본문 없이 괘선만 겹친 문구와 단선·평행선·빗금은 보존한다", () => {
    for (const data of [
      scan("letters", 1, "none"), scan("letters", 1, "rules"),
      scan("line"), scan("rails"), scan("triple", -1), scan("hatch"),
    ]) {
      assert.ok(new WatermarkFilter().apply(data, side, side, "export") === data)
    }
  })
})

describe("스캔 워터마크 전처리", () => {
  it("옵션을 켰을 때만 활성화하고 잘못된 값은 거부한다", () => {
    assert.equal(builtinOcrConfig({ ocr: true }).watermark, undefined)
    assert.equal(builtinOcrConfig({ ocrWatermark: true }).watermark, true)
    assert.equal(cliOcrEngineOptions({ ocrWatermark: true }).ocrWatermark, true)
    assert.match(validateOcrOptions({ ocrWatermark: "on" as never })!, /ocrWatermark/)
  })

  it("시작 위치가 다른 바이트 뷰에서도 투명한 여백과 반투명 획을 구분한다", () => {
    const data = sheet([253, 190, 190])
    const start = pos(200, 251)
    data[start + 3] = 254
    const owner = new Uint8Array(data.length + 5)
    const view = owner.subarray(3, 3 + data.length)
    view.set(data)
    const out = new WatermarkFilter().apply(view, side, side)
    assert.equal(out[start + 1], 190)
    assert.equal(out[start + 5], 255)
    assert.deepEqual(view, data)
    for (let p = 3; p < view.length / 2; p += 4) view[p] = 0
    assert.ok(new WatermarkFilter().apply(view, side, side) === view)
  })

  it("흰 여백이 정확히 62%일 때 마지막 픽셀의 세 채널과 알파를 모두 확인한다", () => {
    const data = withPaper(sheet(), [245, 245, 245])
    let white = 0
    for (let p = data.length - 4; p >= 0; p -= 4) {
      if (data[p] === 245 && ++white > side * side * 0.62) data[p + 3] = 0
    }
    assert.ok(new WatermarkFilter().apply(data, side, side) !== data)
    for (let i = data.length - 4; i < data.length; i++) {
      const below = data.slice()
      below[i]--
      assert.ok(new WatermarkFilter().apply(below, side, side) === below)
    }
    const clipped = data.subarray(0, -1)
    assert.ok(new WatermarkFilter().apply(clipped, side, side) === clipped)
  })

  it("모서리나 가장자리가 어두워도 안쪽의 흰 여백이 충분하면 같은 사선을 보정한다", () => {
    const data = sheet()
    const clean = new WatermarkFilter().apply(data, side, side, "export")
    assert.notEqual(clean, data)
    for (let channel = 0; channel < 3; channel++) {
      const framed = data.slice()
      for (let y = 0; y < side; y++) for (const x of [0, side - 1]) framed[pos(x, y) + channel] = 160
      const out = new WatermarkFilter().apply(framed, side, side, "export")
      for (let y = 0; y < side; y++) {
        assert.deepEqual(out.subarray(pos(1, y), pos(side - 1, y)), clean.subarray(pos(1, y), pos(side - 1, y)))
      }
    }
  })

  it("원본과 어두운 획은 그대로 두고 회색·유색의 넓은 사선만 밝힌다", () => {
    for (const tint of [[196, 196, 196], [250, 155, 160], [160, 155, 250]]) {
      const data = sheet(tint)
      const before = data.slice()
      const out = new WatermarkFilter().apply(data, side, side)
      assert.deepEqual(data, before)
      assert.ok(out[pos(200, 251)] >= 250)
      assert.equal(out[pos(200, 252)], 32)
      assert.equal(out[pos(200, 255)], 15)
    }
  })

  it("유색 막과 농도가 맞는 겹친 잉크만 보정한다", () => {
    const data = sheet([248, 156, 158])
    data.set([126, 34, 36], pos(201, 251))
    data.set([34, 36, 75], pos(202, 251))
    const out = new WatermarkFilter().apply(data, side, side)
    assert.deepEqual([...out.slice(pos(201, 251), pos(202, 251))], [56, 56, 56, 255])
    assert.deepEqual([...out.slice(pos(202, 251), pos(203, 251))], [34, 36, 75, 255])
  })

  it("보정 PNG에서 가장자리의 유색 막과 농도가 같아도 색이 다른 잉크는 보존한다", () => {
    const data = sheet([], 0)
    for (let x = 0; x < 96; x++) for (let y = 0; y < 12; y++) {
      data.set([248, 156, 158], pos(x, 150 + Math.floor(x / 3) + y))
    }
    data.set([34, 36, 126], pos(31, 166))
    data.set([126, 34, 36], pos(34, 166))
    const out = new WatermarkFilter().apply(data, side, side, "export")
    assert.deepEqual([...out.slice(pos(31, 166), pos(32, 166))], [34, 36, 126, 255])
    assert.deepEqual([...out.slice(pos(34, 166), pos(35, 166))], [56, 56, 56, 255])
  })

  it("OCR과 보정 PNG에서 글자로 끊긴 표 머리글 채움은 보존하고 같은 표의 사선은 밝힌다", () => {
    const data = sheet()
    for (const top of [60, 120, 240]) {
      const fill = top === 60 ? [255, 255, 160] : [220, 220, 220]
      for (let x = 120; x < 360; x++) {
        for (const y of [top, top + 35]) data.set([64, 64, 64], pos(x, y))
        if (top === 240) continue
        for (let y = top + 1; y < top + 35; y++) {
          const ink = x % 12 < 5 && y > top + 3 && y < top + 32
          data.set(ink ? [32, 32, 32] : fill, pos(x, y))
        }
      }
    }
    const colorHeader = data.slice(pos(0, 60), pos(0, 96))
    const grayHeader = data.slice(pos(0, 120), pos(0, 156))
    for (const target of allTargets) {
      const out = new WatermarkFilter().apply(data, side, side, target)
      assert.ok(colorHeader.every((v, i) => v === out[pos(0, 60) + i]), target)
      if (target === "export") assert.ok(grayHeader.every((v, i) => v === out[pos(0, 120) + i]))
      assert.equal(out[pos(190, 263)], 255)
    }
  })

  it("보정 PNG에서 반복되는 회색 머리글을 남기고 같은 농도의 사선은 밝힌다", () => {
    const gray = [170, 170, 170]
    const data = sheet(gray)
    for (let x = 90; x < 270; x++) {
      for (let y = 0; y < 30; y++) {
        const edge = y < 6 || y >= 24
        if (!edge && x % 12 < 3) continue
        data.set(gray, pos(x, 60 + y))
        // 농도가 다른 두 괘선 사이에 같은 획이 있어도 음영으로 보지 않는다.
        data.set(edge ? [220, 220, 220] : gray, pos(x, 450 + y))
      }
    }
    const header = data.subarray(pos(0, 60), pos(0, 90))
    const filter = new WatermarkFilter()
    for (let page = 0; page < 2; page++) {
      const out = filter.apply(data, side, side, "export")
      assert.ok(header.every((v, i) => out[pos(0, 60) + i] === v))
      assert.equal(out[pos(100, 461)], 255)
      assert.equal(out[pos(201, 251)], 255)
    }
  })

  it("보정 PNG에서 사진의 가장자리와 밝은 점이 섞인 표 음영은 그대로 둔다", () => {
    const tint = [160, 210, 250]
    const data = sheet(tint)
    for (let y = 330; y < 480; y++) for (let x = 120; x < 390; x++) {
      data.set(x + y < 510 ? tint : [74, 126, 175], pos(x, y))
    }
    for (let y = 510; y < 534; y++) for (let x = 90; x < 330; x++) {
      data.set(x % 12 < 3 ? [32, 32, 32] : [220, 220, 220], pos(x, y))
    }
    data.set([255, 255, 255], pos(190, 520))
    const out = new WatermarkFilter().apply(data, side, side, "export")
    assert.ok(out[pos(200, 256)] > tint[0])
    assert.ok(out.subarray(pos(0, 330)).every((v, i) => v === data[pos(0, 330) + i]))
  })

  it("보정 PNG에서 사선이 닿아도 괘선 없는 표 머리글의 채움을 남긴다", () => {
    for (const fill of [[220, 220, 220], [198, 198, 230]]) {
      const data = sheet([], 0)
      for (let y = 45; y < 69; y++) for (let x = 90; x < 330; x++) {
        data.set(x % 12 < 3 ? [32, 32, 32] : fill, pos(x, y))
      }
      // 표 바로 아래에서 시작하는 사선의 보정 범위가 머리글의 마지막 격자까지 닿는다.
      for (let x = 120; x < 270; x++) for (let y = 338 - x; y < 350 - x; y++) {
        data.set([180, 180, 180], pos(x, y))
      }
      const header = data.slice(pos(0, 45), pos(0, 69))
      const out = new WatermarkFilter().apply(data, side, side, "export")
      assert.ok(header.every((v, i) => v === out[pos(0, 45) + i]))
      assert.equal(out[pos(200, 146)], 255)
    }
  })

  it("사선이 표를 가로지를 때 채움과 농도가 다른 획은 표 안에서도 보정한다", () => {
    const data = sheet([], 0)
    for (let y = 45; y < 81; y++) for (let x = 90; x < 330; x++) {
      data.set(x % 12 < 3 ? [32, 32, 32] : [220, 220, 220], pos(x, y))
    }
    for (let x = 120; x < 318; x++) for (let y = 338 - x; y < 350 - x; y++) {
      if (data[pos(x, y)] > 32) data.set([165, 165, 165], pos(x, y))
    }
    // 획 가장자리에 채움과 비슷하지만 같은 농도는 아닌 픽셀이 있다.
    data.set([210, 210, 210], pos(286, 58))
    const out = new WatermarkFilter().apply(data, side, side, "export")
    assert.equal(out[pos(200, 58)], 220)
    assert.equal(out[pos(288, 58)], 32)
    assert.ok(out[pos(286, 58)] > 210)
  })

  it("옅은 차트 속의 긴 글자는 가는 선이 겹쳐도 표의 채움으로 보지 않는다", () => {
    for (const vertical of [true, false]) {
      const data = sheet([], 0)
      for (let y = 207; y < 273; y++) for (let x = 177; x < 243; x++) {
        data.set([210, 250, 255], pos(x, y))
      }
      // E 모양의 획 사이에는 글자보다 밝은 바탕과 어두운 선이 함께 보인다.
      for (let x = 0; x < 24; x++) for (let y = 0; y < 60; y++) {
        const stroke = x < 9 || y < 9 || y >= 51 || (y >= 24 && y < 33)
        if (!stroke && (y < 42 || y >= 45)) continue
        const p = pos(180 + (vertical ? x : y), 210 + (vertical ? y : x))
        data.set(stroke ? [165, 245, 205] : [38, 38, 38], p)
      }
      const out = new WatermarkFilter().apply(data, side, side, "export")
      assert.equal(out[pos(184, 214)], 255)
      assert.equal(out[pos(180 + (vertical ? 18 : 43), 210 + (vertical ? 43 : 18))], 38)
    }
  })

  it("그림 속에 작은 흰 점 하나가 있어도 주변 음영은 종이에 닿은 획으로 보지 않는다", () => {
    const shade = [183, 195, 225]
    const data = sheet(shade)
    for (let y = 330; y < 560; y++) for (let x = 60; x < 320; x++) {
      const stroke = x + y >= 630 && x + y < 642 && x >= 135 && x < 250
      data.set(stroke ? shade : [91, 126, 143], pos(x, y))
    }
    data.set([255, 255, 255], pos(190, 436))
    const out = new WatermarkFilter().apply(data, side, side, "export")
    assert.ok(out[pos(200, 256)] > shade[0])
    assert.ok(out.subarray(pos(0, 330)).every((v, i) => v === data[pos(0, 330) + i]))
  })

  it("옅은 색으로 채운 차트 안의 사선은 짙은 그림 속 음영과 구별한다", () => {
    for (const bg of [[210, 250, 255], [255, 246, 210]]) {
      const data = sheet([], 0)
      for (let y = 104; y < 304; y++) for (let x = 140; x < 360; x++) {
        const stroke = x + y >= 450 && x + y < 465 && x >= 170 && x < 330
        data.set(stroke ? [165, 205, 183] : bg, pos(x, y))
      }
      const out = new WatermarkFilter().apply(data, side, side, "export")
      assert.ok(out[pos(210, 247)] > data[pos(210, 247)])
      assert.equal(out[pos(210, 180)], bg[0])
    }
  })

  it("그림 안에 갇힌 음영은 보존하고 흰 종이에 닿는 같은 색의 사선만 보정한다", () => {
    for (const shade of [[195, 195, 195], [183, 195, 225]]) {
      const data = sheet(shade)
      for (let y = 330; y < 560; y++) for (let x = 60; x < 320; x++) {
        const stroke = x + y >= 630 && x + y < 642 && x >= 135 && x < 250
        data.set(stroke ? shade : [91, 126, 143], pos(x, y))
      }
      const out = new WatermarkFilter().apply(data, side, side, "export")
      assert.ok(out[pos(200, 256)] > shade[0])
      assert.ok(out.subarray(pos(0, 330)).every((v, i) => v === data[pos(0, 330) + i]))
    }
  })

  it("연한 표 선·직사각형 채움에는 원본을 돌려준다", () => {
    const data = sheet([], 0)
    for (let y = 40; y < 570; y++) for (let x = 40; x < 550; x++) {
      if ((x >= 100 && x < 230 && y >= 90 && y < 200) || x % 90 === 0 || y % 60 === 0) {
        data.set([200, 200, 200], pos(x, y))
      }
    }
    assert.equal(new WatermarkFilter().apply(data, side, side), data)
  })

  it("첫 쪽 양쪽 여백의 세로 문구를 보정하고 단독 기호에는 손대지 않는다", () => {
    for (const x of [30, 552]) {
      const data = sheet([], 0)
      const glyph = (y: number) => {
        for (let r = 0; r < 18; r++) for (let c = 0; c < 18; c++) {
          if (c < 4 || r < 4 || r >= 14 || c >= 14 || (r >= 6 && r <= 8)) data.set([212, 212, 212], pos(x + c, y + r))
        }
      }
      glyph(90)
      assert.equal(new WatermarkFilter().apply(data, side, side), data)
      glyph(117)
      glyph(144)
      const out = new WatermarkFilter().apply(data, side, side)
      for (const y of [90, 117, 144]) assert.equal(out[pos(x + 1, y + 1)], 255)
      // 외부 OCR에는 쪽 간 반복 근거가 없는 작은 글자를 그대로 전달한다.
      const delegated = new WatermarkFilter().apply(data, side, side, "provider")
      assert.equal(delegated[pos(x + 1, 91)], 212)
    }
  })

  it("여백 세로 문구의 작은 조각이 본문에 한 글자로 남지 않는다", () => {
    const data = sheet([], 0)
    for (const y of [90, 120, 150]) {
      for (let r = 0; r < 24; r++) for (let c = 0; c < 24; c++) {
        const stroke = y === 90 ? c < 3 || c >= 21 : c < 3 || r < 3 || r >= 21 || c >= 21 || (r >= 9 && r <= 11)
        if (stroke) data.set([210, 210, 210], pos(36 + c, y + r))
      }
    }
    data.set([16, 16, 16], pos(36, 96))
    const out = new WatermarkFilter().apply(data, side, side)
    assert.equal(out[pos(37, 122)], 255)
    assert.equal(out[pos(37, 93)], 255)
    assert.equal(out[pos(36, 96)], 16)
  })

  it("여백의 빈 체크박스 열·숫자 행은 반복돼도 보존한다", () => {
    const data = sheet([], 0)
    for (const y of [90, 117, 144]) {
      for (let r = 0; r < 18; r++) for (let c = 0; c < 18; c++) {
        if (c < 4 || c >= 14 || r < 4 || r >= 14) data.set([212, 212, 212], pos(30 + c, y + r))
      }
    }
    for (const x of [180, 219, 258]) {
      for (let r = 0; r < 33; r++) for (let c = 0; c < 24; c++) {
        if (c < 5 || c >= 19 || r < 5 || r >= 28 || Math.abs(r - 16) < 3) data.set([195, 195, 195], pos(x + c, 210 + r))
      }
    }
    const filter = new WatermarkFilter()
    for (let i = 0; i < 2; i++) {
      const out = filter.apply(data, side, side)
      assert.equal(out[pos(31, 91)], 212)
      assert.equal(out[pos(181, 211)], 195)
    }
  })

  it("같은 농도의 사선과 맞닿은 그래프 축은 보존한다", () => {
    const data = sheet()
    for (let x = 30; x < 580; x++) for (let y = 210; y < 213; y++) {
      data.set([196, 196, 196], pos(x, y))
    }
    const out = new WatermarkFilter().apply(data, side, side)
    assert.equal(out[pos(80, 211)], 196)
    assert.equal(out[pos(265, 190)], 255)
  })

  it("서로 연결된 연회색 표 테두리는 워터마크로 보지 않는다", () => {
    const data = sheet([], 0)
    for (let x = 60; x < 540; x++) for (let y = 90; y < 480; y++) {
      if (x % 96 < 3 || y % 60 < 3) data.set([194, 194, 194], pos(x, y))
    }
    const out = new WatermarkFilter().apply(data, side, side)
    assert.equal(out[pos(96, 159)], 194)
    assert.equal(out[pos(111, 120)], 194)
  })

  it("작은 획의 반복 근거는 같은 문서·판형에서만 쓴다", () => {
    const data = sheet([195, 195, 195], 22)
    const filter = new WatermarkFilter()
    assert.equal(filter.apply(data, side, side), data)
    assert.notEqual(filter.apply(data, side, side), data)
    assert.equal(new WatermarkFilter().apply(data, side, side), data)
    filter.apply(new Uint8Array(400 * 400 * 4).fill(255), 400, 400)
    assert.equal(filter.apply(data, side, side), data)
  })

  for (const pdf of [false, true]) it(`${pdf ? "스캔 PDF" : "PNG"}: 외부 제공자에만 보정본을 넘기고 pageImages는 유지한다`, async t => {
    const fixture = await scanFixture(pdf)
    if (!fixture) return t.skip("optional dependencies")
    const { sharp, buf } = fixture
    const images: Uint8Array[] = [], rasters: Uint8Array[] = []
    for (const ocrWatermark of [false, true]) {
      const r = await parse(Uint8Array.from(buf).buffer, {
        ocrWatermark, pageImages: true, ocr: async bytes => { images.push(bytes); return "본문" },
      })
      if (!r.success) assert.fail(r.error)
      rasters.push(r.pageImages![0].data)
    }
    assert.equal(images.length, 2)
    assert.deepEqual(rasters[0], rasters[1])
    const pixel = async (bytes: Uint8Array) => {
      const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
      return data[(Math.round(info.height * 205 / side) * info.width + Math.round(info.width * 250 / side)) * 4]
    }
    assert.ok(await pixel(images[0]) < 210)
    assert.ok(await pixel(images[1]) > 240)
    assert.ok(await pixel(rasters[1]) < 210)
  })
})

it("번진 가로선과 농도가 고르지 않은 옅은 스캔 음영은 그대로 둔다", () => {
  for (const horizontal of [true, false]) {
    const data = sheet([], 0)
    for (let x = 60; x < 480; x++) {
      const top = horizontal ? 150 + Math.floor(x / 15) : 510 - x
      for (let y = top; y < top + 12; y++) {
        const v = (horizontal ? 154 : 227) + (Math.floor(x / 3) % 10)
        data.set([v, v, v], pos(x, y))
      }
    }
    assert.ok(new WatermarkFilter().apply(data, side, side) === data)
  }
  const faint = sheet([232, 232, 232])
  assert.ok(new WatermarkFilter().apply(faint, side, side) !== faint)
})

it("옅은 유색 테두리 안쪽의 짙은 잉크와 중성 잉크 위의 표시를 구별한다", () => {
  const blue = sheetWithBleed([26, 46, 145])
  const gray = sheetWithBleed([40, 40, 40])
  // 고른 격자가 하나라도 있어야 옅은 색 후보가 된다.
  for (const data of [blue, gray]) for (let y = 60; y < 63; y++) data.set([226, 236, 255], pos(211, y))
  const output = (data: Uint8Array) => new WatermarkFilter().apply(data, side, side, "export")
  assert.ok(output(blue) === blue)
  const reduced = output(gray)
  assert.equal(reduced[pos(240, 72)], 255)
  assert.equal(reduced[pos(241, 72)], 40)
})

it("옅은 종이의 망점은 보존하고 흰 종이의 번진 사선은 내보낼 때 밝힌다", () => {
  const data = new Uint8Array(side * side * 4).fill(255)
  for (const center of [150, 300, 450]) {
    for (let x = -75; x <= 75; x++) for (let y = -60; y <= 60; y++) {
      const d = Math.abs(x) + 2 * Math.abs(y)
      const shade = d < 38 && x % 5 !== 0 && y % 7 !== 0
      const v = shade ? (d < 18 ? 235 : 236) : 240
      data.set([v, v, v], pos(180 + x, center + y))
    }
    for (let x = -54; x < 54; x++) for (let y = -4; y < 12; y++) {
      const v = y < 0 || y >= 8 || Math.abs(x) > 49 ? 239 : 236
      data.set([v, v, v], pos(420 + x, center + y + Math.round(x * 0.4)))
    }
  }
  const out = new WatermarkFilter().apply(data, side, side, "export")
  for (const center of [150, 300, 450]) {
    assert.equal(out[pos(181, center + 1)], 235)
    assert.equal(out[pos(420, center + 3)], 255)
  }
})

it("망점으로 채운 영수증 바탕과 용지 끝의 옅은 음영은 보존한다", () => {
  const data = sheet([], 0)
  for (let y = 0; y < 100; y++) {
    for (let x = 0; x < 24 + y / 2; x++) {
      data.set([233, 233, 233], pos(x, y))
      if ((x + y) % 2) data.set([190, 190, 190], pos(x + 240, y + 240))
    }
  }
  assert.ok(new WatermarkFilter().apply(data, side, side) === data)
})

it("긴 영수증 위아래의 얼룩과 옅은 음영은 보존하고 균일한 회색 획은 내장 OCR에서만 보정한다", () => {
  const height = side * 2
  const data = new Uint8Array(side * height * 4).fill(255)
  for (let x = 0; x < 90; x++) {
    const rise = Math.floor(x / 3)
    for (let y = rise; y < rise + 12; y++) {
      const v = x < 18 || (x + y) % 2 === 0 ? 209 : 217
      for (const top of [9, 99]) data.set([v, v, v], pos(120 + x, top + y))
      data.set([232, 232, 232], pos(120 + x, 1089 + y))
      data.set([209, 209, 209], pos(330 + x, 9 + y))
      data.set([240, 170, 170], pos(330 + x, 1089 + y))
    }
  }
  const filter = new WatermarkFilter()
  const out = filter.apply(data, side, height)
  assert.equal(out[pos(144, 21)], 209)
  assert.equal(out[pos(144, 1101)], 232)
  assert.ok(out[pos(144, 111)] >= 245)
  assert.equal(out[pos(354, 21)], 255)
  assert.equal(out[pos(354, 1101) + 1], 255)
  const repeated = filter.apply(data, side, height)
  assert.ok(repeated[pos(144, 21)] >= 245)
  const provider = new WatermarkFilter().apply(data, side, height, "provider")
  assert.equal(provider[pos(354, 21)], 209)
  assert.equal(provider[pos(144, 1101)], 232)
  assert.equal(provider[pos(354, 1101) + 1], 255)
})

it("음영 위의 유색 막은 종이와 잉크에 같은 색이 남을 때만 내장 OCR에서 보정한다", () => {
  const shaded = (tint: number[]) => {
    const data = sheet(tint)
    for (let y = 0; y < side; y++) for (let x = 0; x < 81; x++) data.set([205, 205, 205], pos(x, y))
    return data
  }
  const tint = [250, 155, 160]
  const filter = new WatermarkFilter()
  for (const color of [tint, [160, 155, 250], [250, 231, 231], [195, 195, 195]]) {
    const plain = shaded(color)
    assert.ok(filter.apply(plain, side, side) === plain)
  }
  const twoTone = shaded(tint)
  for (let x = 150; x < 180; x++) {
    for (let y = 450 - x; y < 462 - x; y++) twoTone.set([126, 34, 36], pos(x, y))
  }
  assert.ok(filter.apply(twoTone, side, side) === twoTone)
  const data = shaded(tint)
  for (let x = 196; x < 206; x++) data.set([126, 34, 36], pos(x, 255))
  data.set([34, 36, 126], pos(200, 254))
  const out = filter.apply(data, side, side)
  assert.equal(out[pos(200, 251)], 255)
  assert.ok(out[pos(200, 255)] < 100)
  assert.equal(out[pos(200, 254)], 34)
  assert.equal(out[pos(20, 20)], 205)
  assert.equal(data[pos(200, 255)], 126)
  const next = sheet(tint, 22)
  assert.equal(filter.apply(next, side, side), next)
  assert.equal(new WatermarkFilter().apply(data, side, side, "provider"), data)
  for (let y = 0; y < side; y++) for (let x = 81; x < 90; x++) data.set([205, 205, 205], pos(x, y))
  assert.equal(new WatermarkFilter().apply(data, side, side), data)
})

it("바탕 음영이 넓은 종이에서는 옅은 얼룩만 보존하고 뚜렷한 사선은 보정한다", () => {
  for (const v of [235, 196]) {
    const data = sheet([v, v, v])
    for (let y = 0; y < side; y++) for (let x = 0; x < 60; x++) data.set([235, 235, 235], pos(x, y))
    for (const engine of allTargets) {
      const out = new WatermarkFilter().apply(data, side, side, engine)
      assert.equal(out[pos(200, 251)], v === 235 ? 235 : 255)
      assert.equal(out[pos(200, 255)], 15)
    }
  }
})

it("긴 영수증의 옅은 바탕 음영은 여백의 세로 무늬도 보존한다", () => {
  const height = side * 2
  const data = new Uint8Array(side * height * 4).fill(255)
  data.set(sheet([235, 235, 235]))
  const shade = (x: number, y: number) => data.fill(235, pos(x, y), pos(x, y) + 3)
  for (let y = 0; y < side; y++) for (let x = 0; x < 60; x++) shade(x, y)
  for (const top of [540, 567, 594]) {
    for (let y = 0; y < 18; y++) for (let x = 0; x < 18; x++) {
      if (x < 4 || y < 4 || y >= 14 || x >= 14 || (y >= 6 && y <= 8)) shade(552 + x, top + y)
    }
  }
  for (const target of allTargets) assert.ok(new WatermarkFilter().apply(data, side, height, target) === data)
  // 옅은 획과 농도가 다른 장식은 같은 바탕 음영으로 세지 않는다.
  for (let y = 0; y < side; y++) for (let x = 0; x < 60; x++) data.fill(195, pos(x, y), pos(x, y) + 3)
  for (const target of allTargets) assert.equal(new WatermarkFilter().apply(data, side, height, target)[pos(200, 251)], 255)
})

it("균일한 속이 없는 유색 망점과 농도가 들쭉날쭉한 작은 색 면은 보정하지 않는다", () => {
  const dots = sheet([], 0), patch = sheet([], 0)
  for (let x = 150; x < 350; x++) {
    for (let y = 450 - x; y < 462 - x; y += 2) dots.set([250, 220, 220], pos(x, y))
  }
  for (let x = 0; x < 72; x++) {
    const top = 120 + Math.floor(x / 4)
    for (let y = top; y < top + 12; y++) {
      const v = 190 + Math.floor(x / 3) % 8 + (x >= 18 && y % 2 ? 8 : 0)
      patch.set([v + 10, v, v], pos(120 + x, y))
    }
  }
  for (const data of [dots, patch]) {
    for (const engine of allTargets) {
      assert.ok(new WatermarkFilter().apply(data, side, side, engine) === data)
    }
  }
})

it("사진 가장자리의 불규칙한 색 번짐은 보존하고 균일한 획과 본문의 유색 사선은 보정한다", () => {
  const data = sheet([], 0)
  const stripe = (left: number, top: number, uneven: boolean, color = 46) => {
    for (let x = 0; x < 96; x++) for (let y = 0; y < 12; y++) {
      const v = 176 + (uneven && x >= 6 ? (x + y) % 2 * 9 + Math.floor(x / 12) : 0)
      data.set([v + color, v, v], pos(left + x, top + Math.floor(x / 3) + y))
    }
  }
  for (const x of [12, 240, 492]) for (const y of [12, 540]) stripe(x, y, true)
  stripe(0, 180, true, 12)
  for (const target of allTargets) {
    const filter = new WatermarkFilter()
    for (let page = 0; page < 2; page++) assert.ok(filter.apply(data, side, side, target) === data)
  }
  stripe(12, 78, false)
  stripe(240, 360, true)
  const out = new WatermarkFilter().apply(data, side, side)
  assert.equal(out[pos(36, 24) + 1], data[pos(36, 24) + 1])
  assert.ok(out[pos(36, 90) + 1] > data[pos(36, 90) + 1])
  assert.ok(out[pos(264, 372) + 1] > data[pos(264, 372) + 1])
})

it("휘어진 종이 끝의 회색·유색 그림자는 보존하고 반대편에서 잘린 사선은 보정한다", () => {
  for (const cast of [0, 48]) {
    const data = sheet([], 0)
    for (let y = 0; y < side; y++) {
      const edge = 18 + 16 * Math.sin(y * Math.PI / 60)
      for (let x = 0; x < edge + 36; x++) {
        const shade = 1 - (x - edge) / 36
        const v = Math.round(255 - 58 * shade)
        data.set(x < edge ? [68, 88, 104] : [v, v, v + Math.round(cast * shade)], pos(x, y))
      }
    }
    const targets = ["provider", "export"] as const
    for (const target of targets) assert.ok(new WatermarkFilter().apply(data, side, side, target) === data)
    for (let x = 0; x < 96; x++) for (let y = 0; y < 12; y++) {
      data.set([246, 165, 165], pos(side - 1 - x, 120 + Math.floor(x / 3) + y))
    }
    for (const target of targets) {
      const out = new WatermarkFilter().apply(data, side, side, target)
      assert.equal(out[pos(side - 25, 132) + 1], 255)
    }
  }
})

it("머리말의 색 띠와 겹친 로고는 보존하고 회색 선에 붙거나 본문에 있는 유색 획은 보정한다", () => {
  const data = sheet([], 0)
  const badge = (left: number, top: number, band: number[], inset = false) => {
    for (let x = inset ? 54 : 0; x < 144; x++) for (let y = 0; y < 6; y++) {
      data.set(band, pos(left + x, top + y + (inset ? 9 : 0)))
    }
    for (let x = 0; x < 96; x++) for (let y = 0; y < 12; y++) {
      data.set([246, 165, 165], pos(left + x, top + 6 + Math.floor(x / 3) + y))
    }
  }
  badge(360, 6, [221, 243, 255])
  badge(72, 6, [221, 221, 221])
  // 로고의 격자와 직접 닿지 않아도 그 안에 색 띠가 남은 경우.
  badge(216, 6, [221, 243, 255], true)
  badge(360, 318, [221, 243, 255])
  for (const target of allTargets) {
    const filter = new WatermarkFilter()
    for (let page = 0; page < 2; page++) {
      const out = filter.apply(data, side, side, target)
      assert.equal(out[pos(384, 24) + 1], 165)
      assert.equal(out[pos(240, 24) + 1], 165)
      assert.equal(out[pos(96, 24) + 1], 255)
      assert.equal(out[pos(384, 336) + 1], 255)
    }
  }
})

it("내보내기는 첫 보정 때만 복사하고 홀수 크기와 원본 뷰의 바깥 바이트를 보존한다", async () => {
  const width = side + 1, height = side + 3, stride = width * 4
  for (const [i, source] of [sheet([], 0), sheet(), sheet([251, 180, 180])].entries()) {
    const owner = new Uint8Array(stride * height + 42).fill(217)
    const data = owner.subarray(13, 13 + stride * height + (i === 1 ? 7 : 0))
    data.fill(255)
    for (let y = 0; y < side; y++) data.set(source.subarray(pos(0, y), pos(0, y + 1)), y * stride)
    for (let y = 0; y < height; y++) data.set([12, y % 100, 41, 255], y * stride + 8)
    const before = owner.slice()
    let copies = 0
    const pixels = new WatermarkFilter().apply(data, width, height, "export", original => {
      copies++
      return new Uint8Array(original)
    })
    assert.equal(copies, i === 0 ? 0 : 1)
    assert.equal(pixels === data, i === 0)
    const page = await new PageImageSink("watermark-reduced").encode(1, { data, width, height })
    assert.deepEqual(page.data, encodePng(width, height, pixels))
    assert.deepEqual(owner, before)
  }
})


function paleLines(offsets: number[], channel?: number, kind: "mark" | "horizontal" | "dashes" | "rails" | "bars" | "rings" | "dots" = "mark") {
  const data = new Uint8Array(side * side * 4).fill(255)
  // 잉크 위에서도 종이 위와 같은 채널 차가 나도록 연한 색을 입힌다.
  if (channel !== undefined) for (let y = 0; y < side; y += 31) {
    for (let x = 0; x < side; x++) data.set([25, 25, 25], pos(x, y))
  }
  for (const center of offsets) for (let x = 0; x < side; x++) {
    for (let d = -32; d <= 32; d++) {
      const y = center + d - (kind === "horizontal" ? 0 : x)
      if (y < 0 || y >= side) continue
      if (kind === "dashes") {
        if (Math.abs(d) > 25 || (x - y + 720) % 96 >= 18) continue
      } else if (kind === "rails") {
        if (Math.abs(d) % 22 > 3) continue
      } else if (kind === "bars") {
        if ((x - y + 720) % 96 >= 36 || Math.min(Math.abs(d), Math.abs(Math.abs(d) - 22)) > 3) continue
      } else if (kind === "rings") {
        if (Math.abs(Math.hypot((x - y + 700) % 70 - 35, d) - 21) > 3.5) continue
      } else if (kind === "dots") {
        if (Math.hypot((x - y + 600) % 15 - 7, (d + 60) % 15 - 7) > 4) continue
      } else if (x % 48 >= 28 || Math.abs(d) % 22 > 5) continue
      const p = pos(x, y), v = 224 + (x + y * 3) % 13
      const ink = Math.min(v, data[p])
      data.set([ink, ink, ink], p)
      data[p + (channel ?? 0)] += 251 - v
    }
  }
  return data
}

it("양 방향에 반복된 옅은 사선만 밝히고 도장과 작은 글자는 보존한다", () => {
  const data = paleLines([240, 555, 870], 0)
  for (const [x, rgb] of [[202, [20, 20, 20]], [203, [200, 150, 210]],
    [204, [227, 227, 227]], [205, [252, 230, 230, 100]], [330, [251, 230, 231]]] as const) {
    data.set(rgb, pos(x, 354))
  }
  const before = data.slice()
  const out = new WatermarkFilter().apply(data, side, side, "export")
  assert.ok(out[pos(201, 354) + 1] >= 250)
  for (const p of [pos(214, 341), ...[202, 203, 204, 205, 330].map(x => pos(x, 354))]) {
    assert.deepEqual(out.subarray(p, p + 4), data.subarray(p, p + 4))
  }
  assert.deepEqual(data, before)
  for (const channel of [1, 2]) {
    const rotated = rotateQuarter(paleLines([240, 555, 870], channel), side, side, 90)
    assert.ok(new WatermarkFilter().apply(rotated.rgba, side, side, "export")[pos(354, side - 1 - 201)] >= 250)
  }
})

it("한두 줄뿐이거나 간격이 다른 사선과 도표의 점선, 가로 문구는 그대로 둔다", () => {
  const grid = paleLines([])
  for (let x = 30; x < 570; x++) for (let y = 30; y < 570; y++) {
    if (x % 90 < 3 || y % 72 < 3) grid.set([251, 230, 230], pos(x, y))
  }
  for (const data of [grid, paleLines([555], 0), paleLines([240, 555], 0), paleLines([180, 450, 930], 0),
    paleLines([240, 555, 870]), paleLines([240, 555, 870], 0, "dashes"), paleLines([90, 300, 510], 0, "horizontal")]) {
    assert.ok(new WatermarkFilter().apply(data, side, side, "export") === data)
  }
})

it("잉크를 가로질러 띠마다 반복된 평행선·빈 원·망점은 내보낼 때도 보존한다", () => {
  for (const kind of ["rails", "rings", "dots"] as const) {
    const data = paleLines([240, 555, 870], 0, kind)
    for (const source of [data, rotateQuarter(data, side, side, 90).rgba]) {
      const out = new WatermarkFilter().apply(source, side, side, "export")
      assert.ok(out === source, kind)
    }
  }
})

it("1,200만 화소를 넘으면 OCR 입력은 그대로 두고 내보낼 때만 반복된 사선을 보정한다", () => {
  const scale = 6, width = side * scale
  const pattern = new Uint32Array(paleLines([240, 555, 870], 0).buffer)
  const pixels = new Uint32Array(width * width)
  for (let y = 0; y < side; y++) {
    const row = y * scale * width
    for (let x = 0; x < side; x++) pixels.fill(pattern[y * side + x], row + scale * x, row + scale * (x + 1))
    for (let j = 1; j < scale; j++) pixels.copyWithin(row + j * width, row, row + width)
  }
  const data = new Uint8Array(pixels.buffer)
  const p = (354 * width + 201) * scale * 4 + 1
  const before = data[p]
  const filter = new WatermarkFilter()
  assert.ok(filter.apply(data, width, width) === data)
  assert.ok(filter.apply(data, width, width, "provider") === data)
  const out = filter.apply(data, width, width, "export")
  assert.ok(before < 245 && out[p] >= 250)
  assert.equal(data[p], before)
})

function withPaper(data: Uint8Array, rgb = [244, 242, 240]) {
  for (let p = 0; p < data.length; p += 4) if (data[p] === 255) data.set(rgb, p)
  return data
}

it("옅은 색지의 반복 사선은 내보낼 때만 보정하고 본문과 진한 로고는 남긴다", () => {
  const data = withPaper(paleLines([240, 555, 870], 0))
  const logo = pos(203, 354)
  data.set([248, 119, 42], logo)
  const short = sheet([195, 195, 195], 22)
  for (let p = 0; p < data.length; p += 4) if (short[p] === 195) data.fill(195, p, p + 3)
  const before = data.slice()
  const filter = new WatermarkFilter()
  for (const target of ["builtin", "provider"] as const) assert.ok(filter.apply(data, side, side, target) === data)
  const out = filter.apply(data, side, side, "export")
  assert.equal(out[pos(201, 354) + 1], 251)
  for (const p of [logo, pos(201, 341), pos(10, 10)]) {
    assert.deepEqual(out.subarray(p, p + 4), data.subarray(p, p + 4))
  }
  assert.deepEqual(data, before)
  // 색지에서 찾은 작은 획을 다음 쪽의 반복 근거로 쓰지 않는다.
  assert.ok(filter.apply(short, side, side, "export") === short)
})

it("색지의 채널 차와 그림자가 작을 때만 반복된 사선을 구별하고 평행선은 보존한다", () => {
  for (const [spread, low, kind, reduce] of [
    [9, 238, "mark", true], [11, 238, "mark", true], [12, 238, "mark", false],
    [4, 225, "mark", true], [4, 195, "mark", false], [10, 225, "rails", false], [10, 225, "bars", false],
  ] as const) {
    const data = paleLines([240, 555, 870], 2, kind)
    // 왼쪽 1/4에서만 가장자리로 갈수록 바탕이 어두워진다.
    for (let x = 0; x < side; x++) {
      const v = Math.min(242, low + Math.floor((242 - low) * 4 * x / side))
      const rgb = [v + spread, v + 2, v]
      for (let y = 0; y < side; y++) if (data[pos(x, y)] === 255) data.set(rgb, pos(x, y))
    }
    const filter = new WatermarkFilter()
    for (const target of ["builtin", "provider"] as const) assert.ok(filter.apply(data, side, side, target) === data)
    const out = filter.apply(data, side, side, "export")
    if (reduce) {
      assert.equal(out[pos(201, 354)], 251)
      assert.equal(out[pos(0, 10) + 2], low)
    } else assert.ok(out === data)
  }
})

it("색지에서 옅은 색이 군데군데 빠져도 반복된 빈 원과 문구를 구별한다", () => {
  for (const kind of ["rings", "mark"] as const) {
    const data = withPaper(paleLines([240, 555, 870], 0, kind))
    // 압축 때처럼 옅은 픽셀의 1/4에서 채널 차만 없앤다.
    let seed = 1
    for (let p = 0; p < data.length; p += 4) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      if (seed < 2 ** 30 && data[p] === 251) data[p] = data[p + 1]
    }
    const out = new WatermarkFilter().apply(data, side, side, "export")
    assert.equal(out === data, kind === "rings")
  }
})

it("어둡거나 채도가 높은 바탕과 색지의 일반 회색 획은 보정하지 않는다", () => {
  const marked = () => paleLines([240, 555, 870], 0)
  // 격자 중심은 모두 밝아도 실제 여백이 부족한 줄무늬.
  const stripes = withPaper(marked())
  for (let p = 0; p < stripes.length; p += 4) {
    if (stripes[p] === 244 && (p / 4) % 3 !== 1) stripes.fill(30, p, p + 3)
  }
  for (const data of [stripes, withPaper(sheet()), withPaper(marked(), [237, 237, 237]),
    withPaper(marked(), [254, 240, 240]), withPaper(marked(), [244, 242, 240, 254])]) {
    assert.ok(new WatermarkFilter().apply(data, side, side, "export") === data)
  }
})

it("색지 아래쪽에만 반복된 사선도 쪽을 뒤집었을 때와 같이 보정한다", () => {
  const top = 420, height = side + top
  const data = new Uint8Array(side * height * 4).fill(255)
  data.set(paleLines([240, 555, 870], 0), pos(0, top))
  withPaper(data)
  const flipped = rotateQuarter(data, side, height, 180).rgba
  const reduce = (image: Uint8Array) => new WatermarkFilter().apply(image, side, height, "export")
  assert.equal(reduce(flipped)[pos(side - 1 - 201, side - 1 - 354) + 1], 251)
  assert.equal(reduce(data)[pos(201, top + 354) + 1], 251)
})
