/**
 * 줄 캐시가 쪽을 바로 알려 주지 않는 본문 문단의 쪽 (HWP·HWPX).
 *
 * - HWPX 본문 문단 몇 개에 줄 캐시(linesegarray)가 없으면 쪽을 세지 못해 섹션 근사(1쪽)였다. 빠진 문단이 글자처럼 놓은 개체만 든 문단이면 그 줄을
 *   앞 문단 끝(본문에 들지 않으면 다음 쪽 맨 위)에 채운다: korea-kr 보도참고자료 가향담배(한컴 PDF 6쪽)는 머리 표·사진 표 문단만 캐시가 없다
 * - 글자처럼 놓은 개체 줄이 앞 개체 줄과 절반 넘게 겹쳐 저장됐으면 다음 쪽이다: licbyl 증권거래세법 시행규칙 주권등의 거래명세서(한컴 PDF 2쪽)
 *   앞쪽 서식 표 줄(0, 높이 73291) 뒤 뒤쪽 서식 표 줄이 700 에 저장됐다
 *
 * 기대값은 한컴 PDF 에서 잰 쪽이다. 코퍼스(bench/corpus, gitignore) 문서가 없으면 그 시험만 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse, hwpxToHwp } from "../src/index.js"
import type { IRBlock } from "../src/types.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"`
const fill = `<hh:borderFill id="1" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0"><hh:leftBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:rightBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:topBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:bottomBorder type="SOLID" width="0.12 mm" color="#000000"/></hh:borderFill>`

async function packDoc(sectionBody: string): Promise<Buffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("META-INF/container.xml", `<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>`)
  zip.file("Contents/content.hpf", `<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version=""><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>`)
  zip.file("Contents/header.xml", `<?xml version="1.0" encoding="UTF-8"?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" version="1.4" secCnt="1"><hh:refList><hh:borderFills itemCnt="1">${fill}</hh:borderFills><hh:charProperties itemCnt="1"><hh:charPr id="0" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1"/></hh:charProperties></hh:refList></hh:head>`)
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${SEC_NS}>${sectionBody}</hs:sec>`)
  return zip.generateAsync({ type: "nodebuffer" })
}

// 본문 높이 84188 − 5668 − 4252 − 4252 − 4252 = 65764
const secPr = `<hp:secPr textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`
const seg = (v: number, vs = 1000, sp = 600) =>
  `<hp:lineseg textpos="0" vertpos="${v}" vertsize="${vs}" textheight="${vs}" baseline="${Math.round(vs * 0.85)}" spacing="${sp}" horzpos="0" horzsize="42000" flags="393216"/>`
const para = (runs: string, segs?: string[]) =>
  `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${runs}${segs ? `<hp:linesegarray>${segs.join("")}</hp:linesegarray>` : ""}</hp:p>`
const text = (t: string) => `<hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>`
/** 글자처럼 놓은 1×1 표(높이 h, 칸 글 label) */
const box = (label: string, h: number) =>
  `<hp:run charPrIDRef="0"><hp:tbl id="7" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
  `<hp:sz width="40000" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/>` +
  `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
  `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
  `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${para(text(label), [seg(0)])}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="40000" height="${h}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl></hp:run>`

const pageOf = (blocks: IRBlock[], head: string): number | undefined => {
  for (const b of blocks) {
    if ((b.text ?? "").startsWith(head)) return b.pageNumber
    for (const row of b.table?.cells ?? []) for (const c of row ?? []) {
      if ((c?.text ?? "").startsWith(head)) return b.pageNumber
      const p = c?.blocks ? pageOf(c.blocks, head) : undefined
      if (p !== undefined) return p
    }
  }
  return undefined
}

describe("줄 캐시 없는 개체 문단은 앞 문단 끝에 채운다 (HWPX)", () => {
  it("본문에 드는 개체 문단은 앞 문단 끝, 들지 않는 개체 문단은 다음 쪽 맨 위", async () => {
    // 첫 글 0, 캐시 없는 표 30000(1600–31600), 글 31600, 캐시 없는 표 40000(33200 에서 들지 않아 2쪽 0–40000), 글 0(2쪽 되돌림 아님: 표 아래 40000)
    const body = para(`<hp:run charPrIDRef="0">${secPr}<hp:t>첫 글</hp:t></hp:run>`, [seg(0)]) +
      para(box("첫 상자", 30000)) +
      para(text("가운데 글"), [seg(31600)]) +
      para(box("둘째 상자", 40000)) +
      para(text("끝 글"), [seg(40000)])
    const r = await parse(await packDoc(body))
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.metadata?.pageMode, "layout")
    assert.equal(r.metadata?.pageCount, 2)
    assert.deepEqual(["첫 글", "첫 상자", "가운데 글", "둘째 상자", "끝 글"].map(h => pageOf(r.blocks, h)), [1, 1, 1, 2, 2])
  })

  it("캐시 없는 글 문단이 있으면 채우지 않는다(섹션 근사)", async () => {
    const body = para(`<hp:run charPrIDRef="0">${secPr}<hp:t>첫 글</hp:t></hp:run>`, [seg(0)]) + para(text("캐시 없는 글")) + para(text("끝 글"), [seg(0)])
    const r = await parse(await packDoc(body), { reflowPages: false })
    assert.ok(r.success)
    if (r.success) assert.equal(r.metadata?.pageMode, "section")
  })
})

describe("글자처럼 놓은 개체 줄이 앞 개체 줄과 절반 넘게 겹치면 다음 쪽 (HWPX·HWP)", () => {
  const body = para(`<hp:run charPrIDRef="0">${secPr}</hp:run>${box("앞쪽 서식", 60000).slice(0)}`, [seg(0, 60000, 0)]) +
    para(box("뒤쪽 서식", 50000), [seg(700, 50000, 0)])
  it("둘째 표 2쪽", async () => {
    const hwpx = await packDoc(body)
    for (const [fmt, buf] of [["hwpx", hwpx], ["hwp", Buffer.from(await hwpxToHwp(hwpx))]] as const) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.metadata?.pageCount, 2, fmt)
      assert.deepEqual([pageOf(r.blocks, "앞쪽 서식"), pageOf(r.blocks, "뒤쪽 서식")], [1, 2], fmt)
    }
  })
})

describe("코퍼스 한컴 PDF", () => {
  const kr = "korea-kr-pairs/156782412_[9.18.보도참고자료] 가향담배 건강폐해 대응을 위한 논의의 장 마련, 「2026 담배폐해 전문가 심포지엄」 개최.hwpx"
  const krPath = fileURLToPath(new URL(`../bench/corpus/${kr}`, import.meta.url))
  it("가향담배 보도참고자료 HWPX: 6쪽, 붙임 쪽", { skip: !existsSync(krPath) }, async () => {
    const r = await parse(readFileSync(krPath))
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.metadata?.pageCount, 6)
    assert.equal(pageOf(r.blocks, "올해 심포지엄은"), 2)
    assert.equal(pageOf(r.blocks, "<붙임>"), 3)
  })
  const jg = "licbyl2/18044841_증권거래세법 시행규칙_주권등의 거래명세서"
  for (const fmt of ["hwpx", "hwp"]) {
    const path = fileURLToPath(new URL(`../bench/corpus/${jg}.${fmt}`, import.meta.url))
    it(`증권거래세법 거래명세서 ${fmt}: 2쪽`, { skip: !existsSync(path) }, async () => {
      const r = await parse(readFileSync(path))
      assert.ok(r.success)
      if (r.success) assert.equal(r.metadata?.pageCount, 2)
    })
  }
})
