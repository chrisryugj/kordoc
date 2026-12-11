/**
 * 61차 리뷰: 문서 비교(compare·diffBlocks)의 같은 블록 판정(prepareBlock key)이 마크다운에 보이는 값 일부를 보지 않았다.
 * 인라인 강조(spans: 굵게·기울임·밑줄)·인용(quote)·그림 설명(alt)만 바뀐 블록과 칸 안 표(cell.blocks)의 병합만 바뀐 표가
 * unchanged(유사도 1)였다. HWPX 에서 낱말 하나를 굵게만 바꾼 문서: 마크다운 "**가나다** 라마바" ↔ "가나다 라마바", modified 0.
 * 60차에 굵게만 바뀐 블록을 unchanged 로 둔 까닭(HWP ↔ PDF 같은 형식 간 비교에서 형식마다 강조를 읽는 정도가 달라 가짜 바뀜)은
 * 그대로 지킨다: compare 는 두 문서 형식이 같을 때만 강조·인용·그림 설명을 견주고, 칸 안 표 병합(구조)은 늘 견준다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, compare, diffBlocks, parse, blocksToMarkdown } from "../src/index.js"
import { readFileSync } from "node:fs"
import type { IRBlock } from "../src/types.js"

const ab = (u: Uint8Array | ArrayBuffer): ArrayBuffer => u instanceof Uint8Array ? u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer : u
const PLAIN = "첫 문단입니다.\n\n가나다 라마바 사아자\n\n끝 문단입니다."
const BOLD = "첫 문단입니다.\n\n**가나다** 라마바 사아자\n\n끝 문단입니다."

test("HWPX 끼리: 낱말을 굵게만 바꾼 문단은 modified", async () => {
  const a = ab(await markdownToHwpx(PLAIN)), b = ab(await markdownToHwpx(BOLD))
  const [pa, pb] = await Promise.all([parse(a.slice(0)), parse(b.slice(0))])
  assert.notEqual(pa.markdown, pb.markdown, "전제: 마크다운이 다르다")
  const r = await compare(a, b)
  assert.deepEqual(r.stats, { added: 0, removed: 0, modified: 1, unchanged: 2 })
  assert.ok(r.diffs.some(d => d.type === "modified" && d.similarity === 0.99))
})

test("형식 간(HWPX ↔ PDF): 굵게만 다른 문단은 unchanged 그대로(60차 판단)", async () => {
  // PLAIN을 markdownToPdf로 출력한 고정 예제. CI의 Chrome 설치 여부와 한글 글꼴에 좌우되지 않는다.
  const hwpx = ab(await markdownToHwpx(BOLD))
  const pdf = ab(readFileSync(new URL("./fixtures/compare-plain.pdf", import.meta.url)))
  const r = await compare(hwpx, pdf)
  assert.deepEqual(r.stats, { added: 0, removed: 0, modified: 0, unchanged: 3 })
})

test("IR: 칸 안 표(cell.blocks)의 병합만 바뀐 표는 modified (형식과 상관없이)", () => {
  const inner = (span: boolean): IRBlock => ({ type: "table", table: { rows: 1, cols: 2, hasHeader: false, cells: [[{ text: "가", colSpan: span ? 2 : 1, rowSpan: 1 }, ...(span ? [] : [{ text: "", colSpan: 1, rowSpan: 1 }])]] } } as IRBlock)
  const outer = (span: boolean): IRBlock => ({ type: "table", table: { rows: 1, cols: 1, hasHeader: false, cells: [[{ text: "가", colSpan: 1, rowSpan: 1, blocks: [inner(span)] }]] } } as IRBlock)
  assert.notEqual(blocksToMarkdown([outer(false)]), blocksToMarkdown([outer(true)]), "전제: 마크다운이 다르다")
  assert.equal(diffBlocks([outer(false)], [outer(true)]).stats.modified, 1)
  assert.equal(diffBlocks([outer(false)], [outer(true)], { markup: false }).stats.modified, 1)
  assert.equal(diffBlocks([outer(true)], [outer(true)]).stats.unchanged, 1)
})

test("IR: 인용·그림 설명·강조만 바뀐 블록은 modified, markup 을 끄면 unchanged", () => {
  const cases: Array<[IRBlock, IRBlock]> = [
    [{ type: "paragraph", text: "인용할 글입니다" }, { type: "paragraph", text: "인용할 글입니다", quote: true }],
    [{ type: "image", text: "image1.png", alt: "옛 설명" }, { type: "image", text: "image1.png", alt: "새 설명" }],
    [{ type: "paragraph", text: "가나다 라마바" }, { type: "paragraph", text: "가나다 라마바", spans: [{ text: "가나다", italic: true }, { text: " 라마바" }] }],
  ]
  for (const [x, y] of cases) {
    assert.notEqual(blocksToMarkdown([x]), blocksToMarkdown([y]), "전제: 마크다운이 다르다")
    assert.equal(diffBlocks([x], [y]).stats.modified, 1, JSON.stringify(y))
    assert.equal(diffBlocks([x], [y], { markup: false }).stats.unchanged, 1, JSON.stringify(y))
  }
})

test("IR: 강조 없는 span·run 을 가른 자리·공백만 다른 블록은 unchanged", () => {
  const a: IRBlock = { type: "paragraph", text: "가나다 라마바", spans: [{ text: "가나다", bold: true }, { text: " 라마바" }] }
  const b: IRBlock = { type: "paragraph", text: "가나다  라마바", spans: [{ text: "가", bold: true }, { text: "나다", bold: true }, { text: "  라마바" }] }
  const plain: IRBlock = { type: "paragraph", text: "가나다 라마바", spans: [{ text: "가나다 라마바" }] }
  assert.equal(diffBlocks([a], [b]).stats.unchanged, 1)
  assert.equal(diffBlocks([plain], [{ type: "paragraph", text: "가나다 라마바" }]).stats.unchanged, 1)
})
