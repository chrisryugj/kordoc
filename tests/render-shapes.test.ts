/**
 * 쪽 그림의 그리기 도형: 크기·회전·뒤집기, 선 굵기·종류·화살촉, 둥근 모서리, 연결선·호·열린 다각형, 채움 투명도.
 * 값은 한컴 PDF 의 선을 잰 것이다(각 시험에 근거 문서)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { renderHwpxPages } from "../src/render/svg-render.js"

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const seg = '<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="38000"/></hp:linesegarray>'

/** 본문 한 문단짜리 쪽(400 × 400pt)의 SVG */
async function page(body: string): Promise<string> {
  const head = `<hh:head ${ns}><hh:charProperties><hh:charPr id="0" height="1000"/></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="40000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr></hp:run>` +
    `<hp:run charPrIDRef="0">${body}<hp:t/></hp:run>${seg}</hp:p></hs:sec>`
  const z = new JSZip()
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? ""
}

type Matrix = [number, number, number, number, number, number]
const matrix = (tag: string, m: Matrix): string => `<hc:${tag} ${m.map((v, i) => `e${i + 1}="${v}"`).join(" ")}/>`
const rendering = (...ms: Array<[string, Matrix]>): string => `<hp:renderingInfo>${matrix("transMatrix", [1, 0, 0, 0, 1, 0])}${ms.map(([t, m]) => matrix(t, m)).join("")}</hp:renderingInfo>`
const scale = (sx: number, sy: number): [string, Matrix] => ["scaMatrix", [sx, 0, 0, 0, sy, 0]]

interface Shape { tag?: string; attrs?: string; org?: [number, number]; cur?: [number, number]; sz?: [number, number]; at?: [number, number]; flip?: string; info?: string; line?: string; inner?: string }
const line = (o: string): string => `<hp:lineShape color="#112233" width="100" style="SOLID" endCap="FLAT" headStyle="NORMAL" tailStyle="NORMAL" headfill="1" tailfill="1" headSz="SMALL_SMALL" tailSz="SMALL_SMALL" ${o}/>`
  .replace(/ (\w+)="[^"]*"(?=.* \1=")/g, "")
/** 쪽 왼쪽 위에서 at 만큼 떨어진 떠 있는 도형 */
function shape(o: Shape = {}): string {
  const { tag = "rect", org = [10000, 4000], at = [5000, 5000] } = o, cur = o.cur ?? org, sz = o.sz ?? cur
  return `<hp:${tag} zOrder="1" textWrap="IN_FRONT_OF_TEXT" ${o.attrs ?? ""}><hp:offset x="0" y="0"/><hp:orgSz width="${org[0]}" height="${org[1]}"/><hp:curSz width="${cur[0]}" height="${cur[1]}"/>` +
    `<hp:flip ${o.flip ?? 'horizontal="0" vertical="0"'}/><hp:rotationInfo angle="0" centerX="0" centerY="0"/>${o.info ?? ""}${o.line ?? line("")}${o.inner ?? ""}` +
    `<hp:sz width="${sz[0]}" height="${sz[1]}"/><hp:pos treatAsChar="0" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="${at[1]}" horzOffset="${at[0]}"/><hp:outMargin left="0" right="0" top="0" bottom="0"/></hp:${tag}>`
}
/** 묶음: 원본 크기 org 를 (sx, sy) 배로. 자식은 묶음 원점에 놓인다 */
const group = (org: [number, number], sx: number, sy: number, child: string): string =>
  `<hp:container zOrder="1" textWrap="IN_FRONT_OF_TEXT"><hp:orgSz width="${org[0]}" height="${org[1]}"/><hp:curSz width="${org[0] * Math.abs(sx)}" height="${org[1] * Math.abs(sy)}"/>${rendering(scale(sx, sy))}${child}` +
  `<hp:sz width="${org[0] * Math.abs(sx)}" height="${org[1] * Math.abs(sy)}"/><hp:pos treatAsChar="0" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="5000" horzOffset="5000"/></hp:container>`
const pts = (list: Array<[number, number]>): string => list.map(([x, y]) => `<hc:pt x="${x}" y="${y}"/>`).join("")
const ends = (x1: number, y1: number, x2: number, y2: number): string => `<hc:startPt x="${x1}" y="${y1}"/><hc:endPt x="${x2}" y="${y2}"/>`
const fill = (color: string, alpha = 0): string => `<hc:fillBrush><hc:winBrush faceColor="${color}" hatchColor="#000000" alpha="${alpha}"/></hc:fillBrush>`

/** 도형 영역 안의 요소들 */
const parts = (svg: string): Array<{ el: string; a: Record<string, string> }> => {
  const from = svg.indexOf('data-kordoc-type="shape"'), body = from < 0 ? "" : svg.slice(from)
  return [...body.matchAll(/<(rect|ellipse|line|path|polygon|polyline) ([^>]*?)\/>/g)].map(m => ({ el: m[1], a: Object.fromEntries([...m[2].matchAll(/([\w-]+)="([^"]*)"/g)].map(q => [q[1], q[2]])) }))
}
const one = async (body: string): Promise<{ el: string; a: Record<string, string> }> => { const p = parts(await page(body)); assert.equal(p.length, 1, JSON.stringify(p)); return p[0] }
const nums = (s: string): number[] => (s.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
const same = (got: number[], want: number[], tol = 0.02): void => assert.ok(got.length === want.length && got.every((v, i) => Math.abs(v - want[i]) <= tol), `${JSON.stringify(got)} ≈ ${JSON.stringify(want)}`)

describe("render: 도형 선과 모서리", () => {
  it("선 굵기는 HWPUNIT 그대로다. 종전엔 2.83배 굵었다(rhwp KTX: 567 → 5.63pt)", async () => {
    assert.equal((await one(shape({ line: line('width="567"') }))).a["stroke-width"], "5.67")
    assert.equal((await one(shape({ line: line('width="0"') }))).a["stroke-width"], "0.12")
  })
  it("둥근 사각형 반지름은 짧은 변 × ratio %, 50 이면 양 끝이 반원이다(156793334 11쪽 제목 상자)", async () => {
    assert.equal((await one(shape({ attrs: 'ratio="50"' }))).a.rx, "20")
    assert.equal((await one(shape({ attrs: 'ratio="10"' }))).a.rx, "4")
    assert.equal((await one(shape({ attrs: 'ratio="0"' }))).a.rx, undefined)
  })
  it("점선은 0.12pt 단위로 맞춘 굵기 w 의 1.5배씩 켠다. 표 테두리보다 조금 길고 굵다(편람 4쪽 0.57pt: 굵기 0.6·켬 0.9·끔 1.35, rhwp group-box DOT, table_giant_cell_overfill DASH_DOT, BookReview CIRCLE)", async () => {
    const dash = async (o: string): Promise<string[]> => { const a = (await one(shape({ line: line(o) }))).a; return [a["stroke-width"], a["stroke-dasharray"]] }
    assert.deepEqual(await dash('style="DASH" width="57"'), ["0.60", "0.9,1.35"])
    assert.deepEqual(await dash('style="DOT" width="33"'), ["0.36", "2.7,1.62"])
    assert.deepEqual(await dash('style="DASH_DOT" width="84"'), ["0.84", "12.6,3.78,1.26,3.78"])
    assert.deepEqual(await dash('style="CIRCLE" width="141"'), ["1.44", "0,3.24"])
    assert.deepEqual(await dash('style="DASH" width="0"'), ["0.12", "0.18,0.27"])
  })
  it("점선은 사각형의 왼쪽 아래에서, 둥근 사각형은 오른쪽 아래에서 시계 방향으로 켠다(PDF 조각이 적힌 차례: rhwp group-box·d-pi4-import, hwp3-sample16·보도자료 156775932)", async () => {
    const dashed = async (o: Shape): Promise<{ el: string; a: Record<string, string> }> => one(shape({ ...o, line: line('style="DASH"') }))
    assert.equal((await dashed({})).a.d, "M50 90L50 50L150 50L150 90L50 90Z")
    assert.equal((await dashed({ attrs: 'ratio="10"' })).a.d, "M146 90L54 90A4 4 0 0 1 50 86L50 54A4 4 0 0 1 54 50L146 50A4 4 0 0 1 150 54L150 86A4 4 0 0 1 146 90Z")
    assert.equal((await one(shape())).el, "rect")
  })
  it("타원의 점선은 사분원을 2의 거듭제곱 조각으로 편 꺾은선의 오른쪽 끝 바로 앞 꼭짓점에서 시계 방향으로 켠다(rhwp semanticist21-20261124-rework oval-*, 46551_road_traffic_rule_amendment 13쪽, missing_picture_print 2쪽의 PDF 조각)", async () => {
    const oval = async (w: number, h: number, style = "DASH"): Promise<{ el: string; a: Record<string, string> }> => one(shape({ tag: "ellipse", org: [w, h], line: line(`style="${style}"`) }))
    // 가운데 (100, 70), 반지름 50 × 20
    assert.equal((await oval(10000, 4000)).a.d, "M149.93 68.97A50 20 0 0 1 100 90A50 20 0 0 1 50 70A50 20 0 0 1 100 50A50 20 0 0 1 149.93 68.97Z")
    /** 시작점이 오른쪽 끝에서 돌아간 각도 */
    const start = async (w: number, h: number): Promise<number> => {
      const [x, y] = nums((await oval(w, h)).a.d)
      return Math.round(Math.atan2((y - 50 - h / 200) / h, (x - 50 - w / 200) / w) * 180 / Math.PI)
    }
    // 16조각이면 5.87도, 32조각 2.95도, 64조각 1.48도 앞이다. 긴 반지름으로 정한다
    assert.deepEqual([await start(2120, 2080), await start(2960, 2800), await start(4240, 4240), await start(7980, 13600), await start(15500, 13600)], [-6, -6, -3, -3, -1])
    assert.equal((await oval(10000, 4000, "SOLID")).el, "ellipse")
  })
  it("이어진 선의 둥근 끝은 그대로 옮긴다", async () => {
    const round = (await one(shape({ line: line('endCap="ROUND"') }))).a
    assert.deepEqual([round["stroke-linecap"], round["stroke-linejoin"]], ["round", "round"])
  })
  it("여러 줄 선은 동심이고 첫 줄이 바깥이다(rhwp 3-09월_교육_통합_2022 4쪽: THICK_SLIM 은 바깥이 굵다)", async () => {
    const p = parts(await page(shape({ attrs: 'ratio="50"', line: line('style="THICK_SLIM" width="400"') })))
    assert.deepEqual(p.map(q => q.a["stroke-width"]), ["2.00", "1.00"])
    same(nums(`${p[0].a.x} ${p[0].a.width} ${p[0].a.rx} ${p[1].a.x} ${p[1].a.width} ${p[1].a.rx}`), [49, 102, 21, 51.5, 97, 18.5])
  })
  it("선이 없으면(NONE) 아무것도 긋지 않는다. 종전엔 선 개체를 0.3pt 로 그었다", async () => {
    assert.deepEqual(parts(await page(shape({ tag: "line", inner: ends(0, 0, 10000, 4000), line: line('style="NONE"') }))), [])
    assert.deepEqual(parts(await page(shape({ line: line('style="NONE"') }))), [])
  })
  it("면색의 투명도(alpha)를 지킨다(rhwp Worldcup_FIFA2010_32: 흰 사각형 163/255)", async () => {
    const a = (await one(shape({ inner: fill("#FFFFFF", 163), line: line('style="NONE"') }))).a
    assert.equal(a.fill, "#FFFFFF")
    same([Number(a["fill-opacity"])], [92 / 255], 0.005)
  })
})

describe("render: 도형 크기와 자리", () => {
  it("원본 100×100 을 배율로 편 가로선은 기울지 않는다", async () => {
    const l = (await one(shape({ tag: "line", org: [100, 100], cur: [10000, 0], sz: [10000, 1], info: rendering(scale(100, 0)), inner: ends(0, 0, 100, 100) }))).a
    same(nums(`${l.x1} ${l.y1} ${l.x2} ${l.y2}`), [50, 50, 150, 50])
  })
  it("sz 가 낡은 도형은 행렬 크기로 그린다", async () => {
    const r = (await one(shape({ org: [10000, 4000], cur: [12000, 6000], sz: [10000, 4000], info: rendering(scale(1.2, 1.5)) }))).a
    same(nums(`${r.x} ${r.y} ${r.width} ${r.height}`), [50, 50, 120, 60])
  })
  it("행렬이 단위 행렬뿐인 생성 문서는 curSz 를 쓴다", async () => {
    const r = (await one(shape({ org: [10000, 4000], cur: [5000, 2000], info: rendering(scale(1, 1)) }))).a
    same(nums(`${r.width} ${r.height}`), [50, 20])
  })
  it("좌우로 뒤집은 도형의 점은 거울상이고 글은 바로 선다", async () => {
    const text = `<hp:drawText><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>글</hp:t></hp:run>${seg}</hp:p></hp:subList></hp:drawText>`
    const svg = await page(shape({ tag: "polygon", flip: 'horizontal="1" vertical="0"', info: rendering(scale(-1, 1)), inner: pts([[0, 0], [2000, 0], [0, 4000], [0, 0]]) + text }))
    same(nums(parts(svg)[0].a.points), [150, 50, 130, 50, 150, 90])
    assert.doesNotMatch(svg, /matrix\(-|rotate\(180/)
    assert.match(svg, />글</)
  })
  it("묶음을 늘여도 선 굵기와 글 크기는 그대로다. 확대해도 선이 따라 굵어진다", async () => {
    const child = shape({ org: [10000, 4000], info: rendering(scale(2, 0.5)), attrs: 'groupLevel="1"' })
    const svg = await page(group([10000, 4000], 2, 0.5, child)), r = parts(svg)[0].a
    same(nums(`${r.x} ${r.y} ${r.width} ${r.height} ${r["stroke-width"]}`), [50, 50, 200, 20, 1])
    assert.doesNotMatch(svg, /vector-effect/)
  })
  it("뒤집은 묶음 안 글상자의 글도 거울상이 아니다(행정업무운영 편람 4·6쪽)", async () => {
    const text = `<hp:drawText><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>글</hp:t></hp:run>${seg}</hp:p></hp:subList></hp:drawText>`
    for (const [sx, sy] of [[-1, 1], [1, -1]] as const) {
      const svg = await page(group([10000, 4000], sx, sy, shape({ info: rendering(scale(sx, sy)), inner: text })))
      assert.doesNotMatch(svg, /matrix\(-|rotate\(|scale\(-/)
      assert.match(svg, />글</)
    }
  })
})

describe("render: 도형 캡션", () => {
  const caption = (side: string): string => `<hp:caption side="${side}" fullSz="0" width="8504" gap="200" lastWidth="10000"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>보기</hp:t></hp:run>` +
    `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="10000"/></hp:linesegarray></hp:p></hp:subList></hp:caption>`
  /** [도형 위, 캡션 기준선] */
  const drawn = async (body: string): Promise<number[]> => {
    const svg = await page(body)
    return [Number(parts(svg)[0]?.a.y), Number(/<text\b[^>]*\by="([\d.]+)"[^>]*>보기</.exec(svg)?.[1])]
  }
  it("위 캡션은 도형을 캡션 줄과 간격만큼 내리고, 아래 캡션은 도형 아래 끝 + 간격에 온다(rhwp 3-09월_교육_통합_2022 <보기> 상자). 종전엔 글이 빠졌다", async () => {
    same(await drawn(shape({ inner: caption("TOP") })), [62, 58.5])
    same(await drawn(shape({ inner: caption("BOTTOM") })), [50, 100.5])
  })
  it("묶음도 같다(rhwp 156518601_p1_square_host)", async () => {
    same(await drawn(group([10000, 4000], 1, 1, shape({ info: rendering(scale(1, 1)) }) + caption("BOTTOM"))), [50, 100.5])
  })
})

describe("render: 화살촉", () => {
  const arrow = (o: string, inner = ends(0, 0, 10000, 0), attrs = ""): Promise<string> => page(shape({ tag: "line", org: [10000, 0], attrs, inner, line: line(o) }))
  it("가는 선의 촉은 2.88pt 를 기준으로 하고 몸통은 촉 가운데에서 멈춘다(licbyl 17981305 2쪽)", async () => {
    const [body, tip] = parts(await arrow('width="32" tailStyle="ARROW"'))
    same(nums(`${body.a.x1} ${body.a.x2}`), [50, 147.12])
    same(nums(tip.a.points), [150, 50, 144.24, 52.88, 144.24, 47.12])
  })
  it("굵은 선의 촉은 굵기에 비례하고 크기 이름은 길이_폭이다(rhwp KTX-003 1쪽: 567 MEDIUM_SMALL)", async () => {
    const [, tip] = parts(await arrow('width="567" tailStyle="ARROW" tailSz="MEDIUM_SMALL"'))
    same(nums(tip.a.points), [150, 50, 127.32, 55.67, 127.32, 44.33])
  })
  it("뒤가 파인 촉, 열린 촉, 상자 촉", async () => {
    const concave = parts(await arrow('width="288" tailStyle="CONCAVE_ARROW"'))
    same(nums(concave[1].a.points), [150, 50, 144.24, 52.88, 146.16, 50, 144.24, 47.12])
    same(nums(concave[0].a.x2), [148.56])
    const spear = parts(await arrow('width="33" tailStyle="SPEAR"'))
    assert.equal(spear[1].el, "polyline"); assert.equal(spear[1].a.fill, "none"); assert.equal(spear[0].a.x2, "150")
    // rhwp hwp3-sample11 140쪽: 끝점이 가운데인 5.76pt 상자, headfill=1 이면 채운다
    const box = parts(await arrow('width="0" headStyle="EMPTY_BOX"')), corners = nums(box[1].a.points)
    same([Math.min(...corners), Math.max(...corners), corners.length], [47.12, 52.88, 8])
    assert.equal(box[1].a.fill, "#112233")
  })
  it("isReverseHV 는 시작과 끝을 바꾼다(rhwp KTX-003 1쪽: 머리 촉이 적힌 끝점 쪽)", async () => {
    const [, tip] = parts(await arrow('width="32" headStyle="ARROW"', undefined, 'isReverseHV="1"'))
    assert.equal(nums(tip.a.points)[0], 150)
  })
})

describe("render: 연결선·다각형·호", () => {
  const link = (type: string, points: Array<[number, number]>): string => shape({ tag: "connectLine", attrs: `type="${type}"`, org: [19000, 17000], line: line('width="33"'),
    inner: ends(0, 0, 19000, 17000) + `<hp:controlPoints>${points.map(([x, y]) => `<hp:point x="${x}" y="${y}" type="2"/>`).join("")}</hp:controlPoints>` })
  const elbows: Array<[number, number]> = [[0, 0], [10100, 0], [10100, 17000], [19000, 17000]]
  it("곧은 연결선과 꺾은 연결선(rhwp semanticist21-20261124-rework connector-stroke). 종전엔 그리지 않았다", async () => {
    const l = (await one(link("STRAIGHT_NOARROW", [[0, 0], [19000, 17000]]))).a
    same(nums(`${l.x1} ${l.y1} ${l.x2} ${l.y2}`), [50, 50, 240, 220])
    same(nums((await one(link("STROKE_NOARROW", elbows))).a.points), [50, 50, 151, 50, 151, 220, 240, 220])
  })
  it("곡선 연결선은 꺾임마다 사분 타원이고 이웃한 꺾임의 가운데에서 만난다(connector-arc)", async () => {
    same(nums((await one(link("ARC_NOARROW", elbows))).a.d), [50, 50, 105.78, 50, 151, 88.06, 151, 135, 151, 181.94, 190.85, 220, 240, 220])
    assert.deepEqual(parts(await page(link("ARC_NOARROW", [[0, 0], [19000, 17000]]))), [], "꺾임 없는 곡선 연결선은 한컴도 긋지 않는다(no-elbow)")
  })
  it("끝 점이 첫 점과 다른 다각형은 선을 닫지 않는다(rhwp KTX 2쪽). 점 둘이면 선 하나다", async () => {
    const open = await one(shape({ tag: "polygon", inner: fill("#445566") + pts([[0, 0], [10000, 0], [10000, 4000]]) }))
    assert.equal(open.el, "polyline"); assert.equal(open.a.fill, "#445566"); assert.equal(open.a.stroke, "#112233")
    const shut = await one(shape({ tag: "polygon", inner: pts([[0, 0], [10000, 0], [10000, 4000], [0, 0]]) }))
    assert.equal(shut.el, "polygon"); assert.equal(nums(shut.a.points).length, 6)
    assert.equal((await one(shape({ tag: "polygon", inner: fill("#445566") + pts([[0, 0], [10000, 0]]) }))).el, "line")
  })
  it("호는 사분 타원이다. 부채꼴은 중심까지 닫아 칠한다(rhwp hwpspec 104·107쪽). 종전엔 온 타원을 그렸다", async () => {
    const arc = (type: string): string => shape({ tag: "arc", attrs: `type="${type}"`, inner: fill("#D8DCD8") + '<hc:center x="0" y="0"/><hc:ax1 x="0" y="4000"/><hc:ax2 x="10000" y="0"/>' })
    const n = (await one(arc("NORMAL"))).a
    same(nums(n.d), [50, 90, 105.23, 90, 150, 72.09, 150, 50])
    assert.equal(n.fill, "none")
    const pie = (await one(arc("PIE"))).a
    assert.match(pie.d, /L50 50Z$/); assert.equal(pie.fill, "#D8DCD8")
  })
})

describe("render: 도형·선 종류가 자바스크립트 내장 이름과 같은 문서", () => {
  const cell = (type: string): string => `<hp:tbl rowCnt="1" colCnt="1" borderFillIDRef="2"><hp:sz width="5000" height="2000"/><hp:pos treatAsChar="1"/><hp:tr><hp:tc borderFillIDRef="2"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="1"><hp:t>글</hp:t><hp:compose circleType="${type}" charSz="-3" composeType="SPREAD" composeText="12"/></hp:run>${seg}</hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="5000" height="2000"/></hp:tc></hp:tr></hp:tbl>`
  async function doc(name: string): Promise<string> {
    const side = ["left", "right", "top", "bottom"].map(s => `<hh:${s}Border type="${name}" width="0.5 mm" color="#000000"/>`).join("")
    const head = `<hh:head ${ns}><hh:fontfaces><hh:fontface lang="HANGUL"><hh:font id="0" face="${name}" type="TTF"/></hh:fontface></hh:fontfaces><hh:borderFills><hh:borderFill id="1"/><hh:borderFill id="2">${side}<hc:fillBrush><hc:winBrush faceColor="none" hatchColor="#000000" hatchStyle="${name}" alpha="0"/></hc:fillBrush></hh:borderFill></hh:borderFills>` +
      `<hh:charProperties><hh:charPr id="0" height="1000"/><hh:charPr id="1" height="1000"><hh:underline type="BOTTOM" shape="${name}" color="#000000"/><hh:strikeout shape="${name}" color="#000000"/></hh:charPr></hh:charProperties><hh:paraProperties><hh:paraPr id="0"/></hh:paraProperties></hh:head>`
    const body = cell(name) + shape({ line: line(`style="${name}"`) }) + shape({ tag: "line", inner: ends(0, 0, 10000, 4000), line: line(`tailStyle="${name}" tailSz="${name}_${name}"`) }) +
      shape({ tag: "line", inner: ends(0, 0, 10000, 4000), line: line(`tailStyle="ARROW" tailSz="${name}_${name}"`) })
    const z = new JSZip()
    z.file("Contents/header.xml", head)
    z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:secPr><hp:pagePr width="40000" height="40000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr></hp:secPr></hp:run><hp:run charPrIDRef="0">${body}<hp:t/></hp:run>${seg}</hp:p></hs:sec>`)
    return (await renderHwpxPages(await z.generateAsync({ type: "uint8array" }))).pageSvgs.get(1) ?? ""
  }
  for (const [name, unknown] of [["constructor", "zonstructor"], ["toString", "zoString"], ["__proto__", "__zroto__"]]) it(name, async () => {
    const plain = (s: string): string => s.replaceAll(name, "◇").replaceAll(unknown, "◇"), out = await doc(name)
    assert.doesNotMatch(out, /native code|NaN|undefined/)
    assert.equal(plain(out), plain(await doc(unknown)))
  })
})
