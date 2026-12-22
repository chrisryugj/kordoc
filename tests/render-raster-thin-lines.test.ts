/**
 * PNG·JPEG 래스터의 가는 선. 한컴 PDF 의 0.1mm 칸 선(0.24pt)은 PDF 뷰어가 한 화소 검은 선으로 그리는데, librsvg 는 덮은 넓이만큼
 * 옅게 칠해 표 선이 회색으로 흐렸다(licbyl 15971359 1쪽)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import sharp from "sharp"
import { rasterizePageSvg, rasterizeSvg, thickenThinLines } from "../src/render/rasterize.js"

const LINES = `<line x1="10" y1="20.3" x2="90" y2="20.3" stroke="#000000" stroke-width="0.28"/><line x1="50.2" y1="30" x2="50.2" y2="55" stroke="#000000" stroke-width="0.28"/>`
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 60" width="100pt" height="60pt"><rect width="100" height="60" fill="#fff"/>${LINES}</svg>`

/** 한 줄(가로 또는 세로)을 가로지르며 잰 밝기 */
async function across(png: Buffer, at: (w: number, h: number) => Array<[number, number]>): Promise<number[]> {
  const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true })
  return at(info.width, info.height).map(([x, y]) => data[(y * info.width + x) * info.channels])
}
const span = (n: number): number[] => Array.from({ length: n }, (_, i) => i)

test("한 화소보다 가는 가로·세로 선은 한 화소 검은 선으로 찍힌다", async () => {
  for (const { png, scale } of [
    await rasterizeSvg(SVG, 100, 60),
    await rasterizePageSvg(SVG, 100, 60, { maxWidthPx: 168 }).then(r => ({ png: r.data, scale: r.scale })),
  ]) {
    const h = await across(png, (_w, hh) => span(hh).map(y => [Math.round(30 * scale), y])), v = await across(png, w => span(w).map(x => [x, Math.round(45 * scale)]))
    for (const line of [h, v]) {
      assert.equal(Math.min(...line), 0)
      assert.equal(line.filter(p => p < 250).length, 1)
    }
  }
})

test("빗금은 굵기만 올리고, 굵은 선·글자 조각·그림 정의(defs)는 그대로 둔다", () => {
  const keep = [`<defs><symbol><path d="M0 0L9 9" stroke-width="0.1"/></symbol></defs>`, `<line x1="0" y1="1" x2="9" y2="1" stroke-width="1.42"/>`, `<path transform="matrix(10 0 0 10 5 5)" d="M0 0" stroke-width="0.025"/>`, `<text stroke-width="0.25">가</text>`].join("")
  assert.equal(thickenThinLines(keep, 2), keep)
  assert.equal(thickenThinLines(`<line x1="0" y1="0" x2="9" y2="9" stroke="#000" stroke-width="0.28" stroke-dasharray="1 2"/>`, 2), `<line x1="0" y1="0" x2="9" y2="9" stroke="#000" stroke-width="0.500" stroke-dasharray="1 2"/>`)
})
