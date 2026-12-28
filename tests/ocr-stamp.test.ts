/** 붉은 도장(직인·간인) 자리를 찾아 붉은 잉크를 빼고 읽기 (src/ocr/stamp.ts, raster-ocr.ts readUpright) */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import type { OcrItem, OcrPageStats } from "../src/ocr/engine-params.js"
import type { PageRecognizer } from "../src/ocr/engine.js"
import { rotateQuarter } from "../src/ocr/deskew.js"
import { builtinOcrConfig, lossWarnings, pageLines, readUpright } from "../src/ocr/raster-ocr.js"
import { findStamps, levelStampLines, type RedAt, withoutStamps } from "../src/ocr/stamp.js"

type Color = [number, number, number]
const W = 1200, H = 900, SCALE = 3, INK: Color = [225, 90, 105], FAINT: Color = [245, 215, 222]

/** at 자리에 빨강을 두는 쪽 */
class Sheet {
  readonly rgba = new Uint8Array(W * H * 4).fill(255)
  constructor(readonly at: RedAt = 0) {}
  rect(x: number, y: number, w: number, h: number, [r, g, b]: Color): this {
    for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) this.rgba.set(this.at ? [b, g, r] : [r, g, b], (j * W + i) * 4)
    return this
  }
  frame(x: number, y: number, w: number, h: number, t: number, c: Color): this {
    return this.rect(x, y, w, t, c).rect(x, y + h - t, w, t, c).rect(x, y, t, h, c).rect(x + w - t, y, t, h, c)
  }
  /** 네모 테두리 안에 굵은 획 넷 — 직인 꼴 (한 변 140px ≈ 16mm) */
  stamp(x: number, y: number, c = INK): this {
    this.frame(x, y, 140, 140, 5, c)
    for (const k of [30, 55, 80, 105]) this.rect(x + 14, y + k, 112, 5, c)
    return this
  }
}
const covers = (b: { x: number; y: number; w: number; h: number }, x: number, y: number, side: number) => b.x <= x && b.y <= y && b.x + b.w >= x + side && b.y + b.h >= y + side

describe("findStamps", () => {
  it("붉은 테두리 도장을 찾는다 (청·적 순서를 바꾼 래스터도)", () => {
    for (const at of [0, 2] as const) {
      const found = findStamps(new Sheet(at).stamp(900, 300).rgba, W, H, SCALE, at)
      assert.equal(found.length, 1)
      assert.ok(covers(found[0], 900, 300, 140))
    }
  })
  it("절반이 흐리게 찍힌 도장도 흐린 쪽까지 든다", () => {
    const found = findStamps(new Sheet().stamp(900, 300).rect(900, 300, 70, 140, [255, 255, 255]).frame(900, 300, 78, 140, 5, FAINT).rect(914, 330, 56, 5, FAINT).rect(914, 380, 56, 5, FAINT).rgba, W, H, SCALE)
    assert.equal(found.length, 1)
    assert.ok(covers(found[0], 900, 300, 138))
  })
  it("꽉 찬 붉은 면, 자주색 로고, 검은 상자, 붉은 줄, 붉은 줄로 친 빈 상자, 어두운 붉은 그림은 도장이 아니다", () => {
    const none = (s: Sheet) => assert.deepEqual(findStamps(s.rgba, W, H, SCALE), [])
    none(new Sheet().rect(900, 300, 140, 140, INK))
    none(new Sheet().stamp(900, 300, [200, 60, 150]))
    none(new Sheet().stamp(900, 300, [20, 20, 20]))
    none(new Sheet().rect(100, 300, 900, 6, INK))
    none(new Sheet().frame(900, 300, 140, 140, 5, INK))
    none(new Sheet().stamp(900, 300, [90, 30, 30]))
  })
})

describe("withoutStamps", () => {
  it("붉은 잉크는 종이 색이 되고, 겹친 검은 글자와 자리 밖 붉은 글은 그대로다", () => {
    const s = new Sheet().stamp(900, 300).rect(850, 360, 200, 6, [40, 20, 22]).rect(100, 100, 60, 10, INK), out = withoutStamps(s.rgba, W, findStamps(s.rgba, W, H, SCALE))
    const at = (x: number, y: number) => [...out.subarray((y * W + x) * 4, (y * W + x) * 4 + 3)]
    assert.deepEqual(at(903, 420), [255, 255, 255])
    assert.ok(Math.max(...at(1000, 362)) <= 60)
    assert.deepEqual(at(120, 105), INK)
    assert.deepEqual([...s.rgba.subarray((420 * W + 903) * 4, (420 * W + 903) * 4 + 3)], INK, "입력은 바꾸지 않는다")
  })
})

describe("levelStampLines", () => {
  it("도장에 걸쳐 높아진 본문 줄만 다른 본문 줄의 높이로 맞춘다", () => {
    const line = (y: number, h: number, chars = 28, em = 36): OcrItem => ({ text: "가".repeat(chars), x: 100, y, w: chars * em, h, confidence: 0.95 })
    // 도장에 걸친 줄: 조금 높아진 본문, 많이 높아진 본문, 문단 끝의 짧은 줄, 글자가 큰 제목, 높이가 같은 줄
    const items = [line(100, 36), line(160, 35), line(220, 36), line(310, 44), line(360, 56), line(420, 44, 8), line(470, 50, 8, 50), line(530, 38)]
    levelStampLines(items, [{ x: 300, y: 300, w: 140, h: 300 }])
    assert.deepEqual(items.map(it => [it.y, it.h]), [[100, 36], [160, 35], [220, 36], [314, 36], [370, 36], [424, 36], [470, 50], [530, 38]])
  })
})

describe("readUpright: 도장이 찍힌 쪽", () => {
  const config = builtinOcrConfig({ ocrRec: "printed" })
  /** 도장 조각을 읽으면 inStamp 를, 쪽을 읽으면 그 자리가 아직 붉은지를 남긴다 */
  const run = async (inStamp: OcrItem[]) => {
    const red: boolean[] = []
    const engine = { recognizePage: async (rgba: Uint8Array, w: number) => {
      if (w !== W) return inStamp
      red.push(rgba[(420 * W + 903) * 4 + 1] < 200)
      return []
    } } as unknown as PageRecognizer
    const page = new Sheet().stamp(900, 300).rgba
    const read = await readUpright(engine, config, { rgba: page, width: W, height: H, angle: 0, scale: SCALE, turnedScale: SCALE })
    return { red, stats: read.stats as OcrPageStats, same: read.rgba === page }
  }
  it("붉은 잉크를 뺀 래스터로 읽고, 쪽 그림은 원본을 돌려주며, OCR_STAMP 로 알린다", async () => {
    const { red, stats, same } = await run([])
    assert.deepEqual([red[0], stats.stamps?.length, same], [false, 1, true])
    assert.deepEqual(lossWarnings(stats, 3).map(w => [w.page, w.code]), [[3, "OCR_STAMP"]])
  })
  it("쪽 줄 정보에 도장 상자를 읽은 래스터의 자리로 낸다. 눕힌 쪽은 세운 뒤의 자리다", async () => {
    const inside = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }) => x <= 900 && y <= 300 && x + w >= 1040 && y + h >= 440 && w < 170 && h < 170
    const page = new Sheet().stamp(900, 300).rgba, boxes = (r: Awaited<ReturnType<typeof readUpright>>) => pageLines(1, r.width, r.height, SCALE, r.angle, [], [], false, undefined, false, r.stats.stamps).stamps
    for (const rot of [undefined, 90, 180, 270] as const) {
      const engine = { recognizePage: async (_: Uint8Array, w: number, h: number, stats: OcrPageStats, t: { orientPage: boolean }) => {
        if (t.orientPage && Math.max(w, h) === W) stats.pageRotation = rot
        return []
      } } as unknown as PageRecognizer
      // 세우면 page 가 되게 거꾸로 눕힌다
      const lying = rot ? rotateQuarter(page, W, H, (360 - rot) as 90 | 180 | 270) : { rgba: page, width: W, height: H }
      const stamps = boxes(await readUpright(engine, config, { ...lying, angle: 0, scale: SCALE, turnedScale: SCALE }))
      assert.ok(stamps?.length === 1 && inside(stamps[0]), `${rot} ${JSON.stringify(stamps)}`)
    }
  })
  it("또렷하게 읽히는 붉은 글씨(배지·접수 도장·서식의 '인' 표시)는 그대로 읽는다", async () => {
    for (const text of ["접수", "인"]) {
      const { red, stats } = await run([{ text, x: 0, y: 0, w: 900, h: 400, confidence: 0.97 }])
      assert.deepEqual([red[0], stats.stamps], [true, undefined], text)
    }
  })
  it("큰 글자가 도장 잉크의 일부만 덮으면 직인이고, 다 덮으면 \"대외비\" 같은 붉은 글씨다 (#499)", async () => {
    // 도장은 한 변 140px(16mm), 조각은 양옆 40mm·위아래 4mm 를 더 든다. 줄 높이 90px 은 10mm
    const crop = { x: 900 - Math.round(40 * SCALE * 72 / 25.4), y: 300 - Math.round(4 * SCALE * 72 / 25.4) }
    const line = (y: number, h: number, w = 160): OcrItem => ({ text: "원장인", x: 890 - crop.x, y: y - crop.y, w, h, confidence: 0.98 })
    for (const [items, stamp] of [[[line(320, 90, 90)], true], [[line(320, 70)], true], [[line(295, 150)], false], [[line(295, 75), line(370, 75)], false]] as const) {
      const { red, stats } = await run([...items])
      assert.deepEqual([red[0], !!stats.stamps], [!stamp, stamp], JSON.stringify(items))
    }
  })
  it("도장 조각은 검출할 때 키우지 않는다 (쪽을 읽는 크기는 그대로)", async () => {
    const sides: Array<[number, number, number]> = []
    const engine = { recognizePage: async (_: Uint8Array, w: number, h: number, __: OcrPageStats, t: { detLongSide: number }) => { sides.push([w, h, t.detLongSide]); return [] } } as unknown as PageRecognizer
    await readUpright(engine, config, { rgba: new Sheet().stamp(900, 300).rgba, width: W, height: H, angle: 0, scale: SCALE, turnedScale: SCALE })
    const [[w, h, crop], page] = sides
    assert.ok(w < W && Math.max(w, h) < config.tuning.detLongSide, `${w}x${h}`)
    assert.deepEqual([crop, page[2]], [Math.max(w, h), config.tuning.detLongSide])
  })
})
