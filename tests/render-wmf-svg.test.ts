/**
 * 벡터 WMF 그림을 SVG 로 바꿔 그린다 (코리아 보도자료 156776047 산업활동동향 한컴 PDF 3쪽 도표: 렌더는 WMF 를 못 그려 빈 자리였다).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { wmfToSvg, isWmf, newWmfBudget } from "../src/render/wmf-svg.js"
import { drawableImage } from "../src/render/page-images.js"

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

  it("쪽에 싣는 그림 파일은 WMF 를 SVG 로 바꾼 것이다", () => {
    const { bytes, mime } = drawableImage({ bytes: data, mime: "image/wmf" })
    assert.equal(mime, "image/svg+xml")
    assert.match(Buffer.from(bytes).toString("utf8"), /viewBox="0 0 1000 500"/)
  })
})

/** 38700 × 5400 그림 상자에 WMF(창 1000 × 500) 하나 — imgDim·imgClip 을 받아 첫 쪽 SVG */
async function picPage(dim: [number, number], clip: [number, number, number, number], image = data, warnings?: string[]): Promise<string> {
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
  zip.file("BinData/image1.wmf", image)
  const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
  warnings?.push(...r.scene.warnings)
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

  it("zlib 4단계로 누른다: 네 색 잡음 비트맵을 채운 WMF 가 기본 단계로는 문서 상한에서 멈출 때까지 13.3초였다(4단계 2.3초)", () => {
    // zlib 머리 둘째 바이트의 위 두 비트가 단계 표시다: 2~5단계는 1, 6단계는 2
    assert.equal(Buffer.from(/image\/png;base64,([^"]+)/.exec(wmfToSvg(dibWmf(0x00cc0020))!)![1], "base64")[42] >> 6, 1)
  })
})

describe("render: WMF 글", () => {
  const setFont = (charset: number, face: number[] = []): Uint8Array[] => {
    const f = new Uint8Array(50), v = new DataView(f.buffer)
    v.setInt16(0, -20, true); f[13] = charset; f.set(face, 18)
    return [rec(0x02fb, f), rec(0x012d, [0])]
  }
  /** EXTTEXTOUT: (x, y) 에 바이트 글. dx 는 바이트마다 간격 */
  const text = (x: number, y: number, bytes: number[], dx: number[] = []): Uint8Array =>
    rec(0x0a32, new Uint8Array([...new Uint8Array(new Int16Array([y, x, bytes.length, 0]).buffer), ...bytes, ...(bytes.length % 2 ? [0] : []), ...new Uint8Array(new Int16Array(dx).buffer)]))
  const page = (records: Uint8Array[]): string => wmfToSvg(wmf([rec(0x020b, [0, 0]), rec(0x020c, [500, 1000]), rec(0x012e, [24]), ...records]))!
  const texts = (svg: string): string[][] => [...svg.matchAll(/<text x="([^"]*)" y="([^"]*)"[^>]*>([^<]*)<\/text>/g)].map(m => [m[1], m[2], m[3]])

  it("2바이트 글자의 두 바이트를 레코드 둘에 나눠 적은 글은 합쳐 앞 바이트 자리에 쓴다(코리아 보도자료 156775902 한컴 PDF 1·4쪽 도표의 세로 지역 이름)", () => {
    // "경기" = B0E6 B1E2, 둘째 바이트는 한 글자 아래 자리에 적혀 있다
    const svg = page([...setFont(129), text(95, 334, [0xb0]), text(95, 352, [0xe6]), text(95, 352, [0xb1]), text(95, 370, [0xe2])])
    assert.deepEqual(texts(svg), [["95", "334", "경"], ["95", "352", "기"]])
  })

  it("\"@\" 글꼴은 세로쓰기: 기준점이 첫 글자 위·세로 기준선이고 글자를 세워 아래로 쌓는다(같은 문서 한컴 PDF 4쪽: 글자 크기의 0.81 아래·0.2 왼쪽)", () => {
    // 글꼴 이름 "@굴림" = 40 B1BC B8B2
    const vertical = [0x40, 0xb1, 0xbc, 0xb8, 0xb2]
    const one = page([...setFont(129, vertical), text(95, 334, [0xb0]), text(95, 352, [0xe6])])
    assert.deepEqual(texts(one), [["91", "350.2", "경"]])
    assert.match(one, /font-family="'굴림',sans-serif"/)
    assert.deepEqual(texts(page([...setFont(129, vertical), text(100, 100, [0xb0, 0xe6, 0xb1, 0xe2], [22, 0, 22, 0])])), [["96 96", "116.2 138.2", "경기"]])
  })

  it("글꼴 문자 집합대로 글자를 푼다. 오른쪽에서 왼쪽으로 쓰는 글은 글자마다 자리를 적지 않는다(licbyl2 18137797 휴대용 특허증 한컴 PDF 표 머리 글)", () => {
    const arabic = [0xca, 0xd3, 0xcc, 0xed, 0xe1]
    assert.deepEqual(texts(page([...setFont(178), text(10, 20, arabic, [9, 9, 9, 9, 9])])), [["10", "20", "تسجيل"]])
    assert.deepEqual(texts(page([...setFont(204), text(10, 20, [0xc4, 0xe0], [9, 9])])), [["10 19", "20", "Да"]])
  })

  it("한 바이트 글꼴의 높은 글자는 간격 하나만 쓴다", () => {
    assert.deepEqual(texts(page([...setFont(2), text(0, 20, [0xb4, 0x41, 0x42], [7, 7, 7])])), [["0 7 14", "20", "´AB"]])
    assert.deepEqual(texts(page([...setFont(129), text(0, 20, [0xb0, 0xa1, 0x41], [7, 7, 7])])), [["0 14", "20", "가A"]])
  })

  it("제어 글자는 빼고(그대로 실으면 XML 이 깨져 그림이 통째로 빠진다) 뒤 글자 자리는 지킨다", () => {
    assert.deepEqual(texts(page([...setFont(0), text(10, 20, [0x41, 0x00, 0x01, 0x42], [10, 10, 10, 10])])), [["10 40", "20", "AB"]])
    assert.deepEqual(texts(page([...setFont(0), text(10, 20, [0x41, 0x00, 0x42])])), [["10", "20", "AB"]])
  })

  it("폭 0 인 \"?\" 는 그리지 않는다(문자 집합에 없는 폭 없는 글자를 바꿔 적은 것. rhwp 156793334 한컴 PDF 4쪽 도표 이름 \"소멸일자리\")", () => {
    assert.deepEqual(texts(page([...setFont(0), text(0, 20, [0x41, 0x3f, 0x42], [7, 0, 7])])), [["0 7", "20", "AB"]])
    assert.deepEqual(texts(page([...setFont(0), rec(0x0325, [2, 0, 0, 5, 5]), text(0, 20, [0x3f], [0])])), [])
    assert.deepEqual(texts(page([...setFont(0), text(0, 20, [0x41, 0x3f], [7, 7])])), [["0 7", "20", "A?"]])
  })

  it("현재 자리에 쓰는 글(TA_UPDATECP)은 쓴 폭만큼 현재 자리를 옮긴다([MS-WMF] TextAlignmentMode)", () => {
    const svg = page([...setFont(129), rec(0x012e, [1]), rec(0x0214, [30, 100]), text(0, 0, [0xb8, 0xf0, 0xbe, 0xe7], [6, 6, 6, 6]), text(0, 0, [0x20, 0x31], [6, 6])])
    assert.deepEqual(texts(svg).map(t => [t[0], t[2]]), [["100 112", "모양"], ["124 130", " 1"]])
  })
})

describe("render: WMF 호·부채꼴·활꼴", () => {
  const page = (fn: number, args: number[]): string => wmfToSvg(wmf([rec(0x020b, [0, 0]), rec(0x020c, [500, 1000]), rec(0x02fc, new Uint8Array([0, 0, 0, 0xff, 0, 0, 0, 0])), rec(0x012d, [0]), rec(fn, args)]))!
  // 상자 (0,0)~(200,100), 시작 반지름 오른쪽(200,50) → 끝 반지름 위(100,0): 반시계로 1/4
  const quarter = [0, 100, 50, 200, 100, 200, 0, 0]
  it("시작 반지름에서 끝 반지름까지 반시계로 그린다", () => {
    assert.match(page(0x0817, quarter), /<path d="M200,50 A100,50 0 0 0 100,0" fill="none"/)
    assert.match(page(0x081a, quarter), /<path d="M200,50 A100,50 0 0 0 100,0 L100,50 Z" fill="#00ff00"/)
    assert.match(page(0x0830, quarter), /<path d="M200,50 A100,50 0 0 0 100,0 Z" fill="#00ff00"/)
    // 끝과 시작을 바꾸면 3/4(큰 호)
    assert.match(page(0x081a, [50, 200, 0, 100, 100, 200, 0, 0]), /<path d="M100,0 A100,50 0 1 0 200,50 L100,50 Z"/)
  })
  it("시작과 끝이 같으면 타원 전체", () => {
    assert.match(page(0x081a, [50, 200, 50, 200, 100, 200, 0, 0]), /<ellipse cx="100" cy="50" rx="100" ry="50" fill="#00ff00"/)
  })
})

describe("render: WMF 무늬 붓", () => {
  it("무늬 붓을 고르면 앞 붓 색으로 칠하지 않는다(rhwp wmf_fill_shapes 한컴 PDF 2쪽: 앞 붓의 색이 아이콘을 덮었다)", () => {
    const blue = rec(0x02fc, new Uint8Array([0, 0, 0, 0, 0xff, 0, 0, 0])), rectAt = rec(0x041b, [50, 60, 10, 20])
    const svg = wmfToSvg(wmf([rec(0x020b, [0, 0]), rec(0x020c, [500, 1000]), blue, rec(0x012d, [0]), rectAt, rec(0x0142, new Uint8Array(48)), rec(0x012d, [1]), rectAt, rec(0x012d, [0]), rectAt]))!
    assert.deepEqual([...svg.matchAll(/<rect [^>]*?fill="([^"]+)"/g)].map(m => m[1]), ["#0000ff", "none", "#0000ff"])
  })

  const solid = (r: number, g: number, b: number): Uint8Array => rec(0x02fc, new Uint8Array([0, 0, r, g, b, 0, 0, 0]))
  /** 8 × 8 흑백 DIB 무늬 붓. 줄 바이트 여덟 개, 색 표 둘(BGR) */
  const pattern = (rows: number[], colors = [0, 0, 0, 0, 255, 255, 255, 0]): Uint8Array => {
    const body = new Uint8Array(4 + 40 + 8 + 32), v = new DataView(body.buffer)
    v.setUint16(0, 5, true); v.setUint32(4, 40, true); v.setInt32(8, 8, true); v.setInt32(12, 8, true); v.setUint16(16, 1, true); v.setUint16(18, 1, true)
    body.set(colors, 44); rows.forEach((r, k) => { body[52 + k * 4] = r })
    return rec(0x0142, body)
  }
  /** 비트맵 없는 DIBBITBLT: 붓만으로 하는 래스터 연산 */
  const blt = (rop: number, x: number, y: number, w: number, h: number): Uint8Array => rec(0x0940, [rop & 0xffff, rop >>> 16, 0, 0, 0, h, w, y, x])
  const PATINVERT = 0x5a0049, DPA = 0xa000c9
  const page = (...records: Uint8Array[]): string => wmfToSvg(wmf([rec(0x020b, [0, 0]), rec(0x020c, [500, 1000]), ...records]))!
  const shapes = (svg: string): string[] => [...svg.matchAll(/<(?:rect|polygon) [^>]*>/g)].map(m => m[0].replace(/ (?:fill-rule|stroke|stroke-width)="[^"]*"/g, ""))
  const half = [0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55, 0xaa, 0x55]

  it("뒤집기(PATINVERT)·검정 무늬 AND·다시 뒤집기로 적은 비치는 칠은 무늬의 검정 비율만큼 비치는 색이다(rhwp wmf_fill_shapes 한컴 PDF 2쪽 회색 바탕 217, 점 절반)", () => {
    const svg = page(solid(217, 217, 217), rec(0x012d, [0]), blt(PATINVERT, 10, 20, 300, 200), pattern(half), rec(0x012d, [1]), blt(DPA, 9, 19, 301, 201), rec(0x012d, [0]), blt(PATINVERT, 10, 20, 300, 200))
    assert.deepEqual(shapes(svg), [`<rect x="10" y="20" width="300" height="200" fill="#d9d9d9" fill-opacity="0.5"/>`])
  })
  it("같은 꼴을 다각형(SETROP2 R2_MASKPEN)으로 적은 것(rhwp 156636617 한컴 PDF 1쪽 도표의 수입 선)", () => {
    const poly = rec(0x0324, [3, 0, 0, 50, 0, 50, 50])
    const svg = page(rec(0x02fa, [5, 0, 0, 0, 0]), rec(0x012d, [0]), solid(192, 0, 0), rec(0x012d, [1]), blt(PATINVERT, 0, 0, 100, 100), rec(0x0104, [9]), pattern([0, 0x11, 0, 0x55, 0, 0x51, 0, 0x55]), rec(0x012d, [2]), poly,
      rec(0x012d, [1]), rec(0x0104, [13]), blt(PATINVERT, 0, 0, 100, 100), poly)
    // 흰 화소 13/64 라 51/64 이 칠해진다. 다시 뒤집은 뒤의 칠은 붓 색 그대로
    assert.deepEqual(shapes(svg), [`<polygon points="0,0 50,0 50,50" fill="#c00000" fill-opacity="0.8"/>`, `<polygon points="0,0 50,0 50,50" fill="#c00000"/>`])
  })
  it("두 색 무늬 붓은 화소를 섞은 색으로 칠한다(rhwp 1130000-201900011 한컴 PDF 39쪽 도표의 파란 격자 막대: 화소 한 칸 0.144pt)", () => {
    // 색 표는 BGR: 흰색과 RGB(0,102,204). 격자 88 88 88 FF 는 64 화소 가운데 28 이 파랑
    const svg = page(pattern([0x88, 0x88, 0x88, 0xff, 0x88, 0x88, 0x88, 0xff], [255, 255, 255, 0, 204, 102, 0, 0]), rec(0x012d, [0]), rec(0x041b, [50, 60, 10, 20]))
    assert.deepEqual(shapes(svg), [`<rect x="20" y="10" width="40" height="40" fill="#8fbce9"/>`])
  })
  it("해칭 붓은 줄 화소 비율만큼 비치는 줄 색이다([MS-WMF] HatchStyle: 8화소마다 한 줄). 온통 줄 색으로 칠했다", () => {
    const hatch = (h: number): string => shapes(page(rec(0x02fc, new Uint8Array([2, 0, 0, 0, 255, 0, h, 0])), rec(0x012d, [0]), rec(0x041b, [50, 60, 10, 20])))[0]
    assert.equal(hatch(0), `<rect x="20" y="10" width="40" height="40" fill="#0000ff" fill-opacity="0.13"/>`)
    assert.equal(hatch(4), `<rect x="20" y="10" width="40" height="40" fill="#0000ff" fill-opacity="0.23"/>`)
  })
})

describe("render: WMF 변환 상한", () => {
  const many = (n: number, r: Uint8Array): Uint8Array => {
    const head = wmf([rec(0x020b, [0, 0]), rec(0x020c, [500, 1000])]), body = new Uint8Array(head.length + r.length * n)
    body.set(head.subarray(0, head.length - 6))
    for (let k = 0; k < n; k++) body.set(r, head.length - 6 + k * r.length)
    body.set(head.subarray(head.length - 6), body.length - 6)
    return body
  }
  it("화소만 큰 압축 비트맵을 잔뜩 넣은 WMF 는 문서 화소 상한에서 멈춘다(22KB 가 3.8초, 1MB 면 3분이었다)", () => {
    // 999 × 999 RLE8, 압축 바이트는 비트맵 끝 표지 둘뿐
    const dib = new Uint8Array(48), dv = new DataView(dib.buffer)
    dv.setUint32(0, 40, true); dv.setInt32(4, 999, true); dv.setInt32(8, 999, true); dv.setUint16(12, 1, true); dv.setUint16(14, 8, true); dv.setUint32(16, 1, true); dv.setUint32(32, 1, true); dib[45] = 1
    const body = new Uint8Array(20 + dib.length), hv = new DataView(body.buffer)
    hv.setUint32(0, 0x00cc0020, true); hv.setInt16(12, 50, true); hv.setInt16(14, 100, true); body.set(dib, 20)
    const budget = newWmfBudget()
    budget.pixels.left = 5_000_000
    assert.equal(wmfToSvg(many(50, rec(0x0b41, body)), budget), null)
    assert.ok(budget.over)
    assert.ok(wmfToSvg(many(3, rec(0x0b41, body)), newWmfBudget()))
  })
  it("상한을 넘은 WMF 는 문서 렌더 경고에 적는다", async () => {
    const warnings: string[] = []
    await picPage([0, 0], [0, 0, 15000, 15000], many(2000, rec(0x001e, [])), warnings)
    assert.equal(warnings.filter(w => w.includes("WMF 그림을 그리는 양")).length, 1, warnings.join(" / "))
  })
  it("잘리거나 값이 망가진 WMF 도 예외 없이 끝난다(그림 하나가 쪽 렌더를 죽이지 않게)", () => {
    const base = wmf([rec(0x020b, [0, 0]), rec(0x020c, [500, 1000]), rec(0x0209, [0x1234, 0]), rec(0x02fa, new Uint8Array(10)), rec(0x02fc, new Uint8Array(8)), rec(0x061d, [0x0021, 0x00f0, 4, 100, 10, 20]),
      rec(0x0538, [2, 3, 3, 0, 0, 5, 5, 0, 5, 1, 1, 6, 6, 1, 6]), rec(0x0a32, [20, 10, 2, 0, 0x4241, 5, 5]), rec(0x0521, [2, 0x4241, 20, 10]), rec(0x0b41, new Uint8Array(70)), rec(0x081a, [0, 100, 50, 200, 100, 200, 0, 0])])
    for (let n = 0; n <= base.length; n++) wmfToSvg(base.slice(0, n))
    // 인자 없는 레코드가 파일 끝에 온 것(색·칠·비트맵 레코드는 파일 밖을 읽었다)
    const head = base.slice(0, 18 + 10 + 10)
    for (const fn of [0x0209, 0x0201, 0x02fa, 0x02fc, 0x02fb, 0x061d, 0x0b41, 0x0940, 0x0f43, 0x0a32, 0x0521, 0x0817, 0x0538, 0x0324, 0x012d]) {
      const w = new Uint8Array(head.length + 6), v = new DataView(w.buffer)
      w.set(head); v.setUint32(head.length, 3, true); v.setUint16(head.length + 4, fn, true)
      assert.doesNotThrow(() => wmfToSvg(w), `레코드 ${fn.toString(16)}`)
    }
  })
  it("만든 글자 수 상한과 상태 쌓기 상한에서 멈추고, 경고는 문서에 한 번", () => {
    const warnings: string[] = [], budget = newWmfBudget(warnings)
    budget.chars = 10_000
    const lines = many(1000, rec(0x0213, [500, 700]))
    assert.equal(wmfToSvg(lines, budget), null)
    assert.equal(wmfToSvg(lines, budget), null)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /WMF/)
    const deep = newWmfBudget()
    assert.equal(wmfToSvg(many(100_000, rec(0x001e, [])), deep), null)
    assert.ok(deep.over)
  })
})
