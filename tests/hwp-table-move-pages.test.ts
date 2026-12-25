/**
 * 표·개체 줄과 쪽 넘김 판정 (rhwp 새 샘플 한컴 PDF 대조).
 *  1. 표 위가 본문 바닥 아래인 표는 통째 다음 쪽 맨 위에서 세로 오프셋 없이(issue9698 moved_table_tail_line 4쪽)
 *  2. 그 표와 같은 쪽 넘김을 앵커 문단 줄 되감김이 이미 셌으면 쪽을 더하지 않는다(movedWithLine)
 *  3. 칸 나눔으로 가른 행의 다음 쪽 조각은 행 높이에서 이 쪽 몫을 뺀 높이 이상(issue10286 민원 기준표 24쪽)
 *  4. 개체 없는 문단 첫 줄이 앞 개체 줄 위 절반에 저장됐으면 다음 쪽(issue10455 천안 폐기물 계획 252쪽)
 *  5. 줄 캐시 없는 빈 문단은 앞 줄 끝에 채운 줄로 읽는다(issue10289·issue9574·issue2063)
 *  6. 칸 되돌림 꼬리의 넘긴 줄 간격은 쪽 맨 위(0)로 되돌아간 줄만 더한다(issue9673 법무부 보도자료 8쪽)
 *  7. 칸 되돌림으로 센 표의 꼬리 바로 아래 줄은 같은 쪽(issue10093 charpr_height_out_of_range 29쪽)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { DOMParser } from "../src/xml/dom.js"
import { parse, hwpxToHwp } from "../src/index.js"
import { flowTableRows, movedWithLine } from "../src/hwp-table-page.js"
import { resetTail, tailSpills } from "../src/hwpx/page-cells.js"
import type { FlowTable, FlowSeg } from "../src/hwp-table-lines.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"`
const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")

async function packDoc(sectionBody: string): Promise<Buffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("META-INF/container.xml", `<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>`)
  zip.file("Contents/content.hpf", `<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version=""><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/><opf:item id="img1" href="BinData/img1.png" media-type="image/png" isEmbeded="1"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>`)
  zip.file("Contents/header.xml", `<?xml version="1.0" encoding="UTF-8"?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" version="1.4" secCnt="1"><hh:refList><hh:borderFills itemCnt="1"><hh:borderFill id="1" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"/></hh:borderFills><hh:charProperties itemCnt="1"><hh:charPr id="0" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1"/></hh:charProperties></hh:refList></hh:head>`)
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
const seg = (v: number, vs = 1000, sp = 600) =>
  `<hp:lineseg textpos="0" vertpos="${v}" vertsize="${vs}" textheight="${vs}" baseline="${Math.round(vs * 0.85)}" spacing="${sp}" horzpos="0" horzsize="42520" flags="393216"/>`
const para = (runs: string, segs: string[] | null) =>
  `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${runs}${segs ? `<hp:linesegarray>${segs.join("")}</hp:linesegarray>` : ""}</hp:p>`
const textRun = (text: string, head = "") => `<hp:run charPrIDRef="0">${head}<hp:t>${text}</hp:t></hp:run>`
function inlinePic(height: number): string {
  return `<hp:pic id="9" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None">` +
    `<hp:orgSz width="30000" height="${height}"/><hp:curSz width="30000" height="${height}"/><hp:sz width="30000" widthRelTo="ABSOLUTE" height="${height}" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img binaryItemIDRef="img1" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hp:pic>`
}

const s = (v: number, vs = 1000): FlowSeg => ({ v, vs, th: vs, sp: 0, hs: 20000 })
const lines = (n: number, step = 1000) => [...Array(n).keys()].map(k => s(k * step))

describe("표가 옮겨 가는 쪽", () => {
  it("표 위가 본문 바닥 아래면 통째 다음 쪽 맨 위(바깥 위 여백 아래)에서 시작한다", () => {
    const t: FlowTable = {
      rows: 2, cellSplit: true, repeatHeader: false, outTop: 283, outBottom: 283, declared: 4000,
      cells: [0, 1].map(row => ({ row, rowSpan: 1, height: 2000, textWidth: 20000, marginT: 0, marginB: 0, header: false, paras: [{ text: "가", segs: [s(0)] }] })),
    }
    const f = flowTableRows(t, 66883, 65764, 0)!
    assert.deepEqual(f.rowPage, [1, 1])
    assert.equal(f.pages, 1)
    assert.equal(f.end, 283 + 4000)
    // 되감긴 둘째 줄이 표 바로 아래(표 끝 + 바깥 아래 여백)면 같은 쪽 넘김이다
    assert.equal(movedWithLine(f, 283, [{ v: 62440 }, { v: 4566 }]), true)
    assert.equal(movedWithLine(f, 283, [{ v: 62440 }, { v: 9000 }]), false)
  })

  it("여러 행 칸이 행 높이를 정한 행을 칸 나눔으로 가르면 다음 쪽 조각은 행 높이에서 이 쪽 몫을 뺀 높이 이상이다", () => {
    // 둘째 행: 제 칸 7000 에 줄 여섯(0~6000), 첫·둘째 행 병합 칸 10000 이 둘째 행 높이를 9000 으로 정한다. 표 위 4000, 본문 10000: 둘째 행
    // 이 쪽 몫 5000, 남은 줄 1000 이지만 다음 쪽 조각은 4000. 병합 칸이 작아 제 칸이 행 높이를 정하면 남은 줄 1000 만
    const table = (spanH: number): FlowTable => ({
      rows: 3, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 0,
      cells: [
        { row: 0, rowSpan: 1, height: 1000, textWidth: 20000, marginT: 0, marginB: 0, header: false, paras: [{ text: "가", segs: [s(0)] }] },
        { row: 0, rowSpan: 2, height: spanH, textWidth: 20000, marginT: 0, marginB: 0, header: false, paras: [{ text: "다", segs: [s(0)] }] },
        { row: 1, rowSpan: 1, height: 7000, textWidth: 20000, marginT: 0, marginB: 0, header: false, paras: [{ text: "라", segs: lines(6) }] },
        { row: 2, rowSpan: 1, height: 1000, textWidth: 20000, marginT: 0, marginB: 0, header: false, paras: [{ text: "나", segs: [s(0)] }] },
      ],
    })
    const f = flowTableRows(table(10000), 4000, 10000, 0)!
    assert.deepEqual(f.rowPage, [0, 0, 1])
    assert.equal(f.end, 4000 + 1000)
    assert.equal(flowTableRows(table(2000), 4000, 10000, 0)!.end, 1000 + 1000)
  })

  it("칸 되돌림 꼬리의 넘긴 줄 간격은 쪽 맨 위(0)로 되돌아간 줄만 더한다", () => {
    const tbl = (back: number) => new DOMParser().parseFromString(`<hp:tbl ${SEC_NS} rowCnt="1" colCnt="1"><hp:tr><hp:tc><hp:subList>` +
      `<hp:p><hp:linesegarray>${seg(0, 1000, 800)}${seg(60000, 1000, 800)}</hp:linesegarray></hp:p>` +
      `<hp:p><hp:linesegarray>${seg(back, 1000, 800)}${seg(back + 1800, 1000, 800)}</hp:linesegarray></hp:p>` +
      `</hp:subList><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`, "text/xml").documentElement as unknown as Element
    // 0 으로 되돌아간 칸: 앞 줄 간격 800 을 더한다. 500 으로 되돌아간 칸: 캐시가 새 쪽 위 자리를 이미 담았다
    assert.deepEqual(resetTail(tbl(0)), { tail: 1800 + 1000 + 800 + 282, base: 1800 + 1000 + 282 })
    assert.deepEqual(resetTail(tbl(500)), { tail: 2300 + 1000 + 282, base: 2300 + 1000 + 282 })
  })

  it("빈 꼬리 조각은 넘긴 줄 간격을 더한 꼬리가 본문 바닥을 1000 넘게 넘을 때만 센다", () => {
    // 끝 부분 칸 바닥 8000(본문 10000 아래 2000 남음), 되돌림 앞 줄 간격 sp. 넘는 몫 484(rhwp issue9833 194쪽 꼴)면 꼬리 조각 없음, 1500 이면 있음
    const tbl = (sp: number) => new DOMParser().parseFromString(`<hp:tbl ${SEC_NS} rowCnt="1" colCnt="1"><hp:tr><hp:tc><hp:subList>` +
      `<hp:p><hp:linesegarray>${seg(0, 1000, 800)}${seg(60000, 1000, sp)}</hp:linesegarray></hp:p>` +
      `<hp:p><hp:linesegarray>${seg(0, 1000, 800)}${seg(6718, 1000, 800)}</hp:linesegarray></hp:p>` +
      `</hp:subList><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`, "text/xml").documentElement as unknown as Element
    assert.equal(tailSpills(tbl(2484), 10000), false)
    assert.equal(tailSpills(tbl(3500), 10000), true)
  })
})

describe("본문 줄과 쪽 (HWP·HWPX)", () => {
  it("개체 없는 문단 첫 줄이 앞 개체 줄 위 절반에 저장됐으면 다음 쪽", async () => {
    // 0 의 높이 60000 그림 줄 뒤 400 에 저장된 빈 줄 문단(앞 줄과 겹친다)은 다음 쪽 맨 위다
    const body = para(textRun("", secPr) + `<hp:run charPrIDRef="0">${inlinePic(60000)}<hp:t/></hp:run>`, [seg(0, 60000)]) +
      para(textRun(" "), [seg(400)]) + para(textRun("다음 쪽"), [seg(2000)])
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf)
      assert.equal(r.metadata?.pageCount, 2, fmt)
      assert.equal(r.blocks.find(b => b.text === "다음 쪽")?.pageNumber, 2, fmt)
    }
  })

  it("글 문단 첫 줄이 앞 개체 줄 끝보다 위에 저장됐고 앞 줄 끝에 이으면 본문을 넘으면 다음 쪽", async () => {
    // research-536 꼴: 0 의 높이 64872 표 줄(본문 65764) 뒤 1430 에 저장된 글 문단은 다음 쪽 맨 위다
    const body = para(textRun("", secPr) + `<hp:run charPrIDRef="0">${inlinePic(62456)}<hp:t/></hp:run>`, [seg(0, 64872)]) +
      para(textRun("다음 쪽 글"), [seg(1430, 1100)]) + para(textRun("그 아래"), [seg(3000)])
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf)
      assert.equal(r.metadata?.pageCount, 2, fmt)
      assert.equal(r.blocks.find(b => b.text === "다음 쪽 글")?.pageNumber, 2, fmt)
    }
  })

  it("구역 첫 쪽에 빈 문단만 있으면 그 아래 드는 줄의 되돌림은 쪽 나눔이 아니다", async () => {
    // rhwp stored-nested-content-flow 꼴: 본문 폭보다 넓게 저장된(이 쪽 폭으로 조판하지 않은) 구역 정의 빈 문단 0 뒤 같은 0 에 저장된 글자처럼
    // 놓은 그림 문단. 한컴 PDF 1쪽
    const wide = seg(0).replace(`horzsize="42520"`, `horzsize="60000"`)
    const pic = para(`<hp:run charPrIDRef="0">${inlinePic(12000)}<hp:t/></hp:run>`, [seg(0, 12000)])
    const body = para(textRun("", secPr), [wide]) + pic + para(textRun("아래 글"), [seg(12200)])
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf)
      assert.equal(r.metadata?.pageCount, 1, fmt)
      assert.equal(r.blocks.find(b => b.text === "아래 글")?.pageNumber, 1, fmt)
    }
    // 본문 폭으로 저장된 빈 문단 뒤 같은 0 은 캐시대로 새 쪽이다(rhwp p122 한컴 2020 PDF 3쪽: 빈 문단·그림 문단·빈 문단이 다 0. 그림 높이 22238 은
    // 종이 높이의 222.38% 다. HWP 변환본은 이 꼴의 캐시를 섹션 근사로 돌려 HWPX 만 본다). 높이가 22238 HWPUNIT 이면 세 문단이 한 쪽에 든다
    const kept = (rel: string) => para(textRun("", secPr), [seg(0)]) +
      para(`<hp:run charPrIDRef="0">${inlinePic(22238).replace(`heightRelTo="ABSOLUTE"`, `heightRelTo="${rel}"`)}<hp:t/></hp:run>`, [seg(0, 22238)]) + para(textRun(""), [seg(0)])
    const read = async (rel: string) => { const { metadata: m } = await parse(await packDoc(kept(rel))); return [m?.pageMode, m?.pageCount] }
    assert.deepEqual([await read("PAPER"), await read("PAGE"), await read("ABSOLUTE")], [["layout", 3], ["layout", 3], ["reflow", 1]])
    // 글이 든 첫 쪽 뒤 같은 자리 되돌림은 그대로 새 쪽이다(HWP 변환본은 이 꼴의 캐시를 섹션 근사로 돌려 HWPX 만 본다)
    const filled = para(textRun("첫 쪽 글", secPr), [seg(0)]) + para(textRun("둘째 쪽 글"), [seg(0)])
    assert.equal((await parse(await packDoc(filled))).metadata?.pageCount, 2)
    // 빈 문단 아래로 되감긴 줄(같은 자리가 아닌 되돌림)은 종전대로 새 쪽이다(rhwp issue5701 slice_p139 꼴: 쪽 아래쪽 빈 문단 둘 뒤 1200)
    const sliced = para(textRun("", secPr), [seg(60000)]) + para(textRun(""), [seg(61600)]) + para(textRun("되감긴 글"), [seg(1200)])
    assert.equal((await parse(await packDoc(sliced))).blocks.find(b => b.text === "되감긴 글")?.pageNumber, 2)
  })

  it("줄 캐시 없는 빈 문단은 앞 줄 끝에 채운 줄로 읽는다(섹션 근사로 떨어지지 않는다)", async () => {
    const body = para(textRun("첫 쪽", secPr), [seg(0)]) + para(textRun(""), null) + para(textRun("둘째 문단"), [seg(1600)]) +
      para(textRun("둘째 쪽"), [seg(0)])
    const hwpx = await packDoc(body)
    const r = await parse(hwpx)
    assert.equal(r.metadata?.pageMode, "layout")
    assert.equal(r.metadata?.pageCount, 2)
    assert.equal(r.blocks.find(b => b.text === "둘째 쪽")?.pageNumber, 2)
  })

  it("칸 되돌림으로 센 표의 끝 쪽 꼬리 바로 아래에서 다시 시작한 줄은 같은 쪽이다", async () => {
    // charpr_height_out_of_range 꼴: 본문 73268(아래 여백 1000)의 쪽 바닥 64624 에 1×1 칸 나눔 표(칸 11622). 칸 줄 0~12600 뒤 다음 쪽 0 으로
    // 되돌아간 줄 하나. 뒤 빈 문단은 다음 쪽 꼬리 바로 아래 1564
    const sec2 = secPr.replace(`bottom="4252"/>`, `bottom="1000"/>`).replace(`footer="4252"`, `footer="0"`)
    const cellP = (v: number) => `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸</hp:t></hp:run><hp:linesegarray>${seg(v).replace(`horzsize="42520"`, `horzsize="39000"`)}</hp:linesegarray></hp:p>`
    const tbl = `<hp:tbl id="7" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
      `<hp:sz width="40000" widthRelTo="ABSOLUTE" height="13382" heightRelTo="ABSOLUTE" protect="0"/>` +
      `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
      `<hp:outMargin left="141" right="141" top="141" bottom="141"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
      `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP">` +
      [0, 1400, 2800, 4200, 5600, 7000, 8400, 9800, 11200, 12600, 0].map(cellP).join("") +
      `</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="40000" height="11622"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`
    const body = para(textRun("첫 문단", sec2), [seg(0)]) + para(textRun("앞 문단"), [seg(63000)]) + para(`<hp:run charPrIDRef="0">${tbl}<hp:t/></hp:run>`, [seg(64624)]) +
      para(textRun(""), [seg(1564)]) + para(textRun("꼬리 아래"), [seg(3000)])
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf, { layoutTables: "keep" })
      assert.equal(r.metadata?.pageCount, 2, fmt)
      assert.equal(r.blocks.find(b => b.text === "꼬리 아래")?.pageNumber, 2, fmt)
    }
  })

  it("본문 바닥 아래에 적힌 빈 문단 줄은 되감김 없이도 같은 쪽이다", async () => {
    const body = para(textRun("첫 문단", secPr), [seg(0)]) + para(textRun(""), [seg(66000)]) + para(textRun("둘째 쪽"), [seg(0)])
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf)
      assert.equal(r.metadata?.pageCount, 2, fmt)
    }
  })
})
