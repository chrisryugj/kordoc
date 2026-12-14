/**
 * 65차 리뷰 gen-image-1: 표 칸에 넣은 사진이 본문 폭(170mm)까지만 줄어 84mm 칸에서 오른쪽 절반이 잘리고, 세로로 긴 그림은 쪽보다 높았다.
 * 그림은 놓이는 자리(칸 안쪽 폭·본문 폭)와 쪽 본문 높이 안에 비율대로 들어가야 한다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, type MarkdownToHwpxOptions } from "../src/index.js"

/** 머리(IHDR)만 있는 PNG: 크기만 잰다 */
function png(w: number, h: number): Uint8Array {
  const b = new Uint8Array(64)
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
  new DataView(b.buffer).setUint32(16, w); new DataView(b.buffer).setUint32(20, h)
  return b
}
const images = { "photo.png": png(4000, 3000), "tall.png": png(1080, 2400), "small.png": png(200, 100) }

async function section(md: string, options: MarkdownToHwpxOptions): Promise<string> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { images, ...options }))
  return zip.file("Contents/section0.xml")!.async("string")
}
const pics = (x: string) => [...x.matchAll(/<hp:pic\b[\s\S]*?<\/hp:pic>/g)].map((m) => {
  const s = /<hp:sz width="(\d+)"[^>]*? height="(\d+)"/.exec(m[0])!
  return { w: +s[1], h: +s[2], at: m.index! }
})
/** 세로 용지 본문 높이·폭 */
function body(x: string): { w: number; h: number } {
  const p = /<hp:pagePr landscape="(\w+)" width="(\d+)" height="(\d+)"/.exec(x)!
  const m = Object.fromEntries([.../<hp:margin header[^>]*>/.exec(x)![0].matchAll(/(\w+)="(\d+)"/g)].map((a) => [a[1], +a[2]]))
  const [W, H] = p[1] === "NARROWLY" ? [+p[3], +p[2]] : [+p[2], +p[3]]
  return { w: W - m.left - m.right, h: H - m.top - m.bottom - m.header - m.footer }
}

const OPTS: Array<[string, MarkdownToHwpxOptions]> = [
  ["plain", {}], ["official", { gongmun: { preset: "official" } }], ["report", { gongmun: { preset: "report" } }], ["gaejosik", { gongmun: { preset: "gaejosik" } }],
  ["좁은 여백", { gongmun: { preset: "report", margins: { top: 40, bottom: 40, left: 40, right: 40 } } }],
  ["가로 2단", { page: { orientation: "landscape", columns: 2 } }],
]
for (const [name, options] of OPTS) {
  test(`${name}: 표 칸 그림은 칸 안쪽 폭, 본문 그림은 본문 폭·높이 안`, async () => {
    const gfm = await section("# 제목\n\n| 정비 전 | 정비 후 |\n| --- | --- |\n| ![전](photo.png) | ![후](tall.png) |\n", options)
    const html = await section('# 제목\n\n<table><tr><th colspan="2">정비</th></tr><tr><td>![전](photo.png)</td><td><img src="tall.png"></td></tr></table>\n', options)
    for (const x of [gfm, html]) {
      const list = pics(x)
      assert.equal(list.length, 2)
      for (const p of list) {
        const cell = +/<hp:cellSz width="(\d+)"/.exec(x.slice(p.at))![1]
        assert.ok(p.w <= cell - 1020, `그림 ${p.w} > 칸 ${cell}`)
        assert.ok(p.h < body(x).h, `그림 높이 ${p.h} > 본문 ${body(x).h}`)
      }
      assert.ok(Math.abs(list[0].w / list[0].h - 4 / 3) < 0.01 && Math.abs(list[1].w / list[1].h - 0.45) < 0.01, "비율 유지")
    }
    const x = await section("# 제목\n\n![화면](tall.png)\n\n![사진](photo.png)\n\n![작은](small.png)\n", options)
    const [tall, photo, small] = pics(x), b = body(x), w = name === "가로 2단" ? b.w / 2 : b.w
    assert.ok(tall.h <= b.h && tall.w <= w && Math.abs(tall.w / tall.h - 0.45) < 0.01, `${JSON.stringify(tall)} 본문 ${JSON.stringify(b)}`)
    assert.ok(photo.w <= w && photo.h <= b.h, `${JSON.stringify(photo)} 본문 ${JSON.stringify(b)}`)
    assert.deepEqual([small.w, small.h], [15000, 7500], "작은 그림은 제 크기")
  })
}
