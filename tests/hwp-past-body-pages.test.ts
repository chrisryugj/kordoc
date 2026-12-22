/**
 * 본문 높이를 넘는 자리의 쪽 판정 (rhwp 새 샘플 한컴 PDF 대조).
 *  1. pastBody: 쪽마다 세로 위치를 되감지 않고 이어 적은 줄 캐시(다른 도구가 만든 줄)는 본문 높이에서 가른다(issue9807 narrow-portrait 6쪽)
 *  2. floatPastBody: 글 없는 문단의 문단 기준 위아래 배치 그림이 본문 아래 끝을 넘으면 그림은 다음 쪽 맨 위(issue9528 oversized_para_picture 3쪽).
 *     뒤 문단이 그 쪽에 이어 적혔어도 다음 쪽 첫 줄이 그림 높이 아래에 저장됐으면 그림은 그 쪽 맨 위(issue9698 top_caption_picture_next_page 4쪽)
 *  3. overlapFloor: 연이은 글 없는 문단의 위아래 배치 표는 서로 포개지지 않는다(issue8627)
 *  4. cellLines objs: 칸 줄 캐시가 담지 않은 칸 안 위아래 배치 그림은 한 덩어리 줄이다(issue8627)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse, hwpxToHwp, layoutDocument } from "../src/index.js"
import { floatPastBody, overlapFloor, pastBody } from "../src/hwp-table-page.js"
import { cellLines, type FlowCellInput } from "../src/hwp-table-lines.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"`
const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")

async function packDoc(sectionBody: string): Promise<Buffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("META-INF/container.xml", `<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>`)
  zip.file("Contents/content.hpf", `<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version=""><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="img1" href="BinData/img1.png" media-type="image/png" isEmbeded="1"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>`)
  zip.file("Contents/header.xml", `<?xml version="1.0" encoding="UTF-8"?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" version="1.4" secCnt="1"><hh:refList><hh:charProperties itemCnt="1"><hh:charPr id="0" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1"/></hh:charProperties></hh:refList></hh:head>`)
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${SEC_NS}>${sectionBody}</hs:sec>`)
  zip.file("BinData/img1.png", TINY_PNG)
  return zip.generateAsync({ type: "nodebuffer" })
}

async function bothFormats(sectionBody: string): Promise<Array<[string, Buffer]>> {
  const hwpx = await packDoc(sectionBody)
  return [["hwpx", hwpx], ["hwp", Buffer.from(await hwpxToHwp(hwpx))]]
}

/** A4 세로, 본문 높이 84188 − 5668 − 4252 − 4252 − 4252 = 65764 */
const secPr = `<hp:secPr textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`
const seg = (v: number, tp = 0) =>
  `<hp:lineseg textpos="${tp}" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/>`
const para = (runs: string, segs: string[]) =>
  `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${runs}<hp:linesegarray>${segs.join("")}</hp:linesegarray></hp:p>`
const textRun = (text: string, head = "") => `<hp:run charPrIDRef="0">${head}<hp:t>${text}</hp:t></hp:run>`

/** 문단 기준·위 정렬·쪽 영역 안·위아래 배치 그림 */
function floatPic(height: number): string {
  return `<hp:pic id="9" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None">` +
    `<hp:orgSz width="30000" height="${height}"/><hp:curSz width="30000" height="${height}"/>` +
    `<hp:sz width="30000" widthRelTo="ABSOLUTE" height="${height}" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img binaryItemIDRef="img1" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hp:pic>`
}

describe("본문 높이를 넘는 자리의 쪽", () => {
  it("pastBody: 되감김 없이 본문 높이를 1000 넘게 넘은 줄부터 다음 쪽, 쪽 첫 줄은 가르지 않는다", () => {
    assert.equal(pastBody(67200, 1000, 65600, 0, 65764), true)
    assert.equal(pastBody(65600, 1000, 64000, 0, 65764), false)
    // 되감긴 줄(한컴 캐시의 보통 쪽 나눔)과 쪽 첫 줄은 보지 않는다
    assert.equal(pastBody(70000, 1000, 80000, 0, 65764), false)
    assert.equal(pastBody(67200, 1000, 65600, 67200, 65764), false)
    assert.equal(pastBody(67200, 1000, 65600, 0, 0), false)
  })

  it("parse: 쪽마다 되감지 않은 합성 캐시(줄 표지 bit 31) 60줄 문단은 본문 높이에서 갈라 2쪽, 한컴 캐시는 그대로", async () => {
    // HWP 변환기는 줄 표지 bit 31 을 옮기지 않아 합성 캐시는 HWPX 로만 본다(HWP 는 rhwp issue9807 narrow-portrait.hwp 한컴 PDF 6쪽으로 확인)
    const text = "가나".repeat(60)
    for (const [flags, pages] of [["2147876864", 2], ["393216", 1]] as const) {
      const segs = [...Array(60).keys()].map(k => seg(1600 * k, 2 * k).replace(`flags="393216"`, `flags="${flags}"`))
      const docs = await bothFormats(para(textRun(text, secPr), segs))
      for (const [fmt, buf] of pages === 2 ? docs.filter(([f]) => f === "hwpx") : docs) {
        const r = await parse(buf)
        assert.equal(r.success, true, fmt)
        assert.equal(r.metadata?.pageCount, pages, `${fmt} ${flags}`)
      }
    }
  })

  it("parse: 글 문단만 든 구역이 문단마다 글을 다 담은 줄을 되감김 없이 이어 적으면 본문을 넘은 문단부터 다음 쪽, 긴 글을 한 줄에 담은 낡은 캐시는 그대로 (HWPX)", async () => {
    // rhwp issue3798 page_end_trailing_spill(한컴 2020 PDF 2쪽)과 rhwp hwpx-02(한컴 2022 PDF 5쪽, 긴 글 문단도 저장 줄 하나)를 가르는 꼴.
    // 본문 65764 에 1600 간격 한 줄 문단 50개: 42번째(67200)부터 2쪽
    const paras = (long: boolean) => [...Array(50).keys()].map(k => para(textRun(long && k === 10 ? "가나".repeat(60) : `문단${k}`, k === 0 ? secPr : ""), [seg(1600 * k)])).join("")
    for (const [long, pages] of [[false, 2], [true, 1]] as const) {
      const r = await parse(await packDoc(paras(long)), { reflowPages: false })
      assert.equal(r.success, true)
      assert.equal(r.metadata?.pageCount, pages, String(long))
    }
  })

  it("floatPastBody: 구역 끝 문단의 본문 아래 끝을 넘는 개체만, 본문 맨 위·위로 당긴 개체·개체에 밀린 줄·뒤 문단이 있는 개체는 제외", () => {
    const pic = (height: number, vertOffset = 0) => [{ vertOffset, height, outTop: 0, outBottom: 0 }]
    assert.equal(floatPastBody(50000, pic(30000), 65764, undefined, 50000), true)
    assert.equal(floatPastBody(50000, pic(10000), 65764, undefined, 50000), false)
    // 본문보다 높아도 본문 맨 위에서 시작하면 옮겨도 같은 자리
    assert.equal(floatPastBody(0, pic(73133), 65764, undefined, 0), false)
    assert.equal(floatPastBody(50000, pic(30000, -100), 65764, undefined, 50000), false)
    // 뒤 문단이 있으면 캐시가 답을 담았다: 되감겼으면 그 되감김이 쪽을 세고, 아니면 개체는 그 쪽(143E433F 한컴 PDF 1쪽)
    assert.equal(floatPastBody(50000, pic(30000), 65764, 30000, 50000), false)
    assert.equal(floatPastBody(48603, [{ vertOffset: 0, height: 22677, outTop: 1417, outBottom: 2267 }], 67181, 59311, 48603), false)
    // 앞 줄 끝(3580)에서 그림 높이만큼 내려간 줄은 그림에 밀린 줄이다: 그림은 이 쪽에 들었다
    assert.equal(floatPastBody(39036, pic(35296, 160), 65761, undefined, 3580), false)
  })

  it("parse: 쪽 바닥 근처 빈 문단의 위아래 배치 그림이 본문을 넘으면 그림이 다음 쪽 (HWP·HWPX)", async () => {
    for (const [height, pages] of [[30000, 2], [10000, 1]] as const) {
      const body = para(textRun("첫 문단", secPr), [seg(0)]) + para(textRun("둘째 문단"), [seg(48400)]) +
        para(`<hp:run charPrIDRef="0">${floatPic(height)}<hp:t/></hp:run>`, [seg(50000)])
      for (const [fmt, buf] of await bothFormats(body)) {
        const r = await parse(buf)
        assert.equal(r.success, true, fmt)
        assert.equal(r.metadata?.pageCount, pages, `${fmt} ${height}`)
        assert.equal(r.blocks.find(b => b.text === "둘째 문단")?.pageNumber, 1, fmt)
      }
    }
  })

  it("parse: 앵커 줄 아래 본문에 들지 않은 위아래 배치 그림은 다음 쪽 첫 줄이 그림 높이 아래에 저장됐으면 그 쪽, 뒤 글은 그대로 (HWP·HWPX)", async () => {
    // rhwp issue9698 top_caption_picture_next_page 한컴 2020 PDF 3·4쪽: 43560 줄의 높이 25380 그림은 4쪽 맨 위, 뒤 문단은 3쪽에 이어 적히고
    // 4쪽 첫 줄은 27330. 다음 쪽 첫 줄이 밀리지 않았으면 그림은 앵커 쪽(rhwp 143E433F 한컴 PDF 1쪽). 다음 쪽 첫 줄 문단이 제 그림을 가졌으면 그 줄은
    // 제 그림에 밀린 것일 수 있어 앞 그림은 앵커 쪽(rhwp issue10447 동해 표기 보고서 한컴 2020 PDF 75·76쪽: 쪽마다 문단 하나에 큰 고지도 그림)
    for (const [nextTop, ownPic, picPage] of [[27330, false, 2], [0, false, 1], [27330, true, 1]] as const) {
      const next = ownPic ? `<hp:run charPrIDRef="0">${floatPic(25380)}<hp:t>넷째 문단</hp:t></hp:run>` : textRun("넷째 문단")
      const body = para(textRun("첫 문단", secPr), [seg(0)]) + para(textRun("둘째 문단"), [seg(41160)]) +
        para(`<hp:run charPrIDRef="0">${floatPic(25380)}<hp:t/></hp:run>`, [seg(43560)]) +
        para(textRun("셋째 문단"), [seg(45960)]) + para(next, [seg(nextTop)])
      for (const [fmt, buf] of await bothFormats(body)) {
        const r = await parse(buf, { reflowPages: false })
        assert.equal(r.success, true, fmt)
        assert.equal(r.metadata?.pageCount, 2, fmt)
        const at = (t: string) => r.blocks.find(b => b.text === t)?.pageNumber
        assert.deepEqual([r.blocks.find(b => b.type === "image")?.pageNumber, at("셋째 문단"), at("넷째 문단")], [picPage, 1, 2], `${fmt} ${nextTop} ${ownPic}`)
      }
    }
  })

  it("렌더: 구역 끝 빈 문단의 위아래 배치 그림이 본문을 넘으면 그림만 다음 쪽에 그린다", async () => {
    const body = para(textRun("첫 문단", secPr), [seg(0)]) + para(textRun("둘째 문단"), [seg(48400)]) +
      para(`<hp:run charPrIDRef="0">${floatPic(30000)}<hp:t/></hp:run>`, [seg(50000)])
    const laid = await layoutDocument(await packDoc(body))
    assert.equal(laid.scene.pages.length, 2)
    assert.equal((laid.pageSvg(1)?.match(/<image/g) ?? []).length, 0)
    assert.equal((laid.pageSvg(2)?.match(/<image/g) ?? []).length, 1)
  })

  it("overlapFloor: 앵커 줄이 같은 쪽 앞 표의 잰 바닥 바로 위(1000 안)면 앞 표 바닥", () => {
    assert.equal(overlapFloor({ page: 0, y: 55318 }, 0, 54959), 55318)
    // 앞 표 바닥 아래 줄(쌓인 서식 표 76167 아래 76450), 한참 위 줄, 다른 쪽 앞 표는 보지 않는다
    assert.equal(overlapFloor({ page: 1, y: 76167 }, 1, 76450), 0)
    assert.equal(overlapFloor({ page: 0, y: 55318 }, 0, 40000), 0)
    assert.equal(overlapFloor({ page: 0, y: 55318 }, 1, 54959), 0)
    assert.equal(overlapFloor(undefined, 0, 54959), 0)
  })

  it("cellLines: 칸 줄 캐시가 담지 않은 위아래 배치 그림만 한 덩어리 줄로 센다", () => {
    const s = (v: number) => ({ v, vs: 800, th: 800, sp: 640, hs: 20000 })
    const cell = (next: number | undefined, height: number): FlowCellInput => ({
      row: 0, rowSpan: 1, height, textWidth: 20000, marginT: 141, marginB: 141, header: false,
      paras: [
        { text: "[ 남성 ]", segs: [s(0)] },
        { text: "", segs: [s(1440)], objs: [{ vertOffset: 0, height: 11595, outTop: 0, outBottom: 0 }] },
        ...(next !== undefined ? [{ text: "", segs: [s(next)] }] : []),
      ],
    })
    // 뒤 문단이 그림 아래(1440 + 11595)에 저장됐으면 캐시가 그림을 담았다
    assert.equal(cellLines(cell(13035, 14897), false).grown, false)
    // 뒤 문단이 그림과 겹쳐 저장됐으면 그림 상자가 줄로 들어간다
    const r = cellLines(cell(2880, 14897), false)
    assert.equal(r.grown, true)
    assert.ok(r.lines.some(([top, bottom]) => top === 1440 && bottom === 1440 + 11595))
    // 마지막 문단의 그림: 칸 저장 높이가 품으면 그대로, 못 품으면 줄로 센다
    assert.equal(cellLines(cell(undefined, 14897), false).grown, false)
    assert.equal(cellLines(cell(undefined, 6000), false).grown, true)
    // 그림에 밀린 줄(앞 줄 끝에서 그림 높이만큼 아래): 칸 저장 높이가 작아도 캐시가 그림을 담았다
    const pushed: FlowCellInput = { row: 0, rowSpan: 1, height: 282, textWidth: 41000, marginT: 141, marginB: 141, header: false,
      paras: [{ text: "", segs: [s(43285)], objs: [{ vertOffset: 0, height: 43285, outTop: 0, outBottom: 0 }] }] }
    assert.equal(cellLines(pushed, false).grown, false)
  })
})
