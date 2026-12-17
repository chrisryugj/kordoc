/**
 * PNG·JPEG 래스터의 글 폭 맞춤(#388). 쪽 SVG 는 조판 캐시 폭대로 `<text textLength lengthAdjust>` 를 쓰는데, 래스터에 쓰는 sharp 의
 * librsvg(2.63)는 textLength 를 무시해 글이 글꼴 원래 폭으로 그려졌다(굵은 run 뒤 글·장평 줄인 칸이 옆 글을 덮었다).
 * 잉크 폭은 글꼴(맑은 고딕이 없는 PC 는 대체 글꼴)마다 다르므로 textLength 에 대한 비율로 본다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import sharp from "sharp"
import { rasterizePageSvg, rasterizeSvg, fitTextLength } from "../src/render/rasterize.js"

const T = "2026. 11. 24.(화)"
const svg = (attrs: string): string => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 60" width="400pt" height="60pt" xml:space="preserve">` +
  `<rect width="400" height="60" fill="#fff"/><text x="10" y="40" font-size="20" font-family="'Malgun Gothic',sans-serif" ${attrs}>${T}</text></svg>`

/** 어두운 화소의 가로 범위(SVG 사용자 단위) */
async function inkWidth(png: Buffer, scale: number): Promise<number> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  let min = Infinity, max = -1
  for (let y = 0; y < info.height; y++) for (let x = 0; x < info.width; x++) {
    if (data[(y * info.width + x) * info.channels] < 128) { min = Math.min(min, x); max = Math.max(max, x) }
  }
  return (max - min + 1) / scale
}

for (const [attrs, want] of [
  ['textLength="60" lengthAdjust="spacingAndGlyphs"', 60],
  ['textLength="100" lengthAdjust="spacing"', 100],
  ['textLength="300" lengthAdjust="spacing"', 300],
  ['textLength="300"', 300],
] as const) {
  test(`래스터 잉크 폭이 textLength 를 따른다: ${attrs}`, async () => {
    const natural = await rasterizeSvg(svg(""), 400, 60)
    const nat = await inkWidth(natural.png, natural.scale)
    const a = await rasterizeSvg(svg(attrs), 400, 60)
    const b = await rasterizePageSvg(svg(attrs), 400, 60)
    for (const [png, scale] of [[a.png, a.scale], [b.data, b.scale]] as const) {
      const w = await inkWidth(png, scale)
      // 글꼴 원래 폭(맑은 고딕 20pt 약 145)과 뚜렷이 다르고 textLength 가까이(끝 글자 잉크는 글꼴 폭이라 몇 % 오차)
      assert.ok(w / want > 0.85 && w / want < 1.15, `잉크 ${w.toFixed(1)} / textLength ${want} (원래 폭 ${nat.toFixed(1)})`)
    }
  })
}

for (const len of [300, 100]) {
  test(`폭 맞춤 글의 밑줄은 textLength 끝까지 끊기지 않고 그 끝에서 멈춘다: ${len}`, async () => {
    // librsvg 는 자리를 준 tspan 에 부모 글의 밑줄을 긋지 않고, tspan 밑줄은 그 글자 원래 폭까지만 긋는다
    const r = await rasterizeSvg(svg(`textLength="${len}" lengthAdjust="spacing" text-decoration="underline"`), 400, 60)
    const { data, info } = await sharp(r.png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    // 기준선(40) 아래 띠에 어두운 화소가 있는 열의 수
    const y0 = Math.round(41 * r.scale), y1 = Math.round(46 * r.scale)
    const cols = (from: number, to: number): [number, number] => {
      let hit = 0, all = 0
      for (let x = Math.round(from * r.scale); x < Math.round(to * r.scale); x++, all++) {
        for (let y = y0; y < y1; y++) if (data[(y * info.width + x) * info.channels] < 128) { hit++; break }
      }
      return [hit, all]
    }
    const [hit, all] = cols(12, 10 + len - 10)
    assert.ok(hit / all > 0.97, `밑줄 덮은 열 ${hit}/${all}`)
    assert.equal(cols(10 + len + 3, 400)[0], 0, "글 폭 끝 뒤에는 밑줄이 없다")
  })
}

test("폭 맞춤 글은 글자 묶음마다 자리를 주고 엔티티·옛한글 자모를 쪼개지 않는다", () => {
  const out = fitTextLength(`<svg><text x="10" y="40" font-size="20" font-weight="bold" textLength="80" lengthAdjust="spacing">A&amp;ᄒᆞᆫB</text></svg>`)
  assert.ok(!out.includes("textLength") && !out.includes("lengthAdjust"), out)
  assert.match(out, /^<svg><text y="40" font-size="20" font-weight="bold"><tspan x="10">A<\/tspan><tspan x="[\d.]+">&amp;<\/tspan><tspan x="[\d.]+">ᄒᆞᆫ<\/tspan><tspan x="[\d.]+">B<\/tspan><\/text><\/svg>$/, out)
  const xs = [...out.matchAll(/x="([\d.]+)"/g)].map(m => Number(m[1]))
  assert.ok(xs.every((x, i) => i === 0 || x > xs[i - 1]) && xs[3] < 90, `${xs}`)
})

test("글자 모양까지 맞춤(spacingAndGlyphs)은 가로 배율을 글 자기 좌표에 건다", () => {
  const out = fitTextLength(`<text x="10" y="40" font-size="20" transform="rotate(90 10 40)" textLength="30" lengthAdjust="spacingAndGlyphs">ABCD</text>`)
  assert.match(out, /^<text y="40" font-size="20" transform="rotate\(90 10 40\) matrix\(0\.\d+ 0 0 1 [\d.]+ 0\)"><tspan x="10">A<\/tspan>/, out)
})

test("폭 맞춤 없는 글·자리 목록 글은 그대로 둔다", () => {
  for (const s of [
    `<text x="10" y="40" font-size="20">ABCD</text>`,
    `<text x="10 20" y="40" font-size="20" textLength="30">ABCD</text>`,
    `<text x="10" y="40" font-size="20" textLength="30"><tspan>AB</tspan></text>`,
  ]) assert.equal(fitTextLength(s), s)
})
