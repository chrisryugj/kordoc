/**
 * 65차 리뷰: 1열 표·1칸 표는 파이프 표가 아니라 줄로 풀어 내는데 그 줄이 문단의 escapeBlockStart(#212)를 거치지 않아, "비고" 아래 "-"(해당 없음)
 * 칸이 setext 밑줄로 읽혀 글자가 사라지고 윗줄이 큰 제목이 됐다. "---"·"====="·"> " 로 시작하는 칸, 줄 나눔이 든 제목·목록 항목의 둘째 줄도 같다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import MarkdownIt from "markdown-it"
import { blocksToMarkdown } from "../src/table/builder.js"
import { markdownToHwpx, parseHwpx, patchHwpx } from "../src/index.js"
import type { IRBlock, IRCell } from "../src/types.js"

const cell = (text: string): IRCell => ({ text, colSpan: 1, rowSpan: 1 })
const column = (...rows: IRCell[]): IRBlock => ({ type: "table", table: { rows: rows.length, cols: 1, hasHeader: false, cells: rows.map(c => [c]) } })
const html = (...blocks: IRBlock[]) => new MarkdownIt().render(blocksToMarkdown(blocks)).trim()

test("1열 표의 - · ==== · > 칸이 제목 밑줄·인용문이 되지 않는다", () => {
  assert.equal(html(column(cell("비고"), cell("-"), cell("해당 없음"))), "<p>비고\n-\n해당 없음</p>")
  assert.equal(html(column(cell("합계"), cell("====="), cell("> 인용 아님"))), "<p>합계\n=====\n&gt; 인용 아님</p>")
  // 칸 안 줄도 같고, 목록 꼴 줄("- 항목")은 종전대로 목록
  assert.equal(html(column(cell("기준\n---"), cell("- 항목"))), "<p>기준\n---</p>\n<ul>\n<li>항목</li>\n</ul>")
})

test("1칸 표와 강조 글자가 든 1열 표도 같다", () => {
  assert.equal(html(column(cell("> 50% 이상\n기준\n---\n끝"))), "<p>&gt; 50% 이상\n기준\n---\n끝</p>")
  const bold: IRCell = { ...cell("비고"), blocks: [{ type: "paragraph", text: "비고", spans: [{ text: "비고", bold: true }] }] }
  assert.equal(html(column(bold, cell("-"), cell("없음"))), "<p><strong>비고</strong>\n-\n없음</p>")
})

test("줄 나눔이 든 제목·목록 항목의 둘째 줄", () => {
  assert.equal(html({ type: "heading", level: 2, text: "제목\n---" }), "<h2>제목</h2>\n<p>---</p>")
  assert.equal(blocksToMarkdown([{ type: "heading", level: 3, text: "-----" }]), "### -----", "제목 첫 줄은 줄머리가 아니라 그대로")
  assert.equal(html({ type: "list", listType: "unordered", text: "가나\n---\n> 다" }), "<ul>\n<li>가나\n---\n&gt; 다</li>\n</ul>")
  assert.equal(html({ type: "list", listType: "ordered", listMarker: "1.", text: "가나\n---" }), "<ol>\n<li>가나\n---</li>\n</ol>")
})

test("표지 없는 하위 항목(PDF 목록)의 둘째 줄과 --- 뿐인 글도 가로줄·인용문이 되지 않는다", () => {
  const item = (text: string, children?: IRBlock[]): IRBlock => ({ type: "list", listType: "unordered", text, ...(children ? { children } : {}) })
  assert.equal(html(item("위", [item("가\n---\n> 나"), item("---")])), "<ul>\n<li>위\n<ul>\n<li>가\n---\n&gt; 나</li>\n<li>---</li>\n</ul>\n</li>\n</ul>")
})

test("무손실 패치: 이스케이프한 1열 표·1칸 표 줄을 그대로 맞대고 고친다", async () => {
  for (const [source, from, to, want] of [
    ["<table><tr><td>비고</td></tr><tr><td>-</td></tr><tr><td>해당 없음</td></tr></table>", "해당 없음", "있음", ["비고", "-", "있음"]],
    ["<table><tr><td>&gt; 50% 이상<br>기준<br>---<br>끝</td></tr></table>", "50%", "60%", ["> 60% 이상\n기준\n---\n끝"]],
  ] as const) {
    const original = await markdownToHwpx("앞 문단\n\n" + source + "\n\n뒤 문단")
    const parsed = await parseHwpx(original)
    assert.ok(parsed.success)
    assert.match(parsed.markdown, /\n\\-/)
    const res = await patchHwpx(new Uint8Array(original), parsed.markdown.replace(from, to))
    assert.ok(res.success, res.error)
    assert.deepEqual([res.applied, res.skipped], [1, []])
    const re = await parseHwpx(res.data!.buffer.slice(res.data!.byteOffset, res.data!.byteOffset + res.data!.byteLength) as ArrayBuffer)
    assert.ok(re.success)
    assert.deepEqual(re.blocks.find(b => b.type === "table")!.table!.cells.map(r => r[0].text), want)
  }
})
