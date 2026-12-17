/**
 * 1×1 여러 쪽 틀 표(칸 안 본문) + 글자처럼 취급(treatAsChar="1") 중첩 표의 페이지 번호 복원 테스트.
 *
 * 검증 대상:
 *  1. HWP5·HWPX 공통: 텍스트 없이 글자처럼 취급 표만 든 문단이 vertpos="0" 으로 연속 쪽 넘김을 일으켜도 누락하지 않는다
 *  2. HWP5·HWPX 공통: 1×1 칸 안에서 다음 쪽으로 밀린 글자처럼 취급 중첩 표가 앞 문단 쪽이 아니라 제 쪽(pageNumber·rowPages)을 받는다
 *  3. 같은 문단 안 앞 텍스트 뒤에서 글자처럼 취급 중첩 표만 다음 쪽으로 넘어간 경우 표와 뒤 문단이 다음 쪽을 받는다
 *  4. HWP5 파서도 HWPX 변환 없이 1×1 여러 쪽 틀 표의 칸 문단 쪽(hwp5CellParaPages)을 복원한다
 *  5. 굵게(**) 서식이 붙은 문단과 빈 문단 겹침(rhwp 86712 방어)의 회귀를 확인한다
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse, hwpxToHwp } from "../src/index.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"`

const border = (side: string, visible: boolean) => `<hh:${side}Border type="${visible ? "SOLID" : "NONE"}" width="0.12 mm" color="#000000"/>`
const fill = (id: number, visible: boolean) =>
  `<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">${border("left", visible)}${border("right", visible)}${border("top", visible)}${border("bottom", visible)}</hh:borderFill>`

// 최소 1×1 PNG (BinData 이미지 테스트용)
const TINY_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64")

async function packDoc(sectionBody: string, withImage = false): Promise<Buffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("META-INF/container.xml", `<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>`)
  const imgItem = withImage ? `<opf:item id="img1" href="BinData/img1.png" media-type="image/png" isEmbeded="1"/>` : ""
  zip.file("Contents/content.hpf", `<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version=""><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/>${imgItem}</opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>`)
  zip.file("Contents/header.xml", `<?xml version="1.0" encoding="UTF-8"?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" version="1.4" secCnt="1"><hh:refList><hh:borderFills itemCnt="2">${fill(1, false)}${fill(2, true)}</hh:borderFills><hh:charProperties itemCnt="2"><hh:charPr id="0" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1"/><hh:charPr id="1" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1"><hh:bold/></hh:charPr></hh:charProperties></hh:refList></hh:head>`)
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${SEC_NS}>${sectionBody}</hs:sec>`)
  if (withImage) zip.file("BinData/img1.png", TINY_PNG)
  return zip.generateAsync({ type: "nodebuffer" })
}

const secPr = `<hp:secPr textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`

const seg = (v: number, vs = 1000, tp = 0, sp = 600) =>
  `<hp:lineseg textpos="${tp}" vertpos="${v}" vertsize="${vs}" textheight="${vs}" baseline="${Math.round(vs * 0.85)}" spacing="${sp}" horzpos="0" horzsize="40000" flags="393216"/>`

const para = (runs: string, segs: string[]) =>
  `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${runs}<hp:linesegarray>${segs.join("")}</hp:linesegarray></hp:p>`

const textRun = (text: string, charPr = 0) => `<hp:run charPrIDRef="${charPr}"><hp:t>${text}</hp:t></hp:run>`

function inlinePic(id: string, height: number): string {
  return `<hp:pic id="${id}" zOrder="0" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None">` +
    `<hp:orgSz width="30000" height="${height}"/><hp:curSz width="30000" height="${height}"/>` +
    `<hp:sz width="30000" widthRelTo="ABSOLUTE" height="${height}" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hc:img binaryItemIDRef="img1" bright="0" contrast="0" effect="REAL_PIC" alpha="0"/></hp:pic>`
}

function inlineTable(id: string, label: string, height: number): string {
  const tc = (r: number, col: number, t: string) =>
    `<hp:tc name="" header="${r === 0 ? 1 : 0}" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${para(textRun(t), [seg(0)])}</hp:subList><hp:cellAddr colAddr="${col}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="19000" height="${Math.round(height / 2)}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
  return `<hp:tbl id="${id}" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="NONE" repeatHeader="0" rowCnt="2" colCnt="2" cellSpacing="0" borderFillIDRef="2" noAdjust="0">` +
    `<hp:sz width="38000" widthRelTo="ABSOLUTE" height="${height}" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
    `<hp:tr>${tc(0, 0, "구분")}${tc(0, 1, "내용")}</hp:tr><hp:tr>${tc(1, 0, label)}${tc(1, 1, `${label} 값`)}</hp:tr></hp:tbl>`
}

function outer1x1Frame(cellParas: string, totalHeight = 200000): string {
  const outerTbl = `<hp:tbl id="1" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
    `<hp:sz width="42000" widthRelTo="ABSOLUTE" height="${totalHeight}" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
    `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1">` +
    `<hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${cellParas}</hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="42000" height="${totalHeight}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/>` +
    `</hp:tc></hp:tr></hp:tbl>`
  return para(`<hp:run charPrIDRef="0">${secPr}${outerTbl}</hp:run>`, [seg(0)])
}

async function bothFormats(sectionBody: string, withImage = false): Promise<Array<[string, Buffer]>> {
  const hwpx = await packDoc(sectionBody, withImage)
  return [["hwpx", hwpx], ["hwp", Buffer.from(await hwpxToHwp(hwpx))]]
}

describe("1×1 여러 쪽 틀 표 + 글자처럼 취급 개체의 페이지 번호 복원", () => {
  it("연속으로 쪽을 넘기는 글자처럼 취급 중첩 표와 뒤따르는 굵은 문단의 pageNumber·pages[]가 HWP·HWPX 모두 정확하다", async () => {
    const cellParas = [
      // 1쪽
      para(textRun("1쪽 본문 시작"), [seg(0)]),
      para(textRun("1쪽 둘째 문단"), [seg(20000)]),
      // 2쪽: 큰 글자처럼 취급 표 1 (글 없는 문단, vertpos=0 으로 다음 쪽 이동)
      para(`<hp:run charPrIDRef="0">${inlineTable("2", "표A", 50000)}</hp:run>`, [seg(0, 50000)]),
      // 3쪽: 또 다른 큰 글자처럼 취급 표 2 (앞 표도 vertpos=0 이고 이 표도 vertpos=0, 연속 쪽 넘김)
      para(`<hp:run charPrIDRef="0">${inlineTable("3", "표B", 48000)}</hp:run>`, [seg(0, 48000)]),
      // 4쪽: 굵은 서식 문단 + 일반 문단
      para(textRun("4쪽 굵은 제목", 1), [seg(0)]),
      para(textRun("4쪽 마지막 본문"), [seg(2000)]),
    ].join("")

    for (const [fmt, buf] of await bothFormats(outer1x1Frame(cellParas))) {
      const r = await parse(buf, { rowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.metadata?.pageMode, "layout", fmt)
      assert.equal(r.metadata?.pageCount, 4, fmt)

      const byText = (needle: string) => r.blocks.find(b => (b.text ?? "").includes(needle))?.pageNumber
      const tablePage = (needle: string) => r.blocks.find(b => b.table?.cells.some(row => row.some(c => c.text.includes(needle))))
      assert.equal(byText("1쪽 본문 시작"), 1, fmt)
      assert.equal(byText("1쪽 둘째 문단"), 1, fmt)

      const tA = tablePage("표A")
      const tB = tablePage("표B")
      assert.ok(tA && tB, fmt)
      assert.equal(tA.pageNumber, 2, fmt)
      assert.equal(tB.pageNumber, 3, fmt)
      assert.deepEqual(tA.table!.rowPages?.map(x => `${x.start}-${x.end}:${x.source}`), ["2-2:layout", "2-2:layout"], fmt)
      assert.deepEqual(tB.table!.rowPages?.map(x => `${x.start}-${x.end}:${x.source}`), ["3-3:layout", "3-3:layout"], fmt)

      assert.equal(byText("4쪽 굵은 제목"), 4, fmt)
      assert.equal(byText("4쪽 마지막 본문"), 4, fmt)

      const pageMd = (n: number) => r.pages?.find(x => x.pageNumber === n)?.markdown ?? ""
      assert.equal(r.pages?.length, 4, fmt)
      assert.match(pageMd(1), /1쪽 둘째 문단/, fmt)
      assert.match(pageMd(2), /표A/, fmt)
      assert.doesNotMatch(pageMd(1), /표A/, fmt)
      assert.match(pageMd(3), /표B/, fmt)
      assert.doesNotMatch(pageMd(2), /표B/, fmt)
      assert.match(pageMd(4), /4쪽 굵은 제목/, fmt)
      assert.match(pageMd(4), /4쪽 마지막 본문/, fmt)
    }
  })

  it("같은 문단 안 앞 텍스트 뒤에서 글자처럼 취급 표만 다음 쪽으로 넘어간 경우(일반 본문·1×1 셀 모두) 표와 뒤 문단이 2쪽이다", async () => {
    const lead = "앞 안내 문구" // 6 WCHAR
    const bodyParas = [
      para(`<hp:run charPrIDRef="0">${secPr}<hp:t>1쪽 머리</hp:t></hp:run>`, [seg(0)]),
      para(`<hp:run charPrIDRef="0"><hp:t>${lead}</hp:t>${inlineTable("4", "표C", 40000)}</hp:run>`, [seg(50000, 1000, 0), seg(0, 40000, lead.length)]),
      para(textRun("2쪽 표 뒤 문단"), [seg(42000)]),
    ].join("")
    const cellParas = [
      para(textRun("1쪽 머리"), [seg(0)]),
      para(`<hp:run charPrIDRef="0"><hp:t>${lead}</hp:t>${inlineTable("4", "표C", 40000)}</hp:run>`, [seg(50000, 1000, 0), seg(0, 40000, lead.length)]),
      para(textRun("2쪽 표 뒤 문단"), [seg(42000)]),
    ].join("")

    for (const [kind, xml] of [["body", bodyParas], ["cell", outer1x1Frame(cellParas, 140000)]] as const) {
      for (const [fmt, buf] of await bothFormats(xml)) {
        const tag = `${kind}/${fmt}`
        const r = await parse(buf, { rowPages: true })
        assert.ok(r.success, tag)
        if (!r.success) continue
        assert.equal(r.metadata?.pageMode, "layout", tag)
        assert.equal(r.metadata?.pageCount, 2, tag)
        const byText = (needle: string) => r.blocks.find(b => (b.text ?? "").includes(needle))?.pageNumber
        const tC = r.blocks.find(b => b.table?.cells.some(row => row.some(c => c.text.includes("표C"))))
        assert.equal(byText("1쪽 머리"), 1, tag)
        assert.equal(byText(lead), 1, tag)
        assert.equal(tC?.pageNumber, 2, tag)
        assert.equal(byText("2쪽 표 뒤 문단"), 2, tag)
      }
    }
  })

  it("엔터 없이 한 문단에 붙은 쪽급 글자처럼 취급 표 둘(줄 0 vertpos=0 → 줄 1 vertpos=0)은 일반 본문·1×1 셀 모두 1쪽·2쪽이다", async () => {
    const bodyParas = [
      // 구역 첫 문단: secPr(8) + colPr(8) 뒤 표1(pos 16 → textpos 0), 표2(pos 24 → textpos 8 또는 24)
      para(`<hp:run charPrIDRef="0">${secPr}${inlineTable("5", "첫표", 60000)}${inlineTable("6", "둘째표", 55000)}</hp:run>`, [seg(0, 60000, 0), seg(0, 55000, 24)]),
      para(textRun("2쪽 꼬리"), [seg(56000)]),
    ].join("")
    const cellParas = [
      // 셀 안 한 문단: 표1(pos 0, vertpos=0) + 표2(pos 8, vertpos=0)
      para(`<hp:run charPrIDRef="0">${inlineTable("5", "첫표", 60000)}${inlineTable("6", "둘째표", 55000)}</hp:run>`, [seg(0, 60000, 0), seg(0, 55000, 8)]),
      para(textRun("2쪽 꼬리"), [seg(56000)]),
    ].join("")

    for (const [kind, xml] of [["body", bodyParas], ["cell", outer1x1Frame(cellParas, 140000)]] as const) {
      for (const [fmt, buf] of await bothFormats(xml)) {
        const tag = `${kind}/${fmt}`
        const r = await parse(buf, { rowPages: true })
        assert.ok(r.success, tag)
        if (!r.success) continue
        assert.equal(r.metadata?.pageMode, "layout", tag)
        assert.equal(r.metadata?.pageCount, 2, tag)
        const tablePage = (needle: string) => r.blocks.find(b => b.table?.cells.some(row => row.some(c => c.text.includes(needle))))?.pageNumber
        const byText = (needle: string) => r.blocks.find(b => (b.text ?? "").includes(needle))?.pageNumber
        assert.equal(tablePage("첫표"), 1, tag)
        assert.equal(tablePage("둘째표"), 2, tag)
        assert.equal(byText("2쪽 꼬리"), 2, tag)
      }
    }
  })

  it("글자처럼 놓은 개체가 없는 글 문단의 둘째 줄이 첫 줄과 같은 vertpos=0 이어도 쪽을 더 세지 않는다(일반 본문·1×1 칸)", async () => {
    // 문단 안 vertpos=0 되돌림은 쪽급 개체 줄에서만 본다. 글 문단의 줄 vertpos [0, 0, 1522, 3044](2025 행정업무운영 편람 조문 대비표,
    // rhwp issue1937 부담금 표)를 쪽 나눔으로 세면 행 높이 흐름과 겹쳐 한컴 PDF 보다 쪽이 늘거나 표 뒤 문단이 앞 쪽으로 당겨졌다
    const law = para(textRun("제39조(공고) 제36조에 따른 등록기관은 관인을 등록 또는 재등록하거나 폐기하였을 때에는 공고하여야 한다"),
      [seg(0, 1050, 0, 472), seg(0, 1050, 37, 472), seg(1522, 1050, 70, 472), seg(3044, 1050, 114, 472)])
    const bodyParas = [
      para(`<hp:run charPrIDRef="0">${secPr}<hp:t>1쪽 머리</hp:t></hp:run>`, [seg(0)]),
      para(textRun("1쪽 끝 문단"), [seg(60000)]),
      law,
      para(textRun("2쪽 조문 뒤"), [seg(4566)]),
    ].join("")
    const cellParas = [para(textRun("1쪽 머리"), [seg(0)]), para(textRun("1쪽 끝 문단"), [seg(60000)]), law, para(textRun("2쪽 조문 뒤"), [seg(4566)])].join("")
    for (const [kind, xml] of [["body", bodyParas], ["cell", outer1x1Frame(cellParas, 70000)]] as const) {
      for (const [fmt, buf] of await bothFormats(xml)) {
        const tag = `${kind}/${fmt}`
        const r = await parse(buf)
        assert.ok(r.success, tag)
        if (!r.success) continue
        const byText = (needle: string) => r.blocks.find(b => (b.text ?? "").includes(needle))?.pageNumber
        assert.equal(r.metadata?.pageCount, 2, tag)
        assert.equal(byText("제39조(공고)"), 2, tag)
        assert.equal(byText("2쪽 조문 뒤"), 2, tag)
      }
    }
  })

  it("같은 문단 안 앞 텍스트 뒤에서 글자처럼 취급 그림(pic/gso)만 다음 쪽으로 넘어간 경우(일반 본문·1×1 셀 모두) 그림이 2쪽이다", async () => {
    const lead = "그림 안내" // 5 WCHAR
    const bodyParas = [
      para(`<hp:run charPrIDRef="0">${secPr}<hp:t>1쪽 머리</hp:t></hp:run>`, [seg(0)]),
      para(`<hp:run charPrIDRef="0"><hp:t>${lead}</hp:t>${inlinePic("7", 40000)}</hp:run>`, [seg(50000, 1000, 0), seg(0, 40000, lead.length)]),
      para(textRun("2쪽 그림 뒤"), [seg(42000)]),
    ].join("")
    const cellParas = [
      para(textRun("1쪽 머리"), [seg(0)]),
      para(`<hp:run charPrIDRef="0"><hp:t>${lead}</hp:t>${inlinePic("7", 40000)}</hp:run>`, [seg(50000, 1000, 0), seg(0, 40000, lead.length)]),
      para(textRun("2쪽 그림 뒤"), [seg(42000)]),
    ].join("")

    for (const [kind, xml] of [["body", bodyParas], ["cell", outer1x1Frame(cellParas, 140000)]] as const) {
      for (const [fmt, buf] of await bothFormats(xml, true)) {
        const tag = `${kind}/${fmt}`
        const r = await parse(buf)
        assert.ok(r.success, tag)
        if (!r.success) continue
        assert.equal(r.metadata?.pageMode, "layout", tag)
        assert.equal(r.metadata?.pageCount, 2, tag)
        const byText = (needle: string) => r.blocks.find(b => (b.text ?? "").includes(needle))?.pageNumber
        const img = r.blocks.find(b => b.type === "image")
        assert.ok(img, tag)
        assert.equal(byText("1쪽 머리"), 1, tag)
        assert.equal(byText(lead), 1, tag)
        assert.equal(img.pageNumber, 2, tag)
        assert.equal(byText("2쪽 그림 뒤"), 2, tag)
      }
    }
  })

  it("빈 문단 여러 개가 vertpos=0 에 겹쳐 저장된 칸은 글자처럼 취급 개체가 없으므로 쪽을 늘리지 않는다", async () => {
    const cellParas = [
      para(textRun("1쪽 글"), [seg(0)]),
      para(textRun(""), [seg(0)]),
      para(textRun(""), [seg(0)]),
      para(textRun(""), [seg(0)]),
      para(textRun("같은 쪽 계속"), [seg(2000)]),
    ].join("")

    for (const [fmt, buf] of await bothFormats(outer1x1Frame(cellParas, 10000))) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.metadata?.pageCount, 1, fmt)
    }
  })

  it("HWP5·HWPX 공통: 2×1 여러 쪽 레이아웃 표(머리행 + 본문칸, pageSpanning)도 flattenLayoutTables 에서 쪽 번호가 유지된다", async () => {
    const pad = "가나다라마바사아자차카타파하 ".repeat(8)
    const cellParas = [
      para(textRun(`1쪽 도입 문단 ${pad}`), [seg(0)]),
      para(textRun(`1쪽 둘째 문단 ${pad}`), [seg(2000)]),
      para(textRun(`1쪽 셋째 문단 ${pad}`), [seg(4000)]),
      para(textRun(`1쪽 넷째 문단 ${pad}`), [seg(6000)]),
      para(textRun(`1쪽 다섯째 문단 ${pad}`), [seg(8000)]),
      para(textRun(`1쪽 여섯째 문단 ${pad}`), [seg(10000)]),
      para(`<hp:run charPrIDRef="0">${inlineTable("9", "표D", 50000)}</hp:run>`, [seg(0, 50000)]),
      para(textRun("2쪽 표 뒤 문단"), [seg(52000)]),
    ].join("")
    for (const borderId of [1, 2]) {
      const outer2x1 = `<hp:tbl id="1" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="2" colCnt="1" cellSpacing="0" borderFillIDRef="${borderId}" noAdjust="0">` +
        `<hp:sz width="42000" widthRelTo="ABSOLUTE" height="140000" heightRelTo="ABSOLUTE" protect="0"/>` +
        `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
        `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
        `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="${borderId}"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${para(textRun("문서 상단 머리"), [seg(0)])}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="42000" height="4000"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr>` +
        `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="${borderId}"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${cellParas}</hp:subList><hp:cellAddr colAddr="0" rowAddr="1"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="42000" height="136000"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`
      const body = para(`<hp:run charPrIDRef="0">${secPr}${outer2x1}</hp:run>`, [seg(0)])
      const formats = await bothFormats(body)
      // borderId=1(투명 틀)은 HWP·HWPX 모두 풀리고, borderId=2(유선 pageSpanning 상자)는 HWP5 flattenLayoutTables 가 풀면서 쪽을 유지해야 한다
      for (const [fmt, buf] of borderId === 1 ? formats : formats.filter(([f]) => f === "hwp")) {
        const tag = `2x1-bf${borderId}/${fmt}`
        const r = await parse(buf, { rowPages: true })
        assert.ok(r.success, tag)
        if (!r.success) continue
        assert.equal(r.metadata?.pageMode, "layout", tag)
        assert.equal(r.metadata?.pageCount, 2, tag)
        const byText = (needle: string) => r.blocks.find(b => (b.text ?? "").includes(needle))?.pageNumber
        const tD = r.blocks.find(b => b.table?.cells.some(row => row.some(c => c.text.includes("표D"))))
        assert.equal(byText("문서 상단 머리"), 1, tag)
        assert.equal(byText("1쪽 도입 문단"), 1, tag)
        assert.equal(tD?.pageNumber, 2, tag)
        assert.deepEqual(tD?.table?.rowPages?.map(x => `${x.start}-${x.end}:${x.source}`), ["2-2:layout", "2-2:layout"], tag)
        assert.equal(byText("2쪽 표 뒤 문단"), 2, tag)
      }
    }
  })
})

describe("HWP5 바이너리 특유 레코드 구조 회귀", async () => {
  const { packHwp5 } = await import("./review48-hwp5.js")
  const rec = (tagId: number, level: number, data: Buffer) => ({ tagId, level, size: data.length, data })
  const paraHdr = () => Buffer.alloc(24)
  const paraSeg = (v: number, vs = 1000, tp = 0, sp = 600) => {
    const b = Buffer.alloc(36)
    b.writeUInt32LE(tp, 0)
    b.writeInt32LE(v, 4)
    b.writeInt32LE(vs, 8)
    b.writeInt32LE(vs, 12)
    b.writeInt32LE(Math.round(vs * 0.85), 16)
    b.writeInt32LE(sp, 20)
    b.writeInt32LE(0, 24)
    b.writeInt32LE(40000, 28)
    return b
  }
  const textBuf = (s: string) => Buffer.from(s + "\r", "utf16le")
  const extCtrlBuf = (code: number, idAscii: string) => {
    const b = Buffer.alloc(16)
    b.writeUInt16LE(code, 0)
    b.write(idAscii, 2, "latin1")
    b.writeUInt16LE(code, 14)
    return b
  }
  const borderFillRec = (visible: boolean) => {
    const b = Buffer.alloc(40)
    if (visible) {
      for (let k = 0; k < 4; k++) {
        b[2 + 6 * k] = 1
        b[2 + 6 * k + 1] = 1
      }
    }
    return rec(0x14, 0, b)
  }
  const pageDefRec = () => {
    const b = Buffer.alloc(40)
    b.writeUInt32LE(59528, 0)
    b.writeUInt32LE(84188, 4)
    b.writeUInt32LE(8504, 8)
    b.writeUInt32LE(8504, 12)
    b.writeUInt32LE(5668, 16)
    b.writeUInt32LE(4252, 20)
    b.writeUInt32LE(4252, 24)
    b.writeUInt32LE(4252, 28)
    return rec(0x49, 2, b)
  }
  const tblCtrl = (treatAsChar: boolean, height: number) => {
    const b = Buffer.alloc(48)
    b.write(" lbt", 0, "latin1")
    b.writeUInt32LE((treatAsChar ? 1 : 0) | (2 << 3) | (1 << 21), 4)
    b.writeUInt32LE(42000, 16)
    b.writeUInt32LE(height, 20)
    return b
  }
  const tblBody = (rows: number, cols: number, split = 2) => {
    const b = Buffer.alloc(22 + rows * 2)
    b.writeUInt32LE(split, 0)
    b.writeUInt16LE(rows, 4)
    b.writeUInt16LE(cols, 6)
    for (const o of [10, 12, 14, 16]) b.writeInt16LE(141, o)
    for (let r = 0; r < rows; r++) b.writeUInt16LE(cols, 18 + r * 2)
    return b
  }
  const cellLh = (row: number, col: number, height: number, bfId: number, shortLen?: number) => {
    const b = Buffer.alloc(shortLen ?? 47)
    b.writeUInt16LE(1, 0)
    b.writeUInt16LE(col, 8)
    b.writeUInt16LE(row, 10)
    b.writeUInt16LE(1, 12)
    b.writeUInt16LE(1, 14)
    if (b.length >= 24) {
      b.writeUInt32LE(42000, 16)
      b.writeUInt32LE(height, 20)
    }
    if (b.length >= 34) b.writeUInt16LE(bfId, 32)
    return b
  }
  const captionLh = () => {
    // 캡션 LIST_HEADER (22B): offset 10 에 큰 값(0x0123)이 들어 있어 셀로 오독하면 행 번호·행 수가 깨진다
    const b = Buffer.alloc(22)
    b.writeUInt16LE(1, 0)
    b.writeUInt32LE(0x01230002, 8)
    b.writeUInt32LE(0x00450000, 12)
    return b
  }

  it("바깥·중첩 표의 TABLE 앞 캡션 LIST_HEADER, 칸 안 CTRL_DATA, 분할 PARA_TEXT, 접힌 PUA, borderFillId=0 을 모두 정확히 처리한다", async () => {
    const nestedTblRecs = [
      rec(0x47, 3, tblCtrl(true, 48000)),
      // 중첩 표의 캡션 LIST_HEADER (TABLE 앞): 행 수 오독 방지 검증
      rec(0x48, 4, captionLh()),
      rec(0x42, 4, paraHdr()), rec(0x43, 5, textBuf("중첩표 캡션")), rec(0x45, 5, paraSeg(0)),
      rec(0x4d, 4, tblBody(2, 1, 0)),
      rec(0x48, 4, cellLh(0, 0, 24000, 2)),
      rec(0x42, 4, paraHdr()), rec(0x43, 5, textBuf("항목")), rec(0x45, 5, paraSeg(0)),
      rec(0x48, 4, cellLh(1, 0, 24000, 2)),
      rec(0x42, 4, paraHdr()), rec(0x43, 5, textBuf("중첩표값")), rec(0x45, 5, paraSeg(0)),
    ]

    const section = [
      rec(0x42, 0, paraHdr()),
      rec(0x43, 1, Buffer.concat([extCtrlBuf(2, "dces"), extCtrlBuf(11, " lbt"), Buffer.from("\r", "utf16le")])),
      rec(0x45, 1, paraSeg(0)),
      rec(0x47, 1, Buffer.from("dces", "latin1")),
      pageDefRec(),
      rec(0x47, 1, tblCtrl(false, 200000)),
      // 바깥 표의 캡션 LIST_HEADER (TABLE 앞): 셀 오독 방지 검증
      rec(0x48, 2, captionLh()),
      rec(0x42, 2, paraHdr()), rec(0x43, 3, textBuf("바깥 표 캡션")), rec(0x45, 3, paraSeg(0)),
      rec(0x4d, 2, tblBody(1, 1, 2)),
      // borderFillId=0 (34B 최소 LIST_HEADER → 선 없음 틀로 풀려야 함)
      rec(0x48, 2, cellLh(0, 0, 200000, 0, 34)),
      // 칸 안 level 2 CTRL_DATA (칸 문단 앞에 있어도 스캔이 끊기지 않아야 함)
      rec(0x57, 2, Buffer.alloc(8)),
      // 1쪽 문단
      rec(0x42, 2, paraHdr()), rec(0x43, 3, textBuf("1쪽 본문")), rec(0x45, 3, paraSeg(0)),
      // 2쪽: 글자처럼 취급 중첩 표 (CTRL_HEADER 가 PARA_LINE_SEG 보다 앞에 와도 처리, vertpos=0 연속 넘김)
      rec(0x42, 2, paraHdr()),
      rec(0x43, 3, Buffer.concat([extCtrlBuf(11, " lbt"), Buffer.from("\r", "utf16le")])),
      ...nestedTblRecs,
      rec(0x45, 3, paraSeg(0, 48000)),
      // 3쪽: 분할된 PARA_TEXT + 한컴 접힌 PUA(\uA12B → "(인)")
      rec(0x42, 2, paraHdr()),
      rec(0x43, 3, Buffer.from("\uA12B 3쪽 ", "utf16le")),
      rec(0x43, 3, textBuf("서명란 문단")),
      rec(0x45, 3, paraSeg(0)),
    ]

    const hwp = packHwp5([section], { docInfo: [borderFillRec(false), borderFillRec(true)] })
    const r = await parse(hwp, { rowPages: true })
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.metadata?.pageMode, "layout")
    assert.equal(r.metadata?.pageCount, 3)

    const byText = (needle: string) => r.blocks.find(b => (b.text ?? "").includes(needle))?.pageNumber
    const innerTbl = r.blocks.find(b => b.table?.cells.some(row => row.some(c => c.text.includes("중첩표값"))))
    assert.equal(byText("1쪽 본문"), 1)
    assert.equal(innerTbl?.pageNumber, 2)
    assert.deepEqual(innerTbl?.table?.rowPages?.map(x => `${x.start}-${x.end}:${x.source}`), ["2-2:layout", "2-2:layout"])
    assert.equal(byText("서명란 문단"), 3)
  })
})

describe("쪽 아래 절반에서 조금 되돌아간 빈 문단은 새 쪽이 아니다", () => {
  // 2025 행정업무운영 편람(한컴 PDF): 본문 바닥 빈 문단 55174 뒤 빈 문단이 54674(앞 글자처럼 놓은 표 끝)에 저장됐다. 새 쪽 첫 문단이면 위에
  // 아무것도 없어 쪽 맨 위 근처여야 한다. 종전엔 되돌림으로 세어 쪽이 하나씩 늘었다(84·113쪽 두 곳)
  it("빈 문단 55174 → 54674 는 같은 쪽, 다음 쪽 맨 위 문단은 2쪽(HWPX·HWP)", async () => {
    const body = [
      para(`<hp:run charPrIDRef="0">${secPr}<hp:t>1쪽 머리</hp:t></hp:run>`, [seg(0)]),
      para(textRun("1쪽 끝 글"), [seg(50000)]),
      para(textRun(""), [seg(55174, 1100, 0, 660)]),
      para(textRun(""), [seg(54674, 1000, 0, 600)]),
      para(textRun("2쪽 맨 위 글"), [seg(0)]),
    ].join("")
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.metadata?.pageCount, 2, fmt)
      assert.equal(r.blocks.find(b => b.text === "2쪽 맨 위 글")?.pageNumber, 2, fmt)
    }
  })
  // rhwp hwp_table_test(한컴 PDF 3쪽): 쪽을 넘긴 표 꼬리 아래 빈 문단이 62125 → 39759 로 크게 되돌아갔다. 이것은 새 쪽이다
  const ht = fileURLToPath(new URL("../bench/corpus/rhwp/hwp_table_test.hwp", import.meta.url))
  it("hwp_table_test: 크게 되돌아간 빈 문단은 새 쪽, 3쪽", { skip: !existsSync(ht) }, async () => {
    const r = await parse(readFileSync(ht))
    assert.ok(r.success)
    if (r.success) assert.equal(r.metadata?.pageCount, 3)
  })
})

describe("지역 좌표 다단은 단마다 쪽으로 세지 않는다", () => {
  // 2025 행정업무운영 편람 별표·별지 2단 구역(한컴 PDF 15쪽): 오른쪽 단 줄도 horzpos 0 이라 되돌림마다 쪽으로 세면 26쪽이었다(렌더러 localCols 와 같은 규칙)
  it("2단 구역 되돌림 셋 = 2쪽(HWPX·HWP)", async () => {
    const twoCol = secPr.replace('colCount="1" sameSz="1" sameGap="0"', 'colCount="2" sameSz="1" sameGap="2268"')
    const half = (v: number) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="18000" flags="393216"/>`
    const p = (runs: string, v: number) => `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${runs}<hp:linesegarray>${half(v)}</hp:linesegarray></hp:p>`
    const body = [
      p(`<hp:run charPrIDRef="0">${twoCol}<hp:t>1쪽 왼쪽 단</hp:t></hp:run>`, 0),
      p(textRun("1쪽 왼쪽 단 끝"), 60000),
      p(textRun("1쪽 오른쪽 단"), 0),
      p(textRun("1쪽 오른쪽 단 끝"), 60000),
      p(textRun("2쪽 왼쪽 단"), 0),
    ].join("")
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.metadata?.pageCount, 2, fmt)
      assert.equal(r.blocks.find(b => b.text === "1쪽 오른쪽 단 끝")?.pageNumber, 1, fmt)
      assert.equal(r.blocks.find(b => b.text === "2쪽 왼쪽 단")?.pageNumber, 2, fmt)
    }
  })
})

describe("HWPX 글자처럼 취급 개체의 글자 자리는 렌더 문단 모형과 같이 센다", () => {
  // 제목 차례 표시(hp:titleMark)·글자 겹치기(hp:compose)는 lineseg textpos 에서 8칸을 차지한다(render/para-model.ts buildPara).
  // 0칸으로 세면 뒤 표의 자리가 둘째 줄 시작보다 앞으로 와 다음 쪽으로 넘어간 표가 1쪽에 남는다
  const lead = "앞 안내" // 4 WCHAR
  const marks: Array<[string, string]> = [
    ["titleMark", `<hp:t>${lead}<hp:titleMark ignore="0"/></hp:t>`],
    ["compose", `<hp:t>${lead}</hp:t><hp:compose circleType="SHAPE_CIRCLE" charSz="-3" composeType="SPREAD" charPrCnt="1" composeText="1"><hp:charPr prIDRef="0"/></hp:compose>`],
  ]
  for (const [name, runBody] of marks) {
    it(`${name} 뒤 글자처럼 취급 표가 다음 쪽 줄에 놓이면 표는 2쪽이다(본문·1×1 칸)`, async () => {
      const host = (first: string) => para(`<hp:run charPrIDRef="0">${first}${runBody}${inlineTable("4", "표M", 40000)}</hp:run>`, [seg(50000, 1000, 0), seg(0, 40000, lead.length + 8)])
      const bodyParas = [
        para(`<hp:run charPrIDRef="0">${secPr}<hp:t>1쪽 머리</hp:t></hp:run>`, [seg(0)]),
        host(""),
        para(textRun("2쪽 표 뒤 문단"), [seg(42000)]),
      ].join("")
      const cellParas = [para(textRun("1쪽 머리"), [seg(0)]), host(""), para(textRun("2쪽 표 뒤 문단"), [seg(42000)])].join("")
      for (const [kind, xml] of [["body", bodyParas], ["cell", outer1x1Frame(cellParas, 140000)]] as const) {
        const r = await parse(await packDoc(xml), { rowPages: true })
        assert.ok(r.success, kind)
        if (!r.success) continue
        const tM = r.blocks.find(b => b.table?.cells.some(row => row.some(c => c.text.includes("표M"))))
        assert.equal(r.blocks.find(b => (b.text ?? "").includes(lead))?.pageNumber, 1, kind)
        assert.equal(tM?.pageNumber, 2, kind)
        assert.deepEqual(tM?.table?.rowPages?.map(x => `${x.start}-${x.end}`), ["2-2", "2-2"], kind)
      }
    })
  }
})

describe("글 문단의 문단 안 vertpos=0 줄은 행 높이 흐름보다 쪽이 많을 때만 센다 (코퍼스)", () => {
  // rhwp issue1937 부담금 표: 행 3 칸 문단 줄이 [0, 0] 으로 저장됐다(첫 줄만 20쪽 바닥). 흐름도 1쪽을 넘기므로 세지 않는다. 세면 표가 행 높이
  // 흐름 대신 칸 되돌림 쪽 수로 흘러 표 뒤 "2) 금전납부의무 완화 대상자" 가 21쪽으로 당겨졌다(한컴 2020 PDF 22쪽, 50쪽)
  const file = fileURLToPath(new URL("../bench/corpus/rhwp/issue1937_rowbreak_footnote_overpagination.hwp", import.meta.url))
  it("issue1937: 50쪽, 표 뒤 문단 22쪽", { skip: !existsSync(file) }, async () => {
    const r = await parse(readFileSync(file))
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.metadata?.pageCount, 50)
    assert.equal(r.blocks.find(b => b.type !== "table" && (b.text ?? "").includes("금전납부의무 완화 대상자"))?.pageNumber, 22)
  })
  // 외국환거래법 시행령 별표(한컴 PDF 3쪽): 흐름은 1쪽만 넘기는데 [0, 0] 줄 칸이 둘이라 세면 2쪽 넘김. 지방교부세법 시행규칙 별표(한컴 PDF 4쪽):
  // 칸 되돌림 2에 [0, 0] 줄을 더하면 흐름 3쪽과 같아 칸 문단 쪽을 흐름 행 시작으로 둔다("2. 세입 확충" 3쪽)
  const lic = (name: string, ext: string) => fileURLToPath(new URL(`../bench/corpus/licbyl-byl2/${name}.${ext}`, import.meta.url))
  const FX = "18099913_외국환거래법 시행령_등록ㆍ인가취소 및 업무정지의 기준(제22조 관련)"
  const LF = "17920825_지방교부세법 시행규칙_자체노력 반영항목 및 산정기준(제8조 관련)"
  for (const ext of ["hwp", "hwpx"]) {
    it(`외국환거래법 시행령 별표 ${ext}: 3쪽`, { skip: !existsSync(lic(FX, ext)) }, async () => {
      const r = await parse(readFileSync(lic(FX, ext)))
      assert.ok(r.success)
      if (r.success) assert.equal(r.metadata?.pageCount, 3)
    })
    it(`지방교부세법 시행규칙 별표 ${ext}: "2. 세입 확충" 3쪽`, { skip: !existsSync(lic(LF, ext)) }, async () => {
      const r = await parse(readFileSync(lic(LF, ext)))
      assert.ok(r.success)
      if (r.success) assert.equal(r.blocks.find(b => b.text === "2. 세입 확충")?.pageNumber, 3)
    })
  }
})

describe("행 높이 흐름이 있는 틀 표에서도 글자처럼 놓은 개체 줄의 쪽 나눔을 센다 (코퍼스)", () => {
  // rhwp issue5966 가맹사업 심사지침(한컴 2020 PDF 142쪽): 틀 칸의 "다. - 1. 구입강제" 줄이 125쪽 바닥, 같은 vertpos 0 에 놓인 글자처럼
  // 놓은 표는 126쪽. 칸 되돌림 수가 흘린 쪽 수와 같아 행 높이 흐름의 행 시작 쪽을 쓰는 길에서 개체 줄을 빼면 표가 125쪽, 흐름이 개체가 남긴
  // 쪽 바닥을 몰라 뒤 행 "4. 부당한 손해배상의무 부과행위" 가 132쪽에 놓였다
  const file = fileURLToPath(new URL("../bench/corpus/rhwp/issue5966/1130000-202100008_franchise_review_report.hwp", import.meta.url))
  it("issue5966: 구입강제 표 126쪽, 4. 부당한 손해배상의무 부과행위 133쪽", { skip: !existsSync(file) }, async () => {
    const r = await parse(readFileSync(file))
    assert.ok(r.success)
    if (!r.success) return
    const box = r.blocks.find(b => b.table?.cells[0]?.[0]?.text.startsWith("가맹점사업자에게 가맹사업의 경영과 무관하거나"))
    assert.equal(box?.pageNumber, 126)
    assert.equal(r.blocks.find(b => b.text === "4. 부당한 손해배상의무 부과행위")?.pageNumber, 133)
  })
})

describe("HWP5 틀 표 풀기 뒤 남은 띠 표는 레이아웃 표 해체로 다시 풀지 않는다", () => {
  // 별지 서식 한 표의 "첨부서류 | 1. … 2. … | 수수료" 띠(테두리 보이는 칸, 한컴 PDF 에서도 상자)는 HWPX 처럼 1×3 표로 남는다.
  // 틀 풀기를 레이아웃 표 해체(3행 이하·글 300자 넘는 표를 문단으로)보다 먼저 하면 풀고 남은 이 띠가 다시 문단으로 흩어졌다
  const base = "licbyl/14924039_지방자치단체출연 연구원의 설립 및 운영에 관한 법률 시행령_법인설립허가신청서"
  const file = (ext: string) => fileURLToPath(new URL(`../bench/corpus/${base}.${ext}`, import.meta.url))
  it("법인설립허가신청서: HWP 와 HWPX 모두 첨부서류 띠가 1×3 표다", { skip: !existsSync(file("hwp")) }, async () => {
    for (const ext of ["hwp", "hwpx"]) {
      const r = await parse(readFileSync(file(ext)))
      assert.ok(r.success, ext)
      if (!r.success) continue
      const band = r.blocks.find(b => b.table?.cells[0]?.[0]?.text === "첨부서류")
      assert.equal(`${band?.table?.rows}x${band?.table?.cols}`, "1x3", ext)
      assert.ok(!r.blocks.some(b => b.type === "paragraph" && b.text === "첨부서류"), ext)
    }
  })
})
