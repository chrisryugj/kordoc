/**
 * 53차 리뷰 L1: HWPX 그림 교체가 content.hpf 항목 id 를 정규식에 그대로 넣어 id "img(1" 이면 patchHwpx 가 SyntaxError 로 죽었다.
 * id 는 글자 그대로 찾고, 교체 단계에서 난 예외는 그 그림만 건너뜀으로 알린다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { deflateSync } from "zlib"
import JSZip from "jszip"
import { markdownToHwpx, parse, patchHwpx } from "../src/index.js"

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

/** 그림 하나 든 문서의 그림 항목 id 를 바꾼다 (content.hpf 와 본문 참조) */
async function docWithImageId(id: string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await markdownToHwpx("첫 문단\n\n![image](a.png)\n\n끝 문단\n", { images: { "a.png": png(4, 2) } }))
  const hpf = await zip.file("Contents/content.hpf")!.async("string")
  zip.file("Contents/content.hpf", hpf.replace(`<opf:item id="a" `, `<opf:item id="${id}" `))
  const sec = await zip.file("Contents/section0.xml")!.async("string")
  zip.file("Contents/section0.xml", sec.replace(`binaryItemIDRef="a"`, `binaryItemIDRef="${id}"`))
  return new Uint8Array(await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" }))
}

async function swapEdit(u8: Uint8Array): Promise<string> {
  const base = await parse(u8)
  assert.ok(base.success)
  const name = base.markdown.match(/!\[image\]\(([^)]+)\)/)![1]
  return base.markdown.replace(`(${name})`, "(new.png)")
}

describe("그림 교체는 항목 id 를 글자 그대로 찾는다 (53차 L1)", () => {
  for (const id of ["img(1", "a.b*", "x[1]+?"]) {
    it(`id "${id}" 인 그림도 바꾼다`, async () => {
      const u8 = await docWithImageId(id)
      const r = await patchHwpx(u8, await swapEdit(u8), { images: { "new.png": png(6, 3) } })
      assert.ok(r.success, r.error)
      assert.equal(r.applied, 1, JSON.stringify(r.skipped))
      const sec = await (await JSZip.loadAsync(r.data!)).file("Contents/section0.xml")!.async("string")
      assert.ok(sec.includes(`<hp:imgDim dimwidth="${6 * 75}" dimheight="${3 * 75}"/>`))
    })
  }

  it("교체 단계에서 난 예외는 그 그림만 건너뛰고 나머지 편집은 적용한다", async () => {
    const u8 = await docWithImageId("a")
    const edited = (await swapEdit(u8)).replace("끝 문단", "끝 문단 고침")
    // 새 그림을 주는 쪽이 읽을 때 예외를 던지는 값을 돌려준다 (await 가 보는 then 만 통과)
    const bad = new Proxy(new Uint8Array(8), { get(_, k) { if (k === "then") return undefined; throw new Error("읽기 실패") } })
    const r = await patchHwpx(u8, edited, { images: () => bad })
    assert.ok(r.success, r.error)
    assert.equal(r.applied, 1)
    assert.equal(r.skipped.length, 1)
    assert.match(r.skipped[0].reason, /그림 교체/)
    const again = await parse(r.data!)
    assert.ok(again.success && again.markdown.includes("끝 문단 고침"))
  })
})
