/**
 * EMF 레코드를 SVG 로 바꿔 그린다: 좌표·도형·붓·비트맵·자르기·글. 그림 원본을 찾는 길과 상한은 render-emf-originals.test.ts 에 있다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { emfToSvg } from "../src/render/emf-svg.js"
import { BLUE, DUAL, G, GREEN, K, NULL_BRUSH, NULL_PEN, R, RED, W, box, brush, cat, dib, emf, f32, font, i16, i32, image, paths, pen, pngs, poly16, poly32, rec, select, stretch, svgOf, text, world } from "./helpers/emf-records.js"

describe("render: EMF 좌표와 도형", () => {
  it("frame 크기(기준 장치 화소) viewBox 에 16·32비트 다각형·꺾은선을 펜·붓대로 그린다", () => {
    const svg = svgOf([brush(1, RED), pen(2, BLUE, 4, 0x12200), poly16(86, 10, 10, 110, 10, 110, 60), poly32(3, 200, 10, 300, 10, 300, 60), poly16(87, 0, 100, 50, 120, 100, 100), poly32(4, 0, 200, 50, 220)])
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 1000 500" preserveAspectRatio="none"/)
    assert.match(svg, /<path d="M10,10 110,10 110,60Z" fill="#ff0000" fill-rule="evenodd" stroke="#0000ff" stroke-width="4"[^>]*\/>/)
    assert.match(svg, /<path d="M200,10 300,10 300,60Z" fill="#ff0000"/)
    assert.match(svg, /<path d="M0,100 50,120 100,100" fill="none" stroke="#0000ff"/)
    assert.match(svg, /<path d="M0,200 50,220" fill="none"/)
  })

  it("frame 왼쪽·위가 0 이 아니면 그만큼 옮긴다", () => {
    const svg = svgOf([brush(1, RED), select(NULL_PEN), poly16(86, 100, 50, 200, 50, 200, 100)], [1000, 500, 6000, 3000])
    assert.match(svg, /viewBox="0 0 500 250"/)
    assert.deepEqual(paths(svg), ["M0,0 100,0 100,50Z"])
  })

  it("frame 의 왼쪽·위와 폭·높이는 화소로 바꿔 소수점을 버린다(rhwp 1790387·코리아 보도자료 156775717 한컴 PDF 도표 17장의 클립 상자: 폭 628.99 는 628, 높이 346.005 는 346)", () => {
    const corner = [brush(1, RED), select(NULL_PEN), poly16(86, 100, 50, 200, 50, 200, 100)]
    for (const [frame, view, at] of [[[-5, -5, 6284, 3456], "0 0 628 346", "M100,50 200,50 200,100Z"], [[1009, 506, 6000, 3000], "0 0 499 249", "M0,0 100,0 100,50Z"], [[0, 0, 5, 5000], "0 0 0.5 500", "M100,50 200,50 200,100Z"]] as Array<[number[], string, string]>) {
      const svg = svgOf(corner, frame)
      assert.equal(/viewBox="([^"]*)"/.exec(svg)?.[1], view)
      assert.deepEqual(paths(svg), [at])
    }
  })

  it("세계 변환은 왼쪽·오른쪽 곱을 가리고, 펜 굵기도 배율을 따른다. SAVEDC·RESTOREDC 가 되돌린다", () => {
    const line = poly16(87, 0, 0, 160, 80)
    const svg = svgOf([pen(1, 0, 32), rec(33), rec(36, cat(f32(0.0625, 0, 0, 0.0625, 0, 0), i32(2))), rec(36, cat(f32(1, 0, 0, 1, 100, 0), i32(3))), line,
      rec(36, cat(f32(1, 0, 0, 1, 160, 0), i32(2))), line, rec(34, [-1]), line, world(0, 1, -1, 0, 50, 20), line])
    assert.deepEqual(paths(svg), ["M100,0 110,5", "M110,0 120,5", "M0,0 160,80", "M50,20 -30,180"])
    assert.deepEqual([...svg.matchAll(/stroke-width="([^"]+)"/g)].map(m => m[1]), ["2", "2", "32", "32"])
  })

  it("RESTOREDC 는 마지막에 쌓은 상태부터 센 음수만 받는다", () => {
    const shift = (x: number): Uint8Array => world(1, 0, 0, 1, x, 0), line = poly16(87, 0, 0, 10, 0)
    const at = (...back: number[]): string => paths(svgOf([rec(33), shift(100), rec(33), shift(200), ...back.map(k => rec(34, [k])), line]))[0]
    assert.deepEqual([at(), at(0), at(1), at(-1), at(-2), at(-1, -1)], ["M200,0 210,0", "M200,0 210,0", "M200,0 210,0", "M100,0 110,0", "M0,0 10,0", "M0,0 10,0"])
  })

  it("창·뷰포트(등방·비등방)와 고정 배율 매핑 모드", () => {
    const line = poly16(87, 0, 0, 100, 100)
    const aniso = svgOf([rec(17, [8]), rec(10, [-50, 0]), rec(9, [200, 100]), rec(12, [10, 20]), rec(11, [400, 300]), line])
    assert.deepEqual(paths(aniso), ["M110,20 310,320"])
    const iso = svgOf([rec(17, [7]), rec(9, [200, 100]), rec(11, [400, 300]), line])
    assert.deepEqual(paths(iso), ["M0,0 200,200"])
    // MM_LOMETRIC: 0.1mm 단위, y 는 위로
    assert.deepEqual(paths(svgOf([rec(17, [2]), rec(12, [0, 400]), line])), ["M0,400 100,300"])
  })

  it("SCALEVIEWPORTEXTEX·SCALEWINDOWEXTEX 는 크기에 비율을 곱한다. 배율이 고정된 매핑 모드에서는 바꾸지 않는다", () => {
    const size = [rec(17, [8]), rec(9, [100, 100]), rec(11, [100, 100])], scale = [rec(31, [2, 1, 3, 1]), rec(32, [1, 2, 1, 4])], line = poly16(87, 0, 0, 10, 10)
    // 뷰포트 200 × 300, 창 50 × 25
    assert.deepEqual(paths(svgOf([...size, ...scale, line])), ["M0,0 40,120"])
    assert.deepEqual(paths(svgOf([...size, rec(17, [1]), ...scale, rec(17, [8]), line])), ["M0,0 10,10"])
  })

  it("베지에·이어 그리기·여러 다각형, 사각형·타원·둥근 사각형·호", () => {
    const svg = svgOf([select(NULL_BRUSH), poly16(85, 0, 0, 10, 0, 20, 10, 20, 20), rec(27, [5, 5]), poly16(88, 10, 5, 20, 15, 20, 25), poly16(89, 30, 25), rec(54, [40, 30]),
      rec(91, cat(i32(...box, 2, 6, 3, 3), i16(0, 0, 9, 0, 9, 9, 20, 20, 29, 20, 29, 29))), rec(43, [10, 20, 110, 70])])
    assert.deepEqual(paths(svg), ["M0,0C10,0 20,10 20,20", "M5,5C10,5 20,15 20,25", "M20,25L30,25", "M30,25L40,30", "M0,0 9,0 9,9ZM20,20 29,20 29,29Z", "M10,20 110,20 110,70 10,70Z"])
    const round = svgOf([select(NULL_BRUSH), rec(42, [0, 0, 200, 100]), rec(44, [0, 0, 200, 100, 40, 20]), rec(47, [0, 0, 200, 100, 200, 50, 100, 0])])
    const [oval, corner, pie] = paths(round)
    assert.match(oval, /^M200,50C.*Z$/)
    assert.equal((oval.match(/C/g) ?? []).length, 4)
    assert.equal((corner.match(/C/g) ?? []).length, 4)
    // 부채꼴: 오른쪽에서 위까지 반시계 1/4, 가운데로 닫는다
    assert.match(pie, /^M200,50C200,22\.39 155\.23,0 100,0L100,50Z$/)
  })

  it("호의 방향(SETARCDIRECTION)과 이어 그리는 호: ARCTO 는 시작점까지 선을 긋고, ANGLEARC 의 각은 반시계 도. 둘 다 끝점이 현재 자리가 된다", () => {
    const arc = [0, 0, 200, 100, 200, 50, 100, 0], quarter = "C200,22.39 155.23,0 100,0"
    const svg = svgOf([rec(45, arc), rec(46, arc), rec(57, [2]), rec(45, arc), rec(57, [1]), rec(27, [300, 50]), rec(55, arc), rec(54, [10, 10]),
      rec(41, cat(i32(100, 100, 50), f32(90, 90))), rec(54, [0, 0]), rec(41, cat(i32(100, 100, 50), f32(0, 450))), rec(54, [0, 0])])
    assert.deepEqual(paths(svg).slice(0, 7), [`M200,50${quarter}`, `M200,50${quarter}Z`, "M200,50C200,77.61 155.23,100 100,100C44.77,100 0,77.61 0,50C0,22.39 44.77,0 100,0", `M300,50L200,50${quarter}`, "M100,0L10,10",
      "M10,10L100,50C72.39,50 50,72.39 50,100", "M50,100L0,0"])
    // 한 바퀴를 넘겨 돌아도 끝점은 각대로다(0 + 450 도 = 위). 몇 바퀴든 두 바퀴까지만 적는다
    assert.match(paths(svg)[7], /^M0,0L150,100C.* 100,50$/)
    assert.equal(paths(svg)[8], "M100,50L0,0")
    const turns = [90, 450, 3_600_090, -3_600_090].map(a => paths(svgOf([rec(41, cat(i32(100, 100, 50), f32(0, a)))]))[0])
    assert.deepEqual(turns.map(s => [s.split("C").length - 1, s.slice(s.lastIndexOf(" ") + 1)]), [[1, "100,50"], [5, "100,50"], [5, "100,50"], [5, "100,150"]])
  })

  it("POLYDRAW 는 점마다 종류대로 옮기고 긋는다. 닫으면 시작점으로 돌아가 거기가 현재 자리가 된다", () => {
    // 옮기기, 선, 베지에 셋(마지막에 닫기), 선
    const pts = [10, 10, 50, 10, 60, 10, 60, 20, 50, 20, 5, 5], kinds = Uint8Array.of(6, 2, 4, 4, 5, 2), figure = "M10,10L50,10C60,10 60,20 50,20ZM10,10L5,5"
    const small = rec(92, cat(i32(...box, 6), i16(...pts), kinds)), wide = rec(56, cat(i32(...box, 6, ...pts), kinds))
    assert.deepEqual(paths(svgOf([small, rec(54, [0, 0])])), [figure, "M5,5L0,0"])
    assert.deepEqual(paths(svgOf([wide])), [figure])
    assert.deepEqual(paths(svgOf([rec(59), wide, rec(60), rec(64, box)])), [figure])
    const line = rec(92, cat(i32(...box, 1), i16(9, 9), Uint8Array.of(2)))
    assert.deepEqual(paths(svgOf([rec(27, [7, 7]), line])), ["M7,7L9,9"])
    // 다 적은 경로는 뒤의 POLYDRAW 와 이어지지 않고, 적는 중인 경로에는 이어진다
    const path = [rec(59), rec(27, [5, 5]), rec(54, [6, 6])]
    assert.deepEqual(paths(svgOf([...path, rec(60), line])), ["M6,6L9,9"])
    assert.deepEqual(paths(svgOf([...path, line, rec(54, [1, 1]), rec(60), rec(64, box)])), ["M5,5L6,6L9,9L1,1"])
  })

  it("SETPIXELV 는 화소 하나", () => assert.match(svgOf([rec(15, [30, 40, GREEN])]), /<path d="M30,40 31,40 31,41 30,41Z" fill="#00ff00"\/>/))

  it("경로: 열어 둔 도형도 채우고, 채우며 긋기(STROKEANDFILLPATH)는 닫고 긋는다", () => {
    const outline = [rec(59), rec(27, [0, 0]), rec(54, [10, 0]), poly16(88, 10, 5, 10, 10, 5, 10), rec(27, [50, 50]), rec(54, [60, 50]), rec(54, [60, 60]), rec(61), rec(60)]
    const svg = svgOf([brush(1, GREEN), pen(2, RED, 2), ...outline, rec(62, box), ...outline, rec(64, box), ...outline, rec(63, box), rec(62, box)])
    const open = "M0,0L10,0C10,5 10,10 5,10M50,50L60,50L60,60Z"
    assert.deepEqual(paths(svg), [open, open, "M0,0L10,0C10,5 10,10 5,10ZM50,50L60,50L60,60Z"])
    assert.match(svg, /<path d="[^"]+" fill="#00ff00" fill-rule="evenodd"\/>/)
    assert.match(svg, /<path d="[^"]+" fill="none" stroke="#ff0000"/)
  })

  it("CLOSEFIGURE 는 경로에 보탠 꺾은선·베지에·호도 닫는다. 이미 닫힌 도형과 옮기기만 한 자리에서는 하는 일이 없다", () => {
    const closed = (...r: Uint8Array[]): string => paths(svgOf([rec(59), ...r, rec(61), rec(60), rec(64, box)]))[0]
    assert.equal(closed(poly16(87, 0, 0, 100, 0, 100, 100)), "M0,0 100,0 100,100Z")
    assert.equal(closed(poly16(85, 0, 0, 10, 0, 20, 10, 20, 20)), "M0,0C10,0 20,10 20,20Z")
    assert.equal(closed(rec(45, [0, 0, 200, 100, 200, 50, 100, 0])), "M200,50C200,22.39 155.23,0 100,0Z")
    assert.equal(closed(poly16(86, 0, 0, 100, 0, 100, 100)), "M0,0 100,0 100,100Z")
    assert.equal(closed(poly16(87, 0, 0, 100, 0), rec(27, [5, 5])), "M0,0 100,0")
    // 점 없는 묶음(POLYPOLYLINE·POLYPOLYGON)은 도형이 아니다: 앞 도형을 바꾸지 않는다
    const none = (type: number): Uint8Array => rec(type, [...box, 0, 0])
    assert.equal(closed(poly16(86, 0, 0, 100, 0, 100, 100), none(90)), "M0,0 100,0 100,100Z")
    assert.equal(closed(poly16(87, 0, 0, 100, 0, 100, 100), none(91)), "M0,0 100,0 100,100Z")
  })

  it("펜: 굵기 0 은 1화소, 끝 모양·모서리·점선, 빈 펜·빈 붓은 그리지 않는다", () => {
    const line = poly16(87, 0, 0, 100, 0)
    const svg = svgOf([rec(38, [1, 0, 0, 0, RED]), select(1), line, pen(2, 0, 5, 0x10200 | 0x2000 | 7, [10, 5]), rec(58, [6]), line, pen(3, 0, 5, 0x10100 | 0x1000), line, pen(4, 0, 5), line])
    const attrs = [...svg.matchAll(/<path d="M0,0 100,0" fill="none"([^>]*)\/>/g)].map(m => m[1])
    assert.equal(attrs[0], ` stroke="#ff0000" stroke-width="1" stroke-linecap="round" stroke-linejoin="round"`)
    assert.equal(attrs[1], ` stroke="#000000" stroke-width="5" stroke-miterlimit="6" stroke-dasharray="10,5"`)
    assert.equal(attrs[2], ` stroke="#000000" stroke-width="5" stroke-linecap="square" stroke-linejoin="bevel"`)
    assert.equal(attrs[3], ` stroke="#000000" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"`)
    assert.equal(emfToSvg(emf([select(NULL_BRUSH), select(NULL_PEN), rec(43, [0, 0, 10, 10])])), null)
    // 붓 종류가 빈 붓(BS_NULL)인 펜
    assert.equal(emfToSvg(emf([rec(95, [1, 0, 0, 0, 0, 0x10000, 5, 1, RED, 0, 0]), select(1), line])), null)
  })

  it("1화소보다 가는 논리 펜은 그 굵기대로 긋는다(코리아 보도자료 156775932 한컴 PDF 7쪽 도표 테두리 0.69화소). 아주 가는 선도 600dpi 인쇄의 한 점은 된다", () => {
    const widths = (...records: Uint8Array[]): string[] => [...svgOf([world(0.0625, 0, 0, 0.0625, 0, 0), ...records]).matchAll(/stroke-width="([^"]+)"/g)].map(m => m[1])
    const line = poly16(87, 0, 0, 1600, 0)
    assert.deepEqual(widths(pen(1, 0, 11), line, pen(1, 0, 1), line), ["0.69", "0.16"])
    // 폭 0 과 장치 단위 펜(PS_COSMETIC)은 1화소
    assert.deepEqual(widths(rec(38, [1, 0, 0, 0, 0]), select(1), line, pen(1, 0, 1, 0), line), ["1", "1"])
  })

  it("모양이 정해진 점선 넷은 굵기의 배수로 긋는다(WMF 와 같은 규칙)", () => {
    const svg = svgOf([1, 2, 3, 4].flatMap(style => [rec(38, [1, style, 2, 0, 0]), select(1), poly16(87, 0, 0, 100, 0)]))
    assert.deepEqual([...svg.matchAll(/stroke-dasharray="([^"]+)"/g)].map(m => m[1]), ["8,4", "2,2", "8,2,2,2", "8,2,2,2,2,2"])
  })

  it("ROP2: 아무것도 하지 않는 칠은 빼고, 검정·흰 칠은 붓·펜 색과 상관없이 그 색이다", () => {
    const square = rec(43, [0, 0, 10, 10]), svg = svgOf([brush(1, RED), pen(2, BLUE, 3), rec(20, [11]), square, rec(20, [1]), square, rec(20, [16]), square])
    assert.deepEqual([...svg.matchAll(/ fill="([^"]*)"[^>]* stroke="([^"]*)"/g)].map(m => m.slice(1)), [["#000000", "#000000"], ["#ffffff", "#ffffff"]])
    // 바닥과 AND 하는 흰색(9), XOR(7)·OR(15) 하는 검정은 바닥을 바꾸지 않는다
    const drawn = [[9, 0xffffff], [7, 0], [15, 0], [9, 0], [15, 0xffffff], [13, 0]].map(([rop, c]) => emfToSvg(emf([brush(1, c), pen(2, c, 3), rec(20, [rop]), square])) !== null)
    assert.deepEqual(drawn, [false, false, false, true, true, true])
  })
})

describe("render: EMF 붓과 비트맵", () => {
  /** 무늬로 칠한 도형마다: 기준점, 무늬 여러 칸을 깐 타일의 크기(한 칸을 그대로 쓰면 ""), 무늬 한 칸의 정의 */
  const tiles = (svg: string): Array<{ at: string; size: string; unit: string }> => {
    const defs = new Map([...svg.matchAll(/<pattern id="([^"]+)".*?<\/pattern>/g)].map(m => [m[1], m[0]]))
    return [...svg.replace(/<pattern.*?<\/pattern>/g, "").matchAll(/<path d="[^"]*" fill="url\(#([^)]+)\)"/g)].map(m => {
      const def = defs.get(m[1])!, [, x, y] = / x="([^"]*)" y="([^"]*)"/.exec(def)!, one = / href="#([^"]+)"><\/pattern>$/.exec(def)
      if (one) return { at: `${x},${y}`, size: "", unit: defs.get(one[1])! }
      const [, w, h, unit] = / width="(\d+)" height="(\d+)" patternUnits="userSpaceOnUse"><path d="M0,0H\1V\2H0Z" fill="url\(#([^)]+)\)"\/><\/pattern>$/.exec(def)!
      return { at: `${x},${y}`, size: `${w},${h}`, unit: defs.get(unit)! }
    })
  }

  it("해칭 붓과 DIB 무늬 붓은 붓 기준점에 맞춘 무늬로 채운다", () => {
    const { bmi, bits } = dib([[R, G]])
    const patternBrush = rec(94, cat(i32(5, 0, 32, bmi.length, 32 + bmi.length, bits.length), bmi, bits))
    const svg = svgOf([select(NULL_PEN), rec(18, [1]), brush(1, RED, 2, 4), rec(43, [0, 0, 50, 50]), rec(18, [2]), rec(25, [GREEN]), rec(43, [50, 0, 99, 50]), rec(13, [3, 4]), patternBrush, select(5), rec(43, [0, 60, 50, 90])])
    const [hatch, ground, dots] = tiles(svg)
    assert.deepEqual([hatch.at, ground.at, dots.at], ["0,0", "0,0", "3,4"])
    assert.match(hatch.unit, /^<pattern id="[^"]+" width="8" height="8" patternUnits="userSpaceOnUse"><path d="[^"]+" stroke="#ff0000"\/><\/pattern>$/)
    assert.match(ground.unit, /<rect width="8" height="8" fill="#00ff00"\/>/)
    assert.match(dots.unit, /^<pattern id="[^"]+" width="2" height="1" patternUnits="userSpaceOnUse"><image width="2" height="1" /)
    assert.deepEqual(pngs(svg)[0], [[[...R, 255], [...G, 255]]])
    assert.equal(tiles(svgOf([select(NULL_PEN), brush(1, RED, 2, 4), rec(13, [3, 4]), rec(43, [200, 90, 250, 140])], [1000, 500, 11000, 5500]))[0].at, "-97,-46", "그림의 왼쪽·위만큼 옮긴다")
  })

  it("작은 무늬는 칠할 도형 크기에 맞춘 타일(128 안팎까지)에 여러 칸 깔아 그 타일을 되풀이한다. 자르기 밖은 도형 크기에 넣지 않는다", () => {
    const pattern = (w: number, h: number): Uint8Array => { const { bmi, bits } = dib(Array.from({ length: h }, () => Array(w).fill(R))); return cat(rec(94, cat(i32(1, 0, 32, bmi.length, 32 + bmi.length, bits.length), bmi, bits)), select(1)) }
    const sizes = (b: Uint8Array, ...r: Uint8Array[]): string[] => tiles(svgOf([select(NULL_PEN), b, ...r])).map(t => t.size)
    const fill = (w: number, h: number): Uint8Array => rec(43, [100, 100, 100 + w, 100 + h])
    assert.deepEqual(sizes(brush(1, RED, 2, 4), fill(9, 50), fill(8, 5), fill(500, 300), poly16(86, 0, 0, 30, 0, 30, 20)), ["16,56", "", "128,128", "32,24"])
    assert.deepEqual([sizes(pattern(24, 200), fill(500, 300)), sizes(pattern(200, 200), fill(500, 300))], [["144,200"], [""]])
    assert.deepEqual(sizes(brush(1, RED, 2, 4), rec(30, [90, 90, 120, 110]), fill(500, 300)), ["24,16"])
    assert.deepEqual(sizes(brush(1, RED, 2, 4), rec(30, [90, 90, 120, 110]), rec(28), fill(500, 300)), ["24,16"], "바탕에 넘긴 자르기")
    assert.deepEqual(sizes(brush(1, RED, 2, 4), rec(43, [-20, -20, 100, 8]), fill(9, 0)), ["104,8", "16,8"], "그림 밖으로 나간 도형과 높이 없는 도형")
    assert.deepEqual(sizes(brush(1, RED, 2, 4), rec(76, cat(i32(...box, 100, 100, 20, 10, 0x00f00021, 0, 0), f32(1, 0, 0, 1, 0, 0), i32(0, 0, 0, 0, 0, 0)))), ["24,16"], "BITBLT 의 무늬 칠")
  })

  it("해칭 번호 6 이상은 모양이 아니라 색 고르기다: 붓 색, 칠할 때의 글자색, 칠할 때의 배경색", () => {
    const svg = svgOf([select(NULL_PEN), ...[6, 7, 8, 9, 10, 11].flatMap(hatch => [brush(1, RED, 2, hatch), rec(24, [GREEN]), rec(25, [BLUE]), rec(43, [0, 0, 9, 9]), rec(24, [0]), rec(25, [0])])])
    assert.deepEqual([...svg.matchAll(/ fill="([^"]*)"/g)].map(m => m[1]), ["#ff0000", "#ff0000", "#00ff00", "#00ff00", "#0000ff", "#0000ff"])
  })

  it("색 표 없이 적은 단색 무늬 붓(DIB_PAL_INDICES)도 0 은 글자색, 1 은 배경색으로 칠한다", () => {
    const data = cat(i32(5, 2, 32, 40, 72, 4), i32(40, 2, 1, 0x00010001, 0, 0, 0, 0, 0, 0), Uint8Array.of(0x40, 0, 0, 0)), square = rec(43, [0, 0, 50, 50])
    const svg = svgOf([select(NULL_PEN), rec(93, data), select(5), rec(24, [RED]), rec(25, [GREEN]), square, rec(25, [BLUE]), square, rec(24, [BLUE]), square])
    assert.deepEqual(pngs(svg), [[R, G], [R, [0, 0, 255]], [[0, 0, 255], [0, 0, 255]]].map(row => [row.map(c => [...c, 255])]), "칠할 때의 두 색마다")
    // 단색 무늬 붓이 아니면 팔레트 번호만 적은 무늬라 그리지 못한다
    assert.equal(emfToSvg(emf([select(NULL_PEN), brush(1, RED), square, rec(94, data), select(5), square]), undefined, true), null)
  })

  it("STRETCHDIBITS 는 원본 상자만 싣고(아래에서 센 y), 뒤집은 대상은 뒤집는다. 비트맵보다 넓은 원본 상자는 비트맵을 대상 전체에 편다(rhwp 1351000 한컴 PDF 182·185~187쪽 그림 4개)", () => {
    const px = [[R, G], [K, W]]
    const svg = svgOf([stretch(px, [10, 20, 100, 50]), stretch(px, [10, 20, 100, 50], 0x00cc0020, [1, 0, 1, 1]), stretch(px, [110, 20, -100, 50]), stretch([[R, G]], [0, 0, 40, 10], 0x00cc0020, [0, 0, 4, 1])])
    const all = pngs(svg)
    assert.deepEqual(all[0].map(r => r.map(p => p.slice(0, 3))), px)
    assert.deepEqual(all[1], [[[...W, 255]]])
    assert.match(svg, /<image x="10" y="20" width="100" height="50" preserveAspectRatio="none" href=/)
    assert.match(svg, /<image width="1" height="1" transform="matrix\(-100 0 0 50 110 20\)" preserveAspectRatio="none" href=/)
    assert.match(svg, /<image x="0" y="0" width="40" height="10" /)
  })

  it("SETDIBITSTODEVICE 는 변환과 상관없이 화소대로 놓는다. 나눠 적은 띠는 제 주사선 자리(아래에서 센다. 위에서 아래로 적은 비트맵은 위에서)에 놓는다", () => {
    /** 높이 h 인 비트맵 가운데 아래에서(h 가 음수면 위에서) first 번째 줄부터의 rows. count 는 적는 줄 수 */
    const put = (rows: number[][][], h = rows.length, first = 0, count = rows.length): Uint8Array => {
      const { bmi, bits } = dib(h < 0 ? [...rows].reverse() : rows)
      new DataView(bmi.buffer).setInt32(8, h, true)
      return rec(80, cat(i32(...box, 10, 20, 0, 0, 2, Math.abs(h), 76, bmi.length, 76 + bmi.length, bits.length, 0, first, count), bmi, bits))
    }
    const place = (...r: Uint8Array[]): string[] => [...svgOf([world(2, 0, 0, 2, 0, 0), ...r]).matchAll(/<image ([^>]*) preserve/g)].map(m => m[1])
    assert.deepEqual(place(put([[R, G], [K, W]])), [`x="20" y="40" width="2" height="2"`])
    assert.deepEqual(place(put([[R, G]], 4, 3), put([[K, W], [W, K]], 4, 0)), [`x="20" y="40" width="2" height="1"`, `x="20" y="42" width="2" height="2"`])
    const down = svgOf([put([[R, G], [K, W]], -4, 1)])
    assert.match(down, /<image x="10" y="21" width="2" height="2" /)
    assert.deepEqual(pngs(down)[0].map(r => r.map(p => p.slice(0, 3))), [[R, G], [K, W]])
    // 줄 수가 0 이면 그릴 것이 없다(읽지 못한 것으로 세지 않는다)
    assert.match(emfToSvg(emf([rec(43, [0, 0, 9, 9]), put([[R, G]], 1, 0, 0)]), undefined, true) ?? "", /^<svg (?!.*<image)/)
  })

  it("SRCAND 는 흰 화소, SRCPAINT·SRCINVERT 는 검정 화소가 바닥을 바꾸지 않는다", () => {
    const alpha = (rop: number): number[] => pngs(svgOf([stretch([[K, W, R]], [0, 0, 30, 10], rop)]))[0][0].map(p => p[3])
    assert.deepEqual(alpha(0x008800c6), [255, 0, 255])
    assert.deepEqual(alpha(0x00ee0086), [0, 255, 255])
    assert.deepEqual(alpha(0x00660046), [0, 255, 255])
    assert.deepEqual(alpha(0x00cc0020), [255, 255, 255])
  })

  it("BITBLT: 원본 없는 칠(붓·검정·흰), 아무것도 안 하는 연산은 그리지 않는다", () => {
    const blt = (rop: number, x: number): Uint8Array => rec(76, cat(i32(...box, x, 0, 10, 20, rop, 0, 0), f32(1, 0, 0, 1, 0, 0), i32(0, 0, 0, 0, 0, 0)))
    const svg = svgOf([brush(1, BLUE), blt(0x00f00021, 0), blt(0x00000042, 10), blt(0x00ff0062, 20), blt(0x00aa0029, 30)])
    assert.deepEqual([...svg.matchAll(/<path d="M(\d+),0 [^"]*" fill="([^"]+)"/g)].map(m => m.slice(1)), [["0", "#0000ff"], ["10", "#000000"], ["20", "#ffffff"]])
  })

  it("BITBLT·STRETCHBLT 의 원본 상자는 위에서 센다. BITBLT 의 원본은 대상과 크기가 같고, 비트맵 밖의 자리는 비운다", () => {
    const { bmi, bits } = dib([[R, G], [K, W]])
    const blt = (type: number, dst: number[], src: number[], size: number[]): Uint8Array => { const at = 100 + size.length * 4; return rec(type, cat(i32(...box, ...dst, 0x00cc0020, ...src), f32(1, 0, 0, 1, 0, 0), i32(0, 0, at, bmi.length, at + bmi.length, bits.length, ...size), bmi, bits)) }
    const svg = svgOf([blt(76, [10, 20, 1, 2], [1, 0], []), blt(77, [30, 40, 60, 10], [0, 0], [2, 1])])
    assert.deepEqual(pngs(svg), [[[[...G, 255]], [[...W, 255]]], [[[...R, 255], [...G, 255]]]])
    assert.deepEqual([...svg.matchAll(/<image ([^>]*) preserve/g)].map(m => m[1]), [`x="10" y="20" width="1" height="2"`, `x="30" y="40" width="60" height="10"`])
    assert.match(svgOf([blt(76, [10, 20, 5, 2], [-1, 0], [])]), /<image x="11" y="20" width="2" height="2" /)
  })

  it("FILLRGN 은 적은 번호의 붓(미리 있는 붓도)으로, PAINTRGN 은 고른 붓으로 칠한다. 없는 번호면 칠하지 않는다", () => {
    const rects = [32, 1, 1, 16, 0, 0, 0, 0, 5, 5, 50, 40], fill = (h: number): Uint8Array => rec(71, [...box, 48, h, ...rects])
    const svg = svgOf([select(NULL_PEN), brush(1, GREEN), brush(2, RED), fill(1), fill(0x80000000 | 0), fill(9), fill(NULL_BRUSH), rec(74, [...box, 48, ...rects])])
    assert.deepEqual([...svg.matchAll(/<path d="([^"]*)" fill="([^"]*)"/g)].map(m => m.slice(1)), ["#00ff00", "#ffffff", "#ff0000"].map(c => ["M5,5 50,5 50,40 5,40Z", c]))
  })

  it("ALPHABLEND 는 고정 투명도와 화소 투명도(곱해 둔 색을 되돌린다), TRANSPARENTBLT 는 투명 색을 뺀다", () => {
    const bits = i32(0x80400000 | 0, 0xff00ff00 | 0), bmi = new Uint8Array(40), v = new DataView(bmi.buffer)
    v.setUint32(0, 40, true); v.setInt32(4, 2, true); v.setInt32(8, 1, true); v.setUint16(12, 1, true); v.setUint16(14, 32, true)
    const blend = (alpha: number, format: number): Uint8Array => rec(114, cat(i32(...box, 0, 0, 20, 10, (format << 24) | (alpha << 16), 0, 0), f32(1, 0, 0, 1, 0, 0), i32(0, 0, 108, 40, 148, 8, 2, 1), bmi, bits))
    const svg = svgOf([blend(128, 1), blend(255, 0)])
    assert.deepEqual(pngs(svg), [[[[128, 0, 0, 128], [0, 255, 0, 255]]], [[[64, 0, 0, 255], [0, 255, 0, 255]]]])
    assert.match(svg, /<image x="0" y="0" width="20" height="10" opacity="0.5" /)
    const d = dib([[R, G, [0, 0, 255]]])
    const key = (color: number): number[] => pngs(svgOf([rec(116, cat(i32(...box, 0, 0, 20, 10, color, 0, 0), f32(1, 0, 0, 1, 0, 0), i32(0, 0, 108, 40, 148, d.bits.length, 3, 1), d.bmi, d.bits))]))[0][0].map(p => p[3])
    assert.deepEqual([RED, GREEN, BLUE].map(key), [[0, 255, 255], [255, 0, 255], [255, 255, 0]])
  })

  it("ALPHABLEND 의 화소 투명도는 넷째 바이트 그대로다: 모두 0 이면 보이지 않고, 색 자리를 따로 적은(BI_BITFIELDS) 비트맵과 위에서 아래로 적은 비트맵도 읽는다", () => {
    /** 폭 2, 높이 h(음수면 위에서 아래로) */
    const blend = (compression: number, h: number, px: Uint8Array, bits = 32): number[][][] => {
      const bmi = cat(i32(40, 2, h, bits << 16 | 1, compression, 0, 0, 0, 0, 0), compression ? i32(0xff0000, 0xff00, 0xff) : i32())
      return pngs(svgOf([rec(114, cat(i32(...box, 0, 0, 20, 10, 0x01ff0000, 0, 0), f32(1, 0, 0, 1, 0, 0), i32(0, 0, 108, bmi.length, 108 + bmi.length, px.length, 2, Math.abs(h)), bmi, px))]))[0]
    }
    assert.deepEqual(blend(0, 1, i32(0, 0x00ffffff)), [[[0, 0, 0, 0], [0, 0, 0, 0]]])
    assert.deepEqual(blend(3, 1, i32(0x80800000 | 0, 0xff0000ff | 0)), [[[255, 0, 0, 128], [0, 0, 255, 255]]])
    const rows = i32(...[0x10, 0x20, 0x30, 0x40, 0x50, 0x60].map(a => a << 24)), alpha = (h: number): number[][] => blend(0, h, rows).map(r => r.map(p => p[3]))
    assert.deepEqual([alpha(3), alpha(-3)], [[[0x50, 0x60], [0x30, 0x40], [0x10, 0x20]], [[0x10, 0x20], [0x30, 0x40], [0x50, 0x60]]])
    // 32비트가 아니면 화소 투명도가 없다. 12바이트 머리(BITMAPCOREHEADER)에서 비트 수 자리는 화소다
    assert.deepEqual(blend(0, 1, new Uint8Array(8).fill(200), 24), [[[200, 200, 200, 255], [200, 200, 200, 255]]])
    const core = rec(114, cat(i32(...box, 0, 0, 20, 10, 0x01ff0000, 0, 0), f32(1, 0, 0, 1, 0, 0), i32(0, 0, 108, 12, 120, 4, 1, 1, 12), i16(1, 1, 1, 24), Uint8Array.of(7, 9, 32, 0)))
    assert.deepEqual(pngs(svgOf([core])), [[[[32, 9, 7, 255]]]])
  })

  it("흑백 무늬로 바닥을 반씩 남기는 칠(PATINVERT → 무늬 AND → PATINVERT)은 그 색의 반투명 칠이다", () => {
    const mono = new Uint8Array(48), v = new DataView(mono.buffer)
    v.setUint32(0, 40, true); v.setInt32(4, 8, true); v.setInt32(8, 8, true); v.setUint16(12, 1, true); v.setUint16(14, 1, true); mono.set([255, 255, 255], 44)
    // 줄마다 0xAA·0x55: 화소 절반이 검정
    const bits = new Uint8Array(32); for (let y = 0; y < 8; y++) bits[y * 4] = y % 2 ? 0x55 : 0xaa
    const pattern = rec(94, cat(i32(2, 0, 32, 48, 80, 32), mono, bits))
    const blt = (rop: number): Uint8Array => rec(76, cat(i32(...box, 0, 0, 50, 50, rop, 0, 0), f32(1, 0, 0, 1, 0, 0), i32(0, 0, 0, 0, 0, 0)))
    const byBlt = svgOf([brush(1, RED), blt(0x005a0049), pattern, select(2), blt(0x00a000c9), select(1), blt(0x005a0049)])
    assert.deepEqual([...byBlt.matchAll(/<path [^>]*>/g)].map(m => m[0]), [`<path d="M0,0 50,0 50,50 0,50Z" fill="#ff0000" fill-opacity="0.5"/>`])
    const byShape = svgOf([select(NULL_PEN), brush(1, RED), blt(0x005a0049), rec(20, [9]), pattern, select(2), poly16(86, 0, 0, 40, 0, 40, 40), rec(20, [13]), select(1), blt(0x005a0049), poly16(86, 0, 0, 9, 0, 9, 9)])
    assert.deepEqual([...byShape.matchAll(/<path [^>]*>/g)].map(m => m[0]), [`<path d="M0,0 40,0 40,40Z" fill="#ff0000" fill-opacity="0.5" fill-rule="evenodd"/>`, `<path d="M0,0 9,0 9,9Z" fill="#ff0000" fill-rule="evenodd"/>`])
  })

  it("GRADIENTFILL: 가로·세로 사각형과 한 방향 삼각형은 선형 그라데이션, 세 색 삼각형은 잘게 나눈 칠", () => {
    const vert = (x: number, y: number, r: number, g: number, b: number): Uint8Array => cat(i32(x, y), i16(r << 8, g << 8, b << 8, 0))
    const fill = (mode: number, verts: Uint8Array[], ...idx: number[]): Uint8Array => rec(118, cat(i32(...box, verts.length, mode === 2 ? idx.length / 3 : idx.length / 2, mode), ...verts, i32(...idx)))
    const rects = svgOf([fill(0, [vert(0, 0, 255, 0, 0), vert(100, 50, 0, 0, 255)], 0, 1), fill(1, [vert(0, 0, 255, 0, 0), vert(100, 50, 0, 0, 255)], 0, 1)])
    assert.match(rects, /<linearGradient id="[^"]+" x1="0" y1="0" x2="100" y2="0" gradientUnits="userSpaceOnUse"><stop stop-color="#ff0000"\/><stop offset="1" stop-color="#0000ff"\/><\/linearGradient>/)
    assert.match(rects, / x1="0" y1="0" x2="0" y2="50" /)
    assert.deepEqual(paths(rects), ["M0,0 100,0 100,50 0,50Z", "M0,0 100,0 100,50 0,50Z"])
    const flat = svgOf([fill(2, [vert(0, 0, 255, 0, 0), vert(100, 0, 0, 0, 255), vert(0, 50, 255, 0, 0)], 0, 1, 2)])
    assert.match(flat, / x1="100" y1="0" x2="0" y2="0" .*#0000ff.*#ff0000/) // 거꾸로 적어도 같은 칠
    assert.deepEqual(paths(flat), ["M0,0 100,0 0,50Z"])
    assert.equal(paths(svgOf([fill(2, [vert(0, 0, 255, 0, 0), vert(100, 0, 0, 255, 0), vert(0, 50, 0, 0, 255)], 0, 1, 2)])).length, 64)
  })
})

describe("render: EMF 자르기", () => {
  const square = rec(43, [0, 0, 10, 10]), base = [select(NULL_PEN), brush(1, RED)]
  /** 도형마다 둘러싼 자르기 모양(바깥부터) */
  const clips = (svg: string): string[][] => {
    const defs = new Map([...svg.matchAll(/<clipPath id="([^"]+)">(.*?)<\/clipPath>/g)].map(m => [m[1], m[2]]))
    const out: string[][] = [], open: string[] = []
    for (const m of svg.replace(/<clipPath.*?<\/clipPath>/g, "").matchAll(/<g clip-path="url\(#([^)]+)\)">|(<\/g>)|<path /g)) {
      if (m[1]) open.push(defs.get(m[1])!)
      else if (m[2]) open.pop()
      else out.push([...open])
    }
    assert.equal(open.length, 0, "닫지 않은 묶음")
    return out
  }

  it("INTERSECTCLIPRECT 는 상자를 겹치고 SAVEDC·RESTOREDC 가 되돌린다. 같은 자르기는 한 묶음이다", () => {
    const svg = svgOf([...base, square, rec(33), rec(30, [0, 0, 50, 50]), square, square, rec(30, [20, 30, 90, 90]), square, rec(34, [-1]), square])
    assert.deepEqual(clips(svg), [[], [`<rect x="0" y="0" width="50" height="50"/>`], [`<rect x="0" y="0" width="50" height="50"/>`], [`<rect x="20" y="30" width="30" height="20"/>`], []])
    assert.equal((svg.match(/<g clip-path/g) ?? []).length, 2)
  })

  it("겹치는 곳이 없으면 그리지 않고, 그림 전체를 덮는 자르기는 묶지 않는다", () => {
    const svg = svgOf([...base, rec(33), rec(30, [0, 0, 5, 5]), rec(30, [7, 7, 9, 9]), square, rec(34, [-1]), rec(30, [-5, -5, 2000, 2000]), square])
    assert.deepEqual(clips(svg), [[]])
    // 위아래로만, 좌우로만 떨어진 상자와 그림 밖의 상자
    for (const far of [[0, 7, 5, 9], [7, 0, 9, 5], [2000, 0, 2010, 10]]) assert.equal(emfToSvg(emf([...base, ...(far[0] < 1000 ? [rec(30, [0, 0, 5, 5])] : []), rec(30, far), square])), null, String(far))
  })

  it("dual EMF 에서 값이 모두 0 인 상자는 자르지 않는다(GDI+ 가 아이콘의 자르기 상자를 장치 화소 상자와 겹쳐 적은 빈 상자다. 겉 WMF 에도 그 안의 도형이 있다)", () => {
    const records = [...base, rec(33), rec(30, [0, 0, 50, 50]), rec(30, [0, 0, 0, 0]), square, rec(30, [8, 8, 8, 8]), square, rec(34, [-1]), square]
    assert.deepEqual(clips(svgOf([DUAL, ...records])), [[`<rect x="0" y="0" width="50" height="50"/>`], []])
    assert.deepEqual(clips(svgOf(records)), [[]])
  })

  /** EXTSELECTCLIPRGN: 방식과 사각형들 */
  const rgn = (mode: number, ...rects: number[][]): Uint8Array => rects.length ? rec(75, [32 + rects.length * 16, mode, 32, 1, rects.length, rects.length * 16, 0, 0, 0, 0, ...rects.flat()]) : rec(75, [0, mode])

  it("EXTSELECTCLIPRGN: 장치 화소 사각형으로 바꾸기·교집합·빼기, 자료가 없으면 자르기를 없앤다", () => {
    const svg = svgOf([...base, world(2, 0, 0, 2, 0, 0), rgn(5, [0, 0, 60, 60]), square, rgn(1, [30, 30, 90, 90]), square, rgn(5, [0, 0, 9, 9], [20, 20, 29, 29]), square, rgn(5), square, rgn(5, [0, 0, 60, 60]), rgn(4, [10, 10, 20, 20]), square])
    const c = clips(svg)
    assert.deepEqual(c[0], [`<rect x="0" y="0" width="60" height="60"/>`])
    assert.deepEqual(c[1], [`<rect x="30" y="30" width="30" height="30"/>`])
    assert.deepEqual(c[2], [`<path d="M0,0 9,0 9,9 0,9ZM20,20 29,20 29,29 20,29Z"/>`])
    assert.deepEqual(c[3], [])
    assert.deepEqual(c[4], [`<rect x="0" y="0" width="60" height="60"/>`, `<path d="M0,0 1000,0 1000,500 0,500ZM10,10 20,10 20,20 10,20Z" clip-rule="evenodd"/>`])
  })

  it("영역으로 자르기를 합치거나(RGN_OR) 겹친 곳을 빼는(RGN_XOR) 것은 두 도형을 한 경로로 적는다. 자르기가 없으면 합쳐도 그대로 전체고, 남는 곳이 없는 자르기에는 바꾸기와 같다", () => {
    const [one, two, far] = [[0, 0, 10, 10], [5, 5, 15, 15], [50, 50, 60, 60]], [a, b] = ["M0,0 10,0 10,10 0,10Z", "M5,5 15,5 15,15 5,15Z"]
    const svg = svgOf([...base, rgn(5, one), rgn(2, two), square, rgn(5, one), rgn(3, two), square, rgn(5), rgn(2, two), square, rgn(3, two), square])
    assert.deepEqual(clips(svg), [[`<path d="${a}${b}"/>`], [`<path d="${a}${b}" clip-rule="evenodd"/>`], [], [`<path d="M0,0 1000,0 1000,500 0,500Z${b}" clip-rule="evenodd"/>`]])
    for (const mode of [2, 3]) assert.deepEqual(clips(svgOf([...base, rgn(5, one), rgn(1, far), rgn(mode, two), square])), [[`<rect x="5" y="5" width="10" height="10"/>`]])
    assert.equal(emfToSvg(emf([...base, rgn(5, one), rgn(1, far), rgn(4, two), square])), null, "남는 곳이 없는 자르기에서 빼기")
  })

  it("clipPath 하나로 적지 못하는 경로 자르기가 있으면 WMF 에 든 것은 겉 WMF 로 그린다: 합치기(RGN_OR)는 채움 규칙이 다른 두 도형이고, 감은 수로 채우는 경로의 대칭차·빼기는 스스로 겹친 곳이 밖이 된다", () => {
    const path = [rec(59), rec(27, [0, 0]), rec(54, [40, 0]), rec(54, [40, 40]), rec(60)]
    const inner = (...r: Uint8Array[]): boolean => emfToSvg(emf([...base, ...r, square]), undefined, true) !== null
    assert.deepEqual([inner(rgn(5, [0, 0, 9, 9]), ...path, rec(67, [2])), inner(...path, rec(67, [2])), inner(rgn(5, [0, 0, 9, 9]), ...path, rec(67, [3])), inner(rgn(5, [0, 0, 9, 9]), rgn(2, [5, 5, 15, 15]))], [false, true, true, true])
    assert.ok(inner(rgn(5, [0, 0, 9, 9]), rgn(1, [50, 50, 60, 60]), ...path, rec(67, [2])), "남는 곳이 없는 자르기에 합치기")
    assert.ok(inner(rgn(5, [0, 0, 9, 9]), rec(67, [2])), "적어 둔 경로가 없다")
    const byRule = (rule: number): boolean[] => [1, 3, 4, 5].map(mode => inner(rgn(5, [0, 0, 9, 9]), rec(19, [rule]), ...path, rec(67, [mode])))
    assert.deepEqual([byRule(1), byRule(2)], [[true, true, true, true], [true, false, false, true]])
    // 경로로 자른 자리에 영역을 합치거나 대칭차를 내는 것도 적지 못한다. 교집합·빼기는 도형을 하나 더 겹친다
    assert.deepEqual([1, 2, 3, 4, 5].map(mode => inner(...path, rec(67, [5]), rgn(mode, [5, 5, 15, 15]))), [true, false, false, true, true])
  })

  it("OFFSETCLIPRGN 은 논리 단위만큼 자르기를 옮긴다. 자르기가 없으면 옮길 것이 없다", () => {
    const svg = svgOf([...base, world(2, 0, 0, 2, 0, 0), rec(26, [5, 10]), square, rec(30, [0, 0, 10, 10]), rec(26, [5, 10]), square])
    assert.deepEqual(clips(svg), [[], [`<rect x="10" y="20" width="20" height="20"/>`]])
    // 그림 밖으로 나갔던 자리도 안으로 옮겨 온다
    assert.deepEqual(clips(svgOf([...base, rec(30, [-20, 0, 10, 10]), rec(26, [15, 0]), square])), [[`<rect x="0" y="0" width="25" height="10"/>`]])
  })

  it("겹쳐 쌓는 자르기 도형은 SETMETARGN 이 바탕에 넘긴 것까지 64개다", () => {
    const cut = (k: number, mode: number): Uint8Array[] => [rec(59), rec(27, [0, 0]), rec(54, [40 + k, 0]), rec(54, [40, 40]), rec(60), rec(67, [mode])]
    const depth = (of: (k: number) => Uint8Array[]): number => clips(svgOf([...base, ...Array.from({ length: 70 }, (_, k) => of(k)).flat(), square]))[0].length
    assert.equal(depth(k => cut(k, 1)), 64)
    assert.equal(depth(k => [...cut(k, 1), ...(k % 10 ? [] : [rec(28)])]), 64)
    // 방식마다: 넘으면 자르지 못한 도형이 있는 것이라 WMF 에 든 것은 겉 WMF 로 그린다
    const some = rgn(5, [0, 0, 300, 300]), each: Record<number, (k: number) => Uint8Array[]> = { 1: k => cut(k, 1), 2: k => [some, rgn(2, [0, 0, 400 + k, 400])], 3: k => [some, ...cut(k, 3)], 4: k => cut(k, 4), 5: k => cut(k, 5) }
    for (const mode of [1, 2, 3, 4, 5]) {
      const pile = (n: number): boolean => emfToSvg(emf([...base, ...Array.from({ length: n }, (_, k) => [...each[mode](k), rec(28)]).flat(), rec(43, [0, 0, 900, 400])]), undefined, true) !== null
      assert.equal(depth(k => [...each[mode](k), rec(28)]), 64, `방식 ${mode}`)
      assert.deepEqual([pile(60), pile(70)], [true, false], `방식 ${mode}`)
    }
  })

  it("SELECTCLIPPATH 는 경로로 자르고, SETMETARGN 은 지금 자르기를 바탕에 넘겨 뒤 바꾸기로도 풀리지 않는다", () => {
    const triangle = [rec(59), rec(27, [0, 0]), rec(54, [40, 0]), rec(54, [40, 40]), rec(61), rec(60)]
    const svg = svgOf([...base, ...triangle, rec(67, [5]), square, rec(30, [0, 0, 20, 20]), rec(28), rec(75, [0, 5]), square, rec(29, [5, 5, 9, 9]), square])
    const c = clips(svg), tri = `<path d="M0,0L40,0L40,40Z" clip-rule="evenodd"/>`, rect = `<rect x="0" y="0" width="20" height="20"/>`
    assert.deepEqual(c[0], [tri])
    assert.deepEqual(c[1], [rect, tri])
    assert.deepEqual(c[2].slice(0, 2), [rect, tri])
    assert.match(c[2][2], /M5,5 9,5 9,9 5,9Z" clip-rule="evenodd"/)
  })
})

describe("render: EMF 글", () => {
  const base = [font(1, -20), rec(22, [24]), rec(18, [1])]
  const spans = (svg: string): string[][] => [...svg.matchAll(/<tspan x="([^"]*)">([^<]*)<\/tspan>/g)].map(m => [m[1], m[2]])

  it("글자마다 간격대로 자리를 적고 글꼴·색·굵기를 옮긴다. 빈칸은 앞 글자에 붙이고 제어 글자는 자리만 둔다", () => {
    const svg = svgOf([...base, font(2, -20, { weight: 700, italic: true, face: "맑은 고딕" }), rec(24, [RED]), text(100, 50, "가 나\x01<", [20, 8, 20, 5, 10]), text(5, 6, "다")])
    assert.match(svg, /<text y="50" font-size="20" font-family="'Malgun Gothic',[^"]*sans-serif" fill="#ff0000" font-weight="bold" font-style="italic"><tspan x="100">가 <\/tspan><tspan x="128">나<\/tspan><tspan x="153">&lt;<\/tspan><\/text>/)
    assert.match(svg, /<text x="5" y="6" [^>]*>다<\/text>/)
    for (const dx of [[9, 9], []]) assert.equal(emfToSvg(emf([...base, text(0, 0, "  ", dx)])), null)
  })

  it("가운데·오른쪽 정렬은 간격 합으로, 위 기준은 글자 높이만큼 내려 맞춘다", () => {
    const at = (align: number): string[] => /<text(?: x="([^"]*)")? y="([^"]*)"/.exec(svgOf([...base, rec(22, [align]), text(100, 50, "가", [20])]))!.slice(1)
    assert.deepEqual(at(24 | 6), ["90", "50"])
    assert.deepEqual(at(24 | 2), ["80", "50"])
    assert.equal(at(0)[1], "66.8")
    assert.ok(Number(at(8)[1]) > 45 && Number(at(8)[1]) < 48.5, at(8)[1])
    // 위 기준에서 기준선까지는 글꼴마다 다르다: 돋움·한글 제목체 0.83~0.85, Arial 0.91~0.92(rhwp teacher-eval-survey 한컴 PDF 10~15쪽 도표 글 836자)
    assert.match(svgOf([...base, rec(22, [0]), font(2, -20, { face: "Arial", charset: 0 }), text(100, 50, "a", [20])]), /<text x="100" y="68.2" /)
  })

  it("현재 자리에 쓰는 글(TA_UPDATECP)은 쓴 폭만큼 현재 자리를 옮긴다", () => {
    const svg = svgOf([...base, rec(22, [25]), rec(27, [30, 40]), text(0, 0, "가나"), text(0, 0, "다")])
    assert.deepEqual(spans(svg), [["30", "가"], ["40", "나"]])
    assert.match(svg, /<text x="50" y="40" [^>]*>다/)
  })

  it("배율·이동 변환은 크기와 자리로 풀고, 돌린 글(escapement·세계 변환)은 행렬로 돌린다", () => {
    const scaled = svgOf([...base, world(0.5, 0, 0, 0.5, 100, 10), text(20, 20, "가나", [40, 40])])
    assert.match(scaled, /<text y="20" font-size="10" /)
    assert.deepEqual(spans(scaled), [["110", "가"], ["130", "나"]])
    const turned = svgOf([font(1, -20, { turn: 900 }), rec(22, [24]), text(100, 200, "가나", [20, 20])])
    assert.match(turned, /<text transform="matrix\(0 -1 1 0 100 200\)" font-size="20" [^>]*><tspan x="0">가<\/tspan><tspan x="20">나<\/tspan>/)
    assert.match(svgOf([...base, world(0, 1, -1, 0, 0, 0), text(100, 0, "가")]), /<text transform="matrix\(0 1 -1 0 0 100\)" x="0" /)
    // 가로만 두 배(GM_ADVANCED)는 글자도 가로로 늘인다. GM_COMPATIBLE 은 높이만 따른다
    assert.match(svgOf([...base, world(2, 0, 0, 1, 0, 0), text(10, 20, "가")]), /<text transform="matrix\(2 0 0 1 20 20\)" x="0" font-size="20"/)
    assert.match(svgOf([...base, rec(17, [8]), rec(9, [1, 1]), rec(11, [2, 1]), text(10, 20, "가", [10], 0, [0, 0, 0, 0], 1)]), /<text x="20" y="20" font-size="20"/)
  })

  it("\"@\" 글꼴은 세로쓰기: 아래로 흐르는 줄에서 한글을 세워 쌓는다(코리아 보도자료 156775902 한컴 PDF 4쪽 도표의 지역 이름)", () => {
    const svg = svgOf([font(1, -20, { face: "@맑은 고딕" }), rec(22, [24]), world(0, 1, -1, 0, 100, 50), text(0, 0, "경기", [20, 20])])
    assert.deepEqual([...svg.matchAll(/<text x="([^"]*)" y="([^"]*)"[^>]*>([^<]*)</g)].map(m => m.slice(1)), [["96", "66.2", "경"], ["96", "86.2", "기"]])
    assert.doesNotMatch(svg, /@/)
  })

  it("기호 글꼴 자리(U+F000 대)는 뜻이 같은 글자로, 짝 글자(대리 쌍)와 결합 부호는 나누지 않는다. 아랍 글은 통째로 쓴다", () => {
    const wing = svgOf([font(1, -20, { face: "Wingdings", charset: 2 }), rec(22, [24]), text(0, 20, "\uf0e0"), font(2, -20, { face: "Symbol", charset: 2 }), text(0, 40, "\uf0b7")])
    assert.deepEqual([...wing.matchAll(/>([^<>]+)<\/text>/g)].map(m => m[1]), ["→", "•"])
    assert.deepEqual(spans(svgOf([...base, text(0, 20, "\ud83d\ude00a\u0301b", [10, 10, 10, 0, 10])])), [["0", "\ud83d\ude00"], ["20", "a\u0301"], ["30", "b"]])
    assert.match(svgOf([...base, text(10, 20, "تسجيل")]), /<text x="10" y="20" [^>]*>تسجيل<\/text>/)
  })

  it("기호 글꼴은 글자 코드 0x21~0xFF 자리에 기호를 둔다: Symbol 로 적은 \"m\" 은 μ 다. 한글·영문 문자 집합으로 고르면 보통 글자다", () => {
    const shown = (face: string, charset: number, s: string, dx?: number[]): string => /<text [^>]*>([^<]*)</.exec(svgOf([font(1, -20, { face, charset }), rec(22, [24]), text(0, 20, s, dx)]))![1]
    assert.deepEqual([shown("Symbol", 2, "m"), shown("Symbol", 1, "\u00a3"), shown("Symbol", 2, "m \u00a3", []), shown("Symbol", 2, "\uf06d", [])], ["μ", "≤", "μ ≤", "μ"])
    assert.deepEqual([shown("Wingdings", 2, "\u00e0"), shown("Symbol", 0, "m"), shown("Arial", 1, "m")], ["→", "m", "m"])
    assert.deepEqual([shown("Wingdings", 2, "\u0081"), shown("Symbol", 2, "\u00a0", []), shown("Wingdings", 2, "\u00e0 \uf0e0\uf020\u00e0", [])], ["①", "€", "→ → →"])
  })

  it("XML 에 쓸 수 없는 글자(U+FFFE·U+FFFF)는 뺀다. 하나만 있어도 그림이 통째로 깨진다", () => {
    const svg = svgOf([...base, text(0, 20, `가${String.fromCharCode(0xffff, 0xfffe)}나`, [10, 10, 10, 10])])
    assert.deepEqual(spans(svg), [["0", "가"], ["30", "나"]])
  })

  it("불투명 상자·자르기 옵션과 밑줄·취소선, 불투명 배경(SETBKMODE)", () => {
    const svg = svgOf([...base, rec(25, [GREEN]), text(0, 20, "가", [20], 2 | 4, [0, 0, 30, 30]), font(2, -20, { underline: true }), text(100, 20, "나", [20]), font(2, -20, { strike: true }), text(200, 20, "다", [20])])
    assert.match(svg, /<path d="M0,0 30,0 30,30 0,30Z" fill="#00ff00"\/>/)
    assert.match(svg, /<clipPath id="[^"]+"><rect x="0" y="0" width="30" height="30"\/><\/clipPath><g clip-path="[^"]+"><text [^>]*>가<\/text><\/g>/)
    assert.match(svg, /나<\/text><path d="M100,21[^"]*" fill="#000000"\/>/)
    assert.match(svg, /다<\/text><path d="M200,14 220,14 220,15\.2 200,15\.2Z" fill="#000000"\/>/)
    // 배경은 글자 상자(기준선 위 0.84, 아래 0.12)를 채운다
    assert.match(svgOf([...base, rec(18, [2]), rec(25, [GREEN]), text(100, 50, "가", [20])]), /<path d="M100,33\.2 120,33\.2 120,52\.4 100,52\.4Z" fill="#00ff00"\/><text /)
  })

  it("양수로 적은 글꼴 높이는 위아래 여백을 넣은 값이라 글자는 그보다 작다(WMF 와 같은 규칙)", () => {
    assert.match(svgOf([font(1, 20), rec(22, [24]), text(0, 20, "가")]), / font-size="17" /)
  })

  it("EXTTEXTOUTA 는 글꼴의 문자 집합으로 풀고 2바이트 글자는 간격 두 칸을 더한다. ETO_PDY 간격은 가로만 쓴다", () => {
    const ansi = (bytes: number[], dx: number[]): Uint8Array => rec(83, cat(i32(...box, 2), f32(1, 1), i32(0, 20, bytes.length, 76, 0, 0, 0, 0, 0, 76 + Math.ceil(bytes.length / 4) * 4), Uint8Array.from({ length: Math.ceil(bytes.length / 4) * 4 }, (_, k) => bytes[k] ?? 0), i32(...dx)))
    assert.deepEqual(spans(svgOf([...base, ansi([0xb0, 0xa1, 0x61, 0x62], [9, 11, 7, 5])])), [["0", "가"], ["20", "a"], ["27", "b"]])
    // 기호 글꼴의 글자는 1바이트다
    assert.deepEqual(spans(svgOf([...base, font(2, -20, { face: "Symbol", charset: 2 }), ansi([0x6d, 0xa3], [9, 11])])), [["0", "μ"], ["9", "≤"]])
    assert.deepEqual(spans(svgOf([...base, font(2, -20, { face: "Wingdings", charset: 2 }), ansi([0x81, 0x82], [9, 11])])), [["0", "①"], ["9", "②"]])
    assert.deepEqual(spans(svgOf([...base, text(0, 20, "가나다", [10, 1, 20, 2, 30, 3], 0x2000)])), [["0", "가"], ["10", "나"], ["30", "다"]])
  })

  it("SMALLTEXTOUT: 상자가 있으면 그 상자로 칠하고 자르며, 1바이트 글자도 읽는다", () => {
    /** 옵션 0x100 은 상자 없음, 0x200 은 1바이트 글자 */
    const small = (opt: number, rect: number[], chars: Uint8Array, n: number): Uint8Array => rec(108, cat(i32(10, 20, n, opt, 2), f32(1, 1), i32(...rect), chars))
    assert.match(svgOf([...base, small(0x300, [], Uint8Array.of(0x41, 0x62), 2)]), /<text x="10" y="20" [^>]*>Ab<\/text>/)
    assert.match(svgOf([...base, small(0x100, [], i16(0xac00), 1)]), /<text x="10" y="20" [^>]*>가<\/text>/)
    const boxed = svgOf([...base, rec(25, [GREEN]), small(2 | 4, [0, 0, 30, 25], i16(0xac00), 1)])
    assert.match(boxed, /<path d="M0,0 30,0 30,25 0,25Z" fill="#00ff00"\/><clipPath id="[^"]+"><rect x="0" y="0" width="30" height="25"\/><\/clipPath><g clip-path="[^"]+"><text [^>]*>가<\/text><\/g>/)
  })
})
