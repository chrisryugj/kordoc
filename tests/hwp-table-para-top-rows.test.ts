/**
 * 쪽을 넘는 본문 표의 첫 쪽 자리와 갈린 행 (rhwp issue6764 1613000 항공교통관제사 보고서, 한컴 2020 PDF 204쪽).
 *
 * - 문단 기준 표는 문단 위에서 시작한다. 앵커 문단 첫 줄은 문단 위 간격 아래에 저장되고 앞 문단 끝(paraTop)은 앞 문단 아래 간격을 담지 않으니,
 *   앞 문단 아래 간격이 있는 자리면 문단 위 = 첫 줄 − 위 간격이다(152쪽: 앞 문단 끝 5252, 아래 간격 1800, 위 간격 3000 인 앵커 줄 10052 의 288행 표는
 *   7052 에서 시작). 앞 문단 끝 바로 위 간격 아래 줄과 쪽 첫 문단은 줄 자리 그대로(2025 행정업무운영 편람 한컴 PDF 50쪽, rhwp task2287 한컴 2022 PDF)
 * - [0, 0] 줄까지 칸 되돌림으로 센 표(zeroTextBreaks)는 그 줄을 캐시가 쪽에서 가른 칸 줄로 흘린다(FlowTable.zeroBreak. 155·156쪽: 두 줄 칸의 둘째 줄을
 *   0 에 적은 "7.2 안전 경고" 행이 두 쪽에 걸친다)
 * - 저장 표 높이(첫 쪽 몫)가 끝나는 행은 글 든 칸 첫 줄이 그 몫에 들지 않으면 행째 다음 쪽(194·195쪽: 몫 1280 에 첫 줄 1282 인 행). 들면 그 쪽에
 *   남는다(rhwp issue8149 rowfit·issue10242 울산 교육청 헌장·aift 한컴 PDF: 가운데 정렬 글도 든 조각 안에 놓인다)
 *
 * 코퍼스(bench/corpus, gitignore) 문서가 없으면 그 시험만 건너뛴다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"
import { flowTableRows, flowTop, type FlowCellInput, type FlowTable } from "../src/hwp-table-page.js"

const seg = (v: number) => ({ v, vs: 1000, th: 1000, sp: 600, hs: 10000 })
const cell = (row: number, o: Partial<FlowCellInput>): FlowCellInput =>
  ({ row, rowSpan: 1, height: 1282, textWidth: 10000, marginT: 141, marginB: 141, header: false, paras: [{ text: "가", segs: [seg(0)] }], ...o })

describe("문단 기준 표의 첫 쪽 자리: 문단 위 간격", () => {
  const t = { declared: 43305, outTop: 283, outBottom: 283, vertOffset: 0 }

  it("글 없는 앵커 문단: 첫 줄 − 위 간격(앞 문단 끝보다 아래)", () => {
    assert.equal(flowTop(10052, 5252, false, t, 0, 3000), 7052 + 283)
  })

  it("위 간격을 모르거나 0 이면 종전대로 줄 자리", () => {
    assert.equal(flowTop(10052, 5252, false, t), 10052 + 283)
    assert.equal(flowTop(10052, 5252, false, t, 0, 0), 10052 + 283)
  })

  it("앞 문단 아래 간격이 없는 자리(줄 = 앞 문단 끝 + 위 간격)와 쪽 첫 문단은 줄 자리 그대로", () => {
    assert.equal(flowTop(6000, 5252, false, t, 0, 3000), 6000 + 283)
    assert.equal(flowTop(37136, 36436, false, t, 0, 700), 37136 + 283)
    assert.equal(flowTop(15000, 0, false, t, 0, 15000), 15000 + 283)
  })

  it("글 있는 앵커 문단의 오프셋 표: 문단 위(첫 줄 − 위 간격) + 오프셋", () => {
    const o = { declared: 33240, outTop: 283, outBottom: 283, vertOffset: 6485 }
    assert.equal(flowTop(10800, 6000, true, o, 0, 3000), 7800 + 283 + 6485)
    assert.equal(flowTop(10800, 6000, true, o), 6000 + 283 + 6485)
  })
})

describe("[0, 0] 줄까지 센 표: 그 줄을 캐시가 가른 칸 줄로 흘린다 (zeroBreak)", () => {
  // 본문 10000. 0행 저장 7000, 1행 두 줄 칸(둘째 줄을 0 에 적음), 2행. 겹쳐 두면 1행이 한 줄 1282 라 2행(1282)까지 첫 쪽(바닥 9564).
  // 둘째 줄을 이으면 1행은 2882(바닥 9882): 남는 자리 118 이 되돌린 줄 한 줄 몫보다 작아 캐시 갈림대로 둘째 줄과 2행은 다음 쪽
  const two = { text: "가나", segs: [seg(0), seg(0)] }
  const table = (zeroBreak: boolean): FlowTable => ({
    rows: 4, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 0, ...(zeroBreak ? { zeroBreak } : {}),
    cells: [cell(0, { height: 7000 }), cell(1, { paras: [two] }), cell(2, {}), cell(3, { height: 5000 })],
  })

  it("이으면 행이 두 쪽에 걸치고 뒤 행은 다음 쪽", () => {
    const f = flowTableRows(table(true), 0, 10000, 0)!
    assert.deepEqual(f.rowPage.slice(0, 3), [0, 0, 1])
    assert.deepEqual(f.rowEnd.slice(0, 3), [0, 1, 1])
  })

  it("종전(겹침)은 뒤 행까지 첫 쪽", () => {
    const f = flowTableRows(table(false), 0, 10000, 0)!
    assert.deepEqual(f.rowPage.slice(0, 3), [0, 0, 0])
  })
})

describe("저장 표 높이(첫 쪽 몫)가 끝나는 행: 그 몫에 칸 첫 줄이 드는지", () => {
  // 본문 10000. 0행 8619 아래 1행 저장 1732 한 줄 칸(첫 줄과 위아래 여백 1282): 흐름으로 남는 자리는 1381
  const table = (declared: number): FlowTable => ({
    rows: 3, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared,
    cells: [cell(0, { height: 8619 }), cell(1, { height: 1732 }), cell(2, { height: 5000 })],
  })

  it("몫 1280 에 첫 줄 1282 가 들지 않으면 행째 다음 쪽(1613000 194·195쪽)", () => {
    assert.deepEqual(flowTableRows(table(8619 + 1280), 0, 10000, 0)!.rowPage, [0, 1, 1])
  })

  it("몫 1295 에 첫 줄이 들면 이 쪽 바닥까지(rowfit 29쪽)", () => {
    assert.deepEqual(flowTableRows(table(8619 + 1295), 0, 10000, 0)!.rowPage, [0, 0, 1])
  })

  it("저장 높이가 행 경계 밖(몫 없음)이면 흐름대로 이 쪽 바닥까지", () => {
    assert.deepEqual(flowTableRows(table(0), 0, 10000, 0)!.rowPage, [0, 0, 1])
  })

  it("몫에 첫 줄이 들고 넘치는 높이가 1000 넘는 행은 몫에서 가르고 글은 이 쪽(issue10242 울산 교육청 헌장 15쪽)", () => {
    // 몫 2353 에 저장 3521 행: 넘치는 높이 1168 이라 가르고 다음 행은 다음 쪽
    const split: FlowTable = {
      rows: 3, cellSplit: true, repeatHeader: false, outTop: 0, outBottom: 0, declared: 7647 + 2353,
      cells: [cell(0, { height: 7647 }), cell(1, { height: 3521 }), cell(2, { height: 3000 })],
    }
    const f = flowTableRows(split, 0, 10000, 0)!
    assert.deepEqual([f.rowPage, f.rowEnd], [[0, 0, 1], [0, 0, 1]])
  })
})

describe("글 문단 첫 줄을 앞 줄과 같은 자리에 적은 표는 칸 되돌림 셈 길 (licbyl 별표 한컴 PDF)", () => {
  // 빈 문단 뒤 제목 문단을 같은 0 에 적은 칸(다음 쪽 맨 위에서 시작한 제목)이 든 표는 [0, 0] 줄을 흘림으로 가르지 않는다(FlowTable.zeroBreak 끔)
  const LIBS: Array<[string, (r: Awaited<ReturnType<typeof parse>>) => void]> = [
    // 허용물질 별표 한컴 PDF 17쪽: "나. 유기축산물" 7쪽, "가. 무농약농산물" 16쪽(흘림으로 가르면 줄 캐시 없는 칸 행을 행째 넘겨 18쪽)
    ["licbyl-byl/18244299_농림축산식품부 소관 친환경농어업 육성 및 유기식품 등의 관리ㆍ지원에 관한 법률 시행규칙_허용물질(제3조제1항 관련)", r => {
      assert.equal(r.metadata?.pageCount, 17)
      const at = (t: string) => r.success ? r.blocks.find(b => b.text?.startsWith(t))?.pageNumber : undefined
      assert.deepEqual([at("나. 유기축산물"), at("가. 무농약농산물")], [7, 16])
    }],
    // 지방교부세법 시행규칙 별표 한컴 PDF 3쪽 맨 위 "2. 세입 확충"
    ["licbyl-byl2/17920825_지방교부세법 시행규칙_자체노력 반영항목 및 산정기준(제8조 관련)", r => {
      assert.equal(r.metadata?.pageCount, 4)
      assert.equal(r.success ? r.blocks.find(b => b.text === "2. 세입 확충")?.pageNumber : undefined, 3)
    }],
  ]
  for (const [stem, check] of LIBS) for (const ext of ["hwp", "hwpx"]) {
    const path = fileURLToPath(new URL(`../bench/corpus/${stem}.${ext}`, import.meta.url))
    it(`${stem.split("/")[1].slice(0, 30)}… ${ext}`, { skip: !existsSync(path) }, async () => {
      const r = await parse(readFileSync(path), { reflowPages: false })
      assert.ok(r.success)
      check(r)
    })
  }
})

const AIFT = "rhwp/aift.hwp"
const aiftPath = fileURLToPath(new URL(`../bench/corpus/${AIFT}`, import.meta.url))

describe("rhwp aift 사업계획서 HWP: 한컴 PDF 74쪽", { skip: !existsSync(aiftPath) }, () => {
  it("저장 칸 11753 가운데 정렬 한 줄 1×1 표는 24쪽에서 갈리고 글은 24쪽", async () => {
    const r = await parse(readFileSync(aiftPath), { rowPages: true })
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.metadata?.pageCount, 74)
    const t = r.blocks.filter(b => b.table && b.table.cells[0]?.[0]?.text.includes("고도화 진행도 이미지화"))
    assert.deepEqual(t.map(b => b.pageNumber), [24, 24])
  })
})

const ATC = "rhwp/issue6764/1613000-202200037-air-traffic-controller-cbta.hwp"
const atcPath = fileURLToPath(new URL(`../bench/corpus/${ATC}`, import.meta.url))

describe("rhwp issue6764 1613000 항공교통관제사 보고서 HWP: 한컴 2020 PDF 표 행 쪽", { skip: !existsSync(atcPath) }, () => {
  for (const opts of [{}, { reflowPages: true }]) {
    it(`강의계획서 표 행의 시작·끝 쪽 ${JSON.stringify(opts)}`, async () => {
      const r = await parse(readFileSync(atcPath), { ...opts, rowPages: true })
      assert.ok(r.success)
      if (!r.success) return
      assert.equal(r.metadata?.pageCount, 204)
      const tables = r.blocks.filter(b => b.table).map(b => b.table!)
      const at = (ti: number, row: number) => { const x = tables[ti].rowPages![row]; return `${x.start}-${x.end}` }
      // 표 17: "2.2.3 유도로의 주간 표지" 행은 150·151쪽에 걸친다
      assert.equal(at(17, 234), "150-151")
      // 표 18: 첫 쪽(152)에 "1.1.1" 행 첫 줄까지, "7.2 안전 경고" 행은 155·156쪽, 다음 "8. 자료 현시화면" 행은 156쪽
      assert.equal(at(18, 18), "152-153")
      assert.equal(at(18, 66), "155-156")
      assert.equal(at(18, 67), "156-156")
      // 표 19: "6.1 수직 분리" 행 172쪽
      assert.equal(at(19, 51).split("-")[0], "172")
      // 표 25: 저장 1732 가운데 정렬 "2.5" 행은 195쪽 맨 위
      assert.equal(at(25, 17), "194-194")
      assert.equal(at(25, 18), "195-195")
    })
  }
})

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const HEAD_NS = `xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"`

/** 문단 모양 셋: 0 간격 없음, 1 위 간격 3000, 2 아래 간격 1800 */
const paraPr = (id: number, prev: number, next: number) =>
  `<hh:paraPr id="${id}" tabPrIDRef="0" condense="0" fontLineHeight="0" snapToGrid="0" suppressLineNumbers="0" checked="0"><hh:align horizontal="JUSTIFY" vertical="BASELINE"/>` +
  `<hh:margin><hc:intent value="0" unit="HWPUNIT"/><hc:left value="0" unit="HWPUNIT"/><hc:right value="0" unit="HWPUNIT"/><hc:prev value="${prev}" unit="HWPUNIT"/><hc:next value="${next}" unit="HWPUNIT"/></hh:margin>` +
  `<hh:lineSpacing type="PERCENT" value="160" unit="HWPUNIT"/></hh:paraPr>`

async function pack(section: string): Promise<Buffer> {
  const JSZip = (await import("jszip")).default
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("META-INF/container.xml", `<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>`)
  zip.file("Contents/content.hpf", `<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version=""><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>`)
  zip.file("Contents/header.xml", `<?xml version="1.0" encoding="UTF-8"?><hh:head ${HEAD_NS} version="1.4" secCnt="1"><hh:refList><hh:paraProperties itemCnt="3">${paraPr(0, 0, 0)}${paraPr(1, 3000, 0)}${paraPr(2, 0, 1800)}</hh:paraProperties></hh:refList></hh:head>`)
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${SEC_NS}>${section}</hs:sec>`)
  return zip.generateAsync({ type: "nodebuffer" })
}

const lineseg = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/></hp:linesegarray>`

/**
 * 본문 65764. 제목 문단(아래 간격 1800) 끝 1600, 글 없는 앵커 문단(위 간격 3000)의 줄 6400 에 30행(행 3150, 한 줄 칸) 칸 나눔 표.
 * 문단 위 3400 에서 흘리면 19행이 차고 20째 행(행 19)은 남는 자리 2514 에 글이 들어 첫 쪽 바닥. 줄 자리 6400 에서 흘리면 행 18 이 첫 쪽 바닥이고
 * 행 19 는 다음 쪽. 저장 높이(첫 쪽 몫)는 문단 위에서 흘린 몫 62364(19행 + 첫 쪽 바닥 2514)
 */
function spacedXml(): string {
  const sec = `<hp:secPr textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`
  const tr = Array.from({ length: 30 }, (_, r) =>
    `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">` +
    `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>행${r}</hp:t></hp:run>${lineseg(0)}</hp:p></hp:subList>` +
    `<hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="42520" height="3150"/><hp:cellMargin left="510" right="510" top="141" bottom="141"/></hp:tc></hp:tr>`).join("")
  const tbl = `<hp:tbl id="1" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="30" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
    `<hp:sz width="42520" widthRelTo="ABSOLUTE" height="62364" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="510" right="510" top="141" bottom="141"/>${tr}</hp:tbl>`
  return `<hp:p paraPrIDRef="2" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${sec}<hp:t>제목</hp:t></hp:run>${lineseg(0)}</hp:p>` +
    `<hp:p paraPrIDRef="1" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${tbl}</hp:run>${lineseg(6400)}</hp:p>`
}

// HWP 길은 위 1613000 HWP 가 본다(HWP 문단 모양의 간격 저장값은 HWPUNIT 의 2배. HWPX → HWP 변환기는 HWPUNIT 그대로 적어 합성 HWP 로는 볼 수 없다)
describe("합성 HWPX: 위 간격 문단의 칸 나눔 표 첫 쪽 행", () => {
  it("문단 위(줄 − 위 간격)에서 흘려 행 19 까지 첫 쪽", async () => {
    const r = await parse(await pack(spacedXml()), { rowPages: true })
    assert.ok(r.success)
    if (!r.success) return
    const rp = r.blocks.find(b => b.table)!.table!.rowPages!
    assert.deepEqual([rp[19].start, rp[20].start], [1, 2])
  })
})
