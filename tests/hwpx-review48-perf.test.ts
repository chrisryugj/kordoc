/**
 * 48차 리뷰 HWPX 자원 결함 재현: 큰 구역 펼침 넘침, 수식 쪼개기·content.hpf·첨자 태그 되짚기, 큰 실선 표 제곱 시간.
 * 입력은 모두 시험 안에서 합성한다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parseHwpxDocument } from "../src/hwpx/parser.js"
import { readKordocLayout } from "../src/hwpx/zip-sections.js"
import { hmlToLatex } from "../src/hwpx/equation.js"
import { hwpEquationToLatex } from "../src/hwp5/equation.js"
import { completeTable } from "../src/hwpx/table-build.js"
import { createSectionShared } from "../src/hwpx/parser-shared.js"
import { wrapScript, tidyScriptTags } from "../src/script-tags.js"
import type { IRBlock } from "../src/types.js"
import { budget } from "./time-budget.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
const sec = (body: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<hs:sec ${SEC_NS}>${body}</hs:sec>`
const p = (inner: string) => `<hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0">${inner}</hp:run></hp:p>`
const t = (s: string) => `<hp:t>${s}</hp:t>`
const tc = (text: string, col: number, row: number) => `<hp:tc borderFillIDRef="1"><hp:subList>${p(t(text))}</hp:subList>` +
  `<hp:cellAddr colAddr="${col}" rowAddr="${row}"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc>`
/** borderFill 1: 네 변 실선. 칸마다 보이는 변(CELL_EDGES)이 걸려 틀 표 풀기가 표를 본다 */
const HEADER_WITH_BORDER = `<?xml version="1.0" encoding="UTF-8"?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"><hh:refList>` +
  `<hh:borderFills itemCnt="1"><hh:borderFill id="1"><hh:leftBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:rightBorder type="SOLID" width="0.12 mm" color="#000000"/>` +
  `<hh:topBorder type="SOLID" width="0.12 mm" color="#000000"/><hh:bottomBorder type="SOLID" width="0.12 mm" color="#000000"/></hh:borderFill></hh:borderFills>` +
  `</hh:refList></hh:head>`

async function makeHwpx(sectionXml: string, extra: Record<string, string> = {}): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip", { compression: "STORE" })
  zip.file("Contents/section0.xml", sectionXml)
  for (const [k, v] of Object.entries(extra)) zip.file(k, v)
  return await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}

const timed = <T>(f: () => T): [T, number] => { const t0 = performance.now(); const r = f(); return [r, performance.now() - t0] }

describe("HWPX 큰 구역 블록 펼침", () => {
  it("문단 12만 5천 개 구역이 호출 스택 넘침으로 통째로 빠지지 않는다", async () => {
    const N = 125_000
    const ps: string[] = []
    for (let i = 0; i < N; i++) ps.push(p(t(`문단${i}끝`)))
    const r = await parseHwpxDocument(await makeHwpx(sec(ps.join(""))))
    assert.ok(r.markdown.includes("문단0끝") && r.markdown.includes(`문단${N - 1}끝`),
      `본문 길이 ${r.markdown.length}, 경고 ${JSON.stringify(r.warnings)}`)
  })
})

describe("수식 붙여 쓴 명령 쪼개기", () => {
  it("\"sincos\"×1600(9,600자)이 1초 안에 같은 결과로 쪼개진다", () => {
    const [latex, ms] = timed(() => hmlToLatex("sincos".repeat(1600)))
    assert.ok(ms < budget(1000), `${ms.toFixed(0)}ms`)
    assert.equal(latex.trim(), Array(1600).fill("sin cos").join(" "))
  })

  it("6만 자 덩어리도 HWP5 수식 경로에서 1초 안에 끝난다", () => {
    const [, ms] = timed(() => hwpEquationToLatex("sincos".repeat(10_000)))
    assert.ok(ms < budget(1000), `${ms.toFixed(0)}ms`)
  })

  it("쪼개기 결과는 종전과 같다(긴 낱말 먼저, 뒤가 쪼개지는 것만)", () => {
    assert.equal(hmlToLatex("costheta"), "cos \\theta")
    assert.equal(hmlToLatex("rmAB"), "AB")
    assert.equal(hmlToLatex("pile"), "pile")
  })
})

describe("content.hpf 생성자 표지 읽기", () => {
  it("닫히지 않은 opf:meta 가 이어진 1KB 파일이 parse 를 수 초 붙잡지 않는다", async () => {
    const hpf = `<?xml version="1.0"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:manifest>` +
      `<opf:item id="section0" href="Contents/section0.xml" media-type="application/xml"/></opf:manifest>` +
      `<opf:spine><opf:itemref idref="section0"/></opf:spine><opf:metadata><!-- ${'<opf:meta name="generator" '.repeat(1500)} --></opf:metadata></opf:package>`
    const buf = await makeHwpx(sec(p(t("본문"))), { "Contents/content.hpf": hpf })
    const t0 = performance.now()
    const r = await parseHwpxDocument(buf)
    const ms = performance.now() - t0
    assert.equal(r.markdown, "본문")
    assert.ok(ms < budget(2000), `ZIP ${buf.byteLength}B, parse ${ms.toFixed(0)}ms`)
  })

  it("자사 생성 표지는 그대로 읽고, 주석 안 표지는 표지가 아니다", async () => {
    const hpf = (meta: string) => `<?xml version="1.0"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/"><opf:metadata>${meta}</opf:metadata></opf:package>`
    const zipOf = async (xml: string) => { const z = new JSZip(); z.file("Contents/content.hpf", xml); return z }
    assert.equal(await readKordocLayout(await zipOf(hpf(`<opf:meta name="generator" content="kordoc"/><opf:meta name="kordoc-layout" content="gongmun"/>`))), "gongmun")
    assert.equal(await readKordocLayout(await zipOf(hpf(`<opf:meta name="generator" content="Hancom Office"/><opf:meta name="kordoc-layout" content="default"/>`))), null)
    assert.equal(await readKordocLayout(await zipOf(hpf(`<!-- <opf:meta name="generator" content="kordoc"/> -->`))), null)
  })
})

describe("첨자 태그 정리", () => {
  it("'<sup' 글자와 긴 빈칸이 든 문단 하나가 수 초를 쓰지 않는다", async () => {
    const body = `<hp:p id="0" paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>&lt;sup&gt;${" ".repeat(100_000)}끝</hp:t></hp:run></hp:p>`
    const buf = await makeHwpx(sec(body))
    const t0 = performance.now()
    await parseHwpxDocument(buf)
    const ms = performance.now() - t0
    assert.ok(ms < budget(1500), `ZIP ${buf.byteLength}B, parse ${ms.toFixed(0)}ms`)
  })

  it("wrapScript·tidyScriptTags 는 긴 빈칸에서도 선형이고 결과는 종전과 같다", () => {
    const sp = " ".repeat(200_000)
    const [, a] = timed(() => wrapScript(`x${sp}y`, "sup"))
    const [, b] = timed(() => tidyScriptTags(`a${sp}b</sup>`))
    assert.ok(a < budget(200) && b < budget(200), `wrap ${a.toFixed(0)}ms, tidy ${b.toFixed(0)}ms`)
    assert.equal(wrapScript("  x 1 \n", "sup"), "  <sup>x 1</sup> \n")
    assert.equal(wrapScript(" \t ", "sub"), " \t ")
    assert.equal(tidyScriptTags("a<sup>2 </sup>b<sub> i\n</sub>c"), "a<sup>2</sup> b <sub>i</sub>\nc")
    assert.equal(tidyScriptTags("m<sup>2</sup><sup>3</sup> \\<sup>  x"), "m<sup>23</sup> \\<sup>  x")
  })
})

describe("큰 실선 표 시간", () => {
  it("실선 표 16,000행×5열 기본 parse(틀 표 풀기)가 원 구조(keep) parse 의 2.5배 안에 끝난다", async () => {
    const trs: string[] = []
    for (let r = 0; r < 16_000; r++) { let s = ""; for (let c = 0; c < 5; c++) s += tc(`${r}-${c}`, c, r); trs.push(`<hp:tr>${s}</hp:tr>`) }
    const tbl = `<hp:tbl id="1" rowCnt="16000" colCnt="5"><hp:pos treatAsChar="0"/>${trs.join("")}</hp:tbl>`
    const buf = await makeHwpx(sec(p(tbl)), { "Contents/header.xml": HEADER_WITH_BORDER })
    let t0 = performance.now()
    await parseHwpxDocument(buf, { layoutTables: "keep" })
    const keep = performance.now() - t0
    t0 = performance.now()
    const r = await parseHwpxDocument(buf)
    const visual = performance.now() - t0
    assert.ok(visual < keep * 2.5, `keep ${keep.toFixed(0)}ms, 기본(visual) ${visual.toFixed(0)}ms`)
    const table = r.blocks.find(b => b.type === "table")?.table
    assert.equal(table?.rows, 16_000)
    assert.equal(table?.cells[15_999][4].text, "15999-4")
  })

  it("칸 16만 개 표의 보이는 변 부착이 칸 수 제곱 시간이 아니다", () => {
    const run = (withEdges: boolean): number => {
      const rows = []
      for (let r = 0; r < 32_000; r++) {
        const row = []
        for (let c = 0; c < 5; c++) row.push({ text: `${r}-${c}`, colSpan: 1, rowSpan: 1, colAddr: c, rowAddr: r, ...(withEdges ? { edges: { t: true, b: true, l: true, r: true } } : {}) })
        rows.push(row)
      }
      const out: IRBlock[] = []
      const t0 = performance.now()
      completeTable({ rows, currentRow: [], cell: null }, [], out, { shared: createSectionShared() })
      return performance.now() - t0
    }
    const plain = run(false), edges = run(true)
    assert.ok(edges - plain < budget(500), `변 없음 ${plain.toFixed(0)}ms, 변 있음 ${edges.toFixed(0)}ms`)
  })
})
