import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { rescueEmptyCells } from "../src/ocr/empty-cell-rescue.js"
import type { OcrEngine, OcrItem } from "../src/ocr/engine.js"
import { DEFAULT_OCR_TUNING } from "../src/ocr/engine.js"
import { builtinOcrConfig, readUpright } from "../src/ocr/raster-ocr.js"
import { Paper } from "./helpers/paper.js"

const W = 1000, H = 800
function page(): Uint8Array {
  const rgba = new Uint8Array(W * H * 4).fill(255)
  const dot = (x: number, y: number) => rgba.fill(0, (y * W + x) * 4, (y * W + x) * 4 + 3)
  // 칸 (100~200, 100~200) 안에 글 잉크
  for (let y = 130; y < 150; y++) for (let x = 120; x < 180; x += 2) dot(x, y)
  return rgba
}
const seg = (x1: number, y1: number, x2: number, y2: number) => ({ x1, y1, x2, y2, thicknessPx: 1 })
// 가로선 100·200, 세로선 100·200·300 — 칸 둘
const ruling = { horizontals: [seg(100, 100, 300, 100), seg(100, 200, 300, 200)], verticals: [seg(100, 100, 100, 200), seg(200, 100, 200, 200), seg(300, 100, 300, 200)] }

function fakeEngine(seen: Array<{ w: number; h: number }>): OcrEngine {
  return { recognizePage: async (_rgba: Uint8Array, w: number, h: number) => { seen.push({ w, h }); return [{ text: "서울시", x: 20, y: 30, w: 60, h: 20, confidence: 0.99 }] } } as unknown as OcrEngine
}

describe("빈 칸 다시 읽기 (rescueEmptyCells)", () => {
  it("잉크가 있고 읽힌 글이 없는 칸만 잘라 읽고, 좌표를 쪽으로 되돌린다", async () => {
    const seen: Array<{ w: number; h: number }> = []
    const out = await rescueEmptyCells(fakeEngine(seen), DEFAULT_OCR_TUNING, page(), W, H, ruling, [])
    assert.equal(seen.length, 1) // 오른쪽 칸은 잉크가 없다
    assert.equal(out.length, 1)
    assert.ok(out[0].x > 100 && out[0].x < 200 && out[0].y > 100 && out[0].y < 200)
  })
  it("이미 글이 읽힌 칸은 다시 읽지 않는다", async () => {
    const seen: Array<{ w: number; h: number }> = []
    const items: OcrItem[] = [{ text: "서울시", x: 120, y: 130, w: 60, h: 20, confidence: 0.99 }]
    assert.equal((await rescueEmptyCells(fakeEngine(seen), DEFAULT_OCR_TUNING, page(), W, H, ruling, items)).length, 0)
    assert.equal(seen.length, 0)
  })
  it("확신해 읽은 줄이 없으면 읽은 줄이 칸 잉크의 절반을 덮을 때만 글이다 (칸에 든 로고·QR·지도)", async () => {
    // 잉크는 자른 그림에서 x 32~90, y 42~61 이다
    const read = async (w: number, ...lines: Array<[string, number]>) => {
      const recognizePage = async () => lines.map(([text, confidence], i) => ({ text, x: 28, y: 38 + i * 30, w, h: 28, confidence }))
      return (await rescueEmptyCells({ recognizePage }, DEFAULT_OCR_TUNING, page(), W, H, ruling, [])).map(it => it.text)
    }
    assert.deepEqual(await read(28, ["1", 0.57]), [])
    assert.deepEqual(await read(40, ["O", 0.72]), ["O"]) // 산업분류표의 분류 기호
    // 한 줄이라도 확신하면 글이 든 칸이라 흐린 줄도 함께 둔다
    assert.deepEqual(await read(28, ["광.", 0.67], ["제조업", 1]), ["광.", "제조업"])
  })
  /** 좁은 칸마다 두 줄이 쌓인 쪽을 읽는다. 쪽 검출은 본문 여덟 줄과 found 만 찾는다 */
  async function stacked(cells: number, found: OcrItem[] = []) {
    const p = new Paper(W, H), crops: number[] = []
    for (let left = 100; left < 100 + cells * 90; left += 90) {
      p.frame(left, 100, 90, 80)
      // 행마다 잉크 열을 엇갈려 둔다: 같은 열에만 잉크가 있으면 세로 괘선으로 보인다
      for (const top of [112, 142]) for (let y = top; y < top + 24; y++) for (let x = left + 20 + (y % 3) * 2; x < left + 70; x += 6) p.rect(x, y, 2, 1)
    }
    const body: OcrItem[] = Array.from({ length: 8 }, (_, i) => ({ text: "본문 글줄입니다", x: 300, y: 100 + i * 40, w: 200, h: 24, confidence: 0.99 }))
    const engine = {
      recognizePage: async (_rgba: Uint8Array, w: number) => w === W ? [...body, ...found] : (crops.push(w), ["L", "번", "호"].map((text, i) => ({ text, x: 20 + i * 12, y: 20 + i * 10, w: 12, h: 12, confidence: 0.95 }))),
      recognizeLines: async (_rgba: Uint8Array, _w: number, boxes: Array<{ x: number; y: number; w: number; h: number }>) =>
        boxes.map(b => ({ ...b, text: [["도면", "번호"], ["사용", "형태"]][b.x < 190 ? 0 : 1][b.y < 135 ? 0 : 1], confidence: 1 })),
    } as unknown as OcrEngine
    const { items } = await readUpright(engine, builtinOcrConfig({ ocrRec: "printed" }), { rgba: p.rgba, width: W, height: H, angle: 0, scale: 3, turnedScale: 3 })
    return { texts: items.filter(it => !body.includes(it)).map(it => it.text), crops }
  }
  it("좁은 칸에 쌓인 두 줄은 칸을 잘라 검출하기 전에 줄 띠로 읽는다 (관보 토지조서 도면 번호)", async () => {
    assert.deepEqual(await stacked(1), { texts: ["도면", "번호"], crops: [] })
  })
  it("이웃 칸을 가로지르던 줄이 빠지면 그 이웃 칸도 줄 띠로 읽는다", async () => {
    assert.deepEqual(await stacked(2, [{ text: "로로", x: 130, y: 112, w: 110, h: 24, confidence: 0.6 }]), { texts: ["도면", "번호", "사용", "형태"], crops: [] })
  })
})
