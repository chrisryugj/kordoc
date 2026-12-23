import assert from "node:assert/strict"
import { it } from "node:test"
import { OcrEngine } from "../src/ocr/engine.js"
import type { LineJob } from "../src/ocr/engine-params.js"
import { DEFAULT_BUILTIN_OCR, ocrOnePage } from "../src/ocr/pdf-ocr.js"
import { WatermarkFilter } from "../src/ocr/watermark.js"

it("보정으로 겹쳐 잡힌 빈 글줄만 복원하고 번호·저신뢰 줄·글자 좌표를 보존한다", async () => {
  const side = 360
  const rows = [116, 130, 144, 158, 202, 216, 250, 290]
  const page = (marked: boolean) => {
    const data = new Uint8Array(side * side * 4).fill(255)
    const dot = (x: number, y: number, c: number) => data.fill(c, (y * side + x) * 4, (y * side + x) * 4 + 3)
    if (marked) for (let x = 50; x < 285; x++) for (let y = 350 - x; y < 365 - x; y++) dot(x, y, 195)
    // 왼쪽 테두리가 있어 원본과 테두리를 지운 후보가 같은 줄에 생긴다.
    for (let y = 100; y < 175; y++) dot(50, y, 0)
    for (const cy of rows) {
      for (let y = cy - 4; y <= cy + 4; y++) for (let x = 55; x < 300; x++) if (x % 10 < 4) dot(x, y, 0)
    }
    const size = { originalWidth: side / 3, originalHeight: side / 3 }
    return {
      getOriginalSize: () => size,
      render: async () => ({ ...size, width: side, height: side, data }),
    }
  }
  const engine = Object.create(OcrEngine.prototype)
  const boxes = rows.map(cy => ({ x: 50, y: cy - 16, w: 255, h: 32 }))
  boxes[4] = { x: 50, y: 190, w: 255, h: 24 }
  // 번호 위에 겹친 별도 검출은 좁혀 읽으면 그 번호를 또 낸다.
  const detected = [...boxes, { x: 80, y: 142, w: 190, h: 32 }]
  engine.detect = async () => detected
  let neighborConfidence = 0.98
  engine.recognizeJobs = async (_data: Uint8Array, _w: number, jobs: LineJob[], _batch: number, n: number, chars?: number) =>
    jobs.map(({ box }) => {
      const cy = box.y + box.h / 2
      if (!rows.includes(cy)) return null
      let text = ""
      if (cy === 158 && box.w === 255) text = "ID 41"
      else if (cy === 202) text = "Known neighbor"
      else if (cy === 216 && box.h === 16) text = "Recovered row"
      else if (cy === 290) text = "blur"
      else if (box.h <= 24) text = cy === 116 ? "First row" : cy === 130 ? "Second row" : "Duplicate ID 41"
      else if (cy === 116) text = " "
      if (!text) return null
      const confidence = cy === 290 ? 0.3 : cy === 144 ? 0.7 : cy === 202 ? neighborConfidence : 0.98
      return { text, confidence, steps: [...text].map((_, i) => i), stepPx: box.w / text.length,
        charScores: chars === undefined ? undefined : [...text].map(() => ({ confidence })),
        candidates: n ? [{ text, probability: confidence }] : undefined }
    })
  const read = async (marked: boolean, filter?: WatermarkFilter) => {
    const tuning = { ...DEFAULT_BUILTIN_OCR.tuning, chars: 0, lineCandidates: 2 }
    const result = await ocrOnePage(page(marked), 1, "builtin", engine, [], false, undefined, undefined,
      { ...DEFAULT_BUILTIN_OCR, tuning, handwriting: undefined, lines: "all", watermark: !!filter }, false, filter)
    return result.lines!.lines
  }
  const initial = await read(true)
  assert.deepEqual(initial.map(l => l.text), ["ID 41", "Known neighbor", "blur"])
  assert.equal(initial[2].dropped, true)
  assert.deepEqual(await read(false, new WatermarkFilter()), initial)
  const lines = await read(true, new WatermarkFilter())
  assert.deepEqual(lines.map(l => l.text), ["First row", "Second row", "ID 41", "Known neighbor", "Recovered row", "blur"])
  assert.deepEqual([lines[2], lines[3], lines[5]], initial)
  for (const l of [lines[0], lines[1], lines[4]]) {
    assert.equal(l.chars?.map(c => c.text).join(""), l.text)
    assert.equal(l.candidates?.[0].text, l.text)
  }
  neighborConfidence = 0.7
  assert.ok(!(await read(true, new WatermarkFilter())).some(l => l.text === "Recovered row"))
  neighborConfidence = 0.98
  engine.detect = async () => [...detected, ...Array(64).fill(boxes[6])]
  assert.deepEqual(await read(true, new WatermarkFilter()), initial)
})
