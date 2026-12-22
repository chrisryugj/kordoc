/**
 * 쪽을 여럿 넘는 칸을 다시 짜는 시간: 줄 캐시 없는 HWP·HWPX 는 기본 parse 가 줄을 다시 짠다(reflowPages).
 *
 * 종전엔 칸을 가를 때 쪽마다 칸의 모든 줄을 DOM 에서 다시 읽고(줄 수 × 쪽 수), 가른 줄을 다시 적을 때 자른 자리마다 모든 줄을, 줄마다 그 문단의
 * 줄 목록을 다시 만들었다(쪽 수 × 줄 수 × 문단의 줄 수). 한 칸에 글 2만 자 문단 하나면 12.5초, 8만 자면 3분을 넘었다(4.26.3 기본값은 0.0초).
 * 시간 상한(15초)도 구역을 다 조판한 뒤에만 보아 그 3분을 막지 못했다.
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { renderHwpxPages } from "../src/render/svg-render.js"
import { PageProbe } from "../src/render/page-probe.js"
import { budget } from "./time-budget.js"

const NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const HEAD = `<?xml version="1.0"?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" version="1.4" secCnt="1"><hh:refList><hh:charProperties itemCnt="1"><hh:charPr id="0" height="1000"/></hh:charProperties></hh:refList></hh:head>`
// 본문 높이 84188 − 5668 − 4252 = 74268
const SEC_PR = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="0" footer="0" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr>`
const para = (text: string, lead = "") => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${lead}<hp:t>${text}</hp:t></hp:run></hp:p>`
/** 칸 하나짜리 칸 안 나눔 표(위아래 배치)를 든 문단. 칸 폭 10000 */
const cellPara = (body: string) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:tbl id="1" rowCnt="1" colCnt="1" cellSpacing="0" pageBreak="CELL" repeatHeader="0" textWrap="TOP_AND_BOTTOM"><hp:sz width="10000" height="1000"/>` +
  `<hp:pos treatAsChar="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0" flowWithText="1"/><hp:outMargin left="0" right="0" top="0" bottom="0"/>` +
  `<hp:tr><hp:tc><hp:subList vertAlign="TOP">${body}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="10000" height="1000"/><hp:cellMargin left="100" right="100" top="100" bottom="100"/></hp:tc></hp:tr></hp:tbl></hp:run></hp:p>`
/** lead: 첫 문단 구역 정의 뒤에 이어 넣는 컨트롤(단 정의) */
async function doc(body: string, lead = ""): Promise<Buffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("Contents/content.hpf", `<?xml version="1.0"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>`)
  zip.file("Contents/header.xml", HEAD)
  zip.file("Contents/section0.xml", `<?xml version="1.0"?><hs:sec ${NS}>${para("앞 글", SEC_PR + lead)}${body}</hs:sec>`)
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
}
async function timed(buf: Buffer): Promise<{ ms: number; pages: number | undefined; mode: string | undefined }> {
  const t0 = performance.now(), r = await parse(buf)
  assert.ok(r.success)
  return { ms: performance.now() - t0, pages: r.success ? r.metadata?.pageCount : undefined, mode: r.success ? r.metadata?.pageMode : undefined }
}

describe("쪽을 여럿 넘는 칸의 다시 짜기 시간", () => {
  it("한 칸에 2만 자 문단 하나(72쪽)", async () => {
    const r = await timed(await doc(cellPara(para("가나다라마 ".repeat(3300)))))
    assert.equal(r.mode, "reflow")
    assert.equal(r.pages, 72)
    assert.ok(r.ms < budget(2500), `${Math.round(r.ms)}ms`)
  })

  it("한 칸에 한 줄 문단 1만2천 개(261쪽: 쪽마다 46줄)", async () => {
    const r = await timed(await doc(cellPara(para("가").repeat(12_000))))
    assert.equal(r.mode, "reflow")
    assert.equal(r.pages, 261)
    assert.ok(r.ms < budget(2500), `${Math.round(r.ms)}ms`)
  })

  it("조판하는 동안 문단마다 시간 상한을 본다: 종전엔 구역을 다 조판한 뒤에만 보았다", async () => {
    const calls: number[] = []
    const probe = new PageProbe()
    probe.paged = total => { calls.push(total) }
    const buf = await doc(para("가").repeat(200))
    await renderHwpxPages(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, { reflow: true, probe }, () => new Set())
    assert.ok(calls.length > 200, `${calls.length}번`)
  })

  it("쪽 상한(500쪽)은 그린 쪽 수로만 판정한다: 폭이 다른 2단 261쪽 문서는 멈추지 않는다", async () => {
    // 단마다 46줄. 조판 중에 넘긴 단을 쪽으로 어림하면 519 로 잡혀 섹션 근사가 됐다
    const twoCols = `<hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="2" sameSz="0" sameGap="0"><hp:colSz width="30000" gap="2520"/><hp:colSz width="10000" gap="0"/></hp:colPr></hp:ctrl>`
    const r = await timed(await doc(para("가").repeat(46 * 2 * 260), twoCols))
    assert.equal(r.mode, "reflow")
    assert.equal(r.pages, 261)
  })
})
