/**
 * reflowPages 옵션: 조판 캐시로 쪽을 세지 못한 HWP·HWPX 구역을 렌더러가 줄을 다시 짜 그린 쪽으로 센다(기본 켬, 4.26.3 까지는 기본 끔).
 *
 * - 안 주거나 켜면 다시 짠 구역이 있는 문서는 pageMode "reflow" 이고, 다시 짠 첫 쪽부터 PAGE_BOUNDARY_APPROXIMATE 경고(쪽 번호는 kordoc 조판 추정)
 * - false 면 종전 계약 그대로: 캐시 없는 문서는 섹션 근사(pageMode "section")
 * - 쪽·시간 상한에 닿거나 그린 쪽을 문단에 맞추지 못하면 섹션 근사로 두고 사유를 같은 경고로 낸다. 글은 어느 경우든 같다
 * - 안 준 기본 경로는 글(섹션 근사 마크다운)이 40만 자를 넘는 문서를 다시 짜지 않는다(렌더러 메모리). true 면 다시 짠다
 * - 조판 캐시로 모든 구역을 센 문서는 어느 값이든 결과가 같다
 *
 * 합성 문서: 10pt 글 한 줄 문단 100개, 줄 캐시 없음. 줄 높이 1000 + 줄 간격 160%(600) = 1600, 본문 높이 65764 에 41줄씩 든다(1~41·42~82·83~100).
 * 코퍼스 문서(bench/corpus, gitignore)는 없으면 그 시험만 건너뛴다. 기대 쪽 수는 짝 한컴 PDF 쪽 수다.
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { existsSync, readFileSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { parse, hwpxToHwp } from "../src/index.js"
import { probeRenderedPages } from "../src/render/document.js"
import { MAX_PROBE_PAGES, PageProbe, ProbeStopped } from "../src/render/page-probe.js"
import { parseHwpxDocument } from "../src/hwpx/parser.js"
import { hwpxDoc, hwpxTable, staircase } from "./review51-hwp5.js"
import type { IRBlock, ParseResult } from "../src/types.js"

const SEC_NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph" xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core"`
const HEAD = `<?xml version="1.0" encoding="UTF-8"?><hh:head xmlns:hh="http://www.hancom.co.kr/hwpml/2011/head" version="1.4" secCnt="1"><hh:refList>` +
  `<hh:charProperties itemCnt="1"><hh:charPr id="0" height="1000" textColor="#000000" shadeColor="none" useFontSpace="0" useKerning="0" symMark="NONE" borderFillIDRef="1"/></hh:charProperties>` +
  `</hh:refList></hh:head>`

async function pack(...sections: string[]): Promise<Buffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip")
  zip.file("META-INF/container.xml", `<?xml version="1.0" encoding="UTF-8"?><ocf:container xmlns:ocf="urn:oasis:names:tc:opendocument:xmlns:container"><ocf:rootfiles><ocf:rootfile full-path="Contents/content.hpf" media-type="application/hwpml-package+xml"/></ocf:rootfiles></ocf:container>`)
  const items = sections.map((_, i) => `<opf:item id="section${i}" href="Contents/section${i}.xml" media-type="application/xml"/>`).join("")
  const refs = sections.map((_, i) => `<opf:itemref idref="section${i}"/>`).join("")
  zip.file("Contents/content.hpf", `<?xml version="1.0" encoding="UTF-8"?><opf:package xmlns:opf="http://www.idpf.org/2007/opf/" version=""><opf:manifest><opf:item id="header" href="Contents/header.xml" media-type="application/xml"/>${items}</opf:manifest><opf:spine>${refs}</opf:spine></opf:package>`)
  zip.file("Contents/header.xml", HEAD)
  sections.forEach((body, i) => zip.file(`Contents/section${i}.xml`, `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${SEC_NS}>${body}</hs:sec>`))
  return zip.generateAsync({ type: "nodebuffer" })
}

// 본문 높이 84188 − 5668 − 4252 − 4252 − 4252 = 65764
const secPr = `<hp:secPr textDirection="HORIZONTAL" spaceColumns="1134" tabStop="8000" outlineShapeIDRef="1" memoShapeIDRef="0" textVerticalWidthHead="0" masterPageCnt="0"><hp:pagePr landscape="WIDELY" width="59528" height="84188" gutterType="LEFT_ONLY"><hp:margin header="4252" footer="4252" gutter="0" left="8504" right="8504" top="5668" bottom="4252"/></hp:pagePr></hp:secPr><hp:ctrl><hp:colPr id="" type="NEWSPAPER" layout="LEFT" colCount="1" sameSz="1" sameGap="0"/></hp:ctrl>`
const seg = (v: number) => `<hp:lineseg textpos="0" vertpos="${v}" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="42520" flags="393216"/>`
const para = (text: string, v: number | null, lead = "") =>
  `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${lead}<hp:t>${text}</hp:t></hp:run>${v === null ? "" : `<hp:linesegarray>${seg(v)}</hp:linesegarray>`}</hp:p>`
const label = (i: number) => `문단${String(i).padStart(3, "0")}`
/** 줄 캐시 없는 한 줄 문단 n 개 */
const uncached = (n: number) => Array.from({ length: n }, (_, i) => para(label(i + 1), null, i === 0 ? secPr : "")).join("")
/** 줄 캐시로 2쪽인 구역(셋째 문단이 쪽 위로 되돌아간다) */
const cached = para("캐시 첫 글", 0, secPr) + para("캐시 둘째 글", 1600) + para("캐시 셋째 글", 0)

/** 줄 캐시 없는 표: 행마다 1칸, 칸마다 글 문단들(rows[r]) */
const table = (rows: string[][]) =>
  `<hp:tbl id="1" zOrder="0" numberingType="TABLE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" pageBreak="CELL" repeatHeader="0" rowCnt="${rows.length}" colCnt="1" cellSpacing="0" borderFillIDRef="1" noAdjust="0">` +
  `<hp:sz width="42520" widthRelTo="ABSOLUTE" height="${rows.length * 2000}" heightRelTo="ABSOLUTE" protect="0"/>` +
  `<hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/>` +
  `<hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:inMargin left="141" right="141" top="141" bottom="141"/>` +
  rows.map((texts, r) => `<hp:tr><hp:tc name="" header="0" hasMargin="0" protect="0" editable="0" dirty="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP" linkListIDRef="0" linkListNextIDRef="0" textWidth="0" textHeight="0" hasTextRef="0" hasNumRef="0">` +
    texts.map(t => para(t, null)).join("") + `</hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/><hp:cellSz width="42520" height="2000"/><hp:cellMargin left="141" right="141" top="141" bottom="141"/></hp:tc></hp:tr>`).join("") +
  `</hp:tbl>`
const tableDoc = (rows: string[][]) => para("표 앞 글", null, secPr) + `<hp:p paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0">${table(rows)}</hp:run></hp:p>` + para("표 뒤 글", null)

const pageOf = (blocks: IRBlock[], text: string) => blocks.find(b => b.text === text)?.pageNumber
const approx = (r: ParseResult) => r.success ? (r.warnings ?? []).filter(w => w.code === "PAGE_BOUNDARY_APPROXIMATE") : []

async function both(hwpx: Buffer): Promise<Array<[string, Buffer]>> {
  return [["hwpx", hwpx], ["hwp", Buffer.from(await hwpxToHwp(hwpx))]]
}

describe("reflowPages: 줄 캐시 없는 구역 (HWPX·HWP)", () => {
  it("false 면 섹션 근사 그대로", async () => {
    for (const [fmt, buf] of await both(await pack(uncached(100)))) {
      const r = await parse(buf, { reflowPages: false })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.deepEqual([r.metadata?.pageMode, r.metadata?.pageCount], ["section", 1], fmt)
      assert.equal(pageOf(r.blocks, label(100)), 1, fmt)
    }
  })

  it("안 주면(기본) 켠 것과 같은 쪽이고 안내 경고만 뺀다, 글은 false 와 같다", async () => {
    for (const [fmt, buf] of await both(await pack(uncached(100)))) {
      const auto = await parse(buf), on = await parse(buf, { reflowPages: true }), off = await parse(buf, { reflowPages: false })
      assert.ok(auto.success && on.success && off.success, fmt)
      if (!auto.success || !on.success || !off.success) continue
      assert.deepEqual([auto.metadata?.pageMode, auto.metadata?.pageCount], ["reflow", 3], fmt)
      assert.deepEqual(auto.blocks, on.blocks, fmt)
      assert.deepEqual(auto.pages, on.pages, fmt)
      assert.deepEqual(approx(auto), [], fmt)
      assert.equal(approx(on).length, 1, fmt)
      assert.equal(auto.markdown, off.markdown, fmt)
      assert.deepEqual(auto.blocks.map(b => b.text), off.blocks.map(b => b.text), fmt)
    }
  })

  it("켜면 다시 짠 줄로 쪽을 센다: 3쪽, 42·83번째 문단에서 쪽이 바뀐다, pageMode reflow, 1쪽부터 근사 경고", async () => {
    for (const [fmt, buf] of await both(await pack(uncached(100)))) {
      const r = await parse(buf, { reflowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.deepEqual([r.metadata?.pageMode, r.metadata?.pageCount], ["reflow", 3], fmt)
      assert.deepEqual([1, 41, 42, 82, 83, 100].map(i => pageOf(r.blocks, label(i))), [1, 1, 2, 2, 3, 3], fmt)
      const w = approx(r)
      assert.equal(w.length, 1, fmt)
      assert.equal(w[0].page, 1, fmt)
      assert.match(w[0].message, /다시 짜/, fmt)
    }
  })

  it("켜고 pages 를 주면 다시 센 쪽으로 거른다(섹션 근사 경고 없음)", async () => {
    for (const [fmt, buf] of await both(await pack(uncached(100)))) {
      const r = await parse(buf, { reflowPages: true, pages: "2" })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      const texts = r.blocks.map(b => b.text)
      assert.deepEqual([texts[0], texts[texts.length - 1], texts.length], [label(42), label(82), 41], fmt)
      assert.ok(!approx(r).some(w => /섹션 단위 근사/.test(w.message)), fmt)
      assert.deepEqual(r.pages?.map(p => p.pageNumber), [2], fmt)
    }
  })

  // HWP 로 옮기는 변환(hwpxToHwp)은 첫 구역만 옮겨 HWPX 로만 본다
  it("켜면 캐시로 센 구역 뒤 다시 짠 구역: 경고는 다시 짠 구역의 첫 쪽(3쪽)부터 (HWPX)", async () => {
    for (const [fmt, buf] of [["hwpx", await pack(cached, uncached(50))]] as const) {
      const r = await parse(buf, { reflowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.deepEqual([r.metadata?.pageMode, r.metadata?.pageCount], ["reflow", 4], fmt)
      assert.deepEqual([pageOf(r.blocks, "캐시 셋째 글"), pageOf(r.blocks, label(1)), pageOf(r.blocks, label(42)), pageOf(r.blocks, label(50))], [2, 3, 4, 4], fmt)
      assert.deepEqual(approx(r).map(w => w.page), [3], fmt)
    }
  })
})

describe("reflowPages: 줄 캐시 없는 표 (HWPX·HWP)", () => {
  it("행 사이에서 쪽을 넘는 표: 행마다 쪽(rowPages), 표 뒤 글은 표 끝 쪽", async () => {
    // 한 줄 행 60개: 행 높이 = 칸 위아래 여백 282 + 줄 1600 = 1882 남짓(저장 칸 높이 2000 이 더 크다), 본문 65764 에 32행이 든다
    const rows = Array.from({ length: 60 }, (_, i) => [`행${String(i + 1).padStart(2, "0")}`])
    for (const [fmt, buf] of await both(await pack(tableDoc(rows)))) {
      const r = await parse(buf, { reflowPages: true, rowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.deepEqual([r.metadata?.pageMode, r.metadata?.pageCount], ["reflow", 2], fmt)
      const t = r.blocks.find(b => b.type === "table")!
      const rp = t.table!.rowPages!.map(x => x.start)
      const cut = rp.indexOf(2)
      assert.ok(cut > 20 && cut < 40, `${fmt} 2쪽 첫 행 ${cut}`)
      assert.deepEqual([rp[0], rp[59], rp.slice(0, cut).every(p => p === 1), rp.slice(cut).every(p => p === 2)], [1, 2, true, true], fmt)
      assert.equal(pageOf(r.blocks, "표 뒤 글"), 2, fmt)
    }
  })

  it("칸 안에서 쪽을 넘는 칸: 행이 1쪽에서 시작해 2쪽에서 끝난다", async () => {
    // 한 칸에 한 줄 문단 60개: 칸 나눔(CELL)으로 칸 글이 2쪽에 이어진다
    const rows = [Array.from({ length: 60 }, (_, i) => `칸글${String(i + 1).padStart(2, "0")}`)]
    for (const [fmt, buf] of await both(await pack(tableDoc(rows)))) {
      const r = await parse(buf, { reflowPages: true, rowPages: true })
      assert.ok(r.success, fmt)
      if (!r.success) continue
      assert.deepEqual([r.metadata?.pageMode, r.metadata?.pageCount], ["reflow", 2], fmt)
      const t = r.blocks.find(b => b.type === "table")!
      assert.deepEqual(t.table!.rowPages!.map(x => [x.start, x.end]), [[1, 2]], fmt)
      assert.equal(pageOf(r.blocks, "표 뒤 글"), 2, fmt)
    }
  })
})

describe("reflowPages: 조판 캐시로 센 문서는 켜도 결과가 같다", () => {
  it("캐시 있는 2쪽 문서", async () => {
    for (const [fmt, buf] of await both(await pack(cached))) {
      const off = await parse(buf, { reflowPages: false })
      const on = await parse(buf, { reflowPages: true })
      assert.ok(off.success && off.metadata?.pageMode === "layout", fmt)
      assert.deepEqual(on, off, fmt)
      assert.deepEqual(await parse(buf), off, fmt)
    }
  })
  const saved = fileURLToPath(new URL("../bench/corpus/rhwp/task1749/saved_bounds_cumulative_page_break.hwp", import.meta.url))
  it("코퍼스: 조판 캐시로 5쪽을 세는 HWP", { skip: !existsSync(saved) }, async () => {
    const buf = readFileSync(saved)
    const off = await parse(buf)
    assert.ok(off.success && off.metadata?.pageMode === "layout")
    assert.deepEqual(await parse(buf, { reflowPages: true }), off)
  })
})

describe("reflowPages: CLI --reflow-pages·--no-reflow-pages", () => {
  it("--format json 결과가 기본·--reflow-pages 는 pageMode reflow, --no-reflow-pages 는 section", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-reflow-pages-"))
    const file = join(dir, "uncached.hwpx")
    writeFileSync(file, await pack(uncached(100)))
    const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
    const run = (...flags: string[]) => spawnSync(process.execPath, ["--import", "tsx", cli, file, "--format", "json", "--silent", ...flags], { encoding: "utf-8", timeout: 60000 })
    const off = run("--no-reflow-pages"), on = run("--reflow-pages"), auto = run()
    assert.equal(on.status, 0, on.stderr)
    assert.equal(JSON.parse(off.stdout).metadata.pageMode, "section")
    assert.deepEqual([JSON.parse(on.stdout).metadata.pageMode, JSON.parse(on.stdout).metadata.pageCount], ["reflow", 3])
    assert.deepEqual([JSON.parse(auto.stdout).metadata.pageMode, JSON.parse(auto.stdout).metadata.pageCount], ["reflow", 3])
  })
})

describe("reflowPages: 다시 짜 그릴 쪽 상한(500쪽)", () => {
  it("한 줄 문단 21000개(513쪽 남짓)는 그리기를 멈추고 섹션 근사 + 경고(기본값도 같다)", async () => {
    const buf = await pack(uncached(21000))
    for (const opts of [{ reflowPages: true }, {}]) {
      const r = await parse(buf, opts)
      assert.ok(r.success)
      if (!r.success) return
      assert.equal(r.metadata?.pageMode, "section")
      assert.ok(approx(r).some(w => /500쪽을 넘어/.test(w.message)), JSON.stringify(r.warnings))
    }
  })
})

describe("reflowPages: 기본 경로는 큰 문서를 다시 짜지 않는다", () => {
  // 다시 짜면 렌더러가 문서 전체를 조판해 늘어나는 메모리가 글 1천 자에 약 1MB 다(rhwp issue8481 mode4 431쪽 HWP: 글 61만 자, 최대 RSS
  // 336 → 987MB). 기본 경로(안 줌)는 섹션 근사 마크다운이 40만 자를 넘으면 다시 짜지 않고 사유를 경고로 낸다. true 는 다시 짠다
  it("마크다운 40만 자를 넘는 줄 캐시 없는 문서: 기본은 섹션 근사 + 경고, true 는 다시 짬, 글은 같다 (HWPX·HWP)", async () => {
    const long = Array.from({ length: 205 }, (_, i) => para(`${label(i + 1)} ${"가".repeat(2000)}`, null, i === 0 ? secPr : "")).join("")
    for (const [fmt, buf] of await both(await pack(long))) {
      const auto = await parse(buf), on = await parse(buf, { reflowPages: true })
      assert.ok(auto.success && on.success, fmt)
      if (!auto.success || !on.success) return
      assert.ok(auto.markdown.length > 400_000, String(auto.markdown.length))
      assert.equal(auto.metadata?.pageMode, "section", fmt)
      assert.ok(approx(auto).some(w => /40만 자/.test(w.message)), `${fmt} ${JSON.stringify(auto.warnings)}`)
      assert.equal(on.metadata?.pageMode, "reflow", fmt)
      assert.ok(!approx(on).some(w => /40만 자/.test(w.message)), fmt)
      assert.equal(auto.markdown, on.markdown, fmt)
    }
  })
})

describe("reflowPages: 표 칸 예산을 넘은 문서는 다시 짜지 않는다", () => {
  // 계단꼴 표(격자가 칸 수의 64배 넘음)는 TRUNCATED_TABLE 로 칸 글만 낸다. 렌더러로 그려도 그만큼 무거워 섹션 근사 그대로
  it("기본은 안내 없이 섹션 근사, true 면 사유 경고 (HWPX)", async () => {
    const buf = await hwpxDoc([hwpxTable(staircase(300))])
    const auto = await parse(buf), on = await parse(buf, { reflowPages: true })
    assert.ok(auto.success && on.success)
    if (!auto.success || !on.success) return
    assert.deepEqual([auto.metadata?.pageMode, on.metadata?.pageMode], ["section", "section"])
    assert.deepEqual(auto.warnings?.map(w => w.code), ["TRUNCATED_TABLE"])
    assert.ok(approx(on).some(w => /표 칸 예산을 넘은 문서/.test(w.message)), JSON.stringify(on.warnings))
    assert.equal(auto.markdown, on.markdown)
  })
})

describe("reflowPages: 시간 상한과 맞추지 못한 그리기는 섹션 근사로", () => {
  it("탐침은 시각 상한을 넘으면 멈추고 사유(time)를 남긴다", () => {
    const p = new PageProbe(false, performance.now() - 1)
    assert.throws(() => p.paged(1), ProbeStopped)
    assert.equal(p.stopped, "time")
    const q = new PageProbe()
    assert.throws(() => q.paged(MAX_PROBE_PAGES + 1), ProbeStopped)
    assert.equal(q.stopped, "pages")
  })

  it("그린 쪽을 문단에 맞추지 못하면(빈 기록) 섹션 근사 + 경고, 글은 같다 (HWPX)", async () => {
    const buf = await pack(uncached(100))
    const off = await parse(buf, { reflowPages: false })
    const doc = await parseHwpxDocument(buf, {}, false, new PageProbe())
    assert.ok(off.success)
    if (!off.success) return
    assert.equal(doc.metadata?.pageMode, "section")
    assert.ok((doc.warnings ?? []).some(w => /맞추지 못해/.test(w.message)), JSON.stringify(doc.warnings))
    assert.equal(doc.markdown, off.markdown)
  })
})

describe("reflowPages: HWPX 변환본이 문단을 나누는 HWP", () => {
  // 변환본 구역 0 의 최상위 문단이 레코드보다 하나 많다(문단 하나를 둘로 나눔): 그린 쪽을 레코드 자리로 못 되돌려 레코드 어댑터로 다시 그린다
  const path = fileURLToPath(new URL("../bench/corpus/rhwp/issue6764/1613000-202200037-air-traffic-controller-cbta.hwp", import.meta.url))
  // 이 문서는 숨기지 않은 삭제로 BodyText 문단 하나만 줄 캐시가 없어 섹션 근사였다. 지금은 ViewText 줄 캐시를 옮겨 조판 쪽으로 세므로
  // (track-viewtext) reflowPages 가 다시 그리지 않는다. 레코드 어댑터 그리기는 탐침을 바로 불러 확인한다
  it("레코드 어댑터로 그린 쪽으로 센다(한컴 PDF 204쪽)", { skip: !existsSync(path) }, async () => {
    const buf = readFileSync(path)
    const r = await parse(buf, { reflowPages: true })
    assert.ok(r.success)
    if (!r.success) return
    assert.deepEqual([r.metadata?.pageMode, r.metadata?.pageCount], ["layout", 204])
    const probe = await probeRenderedPages(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), "hwp", undefined, true)
    assert.ok(probe?.viaAdapter && !probe.stopped)
    let pages = 0
    for (let i = 0; probe.get(`contents/section${i}.xml`); i++) pages += probe.get(`contents/section${i}.xml`)!.pages
    assert.ok(Math.abs(pages - 204) <= 2, String(pages))
  })
})

describe("reflowPages: 코퍼스 한컴 PDF 쪽 수", () => {
  const cases: Array<[string, number]> = [
    ["rhwp/task1749/saved_bounds_cumulative_page_break.hwpx", 5],
    ["rhwp/issue2470/36341511_masked.hwpx", 8],
    ["rhwp/issue6776/36367506-water-facility-approval.hwpx", 3],
    ["rhwp/pr4093/outline_navigation_panel_demo.hwpx", 3],
    ["rhwp/80168_regulatory_analysis.hwp", 157],
    // 한컴 PDF 는 17쪽이지만 마지막 쪽은 쪽 번호만 찍힌 빈 쪽(문서 끝 빈 문단이 넘친 쪽)이다. 렌더러는 문서 끝 빈 쪽을 버린다. 글이 든 블록 쪽은 모두 PDF 와 같다
    ["rhwp/80250_regulatory_analysis.hwp", 16],
  ]
  for (const [name, pages] of cases) {
    const path = fileURLToPath(new URL(`../bench/corpus/${name}`, import.meta.url))
    it(`${name}: false 면 섹션 근사, 기본·켜면 ${pages}쪽`, { skip: !existsSync(path) }, async () => {
      const buf = readFileSync(path)
      const off = await parse(buf, { reflowPages: false })
      const on = await parse(buf, { reflowPages: true })
      const auto = await parse(buf)
      assert.ok(off.success && on.success && auto.success)
      if (!off.success || !on.success || !auto.success) return
      assert.equal(off.metadata?.pageMode, "section")
      assert.deepEqual([on.metadata?.pageMode, on.metadata?.pageCount], ["reflow", pages])
      assert.deepEqual([auto.metadata?.pageMode, auto.metadata?.pageCount], ["reflow", pages])
      assert.equal(auto.markdown, off.markdown)
    })
  }
})
