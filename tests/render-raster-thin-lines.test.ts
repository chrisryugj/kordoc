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

/** 선 위에서 번갈아 나오는 검은 화소·흰 화소 수. 첫 점부터 마지막 점까지 */
function dots(line: number[]): number[] {
  const ink = line.map(p => p < 200), out: number[] = []
  for (let i = ink.indexOf(true), was = false; i >= 0 && i <= ink.lastIndexOf(true); i++) { if (ink[i] === was) out[out.length - 1]++; else { out.push(1); was = ink[i] } }
  return out
}

test("가는 점선은 점마다 한 화소 넘게 찍히고 점 사이도 그대로다(폭 1000 PNG 에서 점이 뭉텅이로 빠졌다)", async () => {
  // [모양, 켬·끔(pt) …]: DASH 0.12·0.1mm, DOT·DASH_DOT 0.12mm, CIRCLE 0.1mm
  const kinds: Array<[string, ...number[]]> = [
    [`stroke-width="0.34" stroke-dasharray="0.48,0.72"`, 0.48, 0.72],
    [`stroke-width="0.28" stroke-dasharray="0.4,0.6"`, 0.4, 0.6],
    [`stroke-width="0.34" stroke-dasharray="2.41,1.45"`, 2.41, 1.45],
    [`stroke-width="0.34" stroke-dasharray="4.82,1.45,0.48,1.45"`, 4.82, 1.45, 0.48, 1.45],
    [`stroke-width="0.28" stroke-linecap="round" stroke-dasharray="0,0.56"`, 0, 0.56],
  ]
  // 선마다 시작 자리가 화소 줄과 다르게 어긋난다
  const W = 595.28, H = 841.89, at = span(12).map(k => ({ from: 20 + k * 0.09, cross: 21 + k * 30.07 }))
  for (const [style, ...dash] of kinds) for (const maxWidthPx of [600, 1000, 1191]) {
    const lines = at.map(({ from, cross }) => `<line x1="${from}" y1="${cross}" x2="575" y2="${cross}" stroke="#000000" ${style}/><line x1="${cross}" y1="${400 + from}" x2="${cross}" y2="820" stroke="#000000" ${style}/>`)
    const { data: png, scale } = await rasterizePageSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}pt" height="${H}pt"><rect width="${W}" height="${H}" fill="#fff"/>${lines.join("")}</svg>`, W, H, { maxWidthPx })
    const { data, info } = await sharp(png).greyscale().raw().toBuffer({ resolveWithObject: true }), pixel = (x: number, y: number): number => data[(y * info.width + x) * info.channels]
    // 바라는 켬·끔 화소: 한 화소보다 짧은 점은 한 화소로 늘리고 그만큼 틈을 줄인다. 틈도 한 화소는 남긴다
    const want = dash.flatMap((v, i) => { if (i % 2) return []; const on = Math.max(1, v * scale); return [on, Math.max(1, (v + dash[i + 1]) * scale - on)] })
    for (const { cross } of at) for (const across of [true, false]) {
      const c = Math.floor(cross * scale), near = [c, c - 1, c + 1].map(k => across ? span(info.width).map(x => pixel(x, k)) : span(info.height).slice(Math.round(410 * scale)).map((_, y) => pixel(k, y + Math.round(410 * scale))))
      const runs = dots(near.find(line => line.some(p => p < 200)) ?? []), what = `${style} 폭 ${maxWidthPx} ${across ? "가로" : "세로"} ${cross}`
      const length = (across ? 555 : 400) * scale, period = want.reduce((s, v) => s + v, 0)
      assert.ok(Math.abs(runs.length / want.length - length / period) < 4, `${what}: 점과 틈 ${runs.length}, 바라는 수 ${(length / period * want.length).toFixed(0)}`)
      // 줄마다 한두 자리까지는 봐준다(librsvg 는 점 자리를 1/256 화소로 잘라, 점 끝이 화소 가운데에 걸리면 하나가 빠지거나 두 화소가 된다)
      const odd = runs.slice(0, -1).filter((v, i) => !want.some((w, k) => k % 2 === i % 2 && Math.abs(v - w) < 1))
      assert.ok(odd.length <= 2, `${what}: 어긋난 자리 ${odd.length}/${runs.length}, 화소 ${odd.slice(0, 9)}, 바라는 화소 ${want.map(v => v.toFixed(2))}`)
    }
  }
})

test("빗금은 굵기만 올리고, 굵은 선·글자 조각·그림 정의(defs)는 그대로 둔다", () => {
  const keep = [`<defs><symbol><path d="M0 0L9 9" stroke-width="0.1"/></symbol></defs>`, `<line x1="0" y1="1" x2="9" y2="1" stroke-width="1.42"/>`, `<path transform="matrix(10 0 0 10 5 5)" d="M0 0" stroke-width="0.025"/>`, `<text stroke-width="0.25">가</text>`].join("")
  assert.equal(thickenThinLines(keep, 2), keep)
  assert.equal(thickenThinLines(`<line x1="0" y1="0" x2="9" y2="9" stroke="#000" stroke-width="0.28" stroke-dasharray="0.4,0.6"/>`, 2), `<line x1="0" y1="0" x2="9" y2="9" stroke="#000" stroke-width="0.500" stroke-dasharray="0.4,0.6"/>`)
})

test("둥근 끝 점선은 굵기를 올려도 틈이 남는다. 끝까지 잰 길이로 켜고 끝을 평평하게 한다(rhwp mogef-family-announcement-2026 4쪽 그림 테두리가 이어진 검은 선이 됐다)", () => {
  const round = (dash: string): string => thickenThinLines(`<path d="M0 0L9 0" stroke-width="0.24" stroke-linecap="round" stroke-dasharray="${dash}" stroke-dashoffset="-0.24"/>`, 2)
  assert.equal(round("0.48,0.48"), `<path d="M0 0L9 0" stroke-width="0.500" stroke-dasharray="0.72,0.24" stroke-dashoffset="-0.24"/>`)
  assert.equal(round("0,0.54"), `<path d="M0 0L9 0" stroke-width="0.500" stroke-dasharray="0.24,0.3" stroke-dashoffset="-0.24"/>`)
})
