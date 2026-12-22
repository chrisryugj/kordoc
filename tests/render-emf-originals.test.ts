/**
 * EMF 그림의 원본을 찾아 그리는 길: WMF 주석에 나눠 든 EMF, dual EMF 의 EMF+ 그림, 문서에 따로 든 EMF. 변환 상한과 손상된 파일도 여기서 본다
 * (rhwp wmf_fill_shapes 한컴 PDF 2·3쪽: WMF 만으로는 아이콘과 회색 격자 상자가 없었다).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { emfToSvg, metafileEmfSvg } from "../src/render/emf-svg.js"
import { embeddedEmf, emfClipSpace, isEmf } from "../src/image/emf.js"
import { encodePng } from "../src/image/transcode.js"
import { newWmfBudget, wmfToSvg } from "../src/render/wmf-svg.js"
import { imageDataUri } from "../src/render/svg-content.js"
import { budget as ms } from "./time-budget.js"
import { BLUE, DUAL, G, GREEN, K, NULL_BRUSH, NULL_PEN, PLUS_VERSION, PNG, PNG_URI, R, RED, W, bitmapData, box, brush, cat, dib, drawImage, emf, f32, font, i16, i32, image, metafileData, pad, paths, pen, plus, plusWorld, pngs, poly16, prec, rec, select, stretch, svgOf, text, wmfWith, world } from "./helpers/emf-records.js"

/** 쪽에 실리는 그림의 SVG 글 */
const drawn = (bytes: Uint8Array, wmf = newWmfBudget()): string => Buffer.from(imageDataUri({ bytes, mime: "image/wmf", wmf } as Parameters<typeof imageDataUri>[0]).split(",")[1], "base64").toString("utf8")

describe("render: WMF 안에 든 EMF", () => {
  const inner = emf([brush(1, RED), select(NULL_PEN), ...Array.from({ length: 30 }, (_, k) => rec(43, [k, 0, k + 10, 10]))])

  it("조각을 이어 원본 EMF 를 꺼내 그것으로 그린다", () => {
    const wmf = wmfWith(inner)
    assert.deepEqual(embeddedEmf(wmf), inner)
    assert.equal(paths(metafileEmfSvg(wmf)!).length, 30)
    assert.equal(drawn(wmf), metafileEmfSvg(wmf))
    // 배치 머리(22바이트)가 앞에 붙은 WMF
    assert.deepEqual(embeddedEmf(cat(i32(0x9ac6cdd7 | 0), new Uint8Array(18), wmf)), inner)
    // 명세대로 EMF 낱말의 XOR 을 뒤집어 적은 검사합
    const spec = wmf.slice(), v = new DataView(spec.buffer)
    v.setUint16(18 + 22, ~inner.reduce((x, b, k) => x ^ (k % 2 ? b << 8 : b), 0) & 0xffff, true)
    assert.notDeepEqual(spec, wmf)
    assert.deepEqual(embeddedEmf(spec), inner)
  })

  it("조각이 빠지거나 크기·검사합이 맞지 않으면 겉 WMF 로 그린다", () => {
    const flip = (at: number): Uint8Array => { const w = wmfWith(inner); w[at] ^= 1; return w }
    const bad = [
      wmfWith(inner, 200, p => p.slice(0, -1)),
      wmfWith(inner, 200, p => [p[0], p[2], p[1], ...p.slice(3)]),
      flip(18 + 244 + 16), // 둘째 조각의 주석 종류
      flip(18 + 44 + 150), // 첫 조각의 EMF 자료
      wmfWith(new Uint8Array(500)),
    ]
    for (const w of bad) {
      assert.equal(embeddedEmf(w), null)
      assert.equal(metafileEmfSvg(w), null)
      assert.equal(drawn(w), wmfToSvg(w))
    }
  })

  it("EMF+ 만 든 그림은 그리지 않는다: 따로 든 것은 경고, WMF 에 든 것은 겉 WMF 로", () => {
    const plus = (flags: number): Uint8Array => rec(70, cat(i32(20, 0x2b464d45), i16(0x4001, flags), i32(12, 0)))
    const only = emf([plus(0), brush(1, RED), rec(43, [0, 0, 10, 10])]), warnings: string[] = []
    const budget = newWmfBudget(warnings)
    assert.equal(emfToSvg(only, budget), null)
    assert.equal(emfToSvg(only, budget), null)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /EMF\+/)
    assert.equal(metafileEmfSvg(wmfWith(only), budget), null)
    assert.equal(warnings.length, 1)
    assert.ok(emfToSvg(emf([plus(1), brush(1, RED), rec(43, [0, 0, 10, 10])])))
  })

  it("그리지 못하는 부분(글리프 번호로만 적힌 글, 팔레트 번호 비트맵, 가림 비트맵 따위)이 있으면 WMF 에 든 것은 겉 WMF 로, 따로 든 것은 그 부분만 빼고 경고한다", () => {
    const { bmi, bits } = dib([[R, G]]), palette = rec(81, cat(i32(...box, 0, 0, 0, 0, 2, 1, 80, bmi.length, 80 + bmi.length, bits.length, 1, 0x00cc0020, 20, 10), bmi, bits))
    const cut = (...r: Uint8Array[]): Uint8Array => cat(rec(59), rec(27, [0, 0]), rec(54, [40, 0]), rec(54, [40, 40]), rec(60), rec(67, [5]), ...r), rect = [32, 1, 1, 16, 0, 0, 0, 0, 0, 0, 9, 9]
    const parts: Array<[string, Uint8Array]> = [["글리프 번호", text(0, 0, "가", [20], 0x10)], ["묶지 않은 글(SMALLTEXTOUT)의 글리프 번호", rec(108, cat(i32(0, 0, 1, 0x110, 2), f32(1, 1), i16(0x41)))], ["팔레트 번호 비트맵", palette], ["경로 자르기 옮기기", cut(rec(26, [1, 1]))], ["경로 자르기에 합치기", cut(rec(75, [48, 2, ...rect]))], ["오른쪽에서 왼쪽 배치", rec(115, [1])], ...[53, 66, 72, 73, 78, 79, 96, 97].map((type): [string, Uint8Array] => [`레코드 ${type}`, rec(type, Array(40).fill(0))])]
    for (const [name, part] of parts) {
      const image = emf([rec(43, [0, 0, 10, 10]), font(1, -20), part]), warnings: string[] = [], budget = newWmfBudget(warnings)
      assert.equal(metafileEmfSvg(wmfWith(image), budget), null, name)
      assert.deepEqual(warnings, [], name)
      assert.equal(paths(emfToSvg(image, budget) ?? "").length, 1, name)
      emfToSvg(image, budget)
      assert.equal(warnings.length, 1, name)
      assert.match(warnings[0], /EMF/, name)
    }
    // 글자가 없는 글리프 번호 글(불투명 상자만 칠한다)과 왼쪽에서 오른쪽 배치는 빠지는 것이 없다
    const whole = metafileEmfSvg(wmfWith(emf([rec(115, [0]), text(0, 0, "", [], 0x12, [0, 0, 5, 5])])))
    assert.deepEqual(paths(whole ?? ""), ["M0,0 5,0 5,5 0,5Z"])
  })
})

describe("render: dual EMF 의 EMF+ 그림 원본", () => {
  /** GDI+ 가 적는 대체 레코드: 자르기 상자 안에 1비트 가림판과 색을 줄인 비트맵 */
  const fallback = [rec(33), rec(30, [10, 20, 60, 90]), stretch([[K, W]], [10, 20, 200, 100], 0x00ee0086), stretch([[R, W]], [10, 20, 200, 100], 0x008800c6), rec(34, [-1])]
  const draw = drawImage(3, [0, 0, 100, 0, 0, 50], [-0.5, -0.5, 2, 2]), base = [select(NULL_PEN), brush(1, RED), DUAL]
  const after = [plus(prec(0x4021, 7)), rec(43, [500, 0, 510, 10])]

  it("PNG 그림은 원본 그대로 한 번만 싣고 뒤따르는 대체 비트맵은 건너뛴다. 자르기는 대체 레코드의 것이다", () => {
    const svg = svgOf([...base, plus(plusWorld(2, 0, 0, 2, 10, 20), image(3, bitmapData(PNG)), draw), ...fallback, ...after])
    assert.deepEqual([...svg.matchAll(/href="([^"]+)"/g)].map(m => m[1]), [PNG_URI])
    assert.match(svg, /<clipPath id="e0"><rect x="10" y="20" width="50" height="70"\/><\/clipPath><g clip-path="url\(#e0\)"><g transform="matrix\(200 0 0 100 10 20\)"><svg width="1" height="1" viewBox="-0.5 -0.5 2 2" preserveAspectRatio="none"><image x="-0.5" y="-0.5" width="2" height="2" /)
    assert.deepEqual(paths(svg), ["M500,0 510,0 510,10 500,10Z"]) // 다음 EMF+ 주석부터는 다시 그린다
  })

  it("frame 왼쪽·위를 빼고, 돌린 자리와 원본의 일부만 쓰는 상자를 따른다", () => {
    const at = (records: Uint8Array[], frame?: number[]): string[] => [.../<g transform="matrix\(([^)]+)\)"><svg [^>]*viewBox="([^"]+)"/.exec(svgOf([...base, plus(image(3, bitmapData(PNG)), ...records), ...fallback.slice(2, 4)], ...(frame ? [frame] : [])))!].slice(1)
    assert.deepEqual(at([plusWorld(0, 1, -1, 0, 300, 100), draw], [1000, 500, 6000, 3000]), ["0 100 -50 0 200 50", "-0.5 -0.5 2 2"])
    assert.deepEqual(at([drawImage(3, [10, 20, 60, 20, 10, 120], [0.5, -0.5, 1, 2], 0)]), ["50 0 0 100 10 20", "0.5 -0.5 1 2"])
    // 원본 밖으로 나간 만큼은 대상에서도 비운다
    assert.deepEqual(at([drawImage(3, [0, 0, 100, 0, 0, 50], [-0.5, -0.5, 4, 2])]), ["50 0 0 50 0 0", "-0.5 -0.5 2 2"])
  })

  it("세계 변환의 곱하기·옮기기·늘이기·돌리기(앞·뒤 곱)와 저장·되돌리기", () => {
    const at = (...r: Uint8Array[]): string => /<g transform="matrix\(([^)]+)\)"><svg /.exec(svgOf([...base, plus(image(3, bitmapData(PNG)), ...r, draw), ...fallback.slice(2, 4)]))![1]
    assert.equal(at(plusWorld(2, 0, 0, 2, 10, 20), prec(0x402c, 0, f32(1, 0, 0, 1, 5, 5))), "200 0 0 100 20 30")
    assert.equal(at(plusWorld(2, 0, 0, 2, 10, 20), prec(0x402d, 0x2000, f32(5, 5))), "200 0 0 100 15 25")
    assert.equal(at(prec(0x402e, 0, f32(3, 2)), prec(0x402f, 0x2000, f32(90))), "0 300 -100 0 0 0")
    assert.equal(at(plusWorld(2, 0, 0, 2, 1, 1), prec(0x4025, 0, i32(7)), prec(0x402b, 0), prec(0x4026, 0, i32(7)), prec(0x4030, 2, f32(2))), "400 0 0 200 2 2")
  })

  it("조각으로 나눠 적은 개체를 잇는다. JPEG 도 그대로 싣는다", () => {
    const jpeg = Uint8Array.of(0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 4, 0, 6, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1, 0xff, 0xd9)
    const whole = bitmapData(jpeg), part = (a: number, b: number): Uint8Array => prec(0x4008, 0x8503, cat(i32(whole.length), whole.subarray(a, b)))
    const svg = svgOf([...base, plus(part(0, 20)), plus(part(20, 32)), plus(prec(0x4008, 0x0503, whole.subarray(32)), draw), ...fallback])
    assert.match(svg, /<image x="-0.5" y="-0.5" width="6" height="4" preserveAspectRatio="none" href="data:image\/jpeg;base64,([^"]+)"\/>/)
    assert.deepEqual([...Buffer.from(/jpeg;base64,([^"]+)/.exec(svg)![1], "base64").subarray(0, jpeg.length)], [...jpeg])
    // 조각이 4,096개를 넘으면 잇지 않고 대체 레코드로 그린다
    const split = (n: number): boolean => svgOf([...base, plus(part(0, 20), ...Array.from({ length: n }, () => part(20, 20)), prec(0x4008, 0x0503, whole.subarray(20)), draw), ...fallback]).includes("data:image/jpeg")
    assert.deepEqual([split(10), split(5000)], [true, false])
  })

  /** Office 아이콘: EMF+ 만 든 EMF */
  const icon = (...r: Uint8Array[]): Uint8Array => emf([plus(prec(0x4001, 0, new Uint8Array(16)), prec(0x4030, 2, f32(1)), prec(0x4032, 0x100, f32(0, 0, 48, 48)), ...r), plus(prec(0x4034, 0))])
  const pathData = (flags: number, pts: number[], types: number[]): Uint8Array => pad(cat(i32(PLUS_VERSION, types.length, flags), flags & 0x4000 ? i16(...pts) : f32(...pts), Uint8Array.from(types)))
  const curve = pathData(0x2000, [0, 0, 10, 0, 10, 5, 10, 10, 5, 10.5, 20, 20, 30, 20], [0, 1, 3, 3, 0x83, 0, 1])
  const argb = (id: number, color: number): Uint8Array => prec(0x4014, 0x8000 | id, i32(color | 0))
  /** 펜 개체: 끝 모양 둘·모서리·마이터 한도·점선 시작을 적은 단색 펜 */
  const penData = (cap: number, join: number, width: number, color: number, flags = 0x9e, end = cap): Uint8Array => cat(i32(PLUS_VERSION, 0, flags, 0), f32(width), i32(cap, end, join), f32(8, 0), i32(PLUS_VERSION, 0, color | 0))

  it("아이콘(EMF+ 만 든 EMF)은 경로를 원본대로 그린다. 대체 레코드가 비어 있어도 그린다(rhwp wmf_fill_shapes 한컴 PDF 2·3쪽 지구본·톱니바퀴·로봇 팔)", () => {
    const file = icon(prec(0x4008, 0x301, curve), argb(1, 0xff4c4948), prec(0x4008, 0x302, pathData(0x4000, [0, 0, 8, 0, 8, 8], [0, 1, 0x81])), argb(2, 0x800000ff), plusWorld(2, 0, 0, 2, 1, 0),
      prec(0x4008, 0x203, penData(2, 2, 2.5, 0xff97552f)), prec(0x4015, 2, i32(3)), prec(0x4008, 0x204, penData(0, 3, 1, 0xff000000)), prec(0x4015, 2, i32(4)))
    // 대체 레코드: 놓는 상자로 자르고 SETMETARGN, 그 안의 자르기는 아이콘 좌표와 장치 화소를 겹친 엉뚱한 상자다(코리아 보도자료 156627451 한컴 PDF 3쪽 로봇 팔)
    const draw = (...inside: Uint8Array[]): string => svgOf([...base, plus(image(3, metafileData(file)), drawImage(3, [100, 50, 149, 50, 100, 99], [-0.51, -0.51, 49, 49])),
      rec(33), rec(30, [100, 50, 149, 99]), rec(28), rec(33), ...inside, rec(34, [-1]), rec(34, [-1]), ...after])
    const svg = draw()
    assert.equal(draw(rec(30, [100, 50, 110, 60]), rec(43, [0, 0, 200, 200])), svg)
    assert.match(svg, /<rect x="100" y="50" width="49" height="49"\/><\/clipPath><g clip-path="url\(#e0\)"><g transform="matrix\(48 0 0 48 100\.51 50\.51\)"><svg width="1" height="1" viewBox="0 0 48 48" preserveAspectRatio="none">/)
    assert.deepEqual([...svg.matchAll(/<path [^>]*>/g)].map(m => m[0]).slice(0, -1), [
      `<path d="M0,0L10,0C10,5 10,10 5,10.5ZM20,20L30,20" fill="#4c4948"/>`,
      `<path d="M0,0L8,0L8,8Z" fill="#0000ff" fill-opacity="0.5" fill-rule="evenodd"/>`,
      `<path d="M1,0L17,0L17,16Z" fill="none" stroke="#97552f" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`,
      `<path d="M1,0L17,0L17,16Z" fill="none" stroke="#000000" stroke-width="2" stroke-miterlimit="8"/>`,
    ])
  })

  it("원본을 다 읽지 못하면 대체 레코드로 그린다", () => {
    const kept = (...r: Uint8Array[]): number => pngs(svgOf([...base, plus(...r), ...fallback])).length
    const png = image(3, bitmapData(PNG)), src = [-0.5, -0.5, 49, 49], place = [0, 0, 49, 0, 0, 49]
    const withIcon = (...r: Uint8Array[]): number => kept(image(3, metafileData(icon(...r))), drawImage(3, place, src))
    assert.equal(kept(png, draw), 1)
    assert.equal(kept(png, draw, prec(0x4004, 0)), 2, "그림 뒤에 GetDC: 뒤 EMF 레코드는 대체가 아니라 내용이다")
    assert.equal(kept(png, argb(1, 0xff000000), draw), 2, "한 주석에 다른 그리기")
    assert.equal(kept(png, drawImage(3, [0, 0, 100, 0, 0, 50], [-0.5, -0.5, 2, 2], 0x6000)), 2, "효과")
    assert.equal(kept(png, prec(0x4030, 3, f32(1)), draw), 2, "화소가 아닌 쪽 단위")
    assert.equal(kept(image(3, bitmapData(PNG, 0)), draw), 2, "화소로 적은 비트맵")
    assert.equal(kept(image(3, bitmapData(new Uint8Array(40))), draw), 2, "모르는 형식")
    assert.equal(kept(draw), 2, "없는 개체")
    assert.equal(kept(image(3, metafileData(icon(argb(1, 0)), 3)), drawImage(3, place, src)), 2, "EMF 로 적은 그림")
    const path = prec(0x4008, 0x301, curve)
    assert.equal(withIcon(path, argb(1, 0xff000000)), 0)
    assert.equal(withIcon(path, argb(1, 0xff000000), prec(0x400a, 0x8000, i32(-1, 1, 0, 0, 0, 0))), 2, "경로가 아닌 그리기")
    assert.equal(withIcon(path, prec(0x4028, 0, i32(1)), argb(1, 0xff000000)), 2, "묶음(container) 안의 좌표계")
    assert.equal(withIcon(prec(0x4030, 6, f32(1)), path, argb(1, 0xff000000)), 2, "화소가 아닌 쪽 단위의 아이콘")
    assert.equal(withIcon(prec(0x4008, 0x301, pathData(0x800, [0, 0, 9, 9], [0, 1])), argb(1, 0xff000000)), 2, "상대 좌표로 적은 경로")
    assert.equal(withIcon(path, prec(0x4014, 1, i32(5))), 2, "단색이 아닌 붓")
    assert.equal(withIcon(path, prec(0x4008, 0x203, penData(0, 0, 1, 0, 0x1ff)), prec(0x4015, 1, i32(3))), 2, "점선 펜")
    assert.equal(withIcon(path, prec(0x4008, 0x203, penData(0, 0, 1, 0, 0x9e, 2)), prec(0x4015, 1, i32(3))), 2, "양 끝이 다른 펜")
    assert.equal(withIcon(path, argb(1, 0xff000000), prec(0x4032, 0x100, f32(0, 0, 9, 9)), argb(1, 0xff000000)), 2, "그리다가 바뀐 자르기")
  })

  it("파일에 든 PNG 를 그대로 싣는 글은 처음 한 번은 글자 상한에 세지 않고, 되풀이해 그리면 센다. 화소는 그릴 때마다 센다", () => {
    let seed = 1
    const noise = pad(encodePng(64, 64, Uint8Array.from({ length: 64 * 64 * 4 }, () => (seed = seed * 48271 % 0x7fffffff) & 255))), src = [-0.5, -0.5, 64, 64], one = [plus(drawImage(3, [0, 0, 64, 0, 0, 64], src)), stretch([[R]], [0, 0, 64, 64])]
    /** 그린 [원본, 대체 비트맵] 수 */
    const run = (times: number, chars: number, pixels = 1e6): number[] | null => {
      const budget = newWmfBudget()
      budget.chars = chars; budget.pixels.left = pixels
      const svg = emfToSvg(emf([DUAL, plus(image(3, bitmapData(noise))), ...Array.from({ length: times }, () => one).flat()]), budget)
      return svg && [/<image x="-0.5"/g, /<image x="0"/g].map(re => (svg.match(re) ?? []).length)
    }
    assert.ok(noise.length > 1000)
    assert.deepEqual(run(1, 1000), [1, 0])
    assert.equal(run(2, 1000), null)
    assert.deepEqual(run(3, 1e6, 2 * 64 * 64 + 1), [2, 1])
    // 자르기 밖이라 싣지 않은 그림은 상한을 돌려주지 않는다
    const budget = newWmfBudget(), chars = budget.chars
    emfToSvg(emf([DUAL, plus(image(3, bitmapData(noise))), rec(30, [5000, 5000, 5001, 5001]), ...one]), budget)
    assert.ok(budget.chars <= chars)
  })

  it("대체 레코드 안의 자르기를 옮기지 못해도 빠지는 것이 없다: WMF 에 든 것도 EMF 로 그린다", () => {
    const triangle = [rec(59), rec(27, [0, 0]), rec(54, [9, 0]), rec(54, [9, 9]), rec(60)]
    const inner = (before: Uint8Array[]): string | null => emfToSvg(emf([...base, ...before, stretch([[K]], [0, 0, 9, 9], 0x00ee0086), rec(33), ...triangle, rec(67, [5]), rec(26, [1, 1]), stretch([[R]], [0, 0, 9, 9]), rec(34, [-1]), ...after]), undefined, true)
    assert.match(inner([plus(image(3, bitmapData(PNG)), draw)]) ?? "", /<image x="-0.5"/)
    assert.equal(inner([]), null)
  })

  it("불투명한 그림은 화소 수가 같고 16비트 색 이상인 대체 비트맵으로 그린다(코리아 보도자료 156775838 한컴 PDF 7~10쪽 카드의 색은 원본보다 대체 비트맵에 가깝다)", () => {
    const pick = (...r: Uint8Array[]): string[] => [...svgOf([...base, plus(image(3, bitmapData(PNG)), draw), ...r, ...after]).matchAll(/<image x="([^"]*)"/g)].map(m => m[1])
    const same = [[R, G], [K, W]]
    assert.deepEqual(pick(rec(33), stretch(same, [0, 0, 100, 50]), rec(34, [-1])), ["0"])
    assert.deepEqual(pick(stretch([[R, G]], [0, 0, 100, 50])), ["-0.5"], "화소를 줄인 비트맵")
    assert.deepEqual(pick(stretch(same, [0, 0, 100, 50], 0x00ee0086)), ["-0.5"], "가림판")
    const indexed = rec(81, cat(i32(...box, 0, 0, 0, 0, 2, 2, 80, 48, 128, 8, 0, 0x00cc0020, 100, 50), i32(40, 2, 2, 0x00080001, 0, 0, 0, 0, 2, 0, RED, GREEN), i32(0x0100, 0x0001)))
    assert.deepEqual(pick(indexed), ["-0.5"], "색을 줄인 비트맵")
    // 쓰지 않은 원본은 화소도 글자도 세지 않는다
    const budget = newWmfBudget(), left = budget.pixels.left, chars = budget.chars
    const svg = emfToSvg(emf([DUAL, plus(image(3, bitmapData(PNG)), draw), stretch(same, [0, 0, 100, 50])]), budget)!
    assert.equal(left - budget.pixels.left, 4)
    assert.equal(chars - budget.chars, svg.length - (svg.indexOf(">") + 1) - "</svg>".length)
  })

  it("대체 레코드가 하나도 없는 그림(완전히 투명한 PNG)은 그리지 않는다", () => {
    const svg = svgOf([...base, plus(image(3, bitmapData(PNG)), draw), ...after])
    assert.doesNotMatch(svg, /<image/)
    assert.equal(paths(svg).length, 1)
  })

  it("채운 도형에 덧댄 같은 색 1화소 둘레선은 긋지 않는다(rhwp teacher-eval-survey 한컴 PDF 10쪽 점선 상자: 선이 두 배로 굵었다). EMF 만 든 그림은 그대로 긋는다", () => {
    const strokes = (records: Uint8Array[]): number => (svgOf(records).match(/ stroke="/g) ?? []).length
    const line = (color: number, w: number): Uint8Array[] => [brush(1, RED), pen(2, color, w), poly16(86, 0, 0, 100, 0, 100, 1)]
    assert.equal(strokes([DUAL, ...line(RED, 1)]), 0)
    assert.equal(strokes([DUAL, ...line(BLUE, 1)]), 1)
    assert.equal(strokes([DUAL, ...line(RED, 3)]), 1)
    assert.equal(strokes([DUAL, world(0.0625, 0, 0, 0.0625, 0, 0), ...line(RED, 16)]), 0)
    assert.equal(strokes(line(RED, 1)), 1)
  })
})

/** 200pt × 100pt 그림 하나에 EMF(BinData/image1.emf): imgDim 없이 자르기 상자 clip */
async function picPage(image: Uint8Array, clip: number[], warnings?: string[]): Promise<string> {
  const JSZip = (await import("jszip")).default
  const { markdownToHwpx } = await import("../src/hwpx/generator.js")
  const { renderHwpxPages } = await import("../src/render/index.js")
  const zip = await JSZip.loadAsync(await markdownToHwpx("본문"))
  const sec = (await zip.file("Contents/section0.xml")!.async("string")).replace("<hp:t>본문</hp:t>",
    `<hp:pic id="1" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES"><hp:offset x="0" y="0"/><hp:orgSz width="80000" height="40000"/><hp:curSz width="20000" height="10000"/>` +
    `<hp:imgRect><hc:pt0 x="0" y="0"/><hc:pt1 x="20000" y="0"/><hc:pt2 x="20000" y="10000"/><hc:pt3 x="0" y="10000"/></hp:imgRect><hp:imgClip left="${clip[0]}" top="${clip[1]}" right="${clip[2]}" bottom="${clip[3]}"/>` +
    `<hc:img binaryItemIDRef="image1" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/><hp:sz width="20000" widthRelTo="ABSOLUTE" height="10000" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:pic>`)
  zip.file("Contents/section0.xml", sec)
  zip.file("BinData/image1.emf", image)
  const r = await renderHwpxPages(new Uint8Array(await zip.generateAsync({ type: "nodebuffer" })), { reflow: true })
  warnings?.push(...r.scene.warnings)
  return r.pageSvgs.get(1)!
}

describe("render: 문서에 따로 든 EMF 그림", () => {
  const image = emf([brush(1, RED), select(NULL_PEN), rec(43, [0, 0, 1000, 500])])

  it("SVG 로 싣는다. imgDim 이 없으면 자르기 상자를 제 크기(머리 경계 × 75) 공간으로 본다(rhwp 1351000 한컴 PDF 185·187쪽: 원래 크기 공간으로 보면 오른쪽·아래가 잘렸다)", async () => {
    assert.ok(isEmf(image))
    // 상자가 끝에서 1% 안이면 상자 끝, 안쪽이면 제 크기, 제 크기보다 크면 이 공간이 아니다
    assert.deepEqual([emfClipSpace(image, 75060, 37440), emfClipSpace(image, 60000, 37500), emfClipSpace(image, 80000, 37500)], [[75060, 37440], [75000, 37500], null])
    const whole = await picPage(image, [0, 0, 75000, 37500])
    assert.match(whole, /data:image\/svg\+xml;base64,/)
    assert.match(whole, /<use href="#bin\d+" x="[\d.]+" y="[\d.]+" width="200" height="100"\/>/)
    assert.match(await picPage(image, [7500, 0, 75000, 37500]), /viewBox="75 0 675 375" preserveAspectRatio="none"><use href="#bin\d+" x="0" y="0" width="750" height="375"\/>/)
  })

  it("그리지 못한 EMF 는 MIME 을 image/emf 로 적고 쪽은 그대로 그린다", async () => {
    const warnings: string[] = []
    const svg = await picPage(emf([rec(70, cat(i32(20, 0x2b464d45), i16(0x4001, 0), i32(12, 0)))]), [0, 0, 75000, 37500], warnings)
    assert.match(svg, /href="data:image\/emf;base64,/)
    assert.equal(warnings.filter(w => w.includes("EMF+")).length, 1)
  })
})

describe("render: EMF 변환 상한과 손상", () => {
  /** 같은 레코드 묶음을 n 번 */
  const many = (n: number, unit: Uint8Array, before: Uint8Array[] = []): Uint8Array => { const body = new Uint8Array(unit.length * n); for (let k = 0; k < n; k++) body.set(unit, k * unit.length); return emf([...before, body]) }

  /** DIB: 머리 + 화소 바이트 */
  const dibOf = (w: number, h: number, bits: number, data: Uint8Array): Uint8Array => { const b = new Uint8Array(40), v = new DataView(b.buffer); v.setUint32(0, 40, true); v.setInt32(4, w, true); v.setInt32(8, h, true); v.setUint16(12, 1, true); v.setUint16(14, bits, true); return cat(b, data) }
  /** CREATEMONOBRUSH 6번: 1비트 w × h 무늬 */
  const monoBrush = (w: number, h: number): Uint8Array => { const n = Math.ceil(w / 32) * 4 * h; return rec(93, cat(i32(6, 0, 32, 48, 80, n), dibOf(w, h, 1, cat(i32(0, 0xffffff), new Uint8Array(n).fill(0x5a))))) }

  it("무늬 붓은 쓸 때 한 번만 풀고 화소를 열일곱 배에 4,096 을 더해 센다. 만들기만 하거나 자르기 밖에 칠하면 세지 않고, 기준점을 바꿔도 다시 풀지 않는다. 단색 무늬는 글자색마다 푼다", () => {
    const spent = (...records: Uint8Array[]): number => { const b = newWmfBudget(), left = b.pixels.left; assert.ok(emfToSvg(emf([monoBrush(100, 100), rec(94, cat(i32(7, 0, 32, 40, 72, 40_000), dibOf(100, 100, 32, new Uint8Array(40_000)))), select(NULL_PEN), ...records, select(NULL_BRUSH), brush(1, RED), rec(43, [0, 0, 9, 9])]), b)); return left - b.pixels.left }
    const fill = rec(43, [0, 0, 50, 50])
    assert.equal(spent(), 0)
    const blt = rec(76, cat(i32(...box, 0, 0, 50, 50, 0x00f00021, 0, 0), f32(1, 0, 0, 1, 0, 0), i32(0, 0, 0, 0, 0, 0)))
    assert.equal(spent(rec(33), rec(30, [5000, 5000, 5001, 5001]), select(6), fill, blt, stretch([[R, G]], [0, 0, 9, 9]), rec(34, [-1])), 0)
    assert.equal(spent(select(7), fill, rec(24, [RED]), fill, rec(13, [1, 1]), fill), 174_096)
    assert.equal(spent(select(6), fill, rec(13, [1, 1]), fill, fill), 174_096)
    assert.equal(spent(select(6), fill, rec(24, [RED]), fill), 2 * 174_096)
    const few = newWmfBudget()
    few.pixels.left = 250_000
    assert.equal(emfToSvg(emf([monoBrush(100, 100), select(6), fill, rec(24, [RED]), fill]), few), null)
    assert.ok(few.over)
  })

  it("비트맵과 무늬는 zlib 4단계로 누른다: 네 색 잡음 비트맵을 채운 EMF 가 기본 단계로는 문서 상한에서 멈출 때까지 13.3초였다(4단계 2.3초)", () => {
    // zlib 머리 둘째 바이트의 위 두 비트가 단계 표시다: 2~5단계는 1, 6단계는 2
    const levels = [...svgOf([stretch([[R, G]], [0, 0, 9, 9]), monoBrush(8, 8), select(6), rec(43, [0, 0, 9, 9])]).matchAll(/image\/png;base64,([^"]+)/g)].map(m => Buffer.from(m[1], "base64")[42] >> 6)
    assert.deepEqual(levels.sort(), [1, 1])
  })

  it("만든 글자 수·상태 쌓기·화소 상한에서 멈추고 경고는 문서에 한 번", () => {
    const warnings: string[] = [], budget = newWmfBudget(warnings)
    budget.chars = 10_000
    const lines = many(1000, rec(54, [500, 400]))
    assert.equal(emfToSvg(lines, budget), null)
    assert.equal(emfToSvg(lines, budget), null)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /EMF/)
    const deep = newWmfBudget()
    assert.equal(emfToSvg(many(100_000, rec(33)), deep), null)
    assert.ok(deep.over)
    const pixels = newWmfBudget()
    pixels.pixels.left = 100
    assert.equal(emfToSvg(many(200, stretch([[R, G]], [0, 0, 9, 9])), pixels), null)
    assert.ok(pixels.over)
  })

  it("EMF 상한은 WMF 와 따로다: 상한을 넘은 EMF 가 WMF 에 든 것이면 경고 없이 겉 WMF 로 그리고, 뒤 WMF 도 그대로 그린다. 따로 든 EMF 는 빼고 경고한다", () => {
    const lines = many(1000, rec(54, [500, 400])), warnings: string[] = [], wmf = newWmfBudget(warnings)
    wmf.emf = { ...newWmfBudget(warnings), chars: 10_000 }
    const big = wmfWith(lines), small = wmfWith(new Uint8Array(500))
    for (const bytes of [big, small, big]) assert.equal(drawn(bytes, wmf), wmfToSvg(bytes))
    assert.deepEqual([wmf.over, wmf.emf.over, warnings], [false, true, []])
    assert.equal(metafileEmfSvg(lines, wmf), null)
    assert.equal(metafileEmfSvg(lines, wmf), null)
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /EMF/)
  })

  it("점·글자·경로를 부풀린 그림도 정한 시간 안에 멈춘다", () => {
    const wide = new Int16Array(2 * 4_000_000).fill(-12345), place = plus(drawImage(3, [0, 0, 49, 0, 0, 49], [-0.5, -0.5, 49, 49]))
    const repeat = (n: number, unit: Uint8Array): Uint8Array => { const body = new Uint8Array(unit.length * n); for (let k = 0; k < n; k++) body.set(unit, k * unit.length); return body }
    let seed = 1
    const random = (n: number): Uint8Array => Uint8Array.from({ length: n }, () => (seed = seed * 48271 % 0x7fffffff) & 255), each = (n: number, unit: (k: number) => Uint8Array[]): Uint8Array => Buffer.concat(Array.from({ length: n }, (_, k) => cat(...unit(k))))
    const noiseBrush = rec(94, cat(i32(5, 0, 32, 40, 72, 750_000), dibOf(500, 500, 24, random(750_000)))), small = rec(43, [0, 0, 9, 9])
    const [smallNoise, smallMono] = [rec(94, cat(i32(5, 0, 32, 40, 72, 48_768), dibOf(127, 127, 24, random(48_768)))), rec(93, cat(i32(6, 0, 32, 48, 80, 2032), dibOf(127, 127, 1, cat(i32(0, 0xffffff), random(2032)))))]
    const corner = (x: number, y: number, r: number, g: number, b: number): Uint8Array => cat(i32(x, y), i16(r << 8, g << 8, b << 8, 0)), corners = cat(corner(0, 0, 255, 0, 0), corner(900, 0, 0, 255, 0), corner(0, 400, 0, 0, 255))
    const attacks: Array<[string, Uint8Array]> = [
      ["점 400만 개 꺾은선", emf([rec(87, cat(i32(...box, wide.length / 2), new Uint8Array(wide.buffer)))])],
      ["경로 안 선 100만 개", emf([rec(59), many(1_000_000, rec(54, [12345, -12345])).subarray(88, -20), rec(60), rec(64, box)])],
      ["글자 400만 개", emf([font(1, -20), rec(84, cat(i32(...box, 2), f32(1, 1), i32(0, 0, 4_000_000, 76, 0, 0, 0, 0, 0, 76), new Uint8Array(wide.buffer)))])],
      ["사각형 50만 개 자르기 영역", emf([rec(75, cat(i32(32 + 16 * 500_000, 5, 32, 1, 500_000, 0, 0, 0, 0, 0), new Uint8Array(new Int32Array(4 * 500_000).fill(7).buffer))), rec(43, [0, 0, 9, 9])])],
      ["점 50만 개 자르기 경로 아래 사각형 5만 개", emf([rec(59), rec(27, [0, 0]), rec(89, cat(i32(...box, 500_000), new Uint8Array(wide.buffer, 0, 2_000_000))), rec(60), rec(67, [5]), many(50_000, rec(43, [0, 0, 9, 9])).subarray(88, -20)])],
      ["큰 무늬 붓으로 5만 번 칠하기", many(50_000, rec(43, [0, 0, 9, 9]), [monoBrush(3000, 3000), noiseBrush, select(5)])],
      ["큰 단색 무늬 붓으로 5만 번 칠하기", many(50_000, rec(43, [0, 0, 9, 9]), [monoBrush(3000, 3000), select(6)])],
      ["무늬 붓 하나를 기준점 1만 2천 가지로 칠하기", emf([select(NULL_PEN), smallNoise, select(5), each(12_000, k => [rec(13, [k, 0]), small])])],
      ["단색 무늬 붓 하나를 글자색 1만 2천 가지로 칠하기", emf([select(NULL_PEN), smallMono, select(6), each(12_000, k => [rec(24, [k + 1]), small])])],
      ["무늬 붓을 1만 2천 번 새로 만들어 칠하기", many(12_000, cat(rec(94, smallMono.subarray(8)), select(6), small), [select(NULL_PEN)])],
      ["1×1 단색 무늬 붓 하나를 글자색 30만 가지로 칠하기", emf([select(NULL_PEN), monoBrush(1, 1), select(6), each(300_000, k => [rec(24, [k + 1]), small])])],
      ["그림 밖으로 자른 1×1 비트맵 30만 개", many(300_000, stretch([[R]], [0, 0, 9, 9]), [rec(30, [5000, 5000, 5001, 5001])])],
      ["그리지 않는 레코드 30만 개짜리 아이콘 2만 번", many(20_000, cat(place, rec(43, [0, 0, 9, 9])), [DUAL, plus(image(3, metafileData(emf([plus(prec(0x4001, 0, new Uint8Array(16)), repeat(300_000, prec(0x4021, 7)))]))))])],
      ["경로 하나(점 10만 개)를 5만 번 칠한 아이콘", many(1, cat(place, rec(43, [0, 0, 9, 9])), [DUAL, plus(image(3, metafileData(emf([plus(prec(0x4001, 0, new Uint8Array(16)), prec(0x4008, 0x301, pad(cat(i32(PLUS_VERSION, 100_000, 0x4000), new Uint8Array(wide.buffer, 0, 400_000), new Uint8Array(100_000).fill(1)))), repeat(50_000, prec(0x4014, 0x8001, i32(-1))))]))))])],
      ["전체 크기를 4GB 라 적은 개체 조각 50만 개", emf([DUAL, plus(repeat(500_000, prec(0x4008, 0x8503, i32(-1, 7))))])],
      ["자르기 경로를 겹쳐 쌓기", many(30_000, cat(rec(59), rec(27, [0, 0]), rec(54, [90, 0]), rec(54, [90, 90]), rec(60), rec(67, [1]), rec(43, [0, 0, 9, 9])))],
      ["돌린 상자 64개로 자르고 SETMETARGN 을 600번, 그 아래 사각형 1만 개", emf([world(1, 0.01, -0.01, 1, 0, 0), repeat(600, cat(repeat(64, rec(30, [0, 0, 900, 400])), rec(28))), repeat(10_000, rec(43, [0, 0, 9, 9]))])],
      ["그림 밖으로 자른 세 색 삼각형 10만 개", emf([rec(30, [5000, 5000, 5001, 5001]), rec(118, cat(i32(...box, 3, 100_000, 2), corners, repeat(100_000, i32(0, 1, 2))))])],
    ]
    // 벽시계로 재면 다른 시험과 함께 돌 때 상한을 넘기도 한다
    for (const [name, bytes] of attacks) {
      const t0 = process.cpuUsage().user
      emfToSvg(bytes)
      const took = Math.round((process.cpuUsage().user - t0) / 1000)
      assert.ok(took < ms(3000), `${name}: ${took}ms`)
    }
  })

  it("잘리거나 값이 망가진 EMF 도 예외 없이 끝난다", () => {
    const { bmi, bits } = dib([[R, G], [K, W]])
    const vert = cat(i32(0, 0), i16(0, 0, 0, 0))
    const records = [rec(17, [8]), rec(9, [0, 0]), rec(9, [100, 100]), rec(11, [100, 100]), world(1, 0, 0, 1, 0, 0), brush(1, RED), brush(2, RED, 2, 5), pen(3, RED, 2, 0x10007, [3, 1]), poly16(86, 0, 0, 5, 0, 5, 5),
      rec(91, cat(i32(...box, 2, 6, 3, 3), i16(0, 0, 9, 0, 9, 9, 1, 1, 2, 1, 2, 2))), poly16(85, 0, 0, 1, 0, 2, 1, 2, 2), rec(92, cat(i32(...box, 2), i16(0, 0, 5, 5), Uint8Array.of(6, 3))), rec(45, [0, 0, 9, 9, 9, 5, 5, 0]), rec(41, cat(i32(5, 5, 3), f32(0, 90))),
      rec(59), rec(27, [0, 0]), rec(54, [5, 5]), rec(60), rec(63, box), rec(67, [1]), font(4, -10), text(5, 5, "가나"), rec(30, [0, 0, 50, 50]), rec(75, [48, 5, 32, 1, 1, 16, 0, 0, 0, 0, 0, 0, 9, 9]), stretch([[R, G], [K, W]], [0, 0, 20, 20]),
      rec(94, cat(i32(5, 0, 32, bmi.length, 32 + bmi.length, bits.length), bmi, bits)), select(5), rec(43, [0, 0, 9, 9]), rec(118, cat(i32(...box, 2, 1, 0), vert, vert, i32(0, 1)))]
    const whole = emf(records)
    assert.ok(emfToSvg(whole))
    for (let n = 0; n < whole.length; n++) emfToSvg(whole.slice(0, n))
    // 값 하나씩 망가뜨린다: 레코드 크기·개수·자리 값이 파일 밖을 가리키게
    for (let o = 88; o + 4 <= whole.length; o += 4) for (const bad of [0xffffffff, 0x7fffffff, 0x80000000, 0]) {
      const w = whole.slice()
      new DataView(w.buffer).setUint32(o, bad, true)
      assert.doesNotThrow(() => emfToSvg(w), `${o}: ${bad}`)
    }
    // 인자 없는 레코드
    for (let type = 0; type <= 122; type++) assert.doesNotThrow(() => emfToSvg(emf([rec(59), rec(type), rec(60), rec(type)])), `레코드 ${type}`)
    // 수가 아닌 변환
    assert.doesNotMatch(emfToSvg(emf([world(NaN, Infinity, 1e30, 1, NaN, 0), poly16(87, 0, 0, 5, 5), font(1, -20), text(1, 1, "가")])) ?? "", /NaN|Infinity|e\+/)
    const hatched = emfToSvg(emf([brush(1, RED, 2, 4), world(1, 0, 0, 1, NaN, 0), rec(30, [0, 0, 50, 50]), world(1, 0, 0, 1, 0, 0), rec(43, [0, 0, 9, 9])])) ?? ""
    assert.match(hatched, /<pattern /)
    assert.doesNotMatch(hatched, /NaN|Infinity/)
  })
})
