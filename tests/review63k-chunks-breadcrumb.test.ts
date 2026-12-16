/**
 * 63차 리뷰(청크 경로 증폭): breadcrumb 항목 글에 길이 상한이 없어 깊은 개조식(13단, 항목 3만 자) 아래 청크마다 39만 자 경로를 실었다.
 * 40만 자 입력에 경로 합 7.8억 자, MCP parse_chunks 는 응답 전체를 한 번에 글로 만들다 "Invalid string length" 로 실패했다.
 * 이제 항목 글은 200자, 청크 하나의 경로 글 합은 1,000자까지이고, parse_chunks 는 청크마다 크기(경로·칸 포함)를 세어 쪽을 나눈다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { blocksToChunks } from "../src/chunks.js"
import { chunkPage } from "../src/mcp/tools-parse.js"
import type { IRBlock } from "../src/types.js"

const MARKS = ["Ⅰ.", "□", "○", "-", "ㆍ", "1.", "가.", "1)", "가)", "(1)", "(가)", "①", "㉮"]
function doc(itemChars: number, children: number): IRBlock[] {
  const blocks: IRBlock[] = MARKS.map(m => ({ type: "paragraph", text: m + " " + "가".repeat(itemChars) }))
  for (let k = 0; k < children; k++) blocks.push({ type: "paragraph", text: "◇ 항목 " + k }, { type: "paragraph", text: "▶ 설명 " + k })
  return blocks
}

test("청크 경로 글 합은 입력 글 크기의 몇 배 안(증폭 상한), 항목 200자·청크 하나 1,000자", () => {
  const blocks = doc(30000, 200)
  const inChars = blocks.reduce((s, b) => s + (b.text?.length ?? 0), 0)
  const chunks = blocksToChunks(blocks)
  let crumbChars = 0, longest = 0, perChunk = 0
  for (const c of chunks) {
    const sum = c.breadcrumb.reduce((a, x) => a + x.length, 0)
    crumbChars += sum
    perChunk = Math.max(perChunk, sum)
    for (const x of c.breadcrumb) longest = Math.max(longest, x.length)
  }
  assert.ok(crumbChars <= inChars * 4, `경로 글 ${crumbChars}자, 입력 ${inChars}자`)
  assert.ok(longest <= 200, `가장 긴 항목 ${longest}자`)
  assert.ok(perChunk <= 1000, `청크 하나 경로 ${perChunk}자`)
  // 단계 수는 그대로(13단 + 자식 항목)
  assert.equal(Math.max(...chunks.map(c => c.breadcrumb.length)), 14)
  assert.match(chunks.find(c => c.breadcrumb.length === 1)!.breadcrumb[0], /^Ⅰ\. 가+…$/)
})

test("짧은 항목 경로는 그대로", () => {
  const chunks = blocksToChunks([{ type: "paragraph", text: "□ 추진 배경" }, { type: "paragraph", text: "○ 세부 내용 𝒜" }, { type: "paragraph", text: "본문" }], { granularity: "block" })
  assert.deepEqual(chunks[2].breadcrumb, ["□ 추진 배경", "○ 세부 내용 𝒜"])
})

test("항목 글을 자를 때 서로게이트 짝을 가르지 않는다", () => {
  const chunks = blocksToChunks([{ type: "paragraph", text: "□ " + "가".repeat(196) + "𝒜𝒜𝒜" }, { type: "paragraph", text: "본문" }], { granularity: "block" })
  const c = chunks[1].breadcrumb[0]
  assert.ok(c.length <= 200)
  assert.ok(!/[\uD800-\uDBFF]…$/.test(c), c.slice(-4))
})

test("parse_chunks 쪽 응답은 경로가 길어도 200,000자 안, 청크가 많아도 실패하지 않는다", () => {
  const chunks = blocksToChunks(doc(30000, 5))
  let offset: number | undefined = 0, worst = 0, pages = 0
  while (offset !== undefined && pages++ < 100) {
    const out = chunkPage(chunks, offset)
    worst = Math.max(worst, out.length)
    offset = JSON.parse(out).next_offset
  }
  assert.ok(worst <= 200_000, "가장 큰 쪽 " + worst + "자")
  const many = blocksToChunks(doc(200, 20000))
  const first = JSON.parse(chunkPage(many, undefined)) as { total: number; chunks: unknown[] }
  assert.equal(first.total, many.length)
})

test("chunkPage: 상한 안이면 배열 그대로(경계 값까지), 넘으면 쪽", () => {
  const chunks = blocksToChunks(doc(10, 30))
  const whole = JSON.stringify(chunks, null, 2)
  assert.equal(chunkPage(chunks, undefined, whole.length), whole)
  assert.ok(Array.isArray(JSON.parse(chunkPage(chunks, undefined, whole.length))))
  assert.equal(Array.isArray(JSON.parse(chunkPage(chunks, undefined, whole.length - 1))), false)
  assert.equal(chunkPage([], undefined), "[]")
})

test("chunkPage: 칸 행렬만으로 상한을 넘는 표 청크는 칸 행렬을 빼고 글은 남긴다", () => {
  const cells = Array.from({ length: 200 }, (_, r) => Array.from({ length: 10 }, (_, c) => `칸${r}-${c}-` + "가".repeat(50)))
  const chunk = { id: "c0001", type: "table", breadcrumb: [], text: "| 표 |", blockRange: [0, 0], table: { rows: 200, cols: 10, cells } }
  const out = chunkPage([chunk], undefined, 20_000)
  assert.ok(out.length <= 20_000, String(out.length))
  const p = JSON.parse(out) as { chunks: Array<{ text: string; cells_truncated?: boolean; text_truncated?: boolean; table: { cells?: unknown } }> }
  assert.equal(p.chunks[0].text, "| 표 |")
  assert.equal(p.chunks[0].cells_truncated, true)
  assert.equal(p.chunks[0].table.cells, undefined)
  assert.equal(p.chunks[0].text_truncated, undefined)
})

test("chunkPage: 행별 쪽 범위(rowPages)만으로 상한을 넘는 표 청크도 그것을 빼고 표시한다 (#373)", () => {
  const rowPages = Array.from({ length: 3000 }, (_, r) => ({ start: 10 + (r >> 8), end: 10 + (r >> 8), source: "measured" }))
  const chunk = { id: "c0001", type: "table", breadcrumb: [], text: "| 표 |", blockRange: [0, 0], table: { rows: 3000, cols: 2, rowPages } }
  const out = chunkPage([chunk], undefined, 20_000)
  assert.ok(out.length <= 20_000, String(out.length))
  const p = JSON.parse(out) as { chunks: Array<{ text: string; row_pages_truncated?: boolean; cells_truncated?: boolean; table: { rowPages?: unknown } }> }
  assert.equal(p.chunks[0].text, "| 표 |")
  assert.equal(p.chunks[0].row_pages_truncated, true)
  assert.equal(p.chunks[0].cells_truncated, undefined)
  assert.equal(p.chunks[0].table.rowPages, undefined)
})
