/**
 * patch 그림 교체 (#271): 그림 경로만 바꾼 편집은 개체 틀을 두고 그림 데이터만 바꾼다 (본문 그림·표 칸 그림, HWPX·HWP)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { deflateSync } from "zlib"
import JSZip from "jszip"
import { markdownToHwpx, parse, patchHwpx, patchHwp, hwpxToHwp } from "../src/index.js"

function png(w: number, h: number): Uint8Array {
  const table = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c })
  const crc = (b: Buffer) => { let c = -1; for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0 }
  const chunk = (t: string, d: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(d.length)
    const body = Buffer.concat([Buffer.from(t), d])
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(body))
    return Buffer.concat([len, body, c])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  const raw = Buffer.alloc((w * 3 + 1) * h, 0x80)
  for (let y = 0; y < h; y++) raw[y * (w * 3 + 1)] = 0
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]))
}

/** 크기만 읽히는 최소 JPEG 머리 (SOF0) */
function jpg(w: number, h: number): Uint8Array {
  return new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9])
}

const MD = "# 제목\n\n첫 문단\n\n![image](a.png)\n\n| 구분 | 그림 |\n| --- | --- |\n| 가 | ![image](b.png) |\n\n끝 문단\n"
const makeHwpx = async () => new Uint8Array(await markdownToHwpx(MD, { images: { "a.png": png(4, 2), "b.png": png(2, 2) } }))
const ab = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer

describe("patch 그림 교체 (#271)", () => {
  it("HWPX: 본문 그림(형식 바뀜)·표 칸 그림을 바꾸고 글 편집도 같이 반영", async () => {
    const hwpx = await makeHwpx()
    const base = await parse(ab(hwpx))
    const [first, second] = [...base.markdown.matchAll(/!\[image\]\(([^)]+)\)/g)].map(m => m[1])
    const edited = base.markdown.replace(`(${first})`, "(new.jpg)").replace(`(${second})`, "(cell.png)").replace("끝 문단", "끝 문단 고침")
    const r = await patchHwpx(hwpx, edited, { images: { "new.jpg": jpg(10, 5), "cell.png": png(6, 3) } })
    assert.ok(r.success, r.error)
    assert.equal(r.applied, 3, JSON.stringify(r.skipped))
    assert.deepEqual(r.skipped, [])
    const z = await JSZip.loadAsync(r.data!)
    const hpf = await z.file("Contents/content.hpf")!.async("string")
    const jpgItem = hpf.match(/<opf:item[^>]*\.jpg"[^>]*>/)?.[0] ?? ""
    assert.match(jpgItem, /media-type="image\/jpeg"/)
    const bin = Object.keys(z.files).filter(n => n.startsWith("BinData/") && !z.files[n].dir)
    assert.equal(bin.length, 2, "파트 수 그대로(이름만 바뀜)")
    const sec = await z.file("Contents/section0.xml")!.async("string")
    assert.ok(sec.includes(`<hp:imgDim dimwidth="${10 * 75}" dimheight="${5 * 75}"/>`), "새 그림 크기")
    assert.ok(sec.includes(`<hp:imgClip left="0" right="${6 * 75}" top="0" bottom="${3 * 75}"/>`), "자르기 = 새 그림 전체")
    const again = await parse(ab(r.data!))
    assert.ok(again.markdown.includes("끝 문단 고침"))
    const mimes = (again.images ?? []).map(i => i.mimeType).sort()
    assert.deepEqual(mimes, ["image/jpeg", "image/png"])
    assert.equal(r.verification?.stats.changed ?? 0, 0, JSON.stringify(r.verification?.stats))
  })

  it("HWPX: 새 그림을 못 읽거나 형식을 모르면 원본 유지하고 건너뜀", async () => {
    const hwpx = await makeHwpx()
    const base = await parse(ab(hwpx))
    const first = base.markdown.match(/!\[image\]\(([^)]+)\)/)![1]
    const none = await patchHwpx(hwpx, base.markdown.replace(`(${first})`, "(missing.png)"))
    assert.equal(none.applied, 0)
    assert.match(none.skipped[0]?.reason ?? "", /새 그림 파일을 읽지 못함/)
    const bad = await patchHwpx(hwpx, base.markdown.replace(`(${first})`, "(x.webp)"), { images: { "x.webp": new Uint8Array([1, 2, 3, 4]) } })
    assert.equal(bad.applied, 0)
    assert.match(bad.skipped[0]?.reason ?? "", /PNG·JPG·GIF·BMP/)
  })

  it("HWPX: 같은 그림을 두 곳에서 쓰면 바꾸지 않음", async () => {
    const hwpx = new Uint8Array(await markdownToHwpx("# 제목\n\n![image](a.png)\n\n가운데\n\n![image](a.png)\n", { images: { "a.png": png(4, 2) } }))
    const base = await parse(ab(hwpx))
    const first = base.markdown.match(/!\[image\]\(([^)]+)\)/)![1]
    const r = await patchHwpx(hwpx, base.markdown.replace(`(${first})`, "(new.png)"), { images: { "new.png": png(3, 3) } })
    assert.equal(r.applied, 0)
    assert.match(r.skipped[0]?.reason ?? "", /여러 곳/)
  })

  it("HWP 5.x: 본문 그림(형식 바뀜)·표 칸 그림을 바꿈", async () => {
    const hwp = new Uint8Array(await hwpxToHwp(await makeHwpx()))
    const base = await parse(ab(hwp))
    const [first, second] = [...base.markdown.matchAll(/!\[image\]\(([^)]+)\)/g)].map(m => m[1])
    const edited = base.markdown.replace(`(${first})`, "(new.jpg)").replace(`(${second})`, "(cell.png)")
    const r = await patchHwp(hwp, edited, { images: { "new.jpg": jpg(10, 5), "cell.png": png(6, 3) } })
    assert.ok(r.success, r.error)
    assert.equal(r.applied, 2, JSON.stringify(r.skipped))
    const again = await parse(ab(r.data!))
    const got = (again.images ?? []).map(i => [i.mimeType, i.data.length]).sort()
    assert.deepEqual(got, [["image/jpeg", jpg(10, 5).length], ["image/png", png(6, 3).length]].sort())
    assert.equal(r.verification?.stats.changed ?? 0, 0, JSON.stringify(r.verification?.stats))
  })
})
