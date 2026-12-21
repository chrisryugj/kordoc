/**
 * 벡터 WMF 그림을 SVG 로 바꿔 그린다 (코리아 보도자료 156776047 산업활동동향 한컴 PDF 3쪽 도표: 렌더는 WMF 를 못 그려 빈 자리였다).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { wmfToSvg, isWmf } from "../src/render/wmf-svg.js"
import { imageDataUri } from "../src/render/svg-content.js"

/** 레코드 하나: 크기(word) + 함수 번호 + 인자(int16 들, 또는 바이트) */
function rec(fn: number, args: number[] | Uint8Array): Uint8Array {
  const body = args instanceof Uint8Array ? args : new Uint8Array(new Int16Array(args).buffer)
  const pad = body.length % 2 ? 1 : 0
  const out = new Uint8Array(6 + body.length + pad), v = new DataView(out.buffer)
  v.setUint32(0, (6 + body.length + pad) / 2, true); v.setUint16(4, fn, true)
  out.set(body, 6)
  return out
}

function wmf(records: Uint8Array[]): Uint8Array {
  const head = new Uint8Array(18), v = new DataView(head.buffer)
  v.setUint16(0, 1, true); v.setUint16(2, 9, true); v.setUint16(4, 0x300, true); v.setUint16(10, 5, true)
  const all = [head, ...records, rec(0x0000, [])]
  const out = new Uint8Array(all.reduce((n, a) => n + a.length, 0))
  let o = 0
  for (const a of all) { out.set(a, o); o += a.length }
  return out
}

let data: Uint8Array
describe("render: 벡터 WMF → SVG", () => {
  // 창 0,0 ~ 1000×500, 빨간 펜으로 꺾은선, 글꼴 높이 −100 으로 "가A" (euc-kr B0A1 41)
  const font = new Uint8Array(50); const fv = new DataView(font.buffer)
  fv.setInt16(0, -100, true); fv.setInt16(8, 700, true); font[13] = 129
  const pen = new Uint8Array(10); const pv = new DataView(pen.buffer); pv.setInt16(2, 10, true); pen[6] = 0xff
  const text = new Uint8Array([...new Uint8Array(new Int16Array([200, 50, 3, 0]).buffer), 0xb0, 0xa1, 0x41, 0])
  data = wmf([
    rec(0x020b, [0, 0]), rec(0x020c, [500, 1000]),
    rec(0x02fa, pen), rec(0x012d, [0]),
    rec(0x0325, [3, 0, 0, 500, 250, 1000, 0]),
    rec(0x02fb, font), rec(0x012d, [1]), rec(0x012e, [24]),
    rec(0x0a32, text),
    // 파란 붓으로 PATBLT(PATCOPY 0x00F00021) — 높이 4·폭 100 을 (20, 10) 에
    rec(0x02fc, new Uint8Array([0, 0, 0, 0, 0xff, 0, 0, 0])), rec(0x012d, [2]), rec(0x061d, [0x0021, 0x00f0, 4, 100, 10, 20]),
  ])

  it("창 크기 viewBox 에 펜 색·굵기 꺾은선과 글(한글 풀이·굵기·기준선)을 그린다", () => {
    assert.ok(isWmf(data))
    const svg = wmfToSvg(data)!
    assert.match(svg, /viewBox="0 0 1000 500"/)
    assert.match(svg, /<polyline points="0,0 500,250 1000,0" fill="none" stroke="#ff0000" stroke-width="10"\/>/)
    assert.match(svg, /<text x="50" y="200" font-size="100"[^>]*font-weight="bold"[^>]*>가A<\/text>/)
    assert.match(svg, /<rect x="20" y="10" width="100" height="4" fill="#0000ff"\/>/)
  })

  it("그림 data URI 는 WMF 를 SVG 로 바꿔 싣는다", () => {
    assert.match(imageDataUri({ bytes: data, mime: "image/wmf" } as Parameters<typeof imageDataUri>[0]), /^data:image\/svg\+xml;base64,/)
  })
})

describe("render: 문서 속 WMF 그림", () => {
  it("SVG 로 싣고, 한글이 적은 자르기 상자(imgClip)는 쓰지 않고 그림 전체를 상자에 그린다", async () => {
    // hwpspec 표본: 내용 38700 × 5400 에 자르기 15000 × 15000 — 자르면 상자 왼쪽 일부만 늘여 그렸다(한컴 PDF 는 그림 전체)
    const JSZip = (await import("jszip")).default
    const { markdownToHwpx } = await import("../src/hwpx/generator.js")
    const { renderHwpxPages } = await import("../src/render/index.js")
    const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
    const sec = (await zip.file("Contents/section0.xml")!.async("string")).replace("<hp:t>본문</hp:t>",
      `<hp:pic id="1" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES"><hp:offset x="0" y="0"/><hp:orgSz width="38700" height="5400"/><hp:curSz width="38700" height="5400"/>` +
      `<hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="38700" y="0"/><hc:pt2 x="38700" y="5400"/><hc:pt3 x="0" y="5400"/></hp:imgRect><hp:imgClip left="0" right="15000" top="0" bottom="15000"/><hp:imgDim dimwidth="38700" dimheight="5400"/>` +
      `<hc:img binaryItemIDRef="image1" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:sz width="38700" widthRelTo="ABSOLUTE" height="5400" heightRelTo="ABSOLUTE" protect="0"/>` +
      `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`)
    zip.file("Contents/section0.xml", sec)
    zip.file("BinData/image1.wmf", data)
    const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
    const svg = r.pageSvgs.get(1)!
    assert.match(svg, /data:image\/svg\+xml;base64,/)
    assert.match(svg, /<use href="#bin\d+" x="[\d.]+" y="[\d.]+" width="387" height="54"\/>/)
    assert.doesNotMatch(svg, /viewBox="0 0 150 150"/)
  })
})
