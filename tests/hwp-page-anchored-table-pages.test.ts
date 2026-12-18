/**
 * 쪽 기준(vertRelTo PAGE) 위 정렬 위아래 배치 나눔 표의 쪽 흐름 (HWP·HWPX).
 *
 * 문단 기준 표처럼 행 높이로 본문에 흘린다. 표 위는 앵커 문단 쪽의 본문 위에서 세로 오프셋만큼 아래다. licbyl 국가연구개발혁신법 시행령 제재부가금
 * 처분기준 별표(한컴 PDF 7쪽)는 쪽 기준 48행 틀 표 하나뿐인 문서다. 종전엔 흐르지 않아 칸 되돌림만 세어 6쪽이었고, 틀을 푼 칸 안 표 넷이 행 쪽
 * 없이 1쪽에 남았다.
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
const seg = (v: number) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42000" flags="393216"/>`
const para = (runs: string, segs: string[]) => `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${runs}<hp:linesegarray>${segs.join("")}</hp:linesegarray></hp:p>`
const cell = (r: number, h: number) =>
  `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${para(`<hp:run charPrIDRef="0"><hp:t>행 ${r}</hp:t></hp:run>`, [seg(0)])}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="40000" height="${h}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
/** 쪽 기준 위 정렬 위아래 배치 칸 나눔 표: rows 행 × 4000, 저장 높이는 첫 쪽 몫 declared */
const pageTable = (rows: number, declared: number, vertRelTo: string) =>
  `<hp:tbl id="1" zOrder="1" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="${rows}" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
  `<hp:sz width="40000" widthRelTo="ABSOLUTE" height="${declared}" heightRelTo="ABSOLUTE" protect="0"/>` +
  `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="${vertRelTo}" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
  `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
  Array.from({ length: rows }, (_, r) => `<hp:tr>${cell(r, 4000)}</hp:tr>`).join("") + `</hp:tbl>`

const tables = (blocks: IRBlock[], out: IRBlock[] = []): IRBlock[] => {
  for (const b of blocks) {
    if (b.table) {
      out.push(b)
      for (const row of b.table.cells) for (const c of row ?? []) if (c?.blocks) tables(c.blocks, out)
    }
  }
  return out
}

describe("쪽 기준 위 정렬 나눔 표를 행 높이로 흘린다 (HWPX·HWP)", () => {
  it("30행 × 4000 표(첫 쪽 몫 64000, 본문 65764)는 열일곱째 행부터 2쪽", async () => {
    const hwpx = await packDoc(para(`<hp:run charPrIDRef="0">${secPr}${pageTable(30, 64000, "PAGE")}</hp:run>`, [seg(64000)]))
    for (const [fmt, buf] of [["hwpx", hwpx], ["hwp", Buffer.from(await hwpxToHwp(hwpx))]] as const) {
      const r = await parse(buf, { rowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.metadata?.pageCount, 2, fmt)
      const rp = tables(r.blocks)[0]?.table?.rowPages?.map(p => p.start)
      assert.deepEqual(rp, [...new Array(16).fill(1), ...new Array(14).fill(2)], fmt)
    }
  })
})

describe("코퍼스 한컴 PDF", () => {
  for (const fmt of ["hwpx", "hwp"]) {
    const path = fileURLToPath(new URL(`../bench/corpus/licbyl-byl2/18379501_국가연구개발혁신법 시행령_제재부가금 처분기준(제59조제2항 관련).${fmt}`, import.meta.url))
    it(`국가연구개발혁신법 제재부가금 처분기준 ${fmt}: 7쪽, 칸 안 표 행 쪽`, { skip: !existsSync(path) }, async () => {
      const r = await parse(readFileSync(path), { rowPages: true })
      assert.ok(r.success)
      if (!r.success) return
      assert.equal(r.metadata?.pageCount, 7)
      const rp = tables(r.blocks).map(b => b.table!.rowPages?.map(p => p.start))
      // 위반행위 표 둘(14행)·부정행위 표 둘(6행). PDF 3쪽 "(2) 법 제16조제1항부터 제3항", 5쪽 "나. 연구책임자" 앞 "100분의 200)", 6쪽 "제3자에게 소유하게 한 행"
      assert.deepEqual(rp, [
        [2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3, 4],
        [4, 4, 4, 4, 4, 4],
        [5, 5, 5, 5, 5, 5, 6, 6, 6, 6, 6, 6, 6, 7],
        [7, 7, 7, 7, 7, 7],
      ])
      const head = r.blocks.find(b => (b.text ?? "").startsWith("나. 연구책임자"))
      assert.equal(head?.pageNumber, 5)
    })
  }
})
