/**
 * 틀 표를 풀어 낸 블록의 쪽 (HWP·HWPX).
 *
 * - 쪽 위 절반에서 앞 줄과 같은 vertpos 에 저장된 문단은 앞 줄이 자리를 차지했을 때만 새 쪽이다. 간격(spacing)이 줄 높이만큼 음수인 빈
 *   줄은 그 자리에서 끝나 자리를 차지하지 않는다(렌더러와 같은 규칙): 한성숙 국무총리 경제 협·단체 간담회 보도자료 첫 쪽 빈 문단(6590,
 *   높이 300, 간격 -300) 뒤 제목 틀 표 문단 6590 은 한컴 PDF 1쪽이다. 종전엔 새 쪽으로 세어 문서 전체가 한 쪽씩 밀렸다(14쪽, PDF 13쪽)
 * - 틀 표를 풀어 문단으로 낸 행의 칸 블록은 그 칸이 놓인 쪽(행 쪽)보다 앞에 두지 않는다: 붙임2 틀 표는 8쪽에서 시작하고 "5. 연구개발용
 *   수소용품" 행부터 9쪽인데, 그 아래 칸의 "▸(현황)" 문단들이 표 시작 쪽 8 에 남았다(한컴 PDF 9쪽)
 * - 글 없는 앵커 문단의 글 미는 표 여럿은 문단 위부터 차례로 쌓고, 앵커 줄은 마지막 표 아래(들지 않으면 다음 쪽 맨 위)다: rhwp issue6946
 *   물류정책기본법 시행규칙 개정안(한컴 2020 PDF 13쪽) 별지 서식 앞·뒤 쪽 틀 표. 첫 표를 앵커 줄 자리에 두어 서식이 쪽을 넘고 12쪽이었다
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
const border = (side: string, visible: boolean) => `<hh:${side}Border type="${visible ? "SOLID" : "NONE"}" width="0.12 mm" color="#000000"/>`
const fill = (id: number, visible: boolean) =>
  `<hh:borderFill id="${id}" threeD="0" shadow="0" centerLine="NONE" breakCellSeparateLine="0">${border("left", visible)}${border("right", visible)}${border("top", visible)}${border("bottom", visible)}</hh:borderFill>`

async function packDoc(sectionBody: string): Promise<Buffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("META-INF/container.xml", `<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>`)
  zip.file("Contents/content.hpf", `<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version=""><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/><opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/></opf:manifest><opf:spine><opf:itemref idref="section0"/></opf:spine></opf:package>`)
  zip.file("Contents/header.xml", `<?xml version="1.0" encoding="UTF-8"?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" version="1.4" secCnt="1"><hh:refList><hh:borderFills itemCnt="2">${fill(1, false)}${fill(2, true)}</hh:borderFills><hh:charProperties itemCnt="1"><hh:charPr id="0" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1"/></hh:charProperties></hh:refList></hh:head>`)
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${SEC_NS}>${sectionBody}</hs:sec>`)
  return zip.generateAsync({ type: "nodebuffer" })
}

async function bothFormats(sectionBody: string): Promise<Array<[string, Buffer]>> {
  const hwpx = await packDoc(sectionBody)
  return [["hwpx", hwpx], ["hwp", Buffer.from(await hwpxToHwp(hwpx))]]
}

const secPr = `<hp:secPr textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`

const seg = (v: number, vs = 1000, sp = 600) =>
  `<hp:lineseg textpos="0" vertpos="${v}" vertsize="${vs}" textheight="${vs}" baseline="${Math.round(vs * 0.85)}" spacing="${sp}" horzpos="0" horzsize="42000" flags="393216"/>`
const para = (runs: string, segs: string[]) =>
  `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${runs}<hp:linesegarray>${segs.join("")}</hp:linesegarray></hp:p>`
const text = (t: string) => `<hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run>`

const pageOf = (blocks: IRBlock[], head: string): number | undefined => {
  for (const b of blocks) {
    if ((b.text ?? "").startsWith(head)) return b.pageNumber
    for (const row of b.table?.cells ?? []) for (const c of row ?? []) {
      const p = c?.blocks ? pageOf(c.blocks, head) : undefined
      if (p !== undefined) return p
    }
  }
  return undefined
}

describe("쪽 위 같은 vertpos: 앞 줄이 자리를 차지했을 때만 새 쪽", () => {
  // 첫 문단 0, 빈 문단 6590(높이 300). 뒤 글 문단도 6590
  const doc = (spacing: number) =>
    para(`<hp:run charPrIDRef="0">${secPr}<hp:t>첫 쪽 머리 문단</hp:t></hp:run>`, [seg(0)]) +
    para(`<hp:run charPrIDRef="0"/>`, [seg(6590, 300, spacing)]) +
    para(text("빈 줄 뒤 같은 자리 문단"), [seg(6590)]) +
    para(text("그 뒤 문단"), [seg(8190)])

  it("간격이 줄 높이만큼 음수인 빈 줄(자리 0) 뒤 같은 vertpos 문단은 같은 쪽 (HWPX·HWP)", async () => {
    for (const [fmt, buf] of await bothFormats(doc(-300))) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(pageOf(r.blocks, "빈 줄 뒤 같은 자리 문단"), 1, fmt)
      assert.equal(pageOf(r.blocks, "그 뒤 문단"), 1, fmt)
      assert.equal(r.metadata?.pageCount, 1, fmt)
    }
  })

  it("자리를 차지한 빈 줄 뒤 같은 vertpos 문단은 종전대로 새 쪽 (HWPX·HWP)", async () => {
    for (const [fmt, buf] of await bothFormats(doc(600))) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(pageOf(r.blocks, "빈 줄 뒤 같은 자리 문단"), 2, fmt)
    }
  })
})

describe("틀 표를 풀어 낸 행의 칸 블록은 그 행 쪽", () => {
  // 1열 안 보이는 틀 표(행 사이 나눔 TABLE). 행 높이 25000·25000·25000·10000: 셋째 행부터 2쪽(본문 높이 약 6만 6천)
  const tc = (r: number, paras: string, h: number) =>
    `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${paras}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="42000" height="${h}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
  const many = (...ts: string[]) => ts.map((t, i) => para(text(t), [seg(i * 1600)])).join("")
  // 칸 블록을 나르게 하는 글자처럼 놓은 보이는 2×2 표(구조가 있는 칸만 블록을 단다)
  const inner = (label: string) => {
    const c = (r: number, col: number) =>
      `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${para(text(`${label} ${r}${col}`), [seg(0)])}</hp:subList><hp:cellAddr colAddr="${col}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="19000" height="1500"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
    return `<hp:tbl id="9" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="NONE" repeatHeader="0" rowCnt="2" colCnt="2" cellSpacing="0" borderFillIDRef="2" noAdjust="0">` +
      `<hp:sz width="38000" widthRelTo="ABSOLUTE" height="3000" heightRelTo="ABSOLUTE" protect="0"/>` +
      `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
      `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
      `<hp:tr>${c(0, 0)}${c(0, 1)}</hp:tr><hp:tr>${c(1, 0)}${c(1, 1)}</hp:tr></hp:tbl>`
  }
  const withInner = (label: string, ...ts: string[]) => many(...ts) + para(`<hp:run charPrIDRef="0">${inner(label)}</hp:run>`, [seg(ts.length * 1600, 3000)])
  const rows = [
    tc(0, many("1. 첫 항목 제목"), 25000),
    tc(1, withInner("첫 칸 표", "▸ 첫 항목 현황 설명", "▸ 첫 항목 개선 설명"), 25000),
    tc(2, many("2. 둘째 항목 제목"), 25000),
    tc(3, withInner("둘째 칸 표", "▸ 둘째 항목 현황 설명", "▸ 둘째 항목 개선 설명"), 10000),
  ]
  const tbl = `<hp:tbl id="1" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="TABLE" repeatHeader="0" rowCnt="4" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
    `<hp:sz width="42000" widthRelTo="ABSOLUTE" height="85000" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
    rows.map(r => `<hp:tr>${r}</hp:tr>`).join("") + `</hp:tbl>`
  const body = para(`<hp:run charPrIDRef="0">${secPr}<hp:t>붙임 주요 내용</hp:t></hp:run>`, [seg(0)]) +
    para(`<hp:run charPrIDRef="0">${tbl}</hp:run>`, [seg(1600)])

  it("행 쪽이 표 시작 쪽보다 뒤인 행의 칸 문단은 그 쪽 (HWPX·HWP)", async () => {
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      // 틀 표는 풀려 문단으로 나오고, 칸 안 보이는 표만 표로 남는다
      const tables = r.blocks.filter(b => b.type === "table")
      assert.equal(tables.length, 2, fmt)
      assert.equal(pageOf(r.blocks, "1. 첫 항목 제목"), 1, fmt)
      assert.equal(pageOf(r.blocks, "▸ 첫 항목 현황 설명"), 1, fmt)
      assert.equal(tables[0].pageNumber, 1, fmt)
      assert.equal(pageOf(r.blocks, "2. 둘째 항목 제목"), 2, fmt)
      assert.equal(pageOf(r.blocks, "▸ 둘째 항목 현황 설명"), 2, fmt)
      assert.equal(pageOf(r.blocks, "▸ 둘째 항목 개선 설명"), 2, fmt)
      assert.equal(tables[1].pageNumber, 2, fmt)
    }
  })
})

describe("글 없는 앵커 문단의 글 미는 표 여럿은 문단 위부터 쌓는다", () => {
  // 1열 보이는 표(행 사이 나눔). 행마다 칸 글 한 줄, 행 높이 20000
  const floatTable = (id: number, labels: string[]) => {
    const tc = (r: number, t: string) =>
      `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${para(text(t), [seg(0)])}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="42000" height="20000"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
    return `<hp:tbl id="${id}" zOrder="${id}" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="TABLE" repeatHeader="0" rowCnt="${labels.length}" colCnt="1" cellSpacing="0" borderFillIDRef="2" noAdjust="0">` +
      `<hp:sz width="42000" widthRelTo="ABSOLUTE" height="${labels.length * 20000}" heightRelTo="ABSOLUTE" protect="0"/>` +
      `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
      `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
      labels.map((t, r) => `<hp:tr>${tc(r, t)}</hp:tr>`).join("") + `</hp:tbl>`
  }
  // 앵커 줄에 글자처럼 놓은 1×1 표(높이 h)
  const inlineTable = (h: number) =>
    `<hp:tbl id="9" zOrder="9" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="NONE" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="2" noAdjust="0">` +
    `<hp:sz width="42000" widthRelTo="ABSOLUTE" height="${h}" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
    `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${para(text("줄에 놓은 서식 표"), [seg(0)])}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="42000" height="${h}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr></hp:tbl>`
  const head = para(`<hp:run charPrIDRef="0">${secPr}<hp:t>서식 앞 머리 문단</hp:t></hp:run>`, [seg(0)])
  const tables = floatTable(1, ["앞쪽 표 첫 행", "앞쪽 표 둘째 행"]) + floatTable(2, ["뒤쪽 표 첫 행", "뒤쪽 표 둘째 행"])

  it("앵커 줄이 둘째 표 아래(2쪽 20000)면 첫 표는 문단 위, 둘째 표 둘째 행과 뒤 문단은 2쪽 (HWPX·HWP)", async () => {
    // 문단 위 1600: 첫 표 1600~41600, 둘째 표 첫 행 ~61600(1쪽), 둘째 행 2쪽 0~20000, 앵커 줄 20000
    const body = head + para(`<hp:run charPrIDRef="0">${tables}</hp:run>`, [seg(20000)]) + para(text("서식 뒤 문단"), [seg(21600)])
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf, { rowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      const t = r.blocks.filter(b => b.type === "table")
      assert.deepEqual(t[0]?.table?.rowPages?.map(x => x.start) ?? [t[0]?.pageNumber, t[0]?.pageNumber], [1, 1], fmt)
      assert.deepEqual(t[1]?.table?.rowPages?.map(x => x.start), [1, 2], fmt)
      assert.equal(pageOf(r.blocks, "서식 뒤 문단"), 2, fmt)
      assert.equal(r.metadata?.pageCount, 2, fmt)
    }
  })

  it("쌓은 표 아래에 들지 않는 앵커 줄(쪽 맨 위 0)은 마지막 표 다음 쪽, 줄의 글자처럼 놓은 표도 (HWPX·HWP)", async () => {
    // 둘째 표 둘째 행이 2쪽 0~20000, 높이 50000 줄은 그 아래(본문 약 6만 6천)에 들지 않아 3쪽 맨 위
    const body = head + para(`<hp:run charPrIDRef="0">${tables}${inlineTable(50000)}</hp:run>`, [seg(0, 50000)]) + para(text("서식 뒤 문단"), [seg(51600)])
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf, { rowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      const t = r.blocks.filter(b => b.type === "table")
      const first = t.find(b => b.table?.cells[0]?.[0]?.text === "앞쪽 표 첫 행"), second = t.find(b => b.table?.cells[0]?.[0]?.text === "뒤쪽 표 첫 행")
      const inline = t.find(b => b.table?.cells[0]?.[0]?.text === "줄에 놓은 서식 표")
      assert.equal(first?.pageNumber, 1, fmt)
      assert.deepEqual(second?.table?.rowPages?.map(x => x.start), [1, 2], fmt)
      assert.equal(inline?.pageNumber, 3, fmt)
      assert.equal(pageOf(r.blocks, "서식 뒤 문단"), 3, fmt)
      assert.equal(r.metadata?.pageCount, 3, fmt)
    }
  })

  it("쪽을 넘는 표에 밀린 첫 줄 뒤에서 되돌아간 줄의 글자처럼 놓은 표는 표가 끝난 쪽 다음 쪽 (HWPX·HWP)", async () => {
    // 행 30000 셋(저장 높이 = 첫 쪽 몫 60000): 셋째 행 2쪽. 첫 줄 60000(첫 쪽 몫 아래, 실제로는 2쪽 표 끝 아래), 둘째 줄 0 에 글자처럼 놓은 표
    // floatTable 의 저장 높이는 행 수 × 20000 = 60000(첫 쪽 몫), 칸 높이만 30000 으로
    const tall = floatTable(1, ["긴 표 첫 행", "긴 표 둘째 행", "긴 표 셋째 행"]).replace(/<hp:cellSz width="42000" height="20000"\/>/g, `<hp:cellSz width="42000" height="30000"/>`)
    const run = `<hp:run charPrIDRef="0">${secPr}${tall}${inlineTable(50000)}</hp:run>`
    // 줄 둘: 첫 줄 글자 자리 0(구역·단 정의·떠 있는 표), 둘째 줄 24(글자처럼 놓은 표)
    const body = para(run, [seg(60000), seg(0, 50000).replace(`textpos="0"`, `textpos="24"`)]) + para(text("서식 뒤 문단"), [seg(51600)])
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf, { rowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      const t = r.blocks.filter(b => b.type === "table")
      assert.deepEqual(t.find(b => b.table?.cells[0]?.[0]?.text === "긴 표 첫 행")?.table?.rowPages?.map(x => x.start), [1, 1, 2], fmt)
      assert.equal(t.find(b => b.table?.cells[0]?.[0]?.text === "줄에 놓은 서식 표")?.pageNumber, 3, fmt)
      assert.equal(pageOf(r.blocks, "서식 뒤 문단"), 3, fmt)
    }
  })

  it("글자처럼 놓은 표가 든 첫 줄이 저장 자리에서 아래 여백까지도 넘치면 다음 쪽 (HWPX·HWP)", async () => {
    // 본문 약 6만 6천, 아래 여백·꼬리말 8504: 줄 40000 높이 40000 은 넘친다. 캐시는 되돌리지 않았다
    const body = para(`<hp:run charPrIDRef="0">${secPr}<hp:t>서식 앞 머리 문단</hp:t></hp:run>`, [seg(0)]) +
      para(`<hp:run charPrIDRef="0">${inlineTable(40000)}</hp:run>`, [seg(40000, 40000)])
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.blocks.find(b => b.table?.cells[0]?.[0]?.text === "줄에 놓은 서식 표")?.pageNumber, 2, fmt)
      assert.equal(r.metadata?.pageCount, 2, fmt)
    }
  })

  it("넘친 한 줄 문단 뒤 문단이 되돌아가 저장됐으면 그 되돌림이 쪽 나눔이다: 넘친 줄과 뒤 문단 모두 2쪽 (HWPX·HWP)", async () => {
    // rhwp issue7235 한컴 2020 PDF 6쪽: 쪽 바닥 67373 의 "< 사례 1 >" 상자와 뒤 문단 11129 가 같은 쪽
    const body = para(`<hp:run charPrIDRef="0">${secPr}<hp:t>서식 앞 머리 문단</hp:t></hp:run>`, [seg(0)]) +
      para(`<hp:run charPrIDRef="0">${inlineTable(40000)}</hp:run>`, [seg(40000, 40000)]) + para(text("되돌아간 뒤 문단"), [seg(41600)])
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf)
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.equal(r.blocks.find(b => b.table?.cells[0]?.[0]?.text === "줄에 놓은 서식 표")?.pageNumber, 2, fmt)
      assert.equal(pageOf(r.blocks, "되돌아간 뒤 문단"), 2, fmt)
      assert.equal(r.metadata?.pageCount, 2, fmt)
    }
  })

  const BURIAL = "rhwp/issue7235/156086935_none_image_fill.hwp"
  const pathB = fileURLToPath(new URL(`../bench/corpus/${BURIAL}`, import.meta.url))
  it("rhwp issue7235 HWP: 14쪽, \"< 사례 1 >\" 상자와 뒤 문단 6쪽", { skip: !existsSync(pathB) }, async () => {
    const r = await parse(readFileSync(pathB))
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.metadata?.pageCount, 14)
    // 같은 글 블록이 여럿이다(장마다 "< 사례 1 >"·"나. 소비자 유의사항"): 문서 차례로 쪽을 모은다
    const pages: Record<string, number[]> = {}
    const walk = (bs: IRBlock[]): void => {
      for (const b of bs) {
        for (const key of ["< 사례 1 >", "나. 소비자 유의사항"]) if (b.text === key) (pages[key] ??= []).push(b.pageNumber ?? 0)
        if ((b.text ?? "").includes("상조업체의 폐업으로 해당")) (pages.closed ??= []).push(b.pageNumber ?? 0)
        for (const row of b.table?.cells ?? []) for (const c of row ?? []) if (c?.blocks) walk(c.blocks)
      }
    }
    walk(r.blocks)
    assert.deepEqual(pages["< 사례 1 >"], [2, 6])
    assert.deepEqual(pages.closed, [6])
    assert.deepEqual(pages["나. 소비자 유의사항"], [2, 4, 7])
  })

  const FOREST ="licbyl/18139295_임업ㆍ산림 공익기능 증진을 위한 직접지불제도 운영에 관한 법률 시행규칙_공익직접지불금 지급대상자 변경등록신고서"
  for (const ext of ["hwp", "hwpx"]) {
    const pathF = fileURLToPath(new URL(`../bench/corpus/${FOREST}.${ext}`, import.meta.url))
    it(`공익직접지불금 변경등록신고서 ${ext}: 첨부서류 서식은 한컴 PDF 6쪽`, { skip: !existsSync(pathF) }, async () => {
      const r = await parse(readFileSync(pathF))
      assert.ok(r.success)
      if (!r.success) return
      assert.equal(r.metadata?.pageCount, 6)
      assert.equal(pageOf(r.blocks, "공익직접지불금 변경등록신고 시 첨부서류"), 6)
    })
  }

  // 칸 나눔 행: 칸 글 줄의 되돌림이 흐름이 넘친 줄 바로 앞이면 거기서 가른다(licbyl 고압가스 재검사기간 별표, 한컴 PDF "차." 3쪽)
  const GAS = "licbyl-byl2/18191931_고압가스 안전관리법 시행규칙_용기 및 특정설비의 재검사기간(제39조 관련)"
  // 띠로 나눈 틀 표의 칸 블록은 그 칸 행 쪽(licbyl 허용물질 별표, 한컴 PDF "제충국" 5쪽)
  const ALLOWED = "licbyl-byl/18244299_농림축산식품부 소관 친환경농어업 육성 및 유기식품 등의 관리ㆍ지원에 관한 법률 시행규칙_허용물질(제3조제1항 관련)"
  for (const ext of ["hwp", "hwpx"]) {
    const pathG = fileURLToPath(new URL(`../bench/corpus/${GAS}.${ext}`, import.meta.url))
    it(`고압가스 재검사기간 별표 ${ext}: "자." 2쪽, "차." 3쪽`, { skip: !existsSync(pathG) }, async () => {
      const r = await parse(readFileSync(pathG))
      assert.ok(r.success)
      if (!r.success) return
      assert.equal(pageOf(r.blocks, "자. 고압가스용 실린더캐비닛"), 2)
      assert.equal(pageOf(r.blocks, "차. 자동차용 압축천연가스 완속충전설비"), 3)
    })
    const pathA = fileURLToPath(new URL(`../bench/corpus/${ALLOWED}.${ext}`, import.meta.url))
    it(`허용물질 별표 ${ext}: 5쪽 띠 표의 칸 글 5쪽`, { skip: !existsSync(pathA) }, async () => {
      const r = await parse(readFileSync(pathA))
      assert.ok(r.success)
      if (!r.success) return
      assert.equal(pageOf(r.blocks, "제충국(Chrysanthemum"), 5)
      assert.equal(pageOf(r.blocks, "님(Azadirachta indica)"), 5)
    })
  }

  const PAIR05 = "pairs/pair05-mods-해외통계채용"
  for (const ext of ["hwp", "hwpx"]) {
    const path05 = fileURLToPath(new URL(`../bench/corpus/${PAIR05}.${ext}`, import.meta.url))
    it(`해외통계 채용 공고 ${ext}: 1~3쪽 틀 표 뒤 줄의 "5. 응시 자격요건" 틀은 한컴 PDF 4쪽`, { skip: !existsSync(path05) }, async () => {
      const r = await parse(readFileSync(path05))
      assert.ok(r.success)
      if (!r.success) return
      assert.equal(r.metadata?.pageCount, 9)
      assert.equal(pageOf(r.blocks, "○ 책임감이 투철하고 채용 기간 중"), 4)
      assert.equal(pageOf(r.blocks, "○ 서류심사 합격자 발표"), 4)
      assert.equal(pageOf(r.blocks, "○ 접수기간"), 5)
    })
  }

  const RHWP = "rhwp/issue6946/44529-logistics-policy-rule-amendment.hwp"
  const path6946 = fileURLToPath(new URL(`../bench/corpus/${RHWP}`, import.meta.url))
  it("rhwp issue6946 HWP: 13쪽, 별지 서식 앞쪽 5·뒤쪽 6·제8호 7·8·제19호 9·제20호 10쪽", { skip: !existsSync(path6946) }, async () => {
    const r = await parse(readFileSync(path6946))
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.metadata?.pageCount, 13)
    assert.equal(pageOf(r.blocks, "■ 물류정책기본법 시행규칙 [별지 제5호서식]"), 5)
    assert.equal(pageOf(r.blocks, "국제물류주선업 [ ] 등록 [ ] 변경등록 신청서"), 5)
    assert.equal(pageOf(r.blocks, "■ 물류정책기본법 시행규칙 [별지 제8호서식]"), 7)
    assert.equal(pageOf(r.blocks, "신고인(대표자) (서명 또는 인)"), 8)
    assert.equal(pageOf(r.blocks, "■ 물류정책기본법 시행규칙[별지 제19호서식]"), 9)
    assert.equal(pageOf(r.blocks, "■ 물류정책기본법 시행규칙[별지 제20호서식]"), 10)
  })
})

describe("칸 글 문단의 [0, 0] 줄은 앞 줄과 겹치지 않는다", () => {
  // 1열 칸 나눔 표. 17번째 행(17)은 쪽 바닥 1572 자리에서 시작하고 칸 문단 줄이 0·0·1300(첫 줄만 1쪽 바닥에 남긴 캐시): 둘째 줄을 첫 줄과 겹쳐
  // 두면 1쪽에 두 줄, 2쪽에 한 줄만 남는다. 2쪽에 두 줄이 남으면 2쪽 마지막 행(34)은 쪽 바닥에 첫 줄도 들지 않아 3쪽
  // (rhwp issue5679 위임전결규정 한컴 2020 PDF 46·47쪽: 12-2 표 "조사기관 조사결과 보고 (일반사항)" 행, 마지막 행 "팀장근무 및 복무에 관한사항" 47쪽)
  const tc = (r: number, h: number, segs: number[]) =>
    `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">` +
    `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${text(`업무 ${r} 첫째 줄 둘째 줄 셋째 줄`)}<hp:linesegarray>${segs.map((v, k) => seg(v, 1000, 300).replace(`textpos="0"`, `textpos="${k * 4}"`)).join("")}</hp:linesegarray></hp:p>` +
    `</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="42000" height="${h}"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
  const rows: string[] = []
  for (let r = 0; r < 35; r++) {
    if (r === 0) rows.push(`<hp:tr>${tc(r, 2080, [0])}</hp:tr>`)
    else if (r === 17) rows.push(`<hp:tr>${tc(r, 4030, [0, 0, 1300])}</hp:tr>`)
    else rows.push(`<hp:tr>${tc(r, 3882, [0, 1300, 2600])}</hp:tr>`)
  }
  const tbl = `<hp:tbl id="1" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="35" colCnt="1" cellSpacing="0" borderFillIDRef="2" noAdjust="0">` +
    `<hp:sz width="42000" widthRelTo="ABSOLUTE" height="134216" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` + rows.join("") + `</hp:tbl>`
  const body = para(`<hp:run charPrIDRef="0">${secPr}${tbl}</hp:run>`, [seg(0)])

  it("둘째 줄부터 2쪽: 2쪽 마지막 행은 3쪽 (HWPX·HWP)", async () => {
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf, { rowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      const rp = r.blocks.find(b => b.type === "table")?.table?.rowPages
      assert.deepEqual([rp?.[16]?.start, rp?.[17]?.start, rp?.[33]?.start, rp?.[34]?.start], [1, 1, 2, 3], fmt)
    }
  })
})

describe("세로 오프셋 표가 글 없는 앵커 줄을 밀지 않았으면 줄 위에 둘 수 없다", () => {
  // 앞 문단 끝 38400 에 저장된 글 없는 앵커 줄, 세로 오프셋 2000·저장 높이(첫 쪽 몫) 20000 인 4행 표(행 10000): 줄 − 저장 높이 자리(18400)에 표를
  // 두면 앞 글과 겹친다. 표는 줄 + 오프셋 자리에서 시작해 셋째 행부터 2쪽(rhwp issue5679 위임전결규정 한컴 2020 PDF 50·51쪽: 15-1 표는 14 표 아래
  // 47887 줄 + 오프셋 2163 자리에서 시작, 첫 쪽 몫 19682 는 여섯 행)
  const tc = (r: number, t: string) =>
    `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${para(text(t), [seg(0)])}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="42000" height="10000"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
  const tbl = `<hp:tbl id="1" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="TABLE" repeatHeader="0" rowCnt="4" colCnt="1" cellSpacing="0" borderFillIDRef="2" noAdjust="0">` +
    `<hp:sz width="42000" widthRelTo="ABSOLUTE" height="20000" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="2000" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
    [0, 1, 2, 3].map(r => `<hp:tr>${tc(r, `늦은 표 ${r}행`)}</hp:tr>`).join("") + `</hp:tbl>`
  const body = para(`<hp:run charPrIDRef="0">${secPr}<hp:t>앞 문단 첫 줄</hp:t></hp:run>`, [seg(0, 1000, 37400)]) +
    para(`<hp:run charPrIDRef="0">${tbl}</hp:run>`, [seg(38400)])

  it("표는 줄 자리에서 시작한다: 셋째 행부터 2쪽 (HWPX·HWP)", async () => {
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf, { rowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      const rp = r.blocks.find(b => b.type === "table")?.table?.rowPages
      assert.deepEqual(rp?.map(x => x.start), [1, 1, 2, 2], fmt)
    }
  })
})

describe("남은 자리에 들지 않고 한 쪽에는 드는 표는 뒤 글이 앵커 줄 바로 아래면 통째 다음 쪽", () => {
  // 앵커 줄 30400(높이 1000 간격 600, 쪽 위 절반)의 3행 표(행 15000, 저장 높이 45000): 남은 자리(아래 여백까지 약 4만 3천)에 들지 않고 한 쪽에는
  // 든다. 뒤 문단이 앵커 줄 바로 아래 32000 에 저장됐으니 표는 2쪽 맨 위, 뒤 문단은 1쪽, 그다음 쪽 나눔(0) 문단은 표 다음 3쪽(rhwp issue5679
  // 위임전결규정 한컴 2020 PDF 76·77쪽)
  const tc = (r: number) =>
    `<hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="2"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">${para(text(`미룬 표 ${r}행`), [seg(0)])}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="42000" height="15000"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc>`
  const tbl = `<hp:tbl id="1" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="3" colCnt="1" cellSpacing="0" borderFillIDRef="2" noAdjust="0">` +
    `<hp:sz width="42000" widthRelTo="ABSOLUTE" height="45000" heightRelTo="ABSOLUTE" protect="0"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
    [0, 1, 2].map(r => `<hp:tr>${tc(r)}</hp:tr>`).join("") + `</hp:tbl>`
  // 앞 문단: 줄 19개(0~28800, 줄 1000 간격 600)
  const lines19 = Array.from({ length: 19 }, (_, k) => seg(k * 1600).replace(`textpos="0"`, `textpos="${k * 4}"`))
  const body = para(`<hp:run charPrIDRef="0">${secPr}<hp:t>${"앞 문단 글 ".repeat(19)}</hp:t></hp:run>`, lines19) +
    para(`<hp:run charPrIDRef="0">${tbl}</hp:run>`, [seg(30400)]) +
    para(text("앵커 줄 바로 아래 뒤 글"), [seg(32000)]) + para(text("다음 쪽 나눔 글"), [seg(0)])

  it("표 2쪽, 뒤 글 1쪽, 다음 쪽 나눔 글 3쪽 (HWPX·HWP)", async () => {
    for (const [fmt, buf] of await bothFormats(body)) {
      const r = await parse(buf, { rowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      const t = r.blocks.find(b => b.type === "table")
      assert.equal(t?.pageNumber, 2, fmt)
      assert.deepEqual(t?.table?.rowPages?.map(x => x.start), [2, 2, 2], fmt)
      assert.equal(pageOf(r.blocks, "앵커 줄 바로 아래 뒤 글"), 1, fmt)
      assert.equal(pageOf(r.blocks, "다음 쪽 나눔 글"), 3, fmt)
      assert.equal(r.metadata?.pageCount, 3, fmt)
    }
  })
})

describe("rhwp issue5679 위임전결규정 HWP (한컴 2020 PDF 103쪽)", () => {
  const path5679 = fileURLToPath(new URL("../bench/corpus/rhwp/issue5679/10857_delegation_rules.hwp", import.meta.url))
  it("12-2 표 마지막 행 47쪽, 15-1 표 여섯째 행부터 51쪽, 24 첫 표 77쪽·둘째 표 76쪽", { skip: !existsSync(path5679) }, async () => {
    const r = await parse(readFileSync(path5679), { rowPages: true })
    assert.ok(r.success)
    if (!r.success) return
    const after = (lead: string, n = 0) => {
      const i = r.blocks.findIndex(b => (b.text ?? "").startsWith(lead))
      return r.blocks.slice(i).filter(b => b.type === "table")[n]
    }
    assert.deepEqual(after("12-2. 청탁금지제도과")?.table?.rowPages?.slice(19).map(x => x.start), [45, 45, ...new Array(18).fill(46), 47])
    assert.deepEqual(after("15-1. 심사기획과")?.table?.rowPages?.slice(0, 7).map(x => x.start), [50, 50, 50, 50, 50, 50, 51])
    assert.equal(after("24. 제도개선총괄과")?.pageNumber, 77)
    assert.equal(after("24. 제도개선총괄과", 1)?.pageNumber, 76)
    assert.equal(r.blocks.find(b => (b.text ?? "").startsWith("25. 국민신문고과"))?.pageNumber, 78)
  })
})

describe("한성숙 국무총리 경제 협·단체 규제합리화 간담회 보도자료 (한컴 PDF 13쪽)", () => {
  const rel = "korea-kr-pairs2/156775915_한성숙 국무총리 주재 경제 협･단체 규제합리화 간담회 보도자료(최종).hwpx"
  const path = fileURLToPath(new URL(`../bench/corpus/${rel}`, import.meta.url))
  it("13쪽, 본문·붙임 틀 표 문단이 PDF 쪽", { skip: !existsSync(path) }, async () => {
    const r = await parse(readFileSync(path))
    assert.ok(r.success)
    if (!r.success) return
    assert.equal(r.metadata?.pageCount, 13)
    assert.equal(pageOf(r.blocks, "8월 ‘3연속’ 규제혁신 소통 나선 한 총리"), 1)
    assert.equal(pageOf(r.blocks, "□ 이날 간담회에서는 ‘경제대도약을 위한"), 2)
    assert.equal(pageOf(r.blocks, "1. ESS 컨테이너의 법적 분류"), 8)
    assert.equal(pageOf(r.blocks, "▸(현황) ESS는 초기 투자비가 크고"), 8)
    assert.equal(pageOf(r.blocks, "5. 연구개발용 수소용품"), 9)
    assert.equal(pageOf(r.blocks, "▸(현황) 수소용품 연구개발 시에도"), 9)
    assert.equal(pageOf(r.blocks, "▸(기대효과) 배터리 소유권 분리제의"), 9)
    assert.equal(pageOf(r.blocks, "▸(현황) 비상·간헐적으로 운영하는 굴뚝시설"), 11)
    assert.equal(pageOf(r.blocks, "▸(현황) 특정활동(E-7) 비자 소지"), 12)
  })
})
