/**
 * 큰 그림이 든 쪽의 PNG·JPEG 래스터. 쪽 SVG 는 그림을 data URI 로 싣는데, XML 읽기의 기본 한도(속성 하나 10MB)를 넘는 그림이
 * 하나만 있어도 쪽 전체가 "문서 처리 중 오류" 로 끝났다(1.5MB 넘는 실문서 HWPX 133건 가운데 21건).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import sharp from "sharp"
import { rasterizePageSvg, rasterizeSvg } from "../src/render/rasterize.js"

const W = 1800, H = 1600
const noise = await sharp(randomBytes(W * H * 3), { raw: { width: W, height: H, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer()
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100pt" height="100pt"><rect width="100" height="100" fill="#fff"/>` +
  `<image x="0" y="0" width="50" height="100" preserveAspectRatio="none" href="data:image/png;base64,${noise.toString("base64")}"/></svg>`

/** 그림 자리(왼쪽 절반)는 잡음이라 흰색이 아니고 오른쪽 절반은 흰색이다 */
async function assertDrawn(data: Buffer): Promise<void> {
  const { data: px, info } = await sharp(data).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const mean = (x: number) => {
    let s = 0
    for (let y = 0; y < info.height; y++) s += px[(y * info.width + x) * info.channels]
    return s / info.height
  }
  assert.ok(mean(Math.floor(info.width / 4)) < 200, "그림이 그려져야 한다")
  assert.ok(mean(Math.floor(info.width * 3 / 4)) > 250, "그림 밖은 흰색")
}

test("10MB 를 넘는 그림이 든 쪽도 래스터한다", async () => {
  assert.ok(svg.length > 10_500_000, `${svg.length}`)
  await assertDrawn((await rasterizeSvg(svg, 100, 100)).png)
  await assertDrawn((await rasterizePageSvg(svg, 100, 100)).data)
  await assertDrawn((await rasterizePageSvg(svg, 100, 100, { format: "jpeg" })).data)
})

test("DOCTYPE 이 든 SVG 는 엔티티 확장 한도를 그대로 둔다", async () => {
  const ents = Array.from({ length: 9 }, (_, i) => `<!ENTITY e${i + 1} "${`&e${i};`.repeat(10)}">`).join("")
  const bomb = `<!DOCTYPE svg [<!ENTITY e0 "xxxxxxxxxx">${ents}]><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="10pt" height="10pt"><text>&e9;</text></svg>`
  await assert.rejects(rasterizeSvg(bomb, 10, 10))
})
