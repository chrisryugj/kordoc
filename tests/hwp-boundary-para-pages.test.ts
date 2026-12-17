/**
 * 틀 칸 경계 문단과 같은 문단의 겹친 표 쪽 (HWP·HWPX).
 *
 * - 한 쪽에 드는 칸 나눔 행에서 캐시가 가른 칸 줄(되돌림)이 흐름이 넘친 줄 두 줄 앞까지면 거기서 가른다. licbyl 대기환경보전법 시행규칙 자동차
 *   등의 종류 별표(한컴 PDF 6쪽) 비고 칸 "6의2." 둘째 줄이 5쪽 맨 위, "7. 엔진배기량이 50㏄ 미만인" 도 5쪽(흐름은 두 줄 아래에서 넘쳐 4쪽)
 * - 같은 문단에서 쪽을 넘지 않은 글 미는 표 뒤의 글 미는 표가 제 자리에서 본문에 들지 않고 한 쪽에는 들면 다음 쪽 맨 위다. licbyl 장애인복지법
 *   시행규칙 장애인재활 관련 기관 별표(한컴 PDF 2쪽): 오프셋 2067 의 교과목 표(높이 73505)가 2쪽. 앞 표 아래로 쌓지는 않는다(korea-kr 외교부
 *   인사 보도자료 한컴 PDF 1쪽: 같은 자리 두 표)
 *
 * 기대값은 한컴 PDF 에서 잰 쪽이다. 코퍼스(bench/corpus, gitignore) 문서가 없으면 그 시험만 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse, hwpxToHwp } from "../src/index.js"
import { flowTableRows, type FlowCellInput, type FlowTable } from "../src/hwp-table-page.js"
import type { IRBlock } from "../src/types.js"

describe("한 쪽에 드는 칸 나눔 행의 캐시 되돌림", () => {
  it("흐름이 넘친 줄 두 줄 앞의 되돌림에서 가른다", () => {
    // 0행 3000 아래 1행 칸 줄 0·1600·0·1600·3200·4800(셋째 줄에서 캐시가 되돌림): 앞 줄 끝에 이어 3200 에서 되돌린 줄, 다섯째 줄(6400–7400)이
    // 본문 10000 에서 넘친다. 되돌린 셋째 줄부터 2쪽
    const segs = [0, 1600, 0, 1600, 3200, 4800].map(v => ({ v, vs: 1000, th: 1000, sp: 600, hs: 10000 }))
    const cell = (row: number, o: Partial<FlowCellInput>): FlowCellInput => ({ row, rowSpan: 1, height: 0, textWidth: 10000, marginT: 0, marginB: 0, header: false, paras: [], ...o })
    const t: FlowTable = { rows: 2, cells: [cell(0, { height: 3000 }), cell(1, { paras: [{ text: "글", segs }] })], cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 0 }
    const flow = flowTableRows(t, 0, 10000, 0)
    assert.deepEqual(flow?.linePages?.[1], [0, 0, 1, 1, 1, 1])
  })
})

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
/** 문단 기준 위아래 배치 1×1 표(높이 h, 세로 오프셋 vo, 칸 글 label) */
const floatBox = (id: number, label: string, h: number, vo: number) =>
  `<hp:tbl id="${id}" zOrder="${id}" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
  `<hp:sz width="40000" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/>` +
  `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="COLUMN" vertAlign="TOP" horzAlign="LEFT" vertOffset="${vo}" horzOffset="0"/>` +
  `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
  `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${para(`<hp:run charPrIDRef="0"><hp:t>${label}</hp:t></hp:run>`, [seg(0)])}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="40000" height="${h}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`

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

describe("같은 문단 앞 표 뒤의 글 미는 표가 제 자리에서 들지 않으면 다음 쪽 (HWPX·HWP)", () => {
  const pages = async (body: string) => {
    const hwpx = await packDoc(body)
    const out: Array<[string, number | undefined, Array<number | undefined>]> = []
    for (const [fmt, buf] of [["hwpx", hwpx], ["hwp", Buffer.from(await hwpxToHwp(hwpx))]] as const) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (r.success) out.push([fmt, r.metadata?.pageCount, [pageOf(r.blocks, "첫 표"), pageOf(r.blocks, "둘째 표")]])
    }
    return out
  }
  it("오프셋 2000 의 64000 표(본문 65764 에 2000 넘침, 한 쪽에는 듦)는 2쪽", async () => {
    const body = para(`<hp:run charPrIDRef="0">${secPr}${floatBox(1, "첫 표", 30000, 0)}${floatBox(2, "둘째 표", 64000, 2000)}<hp:t>제목 글</hp:t></hp:run>`, [seg(0)])
    for (const [fmt, pc, ps] of await pages(body)) assert.deepEqual([pc, ps], [2, [1, 2]], fmt)
  })
  it("같은 자리의 작은 두 표는 앞 표 아래로 쌓지 않는다: 1쪽", async () => {
    const body = para(`<hp:run charPrIDRef="0">${secPr}${floatBox(1, "첫 표", 3000, 0)}${floatBox(2, "둘째 표", 4000, 0)}<hp:t>제목 글</hp:t></hp:run>`, [seg(0)])
    for (const [fmt, pc, ps] of await pages(body)) assert.deepEqual([pc, ps], [1, [1, 1]], fmt)
  })
})

describe("코퍼스 한컴 PDF", () => {
  for (const fmt of ["hwpx", "hwp"]) {
    const air = fileURLToPath(new URL(`../bench/corpus/licbyl-byl2/18363907_대기환경보전법 시행규칙_자동차 등의 종류(제7조 관련).${fmt}`, import.meta.url))
    it(`대기환경보전법 자동차 등의 종류 ${fmt}: 비고 "7." 5쪽`, { skip: !existsSync(air) }, async () => {
      const r = await parse(readFileSync(air))
      assert.ok(r.success)
      if (r.success) assert.equal(pageOf(r.blocks, "7. 엔진배기량이 50"), 5)
    })
    const dis = fileURLToPath(new URL(`../bench/corpus/licbyl-byl/17902455_장애인복지법 시행규칙_장애인재활 관련 기관(제57조의6제2호 관련).${fmt}`, import.meta.url))
    it(`장애인복지법 장애인재활 관련 기관 ${fmt}: 2쪽, 교과목 표 2쪽`, { skip: !existsSync(dis) }, async () => {
      const r = await parse(readFileSync(dis))
      assert.ok(r.success)
      if (!r.success) return
      assert.equal(r.metadata?.pageCount, 2)
      assert.equal(pageOf(r.blocks, "장애인재활 관련 교과목"), 2)
      assert.equal(pageOf(r.blocks, "13. 그 밖에 보건복지부장관이"), 1)
    })
  }
})
