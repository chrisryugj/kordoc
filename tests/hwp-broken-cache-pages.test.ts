/**
 * 한컴 조판에서 나올 수 없는 값이 저장된 문서의 쪽 (HWP·HWPX).
 *
 * - HWP 5 표의 바깥 여백은 부호 있는 16비트다. −1(0xFFFF)을 65535 로 읽으면 행마다 본문을 넘어 표가 행 수만큼 쪽을 차지했다
 *   (rhwp issue9817 근로복지지표 보고서 한컴 2020 PDF 332쪽이 942쪽)
 * - 글자처럼 놓은 표 줄이 앞 표 줄과 겹쳐 저장됐어도 이어 놓으면 본문에 드는 줄은 같은 쪽이다(rhwp issue8733 original 한컴 2020 PDF 1쪽이 7쪽)
 * - 최상위 줄이 쪽마다 0 으로 되돌아가지 않는 캐시는 쪽 좌표가 아니다: 다시 짜 그린 쪽으로 센다(rhwp issue7642 수식 목록 한컴 2020 PDF 18쪽이 144쪽)
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse, hwpxToHwp } from "../src/index.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"`

async function pack(sectionBody: string): Promise<Buffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("META-INF/container.xml", `<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>`)
  zip.file("Contents/content.hpf", `<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version=""><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>`)
  zip.file("Contents/header.xml", `<?xml version="1.0" encoding="UTF-8"?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" version="1.4" secCnt="1"><hh:refList><hh:charProperties itemCnt="1"><hh:charPr id="0" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1"/></hh:charProperties></hh:refList></hh:head>`)
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${SEC_NS}>${sectionBody}</hs:sec>`)
  return zip.generateAsync({ type: "nodebuffer" })
}

// 본문 높이 84188 − 5668 − 4252 − 4252 − 4252 = 65764
const secPr = `<hp:secPr textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`
const seg = (v: number, vs = 1000, sp = 600) =>
  `<hp:lineseg textpos="0" vertpos="${v}" vertsize="${vs}" textheight="${vs}" baseline="${Math.round(vs * 0.85)}" spacing="${sp}" horzpos="0" horzsize="42520" flags="393216"/>`
const para = (inner: string, segs: string) =>
  `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${inner}</hp:run><hp:linesegarray>${segs}</hp:linesegarray></hp:p>`
const text = (t: string) => `<hp:t>${t}</hp:t>`

/** 행마다 높이 h 인 한 열 표 */
const table = (rows: number, h: number, o: { inline: boolean; out: number }) =>
  `<hp:tbl id="7" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="${rows}" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
  `<hp:sz width="40000" widthRelTo="ABSOLUTE" height="${rows * h}" heightRelTo="ABSOLUTE" protect="0"/>` +
  `<hp:pos treatAsChar="${o.inline ? 1 : 0}" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
  `<hp:outMargin left="${o.out}" right="${o.out}" top="${o.out}" bottom="${o.out}"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
  Array.from({ length: rows }, (_, r) => `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${para(text(`행 ${r + 1}`), seg(0))}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="40000" height="${h}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr>`).join("") + `</hp:tbl>`

/** 같은 문서를 HWPX 와 HWP 로 */
async function* both(body: string): AsyncGenerator<[string, Buffer]> {
  const hwpx = await pack(body)
  yield ["hwpx", hwpx]
  yield ["hwp", Buffer.from(await hwpxToHwp(hwpx))]
}

describe("한컴 조판에서 나올 수 없는 값이 저장된 문서의 쪽", () => {
  it("바깥 여백 −1 인 표는 한 쪽에 든다", async () => {
    // 문단 줄 0(높이 1000) 아래로 밀린 표: 1600 씩 13행(20800), 뒤 문단 22400
    const body = para(secPr + text("첫 글"), seg(0)) + para(table(13, 1600, { inline: false, out: -1 }), seg(22400)) + para(text("끝 글"), seg(24000))
    for await (const [fmt, buf] of both(body)) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (r.success) assert.equal(r.metadata?.pageCount, 1, fmt)
    }
  })

  it("앞 표 줄과 겹쳐 저장된 표 줄도 이어 놓으면 본문에 드는 것은 같은 쪽", async () => {
    const box = (h: number, v: number, lead = "") => para(lead + table(1, h, { inline: true, out: 0 }), seg(v, h))
    // 줄 높이 4000 인 표 줄 다섯이 1600 씩 떨어져 저장됐다: 이어 놓으면 23000
    const body = box(4000, 0, secPr) + [1600, 3200, 4800, 6400].map(v => box(4000, v)).join("")
    for await (const [fmt, buf] of both(body)) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (r.success) assert.equal(r.metadata?.pageCount, 1, fmt)
    }
  })

  it("쪽 높이 그림 줄 다음에 겹쳐 저장된 표 줄은 뒤 줄이 그 표 아래에 저장됐으면 다음 쪽", async () => {
    // 식약처 위기대응 교육 제안요청서 한컴 PDF 2·3쪽: 높이 65341 줄 0 뒤 500 의 표 줄(3262), 그 뒤 6662
    const body = para(secPr + table(1, 60000, { inline: true, out: 0 }), seg(0, 60000)) + para(table(1, 3000, { inline: true, out: 0 }), seg(500, 3000)) + para(text("뒤 글"), seg(4100))
    for await (const [fmt, buf] of both(body)) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (r.success) assert.equal(r.metadata?.pageCount, 2, fmt)
    }
  })

  it("되돌아가지 않고 본문 두 배 너머까지 저장된 줄은 다시 짜서 센다", async () => {
    // 1600 씩 100줄 = 160000: 한 쪽에 41줄씩 3쪽
    const body = Array.from({ length: 100 }, (_, n) => para((n ? "" : secPr) + text(`${n + 1}째 줄`), seg(n * 1600))).join("")
    for await (const [fmt, buf] of both(body)) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.metadata?.pageMode, "reflow", fmt)
      assert.equal(r.metadata?.pageCount, 3, fmt)
    }
  })
})
