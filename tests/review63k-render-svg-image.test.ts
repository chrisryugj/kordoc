/**
 * 63차 리뷰(래스터 렌더의 SVG 그림): HWPX 안 SVG 그림(BinData/*.svg) 하나가 use 를 백만 번 펼치면(2KB) PNG 렌더 전체가
 * "svgload_buffer: SVG rendering failed" 로 실패했고, 그리는 데 오래 걸리는 그림은 쪽마다 다시 그려 장마다 0.5초를 더했다.
 * 이제 래스터(PNG·JPEG·영역 자르기) 때 SVG 그림을 문서에 한 번 미리 PNG 로 바꾸고, 시간 상한(3초) 안에 못 그리거나 그리기
 * 오류면 그 그림만 빼고 장면 경고로 알린다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { deflateSync } from "node:zlib"
import JSZip from "jszip"
import { markdownToHwpx, renderDocument } from "../src/index.js"
import { rasterSvgImages } from "../src/render/rasterize.js"
import { budget } from "./time-budget.js"

function png1(): Buffer {
  const crc = (b: Buffer) => { let c = ~0; for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)) } return ~c >>> 0 }
  const chunk = (t: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from([0, 255, 0, 0]))), chunk("IEND", Buffer.alloc(0))])
}

/** use 를 10^levels 번 펼치는 SVG(+ 빨간 네모) */
function useSvg(levels: number): string {
  let s = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><defs><rect id="l0" width="1" height="1"/>`
  for (let k = 1; k <= levels; k++) s += `<g id="l${k}">` + Array.from({ length: 10 }, () => `<use href="#l${k - 1}"/>`).join("") + `</g>`
  return s + `</defs><use href="#l${levels}"/><rect x="10" y="10" width="80" height="80" fill="red"/></svg>`
}

/** 그림 count 장(쪽 나눔으로 쪽마다 한 장)을 SVG 로 바꾼 HWPX */
async function svgDoc(svg: string, count: number): Promise<Buffer> {
  const imgs: Record<string, Buffer> = {}
  for (let k = 0; k < count; k++) imgs[`a${k}.png`] = png1()
  const md = Object.keys(imgs).map(n => `그림 앞\n\n![그림](${n})\n\n그림 뒤`).join("\n\n<!-- pagebreak -->\n\n")
  const zip = await JSZip.loadAsync(await markdownToHwpx(md, { images: imgs }))
  const hpfName = Object.keys(zip.files).find(n => /content\.hpf$/i.test(n))!
  let hpf = await zip.file(hpfName)!.async("string")
  for (const bin of Object.keys(zip.files).filter(n => /^BinData\/.+\.png$/i.test(n))) {
    const s = bin.replace(/\.png$/i, ".svg")
    zip.remove(bin)
    zip.file(s, svg)
    hpf = hpf.replace(bin, s)
  }
  zip.file(hpfName, hpf.replaceAll("image/png", "image/svg+xml"))
  return zip.generateAsync({ type: "nodebuffer" })
}

test("use 를 백만 번 펼치는 SVG 그림: PNG 렌더가 끝나고 그 그림만 빼고 경고", async () => {
  const t0 = performance.now()
  const r = await renderDocument(await svgDoc(useSvg(6), 1), { format: "png" })
  assert.equal(r.assets.length, 1)
  assert.ok(r.scene.warnings.some(w => /SVG 그림 하나를 그리지 못해/.test(w)), r.scene.warnings.join("\n"))
  assert.ok(performance.now() - t0 < budget(20_000))
})

test("같은 SVG 그림이 여러 쪽에 있어도 한 번만 그린다(경고도 한 번)", async () => {
  const r = await renderDocument(await svgDoc(useSvg(6), 3), { format: "png" })
  assert.ok(r.assets.length >= 1)
  assert.equal(r.scene.warnings.filter(w => /SVG 그림 하나를 그리지 못해/.test(w)).length, 1)
})

test("rasterSvgImages: SVG 그림(MIME 이 달라도 바이트가 XML)은 PNG 로, 다른 그림은 그대로, 같은 그림은 cache 로 한 번", async () => {
  const svg64 = Buffer.from(useSvg(1)).toString("base64")
  const png64 = png1().toString("base64")
  const page = `<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/svg+xml;base64,${svg64}"/><image href="data:image/jpeg;base64,${svg64}"/><image href="data:image/png;base64,${png64}"/></svg>`
  const cache = new Map<string, string>()
  const warnings: string[] = []
  const out = await rasterSvgImages(page, cache, warnings)
  assert.equal(cache.size, 1)
  assert.equal(warnings.length, 0)
  assert.equal(out.match(/data:image\/png;base64,/g)!.length, 3)
  assert.ok(!out.includes(svg64))
  assert.ok(out.includes(png64))
  cache.set(svg64, "data:image/png;base64,QUJD")
  assert.ok((await rasterSvgImages(page, cache)).includes("QUJD"), "cache 에 있으면 다시 그리지 않는다")
  // 그림 없는 쪽은 그대로
  assert.equal(await rasterSvgImages("<svg/>", cache), "<svg/>")
})

test("못 그리는 SVG 그림은 href 를 비운다", async () => {
  const bad = Buffer.from(useSvg(7)).toString("base64")
  const warnings: string[] = []
  const out = await rasterSvgImages(`<svg xmlns="http://www.w3.org/2000/svg"><image href="data:image/svg+xml;base64,${bad}"/></svg>`, new Map(), warnings)
  assert.equal(out, `<svg xmlns="http://www.w3.org/2000/svg"><image href=""/></svg>`)
  assert.equal(warnings.length, 1)
})
