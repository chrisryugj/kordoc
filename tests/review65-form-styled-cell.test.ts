/**
 * 65차 리뷰: 굵은 조각·그림이 든 칸은 마크다운 렌더가 칸 글 대신 문단 블록(cell.blocks)을 쓰는데, 마크다운 채우기는 칸 글만 바꿨다.
 * 값을 채웠다고 알리면서 출력에는 없었다("(서명 또는 인)" 앞이 굵은 빈칸인 서명란 등, 코퍼스 HWPX 423건 중 30칸)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { blocksToMarkdown, fillFormFields, fillForm, markdownToHwpx, parse, type IRBlock, type IRCell } from "../src/index.js"

const row = async (cell: string, values: Record<string, string>): Promise<Array<{ fmt: string; text: string; filled: number }>> => {
  const doc = new Uint8Array(await markdownToHwpx(`| 번호 | 1 |\n| --- | --- |\n| 신청인 | ${cell} |\n`))
  const p = await parse(doc, { layoutTables: "keep" })
  assert.ok(p.success && p.blocks.some(b => b.table?.cells[1][1].blocks?.some(x => x.spans?.length)), "시험 전제: 강조 조각이 든 칸")
  const out = []
  for (const fmt of ["markdown", "hwpx-preserve"] as const) {
    const r = await fillForm(doc, values, fmt)
    const md = fmt === "markdown" ? r.output as string : await parse(r.output as ArrayBuffer, { layoutTables: "keep" }).then(x => (x.success ? x.markdown : ""))
    out.push({ fmt, text: md.split("\n")[2].replace(/^\| 신청인 \| | \|$/g, "").replace(/\*\*/g, ""), filled: r.fill.filled.length })
  }
  return out
}

for (const [name, cell, values, want] of [
  ["값 전체", "**홍** 길동", { 신청인: "김철수" }, "김철수"],
  ["날인 앞 값 자리", "**홍길동** (서명 또는 인)", { 신청인: "김철수" }, "김철수 (서명 또는 인)"],
  ["여러 문단", "**홍** 길동<br>둘째 줄", { 신청인: "김철수" }, "김철수"],
  ["고르기 [ ]", "**[ ] 예** [ ] 아니오", { 예: "☑" }, "[√] 예 [ ] 아니오"],
  ["고르기 □, 여러 문단", "□ **예** 글<br>□ 아니오", { 아니오: "☑" }, "□ 예 글<br>☑ 아니오"],
] as Array<[string, string, Record<string, string>, string]>) test(`강조 조각이 든 칸에 채운 값이 마크다운 출력에 나온다: ${name}`, async () => {
  for (const r of await row(cell, values)) {
    assert.equal(r.text.replace(/\\(?=[[\]])/g, ""), want, r.fmt)
    assert.equal(r.filled, 1, r.fmt)
  }
})

const table = (cell: IRCell): IRBlock[] => [{ type: "table", table: { rows: 1, cols: 2, hasHeader: false, cells: [[{ text: "신청인", colSpan: 1, rowSpan: 1 }, cell]] } }]
const inner: IRBlock = { type: "table", table: { rows: 1, cols: 2, hasHeader: false, cells: [[{ text: "가", colSpan: 1, rowSpan: 1 }, { text: "□ 예", colSpan: 1, rowSpan: 1 }]] } }

test("그림·중첩 표만 든 칸의 값도 나오고 그림·표는 남는다", () => {
  for (const [block, text, keep] of [[{ type: "image", text: "image_001.png" }, "![image](image_001.png)", "image_001.png"], [inner, "가 / □ 예", "□ 예"]] as Array<[IRBlock, string, string]>) {
    const r = fillFormFields(table({ text, colSpan: 1, rowSpan: 1, blocks: [block] }), { 신청인: "김철수" })
    const md = blocksToMarkdown(r.blocks)
    assert.ok(md.includes("김철수") && md.includes(keep), md)
    assert.equal(r.filled.length, 1)
  }
})

test("중첩 표 안 고르기 항목은 그 안쪽 칸에서 한 번만 고른다", () => {
  const r = fillFormFields(table({ text: "안내 / 가 / □ 예", colSpan: 1, rowSpan: 1, blocks: [{ type: "paragraph", text: "안내" }, inner] }), { 예: "☑" })
  const md = blocksToMarkdown(r.blocks)
  assert.equal(md.match(/☑ 예/g)?.length, 1, md)
  assert.equal(r.filled.length, 1, JSON.stringify(r.filled))
})

test("각주가 달린 칸은 각주를 남긴다", () => {
  const r = fillFormFields(table({ text: "홍길동 (주: 본인)", colSpan: 1, rowSpan: 1, blocks: [{ type: "paragraph", text: "홍길동", footnoteText: "본인" }] }), { 신청인: "김철수" })
  assert.equal(blocksToMarkdown(r.blocks).match(/김철수/g)?.length, 1)
  assert.equal(blocksToMarkdown(r.blocks).match(/주: 본인/g)?.length, 1)
})

test("본문 \"**성명** : 값\" 줄도 값이 출력에 나오고 이름표 굵게는 남는다 (두 경로가 같다)", async () => {
  for (const [src, want] of [
    ["**성명** : 홍길동", "**성명** : 김철수"], ["**성명**: ", "**성명**: 김철수"], ["성명: **홍**길동 주소: 서울", "성명: **김철수** 주소: 서울"],
    ["**신청인** 성명: 홍길동 (서명 또는 인)", "**신청인** 성명: 김철수 (서명 또는 인)"],
  ]) {
    const doc = new Uint8Array(await markdownToHwpx(`${src}\n\n끝`))
    for (const fmt of ["markdown", "hwpx-preserve"] as const) {
      const r = await fillForm(doc, { 성명: "김철수" }, fmt)
      const md = fmt === "markdown" ? r.output as string : await parse(r.output as ArrayBuffer).then(x => (x.success ? x.markdown : ""))
      assert.equal(md.split("\n")[0], want, fmt)
      assert.equal(r.fill.filled.length, 1)
    }
  }
})
