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

/** 38700 × 5400 그림 상자에 WMF(창 1000 × 500) 하나 — imgDim·imgClip 을 받아 첫 쪽 SVG */
async function picPage(dim: [number, number], clip: [number, number, number, number]): Promise<string> {
  const JSZip = (await import("jszip")).default
  const { markdownToHwpx } = await import("../src/hwpx/generator.js")
  const { renderHwpxPages } = await import("../src/render/index.js")
  const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
  const sec = (await zip.file("Contents/section0.xml")!.async("string")).replace("<hp:t>본문</hp:t>",
    `<hp:pic id="1" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES"><hp:offset x="0" y="0"/><hp:orgSz width="38700" height="5400"/><hp:curSz width="38700" height="5400"/>` +
    `<hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="38700" y="0"/><hc:pt2 x="38700" y="5400"/><hc:pt3 x="0" y="5400"/></hp:imgRect><hp:imgClip left="${clip[0]}" right="${clip[2]}" top="${clip[1]}" bottom="${clip[3]}"/><hp:imgDim dimwidth="${dim[0]}" dimheight="${dim[1]}"/>` +
    `<hc:img binaryItemIDRef="image1" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:sz width="38700" widthRelTo="ABSOLUTE" height="5400" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`)
  zip.file("Contents/section0.xml", sec)
  zip.file("BinData/image1.wmf", data)
  const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
  return r.pageSvgs.get(1)!
}

describe("render: 문서 속 WMF 그림의 자르기 상자", () => {
  const whole = /<use href="#bin\d+" x="[\d.]+" y="[\d.]+" width="387" height="54"\/>/
  it("SVG 로 싣고, imgDim 없이 15000 × 15000 상자면 그림 전체(hwpspec 표본: 내용 38700 × 5400, 한컴 PDF 는 그림 전체)", async () => {
    const svg = await picPage([0, 0], [0, 0, 15000, 15000])
    assert.match(svg, /data:image\/svg\+xml;base64,/)
    assert.match(svg, whole)
    assert.doesNotMatch(svg, /viewBox="0 0 150 150"/)
  })

  it("imgDim 없는 WMF 의 15000 공간 자르기는 그 공간에서 자른다(hwpspec 그림 45: 위 2450 을 잘라 한컴 PDF 도형 위치와 0.2pt 안)", async () => {
    const svg = await picPage([0, 0], [0, 2450, 15000, 15000])
    assert.match(svg, /viewBox="0 24.5 150 125.5" preserveAspectRatio="none"><use href="#bin\d+" x="0" y="0" width="150" height="150"\/>/)
  })

  it("imgDim 없이 상자가 WMF 제 크기(창 × 75)면 제 크기 공간이다(오른쪽·아래가 끝, 위 자르기만)", async () => {
    assert.match(await picPage([0, 0], [0, 0, 75000, 37500]), whole)
    assert.match(await picPage([0, 0], [0, 400, 75000, 37500]), /viewBox="0 4 750 371" preserveAspectRatio="none"><use href="#bin\d+" x="0" y="0" width="750" height="375"\/>/)
  })

  it("imgDim 이 있으면 그 공간에서 자른다(156782343 화살표: 15000 공간 좌우를 잘라 한컴 PDF 그림 범위와 0.2pt 안)", async () => {
    const svg = await picPage([15000, 15000], [702, 0, 14322, 15000])
    assert.match(svg, /viewBox="7.02 0 136.2 150" preserveAspectRatio="none"><use href="#bin\d+" x="0" y="0" width="150" height="150"\/>/)
  })
})

describe("render: WMF 안 비트맵", () => {
  /** 2×1 24비트 DIB(왼쪽·오른쪽 BGR)를 래스터 연산 rop 으로 (0,0) 에 100 × 50 으로 늘여 찍는 DIBSTRETCHBLT 한 레코드 WMF */
  const dibWmf = (rop: number, left = [255, 255, 255], right = [0, 0, 255]): Uint8Array => {
    const dib = new Uint8Array(40 + 8), dv = new DataView(dib.buffer)
    dv.setUint32(0, 40, true); dv.setInt32(4, 2, true); dv.setInt32(8, 1, true); dv.setUint16(12, 1, true); dv.setUint16(14, 24, true)
    dib.set([...left, ...right, 0, 0], 40) // 줄 끝 4바이트 맞춤 2바이트
    const head = new Uint8Array(20), hv = new DataView(head.buffer)
    hv.setUint32(0, rop, true); hv.setInt16(4, 1, true); hv.setInt16(6, 2, true); hv.setInt16(12, 50, true); hv.setInt16(14, 100, true)
    const body = new Uint8Array(head.length + dib.length); body.set(head); body.set(dib, head.length)
    return wmf([rec(0x020b, [0, 0]), rec(0x020c, [50, 100]), rec(0x0b41, body)])
  }
  /** SVG 안 첫 PNG data URI 의 RGBA 화소(필터 없음 스캔라인) */
  const pngPixels = async (svg: string): Promise<number[]> => {
    const m = /href="data:image\/png;base64,([^"]+)"/.exec(svg)
    assert.ok(m, svg.slice(0, 300))
    const png = Buffer.from(m[1], "base64"), { inflateSync } = await import("node:zlib")
    const chunks: Buffer[] = []
    for (let o = 8; o < png.length;) { const n = png.readUInt32BE(o), t = png.toString("latin1", o + 4, o + 8); if (t === "IDAT") chunks.push(png.subarray(o + 8, o + 8 + n)); o += 12 + n }
    return [...inflateSync(Buffer.concat(chunks)).subarray(1, 9)]
  }

  it("PNG 로 싣고, SRCAND 로 찍는 비트맵의 흰 화소는 투명이다(마스크 두 장으로 투명 그림을 찍는 도표, rhwp 156793334 한컴 PDF 5쪽 원·막대 도표)", async () => {
    assert.deepEqual(await pngPixels(wmfToSvg(dibWmf(0x008800c6))!), [255, 255, 255, 0, 255, 0, 0, 255])
  })

  it("SRCPAINT 로 찍는 비트맵은 검정 화소가 투명, SRCCOPY 는 그대로", async () => {
    assert.deepEqual(await pngPixels(wmfToSvg(dibWmf(0x00ee0086, [0, 0, 0], [255, 255, 255]))!), [0, 0, 0, 0, 255, 255, 255, 255])
    assert.deepEqual(await pngPixels(wmfToSvg(dibWmf(0x00cc0020))!), [255, 255, 255, 255, 255, 0, 0, 255])
  })
})
