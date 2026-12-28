/** 특허 명세서의 문단 번호 열 "[0221]" — 번호가 자기 문단 바로 앞에 온다 (src/pdf/xy-cut.ts splitsMarkerColumn) */

import { it } from "node:test"
import assert from "node:assert/strict"
import { ocrItemsToBlocks } from "../src/ocr/pdf-ocr.js"
import type { OcrItem } from "../src/ocr/engine-params.js"

const W = 1654, H = 2339, SCALE = 1654 / 595
/** 번호 줄의 y, 본문 줄의 [y, 폭] */
const NUMBERS = [229, 403, 666, 812, 1036, 1092, 1187, 1243, 1310, 1666, 1733]
const BODY = [[171, 1174], [227, 1295], [266, 1293], [306, 1292], [345, 104], [401, 1298], [440, 1296], [480, 1296], [519, 1293], [558, 1295], [608, 1273], [664, 1298], [704, 1295], [754, 281], [810, 1294], [849, 1292], [888, 1292], [928, 1294], [978, 69], [1034, 98], [1090, 1297], [1129, 383], [1186, 70], [1241, 145], [1308, 1296], [1361, 1294], [1411, 1297], [1451, 1297], [1490, 1293], [1529, 1297], [1569, 1295], [1608, 649], [1664, 145], [1731, 1296], [1784, 1296], [1824, 1292], [1863, 1292], [1902, 1297], [1942, 1297], [1982, 1296], [2020, 1295], [2060, 1292], [2099, 1297], [2138, 1295]]
const words = "혼합물을 5 mL 용액에 녹이고 (약 2 시간) 상온에서 천천히 교반하여 "
const page = (label: (i: number) => string): OcrItem[] => [
  ...NUMBERS.map((y, i) => ({ text: label(i), x: 28, y, w: 64, h: 22, confidence: 0.99 })),
  ...BODY.map(([y, w], i) => ({ text: `줄${i} ${words.repeat(4)}`.slice(0, Math.round(w / 14)).trim(), x: 180, y, w, h: 24, confidence: 0.97 })),
].sort((a, b) => a.y - b.y)
const text = (items: OcrItem[]) => ocrItemsToBlocks(items, 1, W / SCALE, H / SCALE, SCALE).map(b => b.text ?? b.table?.cells.flat().map(c => c.text).join(" ") ?? "").join("\n")

it("차례로 느는 번호는 자기 문단 앞에 온다", () => {
  const out = text(page(i => `[${String(221 + i).padStart(4, "0")}]`))
  NUMBERS.forEach((y, i) => {
    const own = BODY.findIndex(b => Math.abs(b[0] - y) <= 5)
    assert.match(out, new RegExp(`\\[0${221 + i}\\]\\s*줄${own} `), out)
  })
})
