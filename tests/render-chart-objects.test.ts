/**
 * 차트·OLE 개체를 쪽에 그린다. 한글이 저장한 개체에는 한글이 마지막으로 그린 모습이 메타파일로 들어 있어 그것을 싣고(한컴 PDF 와 같은 그림),
 * 그것이 없는 차트(kordoc 이 만든 문서)는 차트 자료로 그린다. 종전엔 차트가 경고도 없이 빈자리였다(rhwp chart 28종 한컴 PDF)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import CFB from "cfb"
import JSZip from "jszip"
import { isOle, olePicture } from "../src/image/ole-picture.js"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { buildHwp5RenderStyles, renderHwp5Records } from "../src/render/hwp5-scene.js"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { ctrlHeader, docCharShape, docParaShape, rec as record, shapeComponent, simplePara } from "./fixtures/hwp5-records.js"
import { budget } from "./time-budget.js"

const i16 = (...v: number[]): Buffer => Buffer.from(new Int16Array(v).buffer)
const i32 = (...v: number[]): Buffer => Buffer.from(new Int32Array(v).buffer)
/** WMF 레코드: 크기(word)·함수 번호·인자 */
const rec = (fn: number, body = i16()): Buffer => Buffer.concat([i32((6 + body.length) / 2), i16(fn), body])
/** 창 400 × 200 에 color(#RRGGBB) 상자 하나를 칠한 WMF */
const wmf = (color: string): Buffer => Buffer.concat([
  i16(1, 9, 0x300, 0, 0, 2, 0, 0, 0), rec(0x020b, i16(0, 0)), rec(0x020c, i16(200, 400)),
  rec(0x02fc, Buffer.from([0, 0, ...Buffer.from(color.slice(1), "hex"), 0, 0, 0])), rec(0x012d, i16(0)), rec(0x041b, i16(150, 300, 50, 100)), rec(0),
])
/** 미리보기 스트림([MS-OLEDS] 2.3.4): 클립보드 형식, 장치 정보(없으면 길이만), 보기(1 내용, 4 아이콘) */
const pres = (data: Buffer, format = 3, aspect = 1, device = Buffer.alloc(0)): Buffer =>
  Buffer.concat([i32(-1, format, 4 + device.length), device, i32(aspect, -1, 0, 0, 400, 200, data.length), data])
/** 한글이 저장하는 OLE 개체: 4바이트 길이 + 복합 문서 */
function ole(streams: Record<string, Buffer>, head = true): Buffer {
  const c = CFB.utils.cfb_new()
  for (const [name, data] of Object.entries(streams)) CFB.utils.cfb_add(c, `/${name}`, data, { unsafe: true })
  const file = Buffer.from(CFB.write(c, { type: "buffer" }) as Buffer)
  return head ? Buffer.concat([i32(file.length), file]) : file
}

const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const head = `<hh:head ${ns}><hh:charProperties><hh:charPr id="0" height="1000"/></hh:charProperties><hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="LEFT"/></hh:paraPr></hh:paraProperties></hh:head>`
/** 용지 왼쪽 위에서 (x, y) 에 놓인 200 × 100pt 자리 */
const place = (x: number, y: number): string => `<hp:sz width="20000" height="10000"/><hp:pos treatAsChar="0" flowWithText="0" allowOverlap="1" vertRelTo="PAPER" horzRelTo="PAPER" vertAlign="TOP" horzAlign="LEFT" vertOffset="${y}" horzOffset="${x}"/><hp:outMargin/>`
const oleXml = (ref: string, x = 5000, y = 30000): string => `<hp:ole textWrap="SQUARE" objectType="EMBEDDED" binaryItemIDRef="${ref}" drawAspect="CONTENT">${place(x, y)}</hp:ole>`
/** 한글이 적는 차트: 새 갈래에 hp:chart, 옛 갈래에 같은 자리의 hp:ole */
const chartXml = (ref: string | null, x = 5000, y = 30000): string =>
  `<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/ooxmlchart"><hp:chart textWrap="SQUARE" chartIDRef="Chart/chart1.xml">${place(x, y)}</hp:chart></hp:case>` +
  `<hp:default>${ref ? oleXml(ref, x, y) : ""}</hp:default></hp:switch>`
/** 막대 셋짜리 차트 자료 */
const SPACE = `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:plotArea><c:barChart><c:barDir val="col"/><c:grouping val="clustered"/>` +
  `<c:ser><c:idx val="0"/><c:order val="0"/><c:tx><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>건수</c:v></c:pt></c:strCache></c:strRef></c:tx>` +
  `<c:cat><c:strRef><c:strCache><c:ptCount val="3"/>${["가", "나", "다"].map((s, i) => `<c:pt idx="${i}"><c:v>${s}</c:v></c:pt>`).join("")}</c:strCache></c:strRef></c:cat>` +
  `<c:val><c:numRef><c:numCache><c:ptCount val="3"/>${[3, 5, 4].map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}</c:numCache></c:numRef></c:val></c:ser>` +
  `<c:axId val="1"/><c:axId val="2"/></c:barChart><c:catAx><c:axId val="1"/><c:axPos val="b"/><c:crossAx val="2"/></c:catAx><c:valAx><c:axId val="2"/><c:axPos val="l"/><c:crossAx val="1"/></c:valAx></c:plotArea></c:chart></c:chartSpace>`

/** 용지 600 × 800pt 에 body 개체를 놓은 문서: n쪽에 놓인 그림 상자와 싣는 그림 글(SVG), 쪽마다의 글 */
async function page(body: string, files: Record<string, Buffer | string>, n = 1): Promise<ReturnType<typeof shown>> {
  const z = new JSZip()
  const secPr = `<hp:secPr><hp:pagePr width="60000" height="80000"><hp:margin header="0" footer="0" left="1000" right="1000" top="1000" bottom="1000"/></hp:pagePr>${files["Contents/masterpage0.xml"] ? `<hp:masterPage idRef="masterpage0"/>` : ""}</hp:secPr>`
  z.file("Contents/header.xml", head)
  for (const [name, data] of Object.entries(files)) z.file(name, data)
  z.file("Contents/section0.xml", `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}${body}<hp:t>글</hp:t></hp:run>` +
    `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="58000"/></hp:linesegarray></hp:p></hs:sec>`)
  return shown(await renderHwpxPages(await z.generateAsync({ type: "uint8array" })), n)
}
function shown(r: Awaited<ReturnType<typeof renderHwpxPages>>, n = 1): { boxes: string[]; matrices: string[]; pictures: string[]; pages: string[]; warnings: string[] } {
  const drawn = (svg: string): string => svg.slice(svg.indexOf("</defs>")), svg = String(r.pageSvgs.get(n)), body = drawn(svg)
  return {
    boxes: [...body.matchAll(/<use href="#bin\d+" x="([-\d.]+)" y="([-\d.]+)" width="([\d.]+)" height="([\d.]+)"/g)].map(m => m.slice(1).join(" ")),
    matrices: [...body.matchAll(/<g transform="matrix\(([^)]*)\)"/g)].map(m => m[1]),
    pictures: [...svg.matchAll(/data:image\/svg\+xml;base64,([\w+/=]+)/g)].map(m => Buffer.from(m[1], "base64").toString("utf8")),
    pages: [...r.pageSvgs.values()].map(page => drawn(String(page)).replace(/<[^>]*>/g, "")),
    warnings: r.scene.warnings,
  }
}

describe("render: 차트·OLE 개체", () => {
  it("한글이 저장한 차트는 개체에 든 그림을 차트 자리에 그린다", async () => {
    const r = await page(chartXml("ole2"), { "BinData/ole2.ole": ole({ "\x02OlePres000": pres(wmf("#3366cc")), OOXMLChartContents: Buffer.from(SPACE) }), "Chart/chart1.xml": SPACE })
    assert.deepEqual(r.boxes, ["50 300 200 100"])
    assert.equal(r.pictures.length, 1)
    assert.match(r.pictures[0], /viewBox="0 0 400 200"[\s\S]*#3366cc/)
    assert.deepEqual(r.warnings, [])
  })

  it("차트가 아닌 OLE 개체(엑셀 등)도 든 그림을 그린다", async () => {
    const r = await page(oleXml("ole1", 1000, 2000), { "BinData/ole1.ole": ole({ "\x02OlePres000": pres(wmf("#aa0000")), Workbook: Buffer.from("x") }) })
    assert.deepEqual(r.boxes, ["10 20 200 100"])
    assert.match(r.pictures[0], /#aa0000/)
  })

  it("묶음 안 개체는 묶음 행렬대로 그린다", async () => {
    const m = (e: string): string => `<hp:renderingInfo><hc:transMatrix ${e}/><hc:scaMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/><hc:rotMatrix e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"/></hp:renderingInfo>`
    const inner = `<hp:ole objectType="EMBEDDED" binaryItemIDRef="ole1"><hp:orgSz width="12000" height="6000"/><hp:curSz width="0" height="0"/>${m('e1="1" e2="0" e3="4000" e4="0" e5="1" e6="2000"')}</hp:ole>`
    // 차트는 새 갈래에 크기만 적고 행렬은 옛 갈래의 hp:ole 에 적는다
    const chart = `<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/ooxmlchart"><hp:chart chartIDRef="Chart/chart1.xml"><hp:sz width="12000" height="6000"/></hp:chart></hp:case><hp:default>${inner}</hp:default></hp:switch>`
    for (const child of [inner, chart]) {
      const r = await page(`<hp:container textWrap="SQUARE"><hp:orgSz width="20000" height="10000"/><hp:curSz width="0" height="0"/>${m('e1="1" e2="0" e3="0" e4="0" e5="1" e6="0"')}${child}${place(5000, 30000)}</hp:container>`,
        { "BinData/ole1.ole": ole({ "\x02OlePres000": pres(wmf("#00aa00")) }), "Chart/chart1.xml": SPACE })
      assert.deepEqual(r.boxes, ["0 0 120 60"])
      assert.match(r.matrices[0], /^1 0 0 1 90 320$/)
      assert.match(r.pictures[0], /#00aa00/)
    }
  })

  it("바탕쪽 차트도 그린다", async () => {
    const master = `<hm:masterPage ${ns} xmlns:hm="http://www.hancom.co.kr/hwpml/2011/master-page" id="masterpage0" type="BOTH"><hp:subList><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${chartXml("ole2")}</hp:run>` +
      `<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="58000"/></hp:linesegarray></hp:p></hp:subList></hm:masterPage>`
    const r = await page("", { "Contents/masterpage0.xml": master, "BinData/ole2.ole": ole({ "\x02OlePres000": pres(wmf("#3366cc")) }), "Chart/chart1.xml": SPACE })
    assert.deepEqual(r.boxes, ["50 300 200 100"])
  })

  it("표 칸 안 차트는 칸 안 그림과 같은 쪽에 놓인다", async () => {
    const files = { "BinData/ole2.ole": ole({ "\x02OlePres000": pres(wmf("#3366cc")) }), "BinData/pic1.wmf": wmf("#3366cc"), "Chart/chart1.xml": SPACE }
    const line = (text: string, v: number, body = ""): string => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${body}<hp:t>${text}</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="20000"/></hp:linesegarray></hp:p>`
    const cell = (row: number, col: number, height: number, inner: string, span = 1): string =>
      `<hp:tc><hp:subList vertAlign="TOP">${inner}</hp:subList><hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="1" rowSpan="${span}"/><hp:cellSz width="20000" height="${height}"/><hp:cellMargin left="0" right="0" top="0" bottom="0"/></hp:tc>`
    const table = (height: number, rows: string[]): string => `<hp:tbl rowCnt="${rows.length + 1}" colCnt="2" cellSpacing="0" pageBreak="CELL" textWrap="TOP_AND_BOTTOM"><hp:sz width="40000" height="${height}"/><hp:pos treatAsChar="0" flowWithText="1" allowOverlap="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin/>` +
      [cell(0, 0, 70000, line("가", 0)) + cell(0, 1, 70000, line("나", 0)), ...rows].map(row => `<hp:tr>${row}</hp:tr>`).join("") + "</hp:tbl>"
    for (const kind of ["그림", "차트"]) {
      /** 앵커 줄 아래에 놓인 개체 */
      const object = (height: number): string => {
        const below = `<hp:sz width="20000" height="${height}"/><hp:pos treatAsChar="0" flowWithText="1" allowOverlap="1" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="1600" horzOffset="0"/><hp:outMargin/>`
        return kind === "그림" ? `<hp:pic textWrap="TOP_AND_BOTTOM">${below}<hc:img binaryItemIDRef="pic1"/></hp:pic>`
          : `<hp:switch><hp:case hp:required-namespace="http://www.hancom.co.kr/hwpml/2016/ooxmlchart"><hp:chart textWrap="TOP_AND_BOTTOM" chartIDRef="Chart/chart1.xml">${below}</hp:chart></hp:case><hp:default><hp:ole textWrap="TOP_AND_BOTTOM" binaryItemIDRef="ole2">${below}</hp:ole></hp:default></hp:switch>`
      }
      const at = (r: { pages: string[] }, ...texts: string[]): number[] => texts.map(text => r.pages.findIndex(p => p.includes(text)) + 1)
      // 다음 쪽 맨 위에 저장된 칸 글은 개체가 있는 앞 쪽으로 올라오지 않는다(한 행 칸, 두 행을 합친 칸)
      const split = line("앞", 0) + line("앵커", 1600, object(40000)) + line("다음", 0)
      for (const rows of [[cell(2, 0, 50000, split) + cell(2, 1, 50000, line("마", 0))], [cell(2, 0, 50000, split, 2) + cell(2, 1, 1000, line("마", 0)), cell(3, 1, 49000, line("바", 0))]]) {
        const r = await page(table(78000, [cell(1, 0, 20000, line("다", 0)) + cell(1, 1, 20000, line("라", 0)), ...rows]), files)
        assert.deepEqual(at(r, "앵커", "다음"), [2, 3], `${kind}, 행 ${rows.length}`)
      }
      // 앵커 줄은 쪽 바닥에 들고 개체는 안 들면 개체만 다음 쪽 맨 위로 간다
      const r = await page(table(73000, [cell(1, 0, 3000, line("앵커", 0, object(20000))) + cell(1, 1, 3000, line("다", 0))]), files, 2)
      assert.deepEqual([at(r, "앵커"), r.boxes], [[1], ["10 10 200 200"]], kind)
    }
  })

  it("차트 갈래가 둘인 hp:switch 는 앞 갈래만 그린다", async () => {
    const second = /<hp:case[\s\S]*<\/hp:case>/.exec(chartXml(null, 5000, 50000).replace("chart1.xml", "chart9.xml"))![0]
    const r = await page(chartXml(null).replace("<hp:default>", second + "<hp:default>"), { "Chart/chart1.xml": SPACE })
    assert.deepEqual(r.boxes, ["50 300 200 100"])
    assert.deepEqual(r.warnings, [])
  })

  it("hp:switch 가 8천 겹이거나 없는 차트 파트를 6만 가지 가리켜도 빨리 끝난다", async () => {
    const t0 = performance.now(), open = /^<hp:switch><hp:case[^>]*>/.exec(chartXml(null))![0]
    await page((open + "<hp:t/>").repeat(8000) + chartXml(null) + "</hp:case></hp:switch>".repeat(8000), { "Chart/chart1.xml": SPACE })
    const r = await page(Array.from({ length: 60000 }, (_, i) => `<hp:chart chartIDRef="Chart/c${i}.xml"/>`).join(""), {})
    assert.match(r.pages[0], /글/)
    assert.ok(performance.now() - t0 < budget(12000), `${Math.round(performance.now() - t0)}ms`)
  })

  it("개체 그림이 없는 차트는 차트 자료로 그린다", async () => {
    const bare = ole({ OOXMLChartContents: Buffer.from(SPACE) }), broken = ole({ "\x02OlePres000": pres(wmf("#3366cc")) }).subarray(0, 700)
    for (const [body, object] of [[chartXml(null), bare], [chartXml("ole9"), bare], [chartXml("ole2"), bare], [chartXml("ole2"), broken]] as const) {
      const r = await page(body, { "BinData/ole2.ole": object, "Chart/chart1.xml": SPACE })
      assert.deepEqual(r.boxes, ["50 300 200 100"])
      assert.equal(r.pictures.length, 1)
      for (const name of ["가", "나", "다", "건수"]) assert.ok(r.pictures[0].includes(name), name)
      assert.deepEqual(r.warnings, [])
    }
  })

  it("차트 파트만 고친 문서는 옛 그림 대신 고친 자료로 그린다. 줄바꿈만 다른 두 벌은 같은 것으로 본다", async () => {
    const picture = ole({ "\x02OlePres000": pres(wmf("#3366cc")), OOXMLChartContents: Buffer.from(SPACE) })
    const edited = await page(chartXml("ole2"), { "BinData/ole2.ole": picture, "Chart/chart1.xml": SPACE.replace("<c:v>다</c:v>", "<c:v>라</c:v>") })
    assert.deepEqual(edited.boxes, ["50 300 200 100"])
    assert.ok(edited.pictures[0].includes("라") && !edited.pictures[0].includes("#3366cc"))
    const same = await page(chartXml("ole2"), { "BinData/ole2.ole": picture, "Chart/chart1.xml": SPACE.replace("<c:chart>", "\r\n<c:chart>") })
    assert.match(same.pictures[0], /#3366cc/)
  })

  it("갈래 안 변경 추적 표시를 지킨다: 지운 차트는 그리지 않고, 갈래 안에서 끝난 삭제 뒤의 글은 남는다", async () => {
    const [begin, end] = ["Begin", "End"].map(s => `<hp:ctrl><hp:delete${s} Id="1" TcId="1"/></hp:ctrl>`)
    const files = { "BinData/ole2.ole": ole({ "\x02OlePres000": pres(wmf("#3366cc")) }), "Chart/chart1.xml": SPACE }, chart = /<hp:chart[\s\S]*<\/hp:chart>/
    assert.deepEqual((await page(chartXml("ole2").replace(chart, c => begin + c + end), files)).boxes, [])
    const r = await page(begin + chartXml("ole2").replace(chart, c => c + end) + "<hp:t>남는 글</hp:t>" + chartXml("ole2", 5000, 50000), files)
    assert.deepEqual(r.boxes, ["50 500 200 100"])
    assert.match(r.pages[0], /남는 글/)
  })

  it("kordoc 이 만든 문서의 차트도 나온다", async () => {
    const md = "본문\n\n```chart\ncat: 1월, 2월\n건수: 3, 5\n```\n"
    const r = shown(await renderHwpxPages(new Uint8Array(await markdownToHwpx(md)), { reflow: true }))
    assert.equal(r.boxes.length, 1)
    assert.ok(r.pictures[0].includes("1월"))
  })

  it("HWP 레코드의 OLE 개체도 든 그림을 그린다", () => {
    // 개체 레코드: 속성(4)·범위(4+4)·BinData 번호
    const object = Buffer.concat([i32(0, 20000, 10000), i16(1), Buffer.alloc(12)])
    const section = simplePara("", [{ vertpos: 0, height: 10000, horzsize: 48190 }], { parts: [{ ctrl: "gso " }],
      ctrls: [ctrlHeader(1, "gso ", { tac: true, w: 20000, h: 10000 }), shapeComponent(2, "$ole", { orgW: 20000, orgH: 10000 }), record(0x54, 3, object)] })
    const bins = new Map([[1, { data: ole({ "\x02OlePres000": pres(wmf("#3366cc")) }), name: "BIN0001.OLE" }]])
    const r = shown(renderHwp5Records(null, buildHwp5RenderStyles([docCharShape(), docParaShape()]), [section], bins))
    assert.equal(r.boxes.length, 1)
    assert.match(r.boxes[0], / 200 100$/)
    assert.match(r.pictures[0], /#3366cc/)
    assert.deepEqual(r.warnings, [])
  })

  it("그릴 수 없는 개체는 까닭을 경고한다", async () => {
    const bare = await page(oleXml("ole1"), { "BinData/ole1.ole": ole({ Workbook: Buffer.from("x") }) })
    assert.deepEqual(bare.pictures, [])
    assert.ok(bare.warnings.some(w => w.includes("ole1.ole") && w.includes("미리보기 그림")), bare.warnings.join())
    const broken = await page(chartXml(null) + chartXml(null, 5000, 50000), { "Chart/chart1.xml": "<c:chartSpace" })
    assert.deepEqual(broken.boxes, [])
    assert.equal(broken.warnings.filter(w => w.includes("차트") && w.includes("chart1.xml")).length, 1, broken.warnings.join())
    const missing = await page(chartXml(null), {})
    assert.ok(missing.warnings.some(w => w.includes("차트") && w.includes("chart1.xml")), missing.warnings.join())
  })
})

describe("OLE 개체의 미리보기 그림", () => {
  it("내용 보기 그림을 아이콘보다 먼저 고르고, 길이 머리가 없는 개체도 읽는다", () => {
    const both = ole({ "\x02OlePres000": pres(wmf("#111111"), 3, 4), "\x02OlePres001": pres(wmf("#222222")) })
    assert.deepEqual(Buffer.from(olePicture(both)!.bytes), wmf("#222222"))
    assert.deepEqual(Buffer.from(olePicture(ole({ "\x02OlePres000": pres(wmf("#333333"), 3, 4) }))!.bytes), wmf("#333333"))
    assert.deepEqual(Buffer.from(olePicture(ole({ "\x02OlePres000": pres(wmf("#666666"), 3, 1, Buffer.from("장치 정보")) }))!.bytes), wmf("#666666"))
    const plain = ole({ "\x02OlePres000": pres(wmf("#444444")) }, false)
    assert.ok(isOle(plain) && isOle(both) && !isOle(wmf("#444444")))
    assert.deepEqual(Buffer.from(olePicture(plain)!.bytes), wmf("#444444"))
  })

  it("비트맵(DIB) 미리보기는 BMP 파일로 만들고, EMF 는 그대로 낸다", () => {
    // 2 × 1, 24비트: 머리 40바이트 + 화소 6바이트 + 줄 맞춤 2바이트
    const dib = Buffer.concat([i32(40, 2, 1), i16(1, 24), i32(0, 8, 0, 0, 0, 0), Buffer.from([255, 0, 0, 0, 255, 0, 0, 0])])
    const { bytes, mime } = olePicture(ole({ "\x02OlePres000": pres(dib, 8) }))!
    assert.equal(mime, "image/bmp")
    assert.equal(Buffer.from(bytes).toString("latin1", 0, 2), "BM")
    assert.deepEqual(Buffer.from(bytes).subarray(14), dib)
    const emf = Buffer.concat([i32(1, 88), Buffer.alloc(32), Buffer.from(" EMF"), Buffer.alloc(44)])
    assert.deepEqual(olePicture(ole({ "\x02OlePres000": pres(emf, 14) })), { bytes: emf, mime: "image/emf" })
  })

  it("그림이 없거나 잘린 스트림·깨진 복합 문서는 null", () => {
    assert.equal(olePicture(ole({ Contents: Buffer.alloc(64) })), null)
    assert.equal(olePicture(ole({ "\x02OlePres000": i32(0) })), null)
    assert.equal(olePicture(ole({ "\x02OlePres000": pres(wmf("#555555")).subarray(0, 30) })), null)
    assert.equal(olePicture(ole({ "\x02OlePres000": pres(Buffer.from("not a picture at all")) })), null)
    assert.equal(olePicture(Buffer.concat([i32(100), Buffer.from("d0cf11e0a1b11ae1", "hex"), Buffer.alloc(100)])), null)
  })
})
