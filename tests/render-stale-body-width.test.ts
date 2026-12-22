/**
 * 여백을 바꾸기 전 본문 폭으로 저장된 글 문단 줄은 지금 본문 폭으로 다시 나눈다 (rhwp issue10032 stale_body_width_lines 한컴 2020·2024 PDF 14쪽:
 * 문단 51~141 의 저장 줄 폭 42520 = 좌우 여백 30mm 때 본문 폭, 지금 본문 48188. 저장 줄대로 그려 15쪽이었다).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/index.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"

/** 문단 n 개를 줄 폭 width 의 두 줄 캐시로(각 문단 글은 지금 본문 폭이면 한 줄) — 첫째·둘째 문단 글 기준선 y */
async function twoParaY(n: number, width: number): Promise<[number, number]> {
  const md = Array.from({ length: n }, (_, i) => `문단 ${i + 1} 가나다라마바사아자차카타파하`).join("\n\n")
  const zip = await JSZip.loadAsync(await markdownToHwpx(md))
  const name = Object.keys(zip.files).find(f => /section0\.xml$/.test(f))!
  let sec = await zip.file(name)!.async("string")
  let i = 0
  sec = sec.replace(/<hp:linesegarray>[\s\S]*?<\/hp:linesegarray>/g, "").replace(/<\/hp:run><\/hp:p>/g, () => {
    const v = 3200 * i++
    const seg = (pos: number, at: number) => `<hp:lineseg textpos="${pos}" vertpos="${at}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="${width}" flags="393216"/>`
    return `</hp:run><hp:linesegarray>${seg(0, v)}${seg(10, v + 1600)}</hp:linesegarray></hp:p>`
  })
  zip.file(name, sec)
  const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })))
  const svg = r.pageSvgs.get(1) ?? ""
  const y = (t: string) => Number(new RegExp(`<text x="[-\\d.]+" y="([-\\d.]+)"[^>]*>${t}`).exec(svg)?.[1])
  return [y("문단 1 "), y("문단 2 ")]
}

describe("render: 옛 본문 폭으로 저장된 글 문단 줄", () => {
  it("열 문단 넘게 지금 본문보다 좁은 한 폭이면 다시 나눈다: 문단마다 한 줄", async () => {
    // 지금 본문 폭 49604(생성 기본 여백 5670·4252). 저장 줄 폭 30000 두 줄 → 다시 나누면 한 줄씩(16pt 간격)
    const [a, b] = await twoParaY(12, 30000)
    assert.ok(Math.abs(b - a - 16) < 0.5, `${a} ${b}`)
  })

  it("지금 본문 폭과 같은 저장 줄·문단이 적은 구역은 저장 줄 그대로", async () => {
    const [a, b] = await twoParaY(12, 49604)
    assert.ok(Math.abs(b - a - 32) < 0.5, `${a} ${b}`)
    const [c, d] = await twoParaY(5, 30000)
    assert.ok(Math.abs(d - c - 32) < 0.5, `${c} ${d}`)
  })
})
