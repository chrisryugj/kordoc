/** BMP→PNG 트랜스코드 + 마크다운 이미지 인라인 단위 테스트 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { inflateSync } from "node:zlib"
import { bmpToPng, bmpToRgba, createImageInliner, encodeEditedPng, encodePng, inlineImagesIntoMarkdown, newPixelBudget } from "../src/image/transcode.js"

/** 24bpp BI_RGB(bottom-up) BMP 합성 — pixelsTopDown 은 [r,g,b] 배열(행 우선, 0행=최상단) */
function makeBmp24(width: number, height: number, pixelsTopDown: number[][]): Uint8Array {
  const rowStride = (width * 3 + 3) & ~3
  const pixelDataSize = rowStride * height
  const fileSize = 54 + pixelDataSize
  const buf = Buffer.alloc(fileSize)
  buf[0] = 0x42
  buf[1] = 0x4d // "BM"
  buf.writeUInt32LE(fileSize, 2)
  buf.writeUInt32LE(54, 10) // bfOffBits
  buf.writeUInt32LE(40, 14) // biSize (BITMAPINFOHEADER)
  buf.writeInt32LE(width, 18)
  buf.writeInt32LE(height, 22) // 양수 = bottom-up
  buf.writeUInt16LE(1, 26) // biPlanes
  buf.writeUInt16LE(24, 28) // biBitCount
  buf.writeUInt32LE(0, 30) // biCompression = BI_RGB
  buf.writeUInt32LE(pixelDataSize, 34)
  // bottom-up: 저장 첫 행 = 이미지 최하단 행
  for (let y = 0; y < height; y++) {
    const imgRow = height - 1 - y
    let off = 54 + y * rowStride
    for (let x = 0; x < width; x++) {
      const [r, g, b] = pixelsTopDown[imgRow * width + x]
      buf[off] = b // BMP 는 BGR 순
      buf[off + 1] = g
      buf[off + 2] = r
      off += 3
    }
  }
  return new Uint8Array(buf)
}

/** PNG 에서 IDAT 청크들을 이어붙여 zlib inflate → raw 스캔라인 */
function inflateIdat(png: Uint8Array): Buffer {
  const buf = Buffer.from(png)
  const parts: Buffer[] = []
  let off = 8 // 시그니처 이후
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.toString("ascii", off + 4, off + 8)
    if (type === "IDAT") parts.push(buf.subarray(off + 8, off + 8 + len))
    if (type === "IEND") break
    off += 12 + len
  }
  return inflateSync(Buffer.concat(parts))
}

describe("encodeEditedPng", () => {
  it("행 사이 변화가 작은 보정본은 투명도까지 무손실로 압축하고 원본은 그대로 둔다", () => {
    const width = 257, height = 259, stride = width * 4
    const data = new Uint8Array(stride * height)
    let seed = 1
    for (let i = 0; i < data.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      data[i] = i < stride ? seed >>> 24 : data[i - stride] + (seed >>> 30) - 2
    }
    const original = data.slice()
    const expected = data.slice()
    expected[0] = expected[expected.length - 1] = 0
    const png = encodeEditedPng(width, height, copy => {
      const pixels = copy(data)
      pixels[0] = pixels[pixels.length - 1] = 0
      return pixels
    })
    const raw = inflateIdat(png)
    assert.ok(png.length < encodePng(width, height, expected).length)
    const restored = new Uint8Array(data.length)
    for (let y = 0; y < height; y++) {
      const p = y * (stride + 1)
      assert.equal(raw[p], y === 0 ? 0 : 2)
      for (let x = 0; x < stride; x++) {
        restored[y * stride + x] = raw[p + 1 + x] + (y ? restored[(y - 1) * stride + x] : 0)
      }
    }
    assert.deepEqual(restored, expected)
    assert.deepEqual(data, original)
    assert.deepEqual(encodeEditedPng(width, height, () => data), encodePng(width, height, data))
  })

  it("단색이나 한 줄짜리 보정본은 기존 PNG 결과와 같다", () => {
    for (const [w, h] of [[256, 256], [9000, 1], [1, 1]]) {
      const pixels = new Uint8Array(w * h * 4).fill(255)
      assert.deepEqual(encodeEditedPng(w, h, copy => copy(pixels)), encodePng(w, h, pixels))
    }
  })
})

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

describe("bmpToPng", () => {
  // 이미지(top-down): [빨강, 초록 / 파랑, 흰색]
  const RED = [255, 0, 0]
  const GREEN = [0, 255, 0]
  const BLUE = [0, 0, 255]
  const WHITE = [255, 255, 255]

  it("2×2 24bpp bottom-up BMP → 유효 PNG, IDAT 가 기대 RGBA 스캔라인으로 복원된다", () => {
    const bmp = makeBmp24(2, 2, [RED, GREEN, BLUE, WHITE])
    const png = bmpToPng(bmp)
    assert.ok(png, "지원 BMP 는 non-null 이어야 함")

    // PNG 시그니처
    assert.deepEqual([...png!.subarray(0, 8)], PNG_SIG)

    // IHDR: 2×2, depth 8, colorType 6(RGBA)
    const b = Buffer.from(png!)
    assert.equal(b.readUInt32BE(16), 2, "IHDR width")
    assert.equal(b.readUInt32BE(20), 2, "IHDR height")
    assert.equal(b[24], 8, "bit depth")
    assert.equal(b[25], 6, "color type RGBA")

    // 스캔라인 복원 — 각 행 앞에 필터 바이트 0, BGR→RGB + bottom-up 뒤집힘 검증
    const raw = inflateIdat(png!)
    assert.equal(raw.length, 2 * (2 * 4 + 1), "raw = height*(width*4 + 1 필터)")
    // scanline 0 (top): 빨강, 초록
    assert.equal(raw[0], 0, "필터 바이트 0")
    assert.deepEqual([...raw.subarray(1, 5)], [255, 0, 0, 255], "(0,0) 빨강 RGBA")
    assert.deepEqual([...raw.subarray(5, 9)], [0, 255, 0, 255], "(1,0) 초록 RGBA")
    // scanline 1 (bottom): 파랑, 흰색
    assert.equal(raw[9], 0, "필터 바이트 0")
    assert.deepEqual([...raw.subarray(10, 14)], [0, 0, 255, 255], "(0,1) 파랑 RGBA")
    assert.deepEqual([...raw.subarray(14, 18)], [255, 255, 255, 255], "(1,1) 흰색 RGBA")
  })

  it("미지원/깨진 입력은 null 을 반환한다", () => {
    assert.equal(bmpToPng(new Uint8Array([1, 2, 3])), null, "너무 짧음")
    assert.equal(bmpToPng(new Uint8Array(54)), null, "'BM' 시그니처 아님")
    // 유효 헤더지만 BI_JPEG(JPEG 를 담은 BMP) → 미지원
    const jpeg = Buffer.from(makeBmp24(2, 2, [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]]))
    jpeg.writeUInt32LE(4, 30) // biCompression = BI_JPEG
    assert.equal(bmpToPng(new Uint8Array(jpeg)), null, "BI_JPEG 미지원")
  })

  it("팔레트(1·8비트)·RLE8·16비트 BITFIELDS 를 읽는다", () => {
    const RED = [255, 0, 0, 255], GREEN = [0, 255, 0, 255], BLUE = [0, 0, 255, 255], WHITE = [255, 255, 255, 255], BLACK = [0, 0, 0, 255]
    const pal = (colors: number[][]) => colors.flatMap(([r, g, b]) => [b, g, r, 0])
    // 54바이트 헤더 + (BITFIELDS 마스크) + 팔레트 + 픽셀. 픽셀은 아래 줄부터
    const make = (width: number, height: number, bits: number, compression: number, extra: number[], pixels: number[]) => {
      const off = 54 + extra.length
      const buf = Buffer.alloc(off + pixels.length)
      buf.write("BM", 0, "latin1")
      buf.writeUInt32LE(buf.length, 2)
      buf.writeUInt32LE(off, 10)
      buf.writeUInt32LE(40, 14)
      buf.writeInt32LE(width, 18)
      buf.writeInt32LE(height, 22)
      buf.writeUInt16LE(1, 26)
      buf.writeUInt16LE(bits, 28)
      buf.writeUInt32LE(compression, 30)
      Buffer.from(extra).copy(buf, 54)
      Buffer.from(pixels).copy(buf, off)
      return new Uint8Array(buf)
    }
    const rgba = (b: Uint8Array) => [...bmpToRgba(b)!.data]
    const colors = [RED, GREEN, BLUE, WHITE]
    // 8비트 2×2 — 줄마다 4바이트
    assert.deepEqual(rgba(make(2, 2, 8, 0, pal(colors), [2, 3, 0, 0, 0, 1, 0, 0])), [RED, GREEN, BLUE, WHITE].flat())
    // 1비트 2×1 — 0b01 = 검정·흰색
    assert.deepEqual(rgba(make(2, 1, 1, 0, pal([BLACK, WHITE]), [0b0100_0000, 0, 0, 0])), [BLACK, WHITE].flat())
    // RLE8 4×2 — 아래 줄: 파랑 4개, EOL / 위 줄: absolute 3개(빨강·초록·빨강, 2바이트 패딩) + 흰색 1개, EOB
    const rle = [4, 2, 0, 0, 0, 3, 0, 1, 0, 0, 1, 3, 0, 1]
    assert.deepEqual(rgba(make(4, 2, 8, 1, pal(colors), rle)), [RED, GREEN, RED, WHITE, BLUE, BLUE, BLUE, BLUE].flat())
    // 16비트 565 BITFIELDS 1×1 — 0xF800 = 빨강
    const masks = [0x00, 0xf8, 0, 0, 0xe0, 0x07, 0, 0, 0x1f, 0, 0, 0]
    assert.deepEqual(rgba(make(1, 1, 16, 3, masks, [0x00, 0xf8, 0, 0])), RED)
  })

  it("W×H 가 픽셀 상한(36MP)을 넘으면 할당 전에 null 을 반환한다", () => {
    // 54바이트 헤더만 만들고 거대한 폭·높이를 '주장'한다 — 실제 픽셀 데이터는 없다.
    // 각 변(20000)은 MAX_DIM(0x7fff=32767) 이하이므로 변별 상한은 통과하지만
    // 곱(4억 픽셀)이 36MP 를 크게 초과 → rgba/raw 할당·deflate 이전에 차단되어야 한다.
    // (구현이 픽셀 검사를 stride/잘림 검사보다 앞에 두므로, null 은 픽셀 상한에 의한 것이다.)
    const buf = Buffer.alloc(54)
    buf[0] = 0x42
    buf[1] = 0x4d // "BM"
    buf.writeUInt32LE(54, 10) // bfOffBits
    buf.writeUInt32LE(40, 14) // biSize (BITMAPINFOHEADER)
    buf.writeInt32LE(20000, 18) // width  (≤ MAX_DIM)
    buf.writeInt32LE(20000, 22) // height (≤ MAX_DIM) → 20000×20000 = 4억 픽셀
    buf.writeUInt16LE(1, 26) // biPlanes
    buf.writeUInt16LE(24, 28) // biBitCount = 24
    buf.writeUInt32LE(0, 30) // biCompression = BI_RGB
    assert.equal(bmpToPng(new Uint8Array(buf)), null, "픽셀 상한 초과는 null")
  })

  it("MAX_DIM 이하이면서 픽셀 상한 이하인 헤더는 픽셀 검사에서 걸리지 않는다", () => {
    // 정상 크기 이미지는 픽셀 상한과 무관하게 통과해야 한다 (거짓 양성 방지 회귀).
    const bmp = makeBmp24(2, 2, [[10, 20, 30], [40, 50, 60], [70, 80, 90], [100, 110, 120]])
    assert.ok(bmpToPng(bmp), "정상 소형 이미지는 픽셀 상한에 걸리면 안 됨")
  })
})

describe("inlineImagesIntoMarkdown", () => {
  const bmp = makeBmp24(2, 2, [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]])
  const img = { filename: "foo.bmp", data: bmp, mimeType: "image/bmp" }

  it("![image](foo.bmp) 를 data:image/png data URI 로 치환한다", () => {
    const out = inlineImagesIntoMarkdown("앞\n![image](foo.bmp)\n뒤", [img])
    assert.match(out, /!\[image\]\(data:image\/png;base64,[A-Za-z0-9+/=]+\)/)
    assert.ok(!out.includes("![image](foo.bmp)"), "원본 파일 참조는 남지 않아야 함")
    assert.ok(out.includes("앞") && out.includes("뒤"), "주변 텍스트는 보존")
  })

  it("images/ 접두사 참조도 치환한다", () => {
    const out = inlineImagesIntoMarkdown("![image](images/foo.bmp)", [img])
    assert.match(out, /!\[image\]\(data:image\/png;base64,/)
    assert.ok(!out.includes("images/foo.bmp"))
  })

  it("이미지 참조가 없는 텍스트는 그대로 둔다", () => {
    const text = "이미지 참조가 전혀 없는 문서\n일반 텍스트"
    assert.equal(inlineImagesIntoMarkdown(text, [img]), text)
  })

  it("쪽과 청크는 문서 화소 예산으로 남긴 원본 BMP 를 다시 풀지 않는다", () => {
    const budget = newPixelBudget()
    budget.left = 0
    const ref = "![image](foo.bmp)"
    const markdown = inlineImagesIntoMarkdown(ref, [img], { budget })
    assert.match(markdown, /data:image\/bmp;/)
    assert.equal(createImageInliner([img])(ref), markdown)
  })

  it("compress:false 는 트랜스코딩 없이 원본 image/bmp 로 인라인한다", () => {
    const out = inlineImagesIntoMarkdown("![image](foo.bmp)", [img], { compress: false })
    assert.match(out, /!\[image\]\(data:image\/bmp;base64,[A-Za-z0-9+/=]+\)/)
    assert.ok(!out.includes("data:image/png"), "BMP 변환이 일어나면 안 됨")
    // base64 가 원본 BMP 바이트와 일치하는지 확인
    const b64 = out.match(/data:image\/bmp;base64,([A-Za-z0-9+/=]+)/)![1]
    assert.deepEqual(new Uint8Array(Buffer.from(b64, "base64")), bmp)
  })

  it("병합/중첩 표 셀의 <img src> 참조도 인라인한다 (dangling 유실 방지)", () => {
    // table/builder.ts HTML 표 경로는 <img src="foo.bmp" alt="image"> 로 방출한다.
    // 이 형태를 안 바꾸면 CLI --inline-images 가 저장을 생략하면서 표 셀 이미지만 유실된다.
    const md = '<table><tr><td><img src="foo.bmp" alt="image"></td></tr></table>'
    const out = inlineImagesIntoMarkdown(md, [img])
    assert.match(out, /<img src="data:image\/png;base64,[A-Za-z0-9+/=]+" alt="image">/)
    assert.ok(!out.includes('src="foo.bmp"'), "표 셀 원본 참조가 남으면 안 됨")
    // images/ 접두사 변형도 동일 처리
    const out2 = inlineImagesIntoMarkdown('<img src="images/foo.bmp">', [img])
    assert.ok(!out2.includes("images/foo.bmp"))
    assert.match(out2, /src="data:image\/png;base64,/)
  })
})
