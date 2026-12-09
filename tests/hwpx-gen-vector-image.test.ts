/**
 * 생성 HWPX 의 EMF·WMF 그림: 래스터만 알아봐서 EMF 를 버리고 그 자리에 대체 글 "image" 를 적었다(PPTX 를 한글로 바꾼 문서,
 * 같은 EMF 를 쓴 19곳). 한컴 저장본처럼 media-type image/emf·image/wmf 로 넣고 머리의 실제 크기로 놓는다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"

/** EMF 머리만 (EMR_HEADER, rclFrame 0.01mm, 서명 " EMF") */
function emf(wMm100: number, hMm100: number): Uint8Array {
  const b = new Uint8Array(108)
  const dv = new DataView(b.buffer)
  dv.setUint32(0, 1, true); dv.setUint32(4, 108, true)
  dv.setInt32(24, 0, true); dv.setInt32(28, 0, true); dv.setInt32(32, wMm100, true); dv.setInt32(36, hMm100, true)
  b.set([0x20, 0x45, 0x4d, 0x46], 40)
  return b
}
/** 꾸민 WMF 머리 (인치당 1440 단위) */
function wmf(w: number, h: number): Uint8Array {
  const b = new Uint8Array(40)
  const dv = new DataView(b.buffer)
  b.set([0xd7, 0xcd, 0xc6, 0x9a], 0)
  dv.setInt16(10, w, true); dv.setInt16(12, h, true); dv.setUint16(14, 1440, true)
  return b
}

describe("생성 HWPX 의 EMF·WMF 그림", () => {
  it("그림으로 넣고 media-type·크기를 머리대로", async () => {
    const md = "앞 글\n\n![image](image_001.emf)\n\n가운데\n\n![image](image_002.wmf)\n\n뒤 글"
    const zip = await JSZip.loadAsync(await markdownToHwpx(md, { images: { "image_001.emf": emf(5000, 2500), "image_002.wmf": wmf(1440, 720) } }))
    const names = Object.keys(zip.files).filter(n => n.startsWith("BinData/") && !zip.files[n].dir)
    assert.deepEqual(names.map(n => n.split(".").pop()).sort(), ["emf", "wmf"])
    const hpf = await zip.file("Contents/content.hpf")!.async("string")
    assert.match(hpf, /\.emf" media-type="image\/emf"/)
    assert.match(hpf, /\.wmf" media-type="image\/wmf"/)
    const sec = await zip.file("Contents/section0.xml")!.async("string")
    assert.ok(!/>image</.test(sec), "대체 글이 남으면 안 된다")
    // 50mm × 25mm = 14173 × 7087 HU, 1in × 0.5in = 7200 × 3600 HU
    assert.match(sec, /<hp:curSz width="14173" height="7087"\/>/)
    assert.match(sec, /<hp:curSz width="7200" height="3600"\/>/)
  })
})
