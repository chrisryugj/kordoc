/**
 * kordoc 생성 문서의 장식표(제목 틀·장 띠·요약 상자·목차) 패치 — 파서는 그 표를 heading·인용문으로 내거나 건너뛰는데,
 * 소스맵이 그 칸 문단을 매핑 대상에 넣지 않고 표 서수에는 셌다. 그래서 제목·장 제목·요약이 "문단 소스맵 매핑 실패"로
 * 빠지고, 뒤의 데이터 표는 "표 개수 불일치"로 통째 막혔다 (보고서·계획서·개조식·업무보고·서울방침 프리셋).
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { parseHwpxDocument } from "../src/hwpx/parser.js"
import { patchHwpx } from "../src/roundtrip/patcher.js"
import { HwpxSession } from "../src/roundtrip/session.js"
import { scanSectionXml } from "../src/roundtrip/source-map.js"

const MD = "# 가온천 산책로 정비 계획\n\n> 산책로를 정비하고자 함\n\n## 추진 배경\n\n□ 민원 32건\n\n| 구분 | 수량 |\n| --- | --- |\n| 노면 | 1.2km |\n| 조명 | 20기 |\n\n## 추진 계획\n\n□ 노면 정비 1.2km\n"
const PRESETS = ["보고서", "계획서", "개조식", "업무보고", "서울방침"]

const ab = (u: Uint8Array) => u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer
async function generated(preset: string, toc = false): Promise<Uint8Array> {
  return new Uint8Array(await markdownToHwpx(MD, { gongmun: { preset, toc } as never }))
}
const keep = async (b: Uint8Array) => (await parseHwpxDocument(ab(b), { layoutTables: "keep" })).markdown

describe("kordoc 장식표 패치", () => {
  for (const preset of PRESETS) {
    it(`${preset}: 제목 틀·장 띠·요약 상자·데이터 표 칸을 고친다`, async () => {
      const b = await generated(preset, preset === "개조식")
      const sk = await keep(b)
      const ed = sk
        .replace("가온천 산책로 정비 계획", "경로당 냉방기 교체 계획")
        .replace("추진 배경", "추진 경위")
        .replace("산책로를 정비하고자", "경로당을 정비하고자")
        .replace("20기", "30기")
      const r = await patchHwpx(b, ed, { structure: true })
      assert.equal(r.success, true)
      assert.deepEqual(r.skipped, [])
      assert.equal(r.applied, 4)
      const out = await keep(r.data!)
      for (const s of ["경로당 냉방기 교체 계획", "추진 경위", "경로당을 정비하고자", "30기"]) assert.ok(out.includes(s), `${s} 없음: ${out}`)
      assert.ok(!out.includes("가온천"))
      // 글이 들어 있는지만 보면 요약 상자에 찍힌 ">" 를 놓친다
      assert.equal(out, ed)
      assert.deepEqual(r.verification!.diffs, [])
    })
  }

  it("제목 바로 뒤에 늘린 문단은 제목 틀 밖 본문에 들어간다", async () => {
    const b = await generated("보고서")
    const ed = (await keep(b)).replace("# 가온천 산책로 정비 계획", "# 경로당 냉방기 교체 계획\n\n□ 새 항목")
    const r = await patchHwpx(b, ed, { structure: true })
    assert.deepEqual(r.skipped, [])
    const v = r.verification!.stats
    assert.equal(v.added + v.removed + v.modified, 0)
    const xml = await (await JSZip.loadAsync(r.data!)).file("Contents/section0.xml")!.async("string")
    const at = xml.indexOf("새 항목")
    assert.ok(xml.lastIndexOf("</hp:tbl>", at) > xml.lastIndexOf("<hp:tbl", at), "새 문단이 표 안에 들어감")
  })

  /** 편집본과 결과가 같은지: 줄 하나를 바꿔 patch 하고, 제목 줄이면 세션으로도 고친다 */
  async function change(b: Uint8Array, from: string, to: string): Promise<Uint8Array> {
    const md = await keep(b), ed = md.replace(from, to)
    assert.notEqual(ed, md, `고칠 글 없음: ${from}\n${md}`)
    const r = await patchHwpx(b, ed, { structure: true })
    assert.deepEqual([await keep(r.data!), r.skipped], [ed, []], `${from} → ${to}`)
    const heading = /^#+ /
    if (heading.test(from)) {
      const s = await HwpxSession.open(b), blockIndex = s.blocks.findIndex(x => x.type === "heading" && x.text === from.replace(heading, ""))
      const q = await s.patchBlocks([{ blockIndex, newText: to.replace(heading, "") }])
      assert.deepEqual([await keep(q.data!), q.skipped], [ed, []], `세션 ${from} → ${to}`)
    }
    return r.data!
  }
  const make = async (md: string, gongmun: object) => new Uint8Array(await markdownToHwpx(md, { gongmun: gongmun as never }))
  /** 이름이 name 으로 시작하는 칸의 글 */
  async function cellsOf(b: Uint8Array, name: string): Promise<string[]> {
    const xml = await (await JSZip.loadAsync(b)).file("Contents/section0.xml")!.async("string")
    return scanSectionXml(xml, 0).tables.flatMap(t => t.rows.flat()).filter(c => c.name?.startsWith(name)).flatMap(c => c.paragraphs.map(p => p.text)).filter(t => t.trim())
  }

  it("제목 아래 담당자·날짜 줄과 번호가 있는 절 제목을 고친다", async () => {
    const md = "# 가온천 정비\n\n2026. 12. 1.\n\n도시재생과 홍길동(☎1234)\n\n> 산책로를 정비하고자 함\n\n## 1. 안건\n\n- 정비\n"
    for (const preset of ["보고서", "서울방침", "광진구"]) {
      const b = await make(preset === "광진구" ? md : md.replace("2026. 12. 1.\n\n", ""), { preset })
      await change(b, "홍길동(☎1234)", "김가온(☎5678)")
      await change(b, "# 가온천 정비", "# 자양천 정비")
      if (preset === "광진구") await change(b, "12. 1", "12. 8")
    }
  })

  it("제목 앞 칸의 번호와 별첨 표시를 고친다", async () => {
    const md = "# 가온천 정비\n\n## 1. 추진 배경\n\n### 2. 민원 현황\n\n□ 민원 32건\n\n## [별첨] 시설 목록\n\n□ 조명 20기\n"
    for (const preset of ["서울방침", "광진구"]) for (const to of ["## 3. 추진 배경", "## 3. 추진 경위", "## 추진 경위"]) await change(await make(md, { preset }), "## 1. 추진 배경", to)
    const gaejosik = await make(md, { preset: "개조식" })
    for (const to of ["### 4. 민원 현황", "### 4. 민원 처리 현황", "### 민원 처리 현황"]) await change(gaejosik, "### 2. 민원 현황", to)
    const ministry = await make(md, { preset: "업무보고", toc: true })
    for (const [to, label, listed] of [["## 붙임 시설 목록", "붙 임", "[붙임] 시설 목록"], ["## 시설 목록", "", "시설 목록"], ["## 붙임 시설 및 장비", "붙 임", "[붙임] 시설 및 장비"], ["## 별첨 시설과 장비 목록", "별 첨", "[별첨] 시설과 장비 목록"]]) {
      const out = await change(ministry, "## 별첨 시설 목록", to)
      const xml = await (await JSZip.loadAsync(out)).file("Contents/section0.xml")!.async("string")
      const row = scanSectionXml(xml, 0).tables.flatMap(t => t.rows).find(r => r.some(c => c.name === "__kordoc_h2" && c.paragraphs.some(p => p.text.startsWith("시설"))))!
      assert.equal(row[0].paragraphs.map(p => p.text).join(""), label)
      assert.ok((await cellsOf(out, "__kordoc_toc")).includes(listed), (await cellsOf(out, "__kordoc_toc")).join(" | "))
    }
  })

  it("제목을 고치면 목차와 본문 앞 제목 사본도 같이 고친다", async () => {
    const md = "# 가온천 정비\n\n## 추진 배경\n\n□ 민원\n\n## 추진 계획\n\n□ 노면\n\n## 추진 배경\n\n□ 다시\n"
    const b = await make(md, { preset: "개조식", cover: { date: "2026. 12. 1.", org: "가온시" }, toc: true, bodyTitleBox: true })
    const titled = await change(b, "# 가온천 정비", "# 자양천 정비")
    assert.deepEqual([...new Set(await cellsOf(titled, "__kordoc_skip"))], ["자양천 정비"])
    // 제목에 더한 링크는 목차에 주소 없이 글만 들어간다
    const linked = await change(b, "## 추진 계획", "## 추진 일정 [안내](https://example.com)")
    assert.ok((await cellsOf(linked, "__kordoc_toc")).includes("Ⅱ. 추진 일정 안내"), (await cellsOf(linked, "__kordoc_toc")).join(" | "))
    // 같은 제목이 둘이면 고친 것만 바뀐다
    const second = await patchHwpx(b, (await keep(b)).replace(/## 추진 배경(?![\s\S]*## 추진 배경)/, "## 추진 경위"), { structure: true })
    assert.deepEqual(second.skipped, [])
    assert.deepEqual((await cellsOf(second.data!, "__kordoc_toc")).slice(1), ["Ⅰ. 추진 배경", "Ⅱ. 추진 계획", "Ⅲ. 추진 경위"])
  })

  it("칸 이름이 있어도 보통 표로 읽은 표는 그 뒤의 표까지 제자리에 고친다", async () => {
    const zip = await JSZip.loadAsync(await generated("보고서")), name = "Contents/section0.xml", xml = await zip.file(name)!.async("string")
    const at = xml.lastIndexOf("<hp:tc ", xml.indexOf(">노면<"))
    zip.file(name, xml.slice(0, at) + xml.slice(at).replace(/^<hp:tc (?:name="[^"]*" ?)?/, '<hp:tc name="__kordoc_skip" '))
    const b = await zip.generateAsync({ type: "uint8array" })
    await change(b, "1.2km", "1.5km")
    await change(b, "20기", "30기")
  })
})
