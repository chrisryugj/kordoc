/**
 * 63차 리뷰(생성기 setext 제목): markdownToHwpx 가 "제목\n===" 를 문단 둘("제목"·"===")로, "제목\n---" 를 문단과 가로줄로 읽었다.
 * CommonMark 처럼 글 줄 바로 다음 줄이 "=" 줄이면 1단계, "-" 두 개 넘는 줄이면 2단계 제목으로 본다. 빈 줄 뒤 "---" 는 그대로 가로줄
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parse } from "../src/index.js"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"

test("setext 제목: = 줄은 1단계, - 줄은 2단계", () => {
  assert.deepEqual(parseMarkdownToBlocks("제목\n===\n\n본문"), [{ type: "heading", text: "제목", level: 1 }, { type: "paragraph", text: "본문" }])
  assert.deepEqual(parseMarkdownToBlocks("소제목\n---\n본문"), [{ type: "heading", text: "소제목", level: 2 }, { type: "paragraph", text: "본문" }])
  assert.deepEqual(parseMarkdownToBlocks("문단\n\n---\n\n뒤").map(b => b.type), ["paragraph", "hr", "paragraph"])
  assert.deepEqual(parseMarkdownToBlocks("- 항목\n---").map(b => b.type), ["list_item", "hr"], "목록 줄 다음은 제목이 아니다")
})

test("생성 왕복: setext 제목이 제목으로 읽힌다", async () => {
  const r = await parse(await markdownToHwpx("제목\n===\n\n본문"))
  assert.equal(r.markdown, "# 제목\n\n본문")
})
