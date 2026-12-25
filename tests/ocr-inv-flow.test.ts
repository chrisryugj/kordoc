/** OCR 흐름과 옵션의 불변조건 — 쪽 그리기와 제한 시간, 그림 영역, 줄 묶기, 다시 읽기, 이미지·삽입 그림 입력, 옵션과 모델 고르기. 식으로 닫히는 것은 bench/ocr-proofs/flow.smt2 */
// monotonicity-ok: 검출 크기·DCX 머리글·이미지 형식·EP 차례·GPU 다시 정하기는 z3 증명(flow-10·42·43·65·66)이 지킨다

import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { it, mock } from "node:test"
import { PDFiumLibrary } from "@hyzyla/pdfium"
import sharp from "sharp"
import { prop } from "./helpers/prop.js"
import { Paper } from "./helpers/paper.js"
import { parse, parseImage } from "../src/index.js"
import { encodePng } from "../src/image/transcode.js"
import { ocrEmbeddedImages } from "../src/ocr/embedded-image-ocr.js"
import { OcrEngine, type OcrItem, type OcrPageStats, type OcrTuning, type PageRecognizer } from "../src/ocr/engine.js"
import { decodeToRgba } from "../src/ocr/image-ocr.js"
import { ocrSelectionKey, type OcrModelSource, parseCharacterDict } from "../src/ocr/models.js"
import { validateOcrOptions } from "../src/ocr/options.js"
import { PageImageSink } from "../src/ocr/page-images.js"
import {
  builtinOcrConfig, cellEdgeHorizontals, cellEdgeVerticals, DEFAULT_BUILTIN_OCR, groupOcrLines, MAX_OCR_PIXELS, meanConfidence, ocrIrText,
  ocrItemsToBlocks, ocrOnePage, readUpright, recognizeOcrPage, runPdfOcr, stretchFaintCrop,
} from "../src/ocr/pdf-ocr.js"
import { ortThreads } from "../src/ocr/runtime-env.js"
import { rememberOcrTextGaps } from "../src/ocr/text-gaps.js"
import type { IRBlock, ParseOptions, ParseWarning } from "../src/types.js"

const line = (text: string, x: number, y: number, w: number, h: number, confidence = 0.95): OcrItem => ({ text, x, y, w, h, confidence })
const bytes = (b: Uint8Array) => new Uint8Array(b).buffer as ArrayBuffer
const PRINTED = builtinOcrConfig({ ocrRec: "printed" })
type Read = (width: number, stats: OcrPageStats, tuning: OcrTuning, rgba: Uint8Array) => OcrItem[]
const reader = (read: Read) => ({ recognizePage: async (rgba: Uint8Array, w: number, _: number, stats = { droppedLowConf: 0 }, t: OcrTuning) => read(w, stats, t, rgba) }) as unknown as PageRecognizer
/** 청한 배율대로 흰 래스터를 주는 100pt 쪽 */
const page = {
  getOriginalSize: () => ({ originalWidth: 100, originalHeight: 100 }),
  render: async ({ scale = 1 }) => ({ data: new Paper(100 * scale, 100 * scale).rgba, width: 100 * scale, height: 100 * scale }),
} as unknown as Parameters<typeof ocrOnePage>[0]
const pdf = (sizes: number[][]) => bytes(Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Count ${sizes.length}/Kids[${sizes.map((_, i) => `${3 + i} 0 R`).join(" ")}]>>endobj
${sizes.map(([w, h], i) => `${3 + i} 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${w} ${h}]>>endobj`).join("\n")}
trailer<</Root 1 0 R>>`))
let engines = 0
/** 모델 파일 없이 engine 이 읽는 내장 OCR 옵션으로 work 를 한다 */
async function withEngine(engine: PageRecognizer, work: (o: ParseOptions) => Promise<unknown>): Promise<void> {
  const { create } = OcrEngine, model = { path: import.meta.filename + engines++, sha256: "0".repeat(64) }
  OcrEngine.create = async () => engine as OcrEngine
  try { await work({ ocr: true, ocrDet: model, ocrRec: model, ocrRecDict: model }) } finally { OcrEngine.create = create }
}
/** 값 목록들의 모든 짝 */
const product = <T>(...lists: T[][]) => lists.reduce<T[][]>((all, list) => all.flatMap(head => list.map(v => [...head, v])), [[]])

// ── 쪽 그리기와 제한 시간

prop("pdfium 은 쪽 크기를 정수로 내린 뒤 배율을 곱해, 여섯 배 래스터가 세 배 래스터의 꼭 두 배다", 12, async g => {
  const lib = await PDFiumLibrary.init(), size = [g.num(30, 400), g.num(30, 400)].map(v => +v.toFixed(3)), doc = await lib.loadDocument(new Uint8Array(pdf([size])))
  for (const scale of [3, 6]) {
    const { width, height } = await doc.getPage(0).render({ scale, render: async ({ data }) => data })
    assert.deepEqual([width, height], size.map(v => Math.floor(v) * scale))
  }
  doc.destroy()
  lib.destroy()
}) // flow-01 flow-02

prop("엔진은 읽을 때마다 채널을 바꾼 래스터를 보고, 돌려주는 래스터만 원래 색이며 pdfium 이 빌려준 메모리가 아니다", 8, async g => {
  const color = [g.int(0, 90), g.int(0, 255), g.int(120, 255)], regions = g.pick([undefined, [{ x1: 5, y1: 5, x2: 35, y2: 35 }]]), seen: number[][] = []
  const engine = reader((_w, stats, _t, rgba) => { seen.push([...rgba.subarray(0, 3)]); stats.droppedLowConf = 20; return [line("글", 30, 30, 40, 20, 0.5)] })
  // 렌더 콜백이 끝나면 덮이는 힙
  const render = async ({ scale, render }: { scale: number; render: (o: object) => Promise<Uint8Array> }) => {
    const side = 100 * scale, heap = new Uint8Array(side * side * 4 + 4).map((_, i) => color[i % 4] ?? 255), data = await render({ data: heap.subarray(4) })
    heap.fill(77)
    return { data, width: side, height: side }
  }
  const { raster } = await ocrOnePage({ ...page, render } as never, 1, "builtin", engine, [], true, undefined, regions, PRINTED, true)
  assert.deepEqual([seen, [...raster!.data.subarray(0, 3)]], [Array(2).fill([...color].reverse()), color])
}) // flow-05 flow-06

it("눕힌 쪽은 많아야 한 번 돌려 다시 읽고, 다시 읽은 결과에는 돌릴 각이 남지 않는다", async () => {
  for (const [regions, vector, flip, orientPage] of product(...Array(4).fill([false, true]))) for (const turn of [0, 90, 180, 270]) {
    let reads = 0
    const engine = reader((_w, stats, t) => { reads++; if (turn && (t.orientPage || t.flipProbe)) stats.pageRotation = turn as 90; return [] }), turned = !!turn && !regions && !vector && (orientPage || flip)
    const got = await readUpright(engine, { ...PRINTED, tuning: { ...PRINTED.tuning, orientPage } }, { rgba: new Paper(40, 30).rgba, width: 40, height: 30, angle: 0, scale: 3, turnedScale: 3, regions, vector }, undefined, flip)
    assert.deepEqual([reads, got.turned, got.stats.pageRotation], [turned ? 2 : 1, turned, undefined])
  }
}) // flow-08

it("제한 시간을 넘긴 쪽은 앞 쪽을 담는 동안이나 결과를 돌려준 뒤에 끝나도 OCR_FAILED 말고 다른 경고를 남기지 않는다", async () => {
  const turns = async () => { for (let i = 0; i < 30; i++) await new Promise(done => setImmediate(done)) }
  mock.timers.enable({ apis: ["setTimeout", "Date"] })
  try {
    for (const early of [true, false]) {
      let finish = () => {}
      const late = new Promise<void>(done => { finish = done }), warnings: ParseWarning[] = []
      const engine = { recognizePage: async (_: unknown, w: number, __: unknown, stats: OcrPageStats) => { if (w > 90) await late; stats.droppedLowConf = 1; return [] } } as unknown as PageRecognizer
      // 1쪽 그림을 담는 사이에 2쪽의 제한 시간이 지난다
      const rasters = { add: async () => { await turns(); mock.timers.tick(1e9); await turns(); if (early) finish(); await turns() } } as unknown as PageImageSink
      await withEngine(engine, o => runPdfOcr(pdf([[30, 30], [40, 40]]), new Set([1, 2]), "builtin", warnings, undefined, true, undefined, undefined, { ...PRINTED, models: builtinOcrConfig(o).models }, undefined, rasters))
      finish()
      await turns()
      assert.deepEqual(warnings.map(w => [w.page, w.code]), [[1, "OCR_LOW_CONF"], [2, "OCR_FAILED"]])
    }
  } finally { mock.timers.reset() }
}) // flow-17

it("취소하면 함께 읽던 쪽이 모두 끝난 뒤에 알린다", async () => {
  let reading = 0, most = 0
  const engine = { recognizePage: async () => { most = Math.max(most, ++reading); await new Promise(done => setTimeout(done, 20 * reading)); reading--; return [] } } as unknown as PageRecognizer
  await withEngine(engine, async o => {
    const stop = (current: number) => { if (current > 3) throw new Error("취소") }
    await assert.rejects(runPdfOcr(pdf(Array(6).fill([30, 30])), new Set([1, 2, 3, 4, 5, 6]), "builtin", [], stop, true, undefined, undefined, { ...PRINTED, models: builtinOcrConfig(o).models }), /취소/)
  })
  assert.deepEqual([most, reading], [3, 0])
})

// ── 그림 영역

prop("겹쳐 그린 그림 영역이 같은 줄을 함께 덮어도 그 줄은 블록과 줄 목록에 한 번만, 영역 변에 잘리지 않은 글로 나온다", 200, async g => {
  // 글자는 u px 칸에 놓이고(한글 30, 숫자 11: 높이의 절반이 못 된다) 영역 변은 칸 사이를 지난다. 쪽 배율은 3, 다시 읽을 때는 6
  const [u, wide] = g.pick([[30, 180], [11, 165]]), last = wide / u - 3, at = () => g.int(0, last) * u + 15, [a, b] = g.pick([[15, 15], [at(), at()]]), regions = [a, b].map(x => ({ x1: x / 3, y1: 10, x2: (x + wide) / 3, y2: 90 }))
  const whole = g.times(3, i => line(g.word(3), g.pick([a, b]) + g.int(0, last) * u, 45 + i * 60, u * 3, 24, 0.9)), texts = whole.map(l => l.text)
  const near = [a, b].map(x => {
    const c = g.pick([0.5, 0.99])
    return whole.flatMap(l => { const at = [0, 1, 2].filter(i => l.x + i * u >= x && l.x + i * u < x + wide); return at.length ? [line(at.map(i => l.text[i]).join(""), (l.x + at[0] * u - x) * 2 + g.int(0, 2), l.y * 2 - 60, at.length * u * 2, 48, c)] : [] })
  })
  let reads = 0, asked = 0
  const got = await ocrOnePage(page, 1, "builtin", reader(() => reads++ ? near[reads - 2] : whole), [], false, undefined, regions, { ...PRINTED, lines: "all" })
  assert.deepEqual([got.blocks.flatMap(l => l.text!.split(" ")).sort(), got.lines!.lines.map(l => l.text)], [[...texts].sort(), texts])
  await ocrOnePage(page, 1, async () => `${asked++}`, null, [], false, undefined, regions)
  assert.equal(asked, a === b ? 1 : 2)
}) // flow-20

it("작은 그림이 표 그림에 얹혀 있어도 그린 차례와 상관없이 표 그림만 있을 때와 같은 블록이 나온다", async () => {
  // 표 그림에는 행 둘(항목·값)이 있고, 도장 그림은 값 열만 덮는다
  const big = { x1: 10, y1: 10, x2: 95, y2: 90 }, stamp = { x1: 45, y1: 15, x2: 92, y2: 85 }, rows = [["세입", "1,234"], ["세출", "5,678"]]
  const lines = (left: number, top: number, k: number, confidence: number) => rows.flatMap(([name, value], i) => [line(name, (36 - left) * k, (60 + i * 60 - top) * k, 60 * k, 24 * k, confidence), line(value, (150 - left) * k, (60 + i * 60 - top) * k, 60 * k, 24 * k, confidence)].filter(l => l.x >= 0))
  const read = async (...regions: typeof big[]) => {
    let reads = 0
    const got = await ocrOnePage(page, 1, "builtin", reader(() => { const r = regions[reads++ - 1]; return r ? lines(r.x1 * 3, (100 - r.y2) * 3, 2, 0.99) : lines(0, 0, 1, 0.9) }), [], false, undefined, regions, { ...PRINTED, lines: "all" })
    return [got.blocks.map(b => b.text), got.lines!.lines.map(l => l.text)]
  }
  const alone = await read(big)
  assert.deepEqual(alone[1], ["세입", "1,234", "세출", "5,678"])
  assert.deepEqual([await read(big, stamp), await read(stamp, big)], [alone, alone])
}) // flow-20

it("옅은 그림의 밝기는 화소와 채널에 상관없이 값마다 정해진 단조 대응으로 펴지고, 폭이 16 미만이거나 120 이상이면 그대로다", () => {
  const n = 456, rgba = new Uint8Array(n * 4), before = new Uint8Array(n * 4).fill(7), clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
  for (let lo = 0; lo < 256; lo++) for (let hi = lo; hi < 256; hi++) {
    // 휘도 양 끝이 100개씩이고, 나머지는 파랑이 0~255 이고 휘도가 그 사이인 화소
    for (let i = 0, o = 0; i < n; i++, o += 4) {
      const v = i - 100, c = clamp((128 * (lo + hi) - 29 * v) / 227), y = (227 * c + 29 * v) >> 8, bulk = v < 0 || y < lo || y > hi ? lo : v > 255 ? hi : -1
      before.fill(bulk < 0 ? c : bulk, o, o + 3)
      if (bulk < 0) before[o + 2] = v
    }
    rgba.set(before)
    stretchFaintCrop(rgba)
    const k = hi - lo >= 16 && hi - lo < 120 ? 255 / (hi - lo) : 0
    for (let i = 0; i < n * 4; i++) if (rgba[i] !== (k && i % 4 < 3 ? clamp((before[i] - lo) * k) : before[i])) assert.fail(`${lo}~${hi} ${before[i]}`)
  }
}) // flow-23 flow-24

// ── 줄과 블록

prop("줄 묶음은 상자마다 꼭 한 번 들고 빈 묶음이 없다", 300, g => {
  const items = g.times(g.int(0, 30), () => line(g.word(g.int(1, 9)), g.int(0, 900), g.int(0, 300), g.int(1, 400), g.int(1, 60), g.pick([0.5, 0.95]))), lines = groupOcrLines(items, g.chance(0.5))
  assert.deepEqual(lines.flat().sort((a, b) => a - b), items.map((_, i) => i))
  assert.ok(lines.every(l => l.length))
}) // flow-25

prop("긴 글줄은 줄 안 가장 가까운 긴 글줄에 맞닿거나 높이 5배 안이면 더 먼 글줄이 있어도 그 줄에 든다", 100, g => {
  const h = g.int(20, 60), w = h * g.int(8, 14), gap = g.int(0, 4) * h
  // 가운데 상자를 먼저 만나고 그다음이 왼쪽이거나 오른쪽이다
  const [left, right] = g.shuffle([1, 2]), items = [line(g.word(9), 0, left, w, h), line(g.word(9), w, 0, w, h), line(g.word(9), w * 2 + gap, right, w, h)]
  assert.equal(groupOcrLines(g.shuffle(items)).length, 1)
}) // flow-27

prop("좁고 키 큰 두 상자와 낮은 상자가 양옆에서 겹쳐도 글은 왼쪽 상자부터 차례로 읽힌다", 400, g => {
  const [a, b, c] = g.times(3, () => g.int(16, 20)), x = 100 + a - g.int(3, 7)
  const items = [[100, a, g.int(50, 90)], [x, b, g.int(50, 90)], [x + b - g.int(3, 7), c, 8]].map(([x, w, h], i) => line(`${i}`, x, 100 - h / 2, w, h))
  assert.equal(ocrItemsToBlocks(g.shuffle(items), 1, 300, 300, 1, undefined, false).map(b => b.text).join("").replace(/\s/g, ""), "012")
}) // flow-28

it("역슬래시·$·태그 글자는 넣은 역슬래시를 빼면 원문이고, 칸을 가르는 틈은 넣은 만큼 밀려 같은 글자 앞을 가리킨다", () => {
  const letters = ["", "\\", "$", "<", ">", "u", "/"], texts = new Set(product(...Array(6).fill(letters)).map(t => t.join("")))
  for (const text of texts) assert.equal(ocrIrText(text).replace(/\\(?=\$|<\/?u>)/g, ""), text)
  for (const [head, tail] of product(letters, letters)) {
    // 영수증 머리에 붙어 읽힌 "단 가…|…수량" — 틈 앞뒤에 그 글자들을 둔다
    const items = ([
      ["상품코드", 20, 100, 193], [`단 가${head}${tail}수량`, 360, 100, 193, [1, 390, 436], [3 + head.length, 458, 496]], ["금액", 626, 100, 102],
      ["1000000000001", 20, 200, 247], ["1,300  2", 375, 200, 156, [5, 456, 516]], ["2,600", 638, 200, 89], ["1000000000002", 20, 260, 247], ["2,500  10", 372, 260, 157, [5, 456, 501]], ["25,000", 619, 260, 107],
    ] as Array<[string, number, number, number, ...number[][]]>).map(([text, x, y, w, ...gaps]) => { const l = line(text, x, y, w, 36); rememberOcrTextGaps(l, gaps.map(([at, left, right]) => ({ at, left, right }))); return l })
    assert.deepEqual(ocrItemsToBlocks(items, 1, 398, 300, 2).find(b => b.table)?.table!.cells[0].map(c => c.text), ["상품코드", ocrIrText(`단 가${head}`), ocrIrText(`${tail}수량`), "금액"], head + tail)
  }
}) // flow-31 flow-32

prop("칸 경계 선은 받은 선의 부분 목록이고, 선 양 끝을 뒤집거나 쪽을 옆으로 눕혀도 같은 선을 고른다", 200, g => {
  const rules = () => g.times(g.int(0, 8), () => { const at = g.int(0, 6) * 20; return { x1: g.int(0, 3) * 20, x2: g.int(3, 6) * 20 + g.int(-6, 6), y1: at, y2: at, thicknessPx: g.int(1, 3) } })
  const horizontals = rules(), across = rules(), turn = (r: typeof across[number]) => ({ ...r, x1: r.y1, x2: r.y2, y1: r.x1, y2: r.x2 }), verticals = across.map(turn), kept = cellEdgeVerticals({ horizontals, verticals })
  assert.deepEqual(cellEdgeHorizontals({ horizontals: across, verticals: horizontals.map(turn) }), kept.map(turn))
  const flipped = verticals.map(v => ({ ...v, y1: v.y2, y2: v.y1 }))
  assert.deepEqual(cellEdgeVerticals({ horizontals, verticals: flipped }), flipped.filter((_, i) => kept.includes(verticals[i])))
}) // flow-34

// ── 다시 읽기

prop("관측값은 고른 읽기의 것만 남고, 쪽 신뢰도는 가장 낮은 줄과 높은 줄 사이다", 200, async g => {
  const reads = g.times(2, () => ({ detected: g.int(20, 60), truncatedBoxes: g.int(0, 3), droppedLowConf: g.pick([5, g.int(15, 30)]), dropped: [line(g.word(3), 0, 0, 9, 9)] }))
  const items = reads.map(() => g.times(g.int(1, 9), () => line(g.word(g.int(0, 9)), 0, 0, 9, 9, g.num(0, 1)))), stats: OcrPageStats = { droppedLowConf: 0, dropped: [] }
  let n = 0
  const got = await recognizeOcrPage(reader((_w, own) => { Object.assign(own, reads[n]); return items[n++] }), PRINTED, PRINTED.tuning, new Uint8Array(64), 4, 4, stats), sure = got.filter(l => l.text).map(l => l.confidence), mean = meanConfidence(got)
  assert.deepEqual(stats, reads[items.indexOf(got)])
  assert.ok(sure.length ? mean > Math.min(...sure) - 1e-12 && mean < Math.max(...sure) + 1e-12 : mean === 0, `${mean}`)
}) // flow-09 flow-11

prop("손글씨 모델로 다시 읽을 때도 처음 검출한 상자를 그대로 쓴다", 30, async g => {
  const seen: unknown[] = [], rgba = new Paper(60, 60, 200).rgba.map((v, i) => i % 28 ? v : 0)
  let detected = 0
  const engine = (confidence: number): PageRecognizer => Object.assign(Object.create(OcrEngine.prototype), {
    detModel: { key: "det" }, findBoxes: async () => { detected++; return { boxes: g.times(3, i => ({ x: g.int(0, 9), y: i * 20, w: g.int(20, 30), h: 12 })), truncated: 0 } },
    recognizeJobs: async (_rgba: unknown, _w: number, jobs: Array<{ box: object }>) => { seen.push(jobs.map(j => j.box)); return jobs.map(() => ({ text: "가", confidence, steps: [0], stepPx: 4 })) },
  })
  await withEngine(engine(0.9), async o => {
    const { models, handwriting } = builtinOcrConfig({ ...o, ocrRec: undefined }), tuning = { ...PRINTED.tuning, postprocess: false, trimEdges: false, minInkContrast: 0, splitTall: false, splitLeaders: false }
    const items = await recognizeOcrPage(engine(0.6), { models, handwriting, tuning }, tuning, rgba, 60, 60, { droppedLowConf: 0 })
    assert.deepEqual([items.map(l => l.confidence), detected, seen], [[0.9, 0.9, 0.9], 1, Array(seen.length).fill(seen[0])])
  })
}) // flow-13

// ── 이미지와 삽입 그림

it("높이가 1px 인 긴 그림도 화소 상한 안으로 줄인다", async () => {
  const { width, height } = await decodeToRgba(bytes(await sharp({ create: { width: 3e7, height: 1, channels: 3, background: "#fff" } }).png().toBuffer()))
  assert.ok(width * height <= MAX_OCR_PIXELS, `${width}×${height}`)
}) // flow-40

it("여러 쪽 이미지에서 수식 OCR 이 실패한 경고는 읽던 쪽을 가리킨다", async () => {
  const { env } = process, tiff = bytes(readFileSync(new URL("./fixtures/image-3page-g4.tif", import.meta.url)))
  // 폴더를 만들 수 없는 모델 자리
  process.env = { ...env, KORDOC_MODEL_CACHE: import.meta.filename, KORDOC_OFFLINE: "1" }
  try {
    await withEngine(reader(() => [line("y = x", 5, 5, 30, 10)]), async o => {
      const { warnings } = await parse(tiff, { ...o, formulaOcr: true })
      assert.deepEqual(warnings?.map(w => [w.page, w.message.slice(0, 9)]), [1, 2, 3].map(p => [p, "수식 OCR 실패"]))
    })
  } finally { process.env = env }
}) // flow-44

prop("삽입 그림에서 버린 줄과 읽지 않은 상자는 그림마다 한 번 그 그림의 쪽과 이름으로 알리고, 되풀이한 그림의 표도 자리마다 따로다", 6, async g => {
  const lost = g.times(3, () => ({ droppedLowConf: g.int(0, 2), truncatedBoxes: g.int(0, 2) })), used = g.times(5, () => g.int(0, 2)), warnings: ParseWarning[] = []
  // 그림마다 폭이 다르고, 괘선 네 칸에 글이 하나씩 든다
  const images = lost.map((_, k) => { const p = new Paper(600 + k, 260).frame(30, 50, 540, 180, 3).rect(300, 50, 3, 180).rect(30, 140, 540, 3); return encodePng(p.w, p.h, p.rgba) })
  const blocks = used.map((k, i): IRBlock => ({ type: "image", pageNumber: i, imageData: { data: images[k], mimeType: "image/png", filename: `${i}.png` } }))
  await withEngine(reader((w, stats) => { Object.assign(stats, lost[w - 600]); return g.times(4, i => line("글", 80 + i % 2 * 270, 80 + (i >> 1) * 90, 90, 32)) }), o => ocrEmbeddedImages(blocks, o, warnings))
  const want = used.flatMap((k, i) => [lost[k].droppedLowConf && "OCR_LOW_CONF", lost[k].truncatedBoxes && "PARTIAL_PARSE"].filter(code => code && used.indexOf(k) === i).map(code => [i, code, `${i}.png`]))
  assert.deepEqual(warnings.map(w => [w.page, w.code, w.message.match(/\d\.png/)?.[0]]), want)
  assert.equal(new Set(blocks.flatMap(b => b.table?.cells.flat() ?? [])).size, used.length * 4)
}) // flow-50 flow-51

prop("워터마크를 줄인 쪽 그림은 어느 쪽을 어떤 차례로 담든 같은 바이트다", 4, async g => {
  // 자리와 농도가 같은 작은 획은 앞 쪽을 근거로 쓰면 지워진다
  const pages = g.times(3, k => { const p = new Paper(300, 420).rect(20, 380 - k * 9, 240, 3); for (let i = 0; i < 6; i++) p.stroke(40 + i * 40, 60 + i * 55, 64 + i * 40, 84 + i * 55, 6, 205); return { data: p.rgba, width: 300, height: 420 } })
  const encode = async (order: number[]) => { const sink = new PageImageSink("watermark-reduced"); for (const k of order) await sink.add(k, pages[k]); return sink.finish([]) }
  assert.deepEqual(await encode(g.shuffle([0, 1, 2])), (await Promise.all([0, 1, 2].map(k => encode([k])))).flat())
}) // flow-47 flow-48

// ── 옵션과 모델

it("내장 설정은 ocr 을 켰을 때만 모델 받기를 허락하고, ocrLines 없는 후보·글자 옵션은 어느 입구에서든 읽기 전에 거른다", async () => {
  for (const [ocr, ocrRec, ocrLines] of product<unknown>([undefined, false, true, "force"], [undefined, "auto", "printed", "handwriting"], [undefined, false, true, "all"])) {
    assert.equal(builtinOcrConfig({ ocr, ocrRec, ocrLines } as ParseOptions).autoRec?.fetch, ocr && ocrRec === undefined ? true : undefined)
  }
  for (const bad of [{ ocrLineCandidates: 2 }, { ocrChars: true }] as ParseOptions[]) for (const read of [parse, parseImage]) {
    const r = await read(new ArrayBuffer(8), bad)
    assert.deepEqual([builtinOcrConfig(bad), r.success || r.error], [DEFAULT_BUILTIN_OCR, validateOcrOptions(bad)])
  }
}) // flow-14 flow-15

it("옵션 검증은 어떤 값에도 던지지 않고, 통과한 수는 적힌 범위의 정수다", () => {
  const loop: Record<string, unknown> = {}
  loop.self = loop
  for (const key of ["ocrWatermark", "ocrLines", "ocrLineCandidates", "ocrChars", "ocrDet", "ocrDetLongSide", "ocrRec", "ocrRecDict", "pageImages"]) for (const value of [5n, Symbol("x"), () => 1, NaN, "3", null, [], { path: 5n }, loop]) {
    assert.ok(validateOcrOptions({ ocrLines: true, [key]: value } as never)?.startsWith(key), key)
  }
  for (let n = -10; n <= 4200; n += 0.5) {
    const passed = ["ocrLineCandidates", "ocrChars", "ocrDetLongSide"].map(key => validateOcrOptions({ ocrLines: true, [key]: n }) === null), whole = Number.isInteger(n), few = whole && n >= 0 && n <= 5
    assert.deepEqual(passed, [few, few, whole && n >= 32 && n <= 4096], `${n}`)
  }
}) // flow-58 flow-59

it("모델 선택 키가 같으면 파일 셋이 모두 같다 — 파일 이름에 다른 파일의 키가 적혀 있어도", () => {
  const file = (path: string, sha: string): OcrModelSource => ({ file: { path, sha256: sha.repeat(64) } })
  const sources = [file("/a", "1"), file("/b|spec:r", "2"), file(`/a|file:${"2".repeat(64)}:/b`, "1"), file("/a\",\"spec:r", "1"), { spec: { filename: "r" } } as OcrModelSource]
  assert.equal(new Set(product(sources, sources, sources).map(([det, rec, dict]) => ocrSelectionKey({ det, rec, dict }))).size, 125)
}) // flow-60

it("사전의 큰따옴표 항목은 YAML 이스케이프를 풀어 글자 하나가 된다", () => {
  // 이스케이프 글자와 그 뜻을 둘씩
  const short = [..."\\\\\"\"//  0\0a\x07b\bt\tn\nv\vf\fr\re\x1bN\x85_\xa0L\u2028P\u2029"]
  const points = Array.from({ length: 0x10000 }, (_, n) => n).filter(n => n < 0xd800 || n > 0xdfff).concat(0x1f600, 0x10ffff), hex = (n: number, mark: string, width: number) => mark + n.toString(16).toUpperCase().padStart(width, "0")
  const want = [...short.flatMap((c, i) => i % 2 ? [[short[i - 1], c]] : []), ...points.map(n => [n < 256 ? hex(n, "x", 2) : n < 65536 ? hex(n, "u", 4) : hex(n, "U", 8), String.fromCodePoint(n)])]
  const got = parseCharacterDict(`character_dict:\n${want.map(([e]) => `- "\\${e}"\n`).join("")}`)
  for (const [i, [e, c]] of want.entries()) assert.equal(got[i], c, e)
}) // flow-62

it("스레드 수와 제한 시간은 1~99999 만 받는다", () => {
  for (let n = 0; n <= 100_001; n++) assert.equal(ortThreads(`${n}`), n >= 1 && n <= 99_999 ? n : undefined)
}) // flow-64
