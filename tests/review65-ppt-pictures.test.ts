/** 65회차: .ppt 그림 스트림 때문에 글까지 잃던 것, 작은 파일로 그림을 되풀이해 풀던 것 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { cat, deck, fbse, fopt, rec, shape, textBox, u8, type Slide } from "./review65-ppt-build.js"

/** pib(1부터)를 보이는 그림 도형 */
const picture = (pib: number) => shape({ fopt: fopt([0x4104, pib]) })
/** JPEG BLIP: UID 16바이트 + tag + 데이터 */
const jpeg = (size: number) => rec(0xf01d, cat(Buffer.alloc(16, 1), u8(0xff, 0xff, 0xd8, 0xff, 0xe0), Buffer.alloc(size)), 0, 0x46a)

describe("PPT 그림 스트림(Pictures)이 크거나 깨진 파일", () => {
  it("그림 합계가 100MB 를 넘어도 글과 그림을 낸다: 종전엔 images: false 여도 문서 전체가 실패했다", async () => {
    const photo = jpeg(52 * 1024 * 1024)
    const slides: Slide[] = [0, 1].map(i => ({ shapes: [textBox(`현장 사진 ${i + 1}`), picture(i + 1)] }))
    const file = deck(slides, { bstore: [fbse(5, 0), fbse(5, photo.length)], pictures: cat(photo, photo) })
    for (const images of [true, false]) {
      const r = await parse(file, { images })
      assert.ok(r.success, r.success ? "" : r.error)
      assert.equal(r.markdown, "현장 사진 1\n\n\n![image](image_001.jpg)\n\n현장 사진 2\n\n\n![image](image_002.jpg)")
      assert.equal(r.warnings, undefined)
      assert.deepEqual((r.images ?? []).map(i => i.data.length), images ? [photo.length - 25, photo.length - 25] : [])
    }
  })

  it("디렉터리에 적힌 그림 스트림 크기가 파일보다 크면(손상) 그림만 건너뛰고 경고", async () => {
    const file = deck([{ shapes: [textBox("본문"), picture(1)] }], { bstore: [fbse(5, 0)], pictures: jpeg(8000) })
    const bytes = Buffer.from(file)
    const name = Buffer.from("Pictures\0", "utf16le")
    bytes.writeUInt32LE(0x7fffffff, bytes.indexOf(name) + 120)
    const r = await parse(file)
    assert.ok(r.success, r.success ? "" : r.error)
    assert.equal(r.markdown, "본문")
    assert.deepEqual(r.warnings?.map(w => [w.page, w.code]), [[1, "SKIPPED_IMAGE"]])
  })

  it("뒤가 잘려 적힌 크기가 남은 파일보다 큰 본문 스트림은 종전처럼 있는 데까지 읽는다", async () => {
    const body = "본문".repeat(2000)
    const bytes = Buffer.from(deck([{ shapes: [textBox(body)] }]))
    bytes.writeUInt32LE(bytes.length + 5000, bytes.indexOf(Buffer.from("PowerPoint Document\0", "utf16le")) + 120)
    const r = await parse(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer)
    assert.ok(r.success, r.success ? "" : r.error)
    assert.equal(r.markdown, body)
  })
})
