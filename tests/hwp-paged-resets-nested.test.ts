import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { pagedResets } from "../src/hwp-table-lines.js"

// rhwp table_giant_cell_overfill 경사형 휠체어리프트 안전기준(한컴 PDF 48쪽): 칸 하나짜리 틀 표의 칸 줄 되돌림 마흔 자리가 쪽 높이로 짠 캐시인데,
// 가운데 부분이 일찍 끝나거나(다음 첫 줄이 그림 줄 49542·67941, 문단 보호로 3786 남기고 넘김) 중첩 표가 쪽 끝까지 차서(앵커 줄 12300, 표 바닥 74382)
// 쪽 높이 캐시로 보지 않았다. 흐름은 줄 높이로 가르며 쪽마다 한두 문단을 한컴보다 앞 쪽에 남겼다(HWP 36·HWPX 35 블록).
const seg = (v: number, vs = 1200) => ({ v, vs, th: vs, sp: 720, hs: 40000 })
const cell = (parts: number[][], nest: Array<{ part: number; declared: number }> = []) => ({
  row: 0, rowSpan: 1, height: 1000, textWidth: 40000, marginT: 141, marginB: 141, header: false,
  paras: parts.flatMap((vs, k) => vs.map((v, i) => ({
    text: `P${k}-${i}`, segs: [seg(v)],
    ...(i === 0 ? { nest: nest.filter(n => n.part === k).map(n => ({ rows: 1, cells: [], cellSplit: true, repeatHeader: false, outTop: 141, outBottom: 141, declared: n.declared, vertOffset: 0 })) } : {}),
  }))),
})
const lines = (from: number, to: number) => { const o: number[] = []; for (let v = from; v <= to; v += 1920) o.push(v); return o }

describe("pagedResets: 쪽 높이로 짠 칸 줄 되돌림", () => {
  const body = 75686
  // 가운데 부분 바닥 72240(쪽 바닥 위 3446: 3000 넘게, 5000 안), 일찍 끝나고 다음 첫 줄이 그림 줄인 부분, 끝 줄이 바닥을 넘친 부분,
  // 중첩 표가 쪽을 채워 줄이 일찍 끝난 부분(쪽 높이로 끝나지 않은 하나)
  const mixed = (fullParts: number): number[][] => [lines(0, 60000), ...Array.from({ length: fullParts }, () => lines(0, 72000)), lines(0, 52000), [500, ...lines(50500, 70000)],
    [0, 1920, 3840, 5760, 7680, 9600, 11520], [...lines(0, 72960), 75620], lines(0, 9000)]
  const pictureLine = (c: ReturnType<typeof cell>): ReturnType<typeof cell> => {
    const k = c.paras.findIndex(p => p.segs[0].v === 500)
    c.paras[k].segs[0].vs = 49542
    return c
  }
  it("가운데 부분이 열 넘고 아홉 몫 넘게가 쪽 높이로 끝나면(남는 자리 5000 안·다음 그림 줄·넘친 끝 줄)", () => {
    assert.equal(pagedResets(pictureLine(cell(mixed(11), [{ part: 14, declared: 62000 }])), body), true)
  })
  it("가운데 부분이 열이 안 되면 종전 판정(바닥 3000 안, 중첩 표 없음)", () => {
    assert.equal(pagedResets(pictureLine(cell(mixed(2))), body), false)
    assert.equal(pagedResets(cell([lines(0, 60000), [...lines(0, 72960), 73800], [...lines(0, 72960), 74000], lines(0, 9000)]), body), true)
  })
  it("대조군: 옛 캐시(rhwp issue5966: 중첩 표가 쪽 끝까지 차 보이는 여섯 부분 칸)", () => {
    const parts = [lines(0, 40000), lines(0, 58000), lines(0, 62000), lines(0, 62000), lines(0, 62000), lines(0, 62000), lines(0, 53000), lines(0, 30000)]
    assert.equal(pagedResets(cell(parts, [{ part: 1, declared: 6000 }, { part: 6, declared: 11000 }]), 65764), false)
  })
})

// 쪽 위 5669, 본문 74267
const ns = 'xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"'
const face = `<hh:font id="0" face="굴림체" type="TTF"/>`
const none = (side: string) => `<hh:${side}Border type="NONE" width="0.12 mm" color="#000000"/>`
const solid = (side: string) => `<hh:${side}Border type="SOLID" width="0.12 mm" color="#000000"/>`
const head = `<hh:head ${ns}><hh:refList><hh:fontfaces><hh:fontface lang="HANGUL">${face}</hh:fontface><hh:fontface lang="LATIN">${face}</hh:fontface></hh:fontfaces>` +
  `<hh:borderFills><hh:borderFill id="1">${["left", "right", "top", "bottom"].map(none).join("")}</hh:borderFill><hh:borderFill id="2">${["left", "right", "top", "bottom"].map(solid).join("")}</hh:borderFill></hh:borderFills>` +
  `<hh:charProperties><hh:charPr id="0" height="1000"><hh:fontRef hangul="0" latin="0"/></hh:charPr></hh:charProperties>` +
  `<hh:paraProperties><hh:paraPr id="0"><hh:align horizontal="JUSTIFY"/><hh:lineSpacing type="PERCENT" value="160"/></hh:paraPr></hh:paraProperties></hh:refList></hh:head>`
const lsx = (v: number) => `<hp:linesegarray><hp:lineseg textpos="0" vertpos="${v}" vertsize="1200" textheight="1200" baseline="1020" spacing="720" horzpos="0" horzsize="46000" flags="393216"/></hp:linesegarray>`
const para = (t: string, v: number, inner = "") => `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${inner}<hp:t>${t}</hp:t></hp:run>${lsx(v)}</hp:p>`
/** 칸 안 33행 표(행 2000, 보이는 칸): 첫 쪽 몫 58000 을 저장 높이로 */
const nested = () => `<hp:tbl id="N" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" repeatHeader="0" rowCnt="33" colCnt="1" cellSpacing="0" borderFillIDRef="2"><hp:sz width="40000" widthRelTo="ABSOLUTE" height="58000" heightRelTo="ABSOLUTE"/>` +
  `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
  `<hp:outMargin left="141" right="141" top="141" bottom="141"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
  [...Array(33).keys()].map(r => `<hp:tr><hp:tc borderFillIDRef="2"><hp:subList>${para(`N${r}`, 0)}</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="40000" height="2000"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr>`).join("") + `</hp:tbl>`
async function doc(): Promise<Uint8Array> {
  // 부분 0: 36줄(0~67200, 문단 보호로 일찍 넘긴 쪽), 부분 1: 글 여덟 줄 뒤 15360 앵커 줄 + 33행 중첩 표(첫 쪽 몫 58000, 꼬리 8282),
  // 부분 2: 표 꼬리 아래 9000 부터 글 서른넷(바닥 73560), 부분 3: 다음 쪽 글 셋
  const p0 = [...Array(36).keys()].map(k => para(`A${k}`, k * 1920)).join("")
  const p1 = [...Array(8).keys()].map(k => para(`B${k}`, k * 1920)).join("") + para("B8", 15360, nested())
  const p2 = [...Array(34).keys()].map(k => para(`C${k}`, 9000 + k * 1920)).join("")
  const p3 = [0, 1, 2].map(k => para(`D${k}`, k * 1920)).join("")
  const tc = `<hp:tr><hp:tc borderFillIDRef="1"><hp:subList>${p0}${p1}${p2}${p3}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="47000" height="190000"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr>`
  const tbl = `<hp:tbl id="F" textWrap="TOP_AND_BOTTOM" pageBreak="CELL" repeatHeader="0" rowCnt="1" colCnt="1" cellSpacing="0" borderFillIDRef="1"><hp:sz width="47000" widthRelTo="ABSOLUTE" height="72000" heightRelTo="ABSOLUTE"/>` +
    `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
    `<hp:outMargin left="141" right="141" top="141" bottom="141"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>${tc}</hp:tbl>`
  const secPr = `<hp:secPr><hp:pagePr landscape="WIDELY" width="59528" height="84188"><hp:margin header="0" footer="0" gutter="0" left="5669" right="4252" top="5669" bottom="4252"/></hp:pagePr></hp:secPr>`
  const sec = `<hs:sec ${ns}><hp:p paraPrIDRef="0"><hp:run charPrIDRef="0">${secPr}${tbl}<hp:t/></hp:run>${lsx(0)}</hp:p>` +
    `<hp:p paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>Tail</hp:t></hp:run>${lsx(20000)}</hp:p></hs:sec>`
  const z = new JSZip()
  z.file("mimetype", "application/hwp+zip")
  z.file("Contents/header.xml", head); z.file("Contents/section0.xml", sec)
  return z.generateAsync({ type: "uint8array" })
}

describe("parse: 쪽 높이 캐시 칸의 되돌림 자리에서 가르기(중첩 표 칸)", () => {
  it("일찍 넘긴 부분 뒤 앵커 줄은 다음 쪽, 쪽을 넘긴 중첩 표 꼬리 아래 되돌림은 그 꼬리 쪽", async () => {
    const r = await parse(await doc())
    const pageOf = (t: string) => r.blocks.find(b => b.text === t)?.pageNumber
    assert.deepEqual(["A0", "A35", "B0", "C0", "C33", "D0"].map(pageOf), [1, 1, 2, 3, 3, 4])
  })
})
