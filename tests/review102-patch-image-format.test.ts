// 102차: "kordoc 원본.hwpx --image-format png -o 뽑음.md" 로 뽑은 파일을 두고 다른 이름에 고쳐 쓴 편집본은 저장한 그림이 원본과 바이트가 달라(JPG → PNG)
// 이 문서의 그림으로 보지 않았다. 그림마다 건너뛰어 exit 2 와 대체본이 나왔다(실문서 14건 가운데 14건)
import { test } from "node:test"
import assert from "node:assert/strict"
import { convertImages, sameImage, toPng } from "../src/image/format.js"
import { encodePng } from "../src/image/transcode.js"
import { loadSharp } from "../src/image/webp.js"
import { unlinkSavedImages, linkSavedImages } from "../src/shared/write-result.js"

const pixels = (w: number, h: number, seed: number) => Uint8Array.from({ length: w * h * 4 }, (_, i) => (i % 4 === 3 ? 255 : (i * seed) % 251))
const png = (w: number, h: number, seed: number) => encodePng(w, h, pixels(w, h, seed))
/** 24비트 BMP (아래 줄부터) */
function bmp(w: number, h: number, seed: number): Uint8Array {
  const row = (w * 3 + 3) & ~3, out = Buffer.alloc(54 + row * h), px = pixels(w, h, seed)
  out.write("BM"); out.writeUInt32LE(out.length, 2); out.writeUInt32LE(54, 10); out.writeUInt32LE(40, 14); out.writeInt32LE(w, 18); out.writeInt32LE(h, 22); out.writeUInt16LE(1, 26); out.writeUInt16LE(24, 28)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let c = 0; c < 3; c++) out[54 + (h - 1 - y) * row + x * 3 + c] = px[(y * w + x) * 4 + 2 - c]
  return new Uint8Array(out)
}

test("sameImage: 바이트가 달라도 화소가 같으면 같은 그림, 크기나 화소가 다르면 다른 그림", async () => {
  const a = png(6, 4, 7)
  assert.ok(await sameImage(a, a.slice()))
  assert.ok(await sameImage(png(5, 3, 7), bmp(5, 3, 7)), "BMP 와 그것을 바꿔 저장한 PNG")
  assert.ok(!await sameImage(a, png(6, 4, 11)))
  assert.ok(!await sameImage(a, new TextEncoder().encode("그림이 아닌 글")))
  const flat = (w: number, h: number) => encodePng(w, h, new Uint8Array(w * h * 4).fill(255))
  assert.ok(!await sameImage(flat(2, 8), flat(4, 4)), "화소 값이 같아도 크기가 다름")
  const sharp = await loadSharp()
  if (!sharp) return
  const again = new Uint8Array(await sharp(Buffer.from(a)).png().toBuffer())
  assert.notDeepEqual(again, a)
  assert.ok(await sameImage(a, again), "다른 판이 저장한 PNG")
})

test("unlinkSavedImages: 그림 형식을 바꿔 뽑은 폴더도 원본과 같은 그림이면 이 문서의 폴더다", async () => {
  // 벡터 WMF 는 바꾸지 못해 그대로 나온다
  const wmf = Uint8Array.from([1, 0, 9, 0, 0, 3, 0, 0, 0, 0, 0, 0]), image = (filename: string, data: Uint8Array) => ({ filename, data, mimeType: "image/x" })
  const markdown = "![image](image_001.png)\n\n![image](image_002.wmf)", images = [image("image_001.png", (await toPng(bmp(5, 3, 7)))!), image("image_002.wmf", wmf)]
  const unlink = async (format: string, first: Uint8Array) => {
    const files: Record<string, Uint8Array> = { [`images/뽑음/image_001.${format}`]: first, "images/뽑음/image_002.wmf": wmf }
    return (await unlinkSavedImages(linkSavedImages(markdown.replace("png", format), "뽑음"), ["고침", "원본"], async () => ({ markdown, images }), async url => files[url])).markdown
  }
  for (const format of await loadSharp() ? ["png", "webp"] as const : ["png"] as const) {
    const saved = [image("image_001.bmp", bmp(5, 3, 7))], other = [image("image_001.bmp", bmp(5, 3, 11))]
    for (const list of [saved, other]) await convertImages([], list, format, [])
    assert.equal(saved[0].filename, `image_001.${format}`)
    assert.equal(await unlink(format, saved[0].data), markdown.replace("png", format))
    assert.match(await unlink(format, other[0].data), /images\/뽑음\/image_001/, "다른 문서의 그림이면 그대로")
  }
})
