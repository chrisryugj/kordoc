/**
 * 65차 리뷰: 글이 개체 안에만 있는 표 칸(양식 선택 상자·수식·HWP 글상자)을 고치면 칸 문단(글 없음)에 새 글을 쓰고 applied 1 로
 * 알렸다. 옛 글은 개체에 그대로 남아 "☐ 안전대책" 이 "☐ 안전대책☑ 안전대책" 이 됐다. 칸에 blocks 가 없으면 블록 글 ""과 스캔 글 ""이
 * 같다고 보던 것. 고칠 수 없는 칸이면 원본 그대로 두고 건너뜀으로 알린다. 바이트는 모두 합성
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { HwpxSession, hwpxToHwp, markdownToHwpx, parse, patchHwp, patchHwpx } from "../src/index.js"

const ab = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const keepMd = async (b: Uint8Array): Promise<string> => {
  const r = await parse(ab(b), { layoutTables: "keep" })
  assert.ok(r.success)
  return r.success ? r.markdown : ""
}

/** 본문 XML 에 든 그 개체의 수 */
const tagCount = async (b: Uint8Array, tag: string): Promise<number> =>
  (await (await JSZip.loadAsync(b)).file("Contents/section0.xml")!.async("text")).split(`<hp:${tag}`).length - 1

/** 표의 "자리" 글을 개체 XML 로 바꾼 HWPX */
async function withObject(md: string, inner: string): Promise<Uint8Array> {
  const z = await JSZip.loadAsync(await markdownToHwpx(md))
  const sec = await z.file("Contents/section0.xml")!.async("text")
  assert.ok(sec.includes("<hp:t>자리</hp:t>"))
  z.file("Contents/section0.xml", sec.replaceAll("<hp:t>자리</hp:t>", () => inner))
  return new Uint8Array(await z.generateAsync({ type: "uint8array" }))
}

const box = (cap: string, on = false): string =>
  `<hp:checkBtn caption="${cap}" value="${on ? "CHECKED" : "UNCHECKED"}"><hp:sz width="8000" height="1000"/></hp:checkBtn>`
const EQ = `<hp:equation id="1" zOrder="0" numberingType="EQUATION" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" version="Equation Version 60" baseLine="85" textColor="#000000" baseUnit="1000" lineMode="CHAR" font="HYhwpEQ"><hp:sz width="3000" widthRelTo="ABSOLUTE" height="1000" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="1" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:outMargin left="0" right="0" top="0" bottom="0"/><hp:script>0.9979</hp:script></hp:equation>`

const GFM = "머리\n\n| 항목 | 내용 |\n| --- | --- |\n| 점검 | 자리 |\n\n끝"
const HTML = "머리\n\n<table>\n<tr><th colspan=\"2\">점검표</th></tr>\n<tr><td>점검</td><td>자리</td></tr>\n</table>\n\n끝"
const ONE = "머리\n\n<table>\n<tr><td>자리</td></tr>\n</table>\n\n끝"

/** from 을 to 로 고쳐 패치하면 건너뜀으로 알리고 바이트를 그대로 둔다 */
async function assertSkipped(doc: Uint8Array, from: string, to: string, patch: typeof patchHwpx): Promise<void> {
  const md = await keepMd(doc)
  assert.ok(md.includes(from), `시험 전제: ${from} 이 마크다운에 있다\n${md}`)
  const r = await patch(doc, md.replace(from, to))
  assert.ok(r.success, r.error)
  assert.equal(r.applied, 0, JSON.stringify(r.skipped))
  assert.equal(r.skipped.length, 1)
  assert.ok(!r.skipped[0].partial)
  assert.equal(await keepMd(r.data!), md)
}

describe("개체 글만 든 표 칸은 고치지 않고 알린다 (65차)", () => {
  for (const [name, md] of [["GFM 표", GFM], ["병합 HTML 표", HTML], ["1×1 표", ONE]] as const) {
    it(`HWPX 선택 상자 칸: ${name}`, async () => assertSkipped(await withObject(md, box("안전대책")), "☐ 안전대책", "☑ 안전대책", patchHwpx))
    it(`HWPX 수식 칸: ${name}`, async () => assertSkipped(await withObject(md, EQ), "$0.9979$", "$0.5$", patchHwpx))
    it(`HWP 수식 칸: ${name}`, async () => assertSkipped(await hwpxToHwp(await withObject(md, EQ)), "$0.9979$", "$0.5$", patchHwp))
  }

  it("HwpxSession: 상자를 바꾼 편집은 건너뛰고, 상자 뒤에 더한 글은 넣는다", async () => {
    const s = await HwpxSession.open(await withObject(GFM, box("안전대책")))
    const bi = s.blocks.findIndex(b => b.type === "table")
    assert.equal(s.capability(bi).cells![1][1].editable, true)
    assert.equal(s.capability(bi).cells![1][0].editable, true)
    const r = await s.patchBlocks([{ blockIndex: bi, cells: [{ row: 1, col: 1, text: "☑ 안전대책" }] }])
    assert.equal(r.applied, 0)
    assert.equal(r.skipped.length, 1)
    assert.match(r.skipped[0].reason, /양식 개체/)
    assert.equal(s.blocks[bi].table!.cells[1][1].text, "☐ 안전대책")
    const added = await s.patchBlocks([{ blockIndex: bi, cells: [{ row: 1, col: 1, text: "☐ 안전대책 (해당 없음)" }] }])
    assert.deepEqual(added.skipped, [])
    assert.equal(s.blocks[bi].table!.cells[1][1].text, "☐ 안전대책 (해당 없음)")
  })

  it("선택 상자가 든 행을 본뜬 새 행에 옛 상자를 복제하지 않는다", async () => {
    const doc = await withObject(GFM, box("안전대책"))
    const md = await keepMd(doc)
    const want = md.replace("| 점검 | ☐ 안전대책 |", "| 점검 | ☐ 안전대책 |\n| 보완 | 없음 |")
    const r = await patchHwpx(doc, want)
    assert.deepEqual([r.applied, r.skipped, await keepMd(r.data!)], [1, [], want])
    assert.equal(await tagCount(r.data!, "checkBtn"), 1)
  })

  it("덧말이 든 행을 본뜬 새 행에 본말·덧말을 복제하지 않는다", async () => {
    const doc = await withObject(GFM, `<hp:dutmal posType="TOP" szRatio="0" option="0" styleIDRef="0" align="CENTER"><hp:mainText>본말</hp:mainText><hp:subText>덧말</hp:subText></hp:dutmal>`)
    const md = await keepMd(doc)
    assert.ok(md.includes("| 점검 | 본말 덧말 |"), md)
    const want = md.replace("| 점검 | 본말 덧말 |", "| 점검 | 본말 덧말 |\n| 보완 | 없음 |")
    const r = await patchHwpx(doc, want)
    assert.deepEqual([r.applied, r.skipped, await keepMd(r.data!)], [1, [], want])
    assert.equal(await tagCount(r.data!, "dutmal"), 1)
  })

  it("글과 빈칸만 든 이웃 칸은 전처럼 고친다", async () => {
    const doc = await withObject(GFM.replace("점검 |", " |"), box("안전대책"))
    const md = await keepMd(doc)
    const want = md.replace("|  | ☐ 안전대책 |", "| 점검 완료 | ☐ 안전대책 |")
    assert.notEqual(want, md)
    const r = await patchHwpx(doc, want)
    assert.equal(r.applied, 1, JSON.stringify(r.skipped))
    assert.equal(await keepMd(r.data!), want)
  })
})
