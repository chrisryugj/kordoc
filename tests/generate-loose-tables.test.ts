/** 마크다운 → HWPX: 바깥 | 를 쓰지 않은 GFM 표("이름 | 값⏎--- | ---")도 표다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"
import { markdownToHwpx, parse } from "../src/index.js"
import { budget } from "./time-budget.js"

const tables = (md: string) => parseMarkdownToBlocks(md).filter(b => b.type === "table").map(b => b.rows)
const types = (md: string) => parseMarkdownToBlocks(md).map(b => b.type)

describe("바깥 | 없는 표", () => {
  it("구분 줄이 있으면 표다", () => {
    assert.deepEqual(tables("이름 | 값\n--- | ---\n가 | 1\n나 | 2"), [[["이름", "값"], ["가", "1"], ["나", "2"]]])
    assert.deepEqual(tables("이름|값|비고\n:-|:-:|-:\n가||"), [[["이름", "값", "비고"], ["가", ""]]])
    assert.deepEqual(tables("이름 | 값 |\n---|---|\n| 가 | 1 |"), [[["이름", "값"], ["가", "1"]]])
  })

  it("구분 줄의 열 정렬도 읽는다", () => {
    assert.deepEqual(parseMarkdownToBlocks("이름 | 값 | 비고\n:-: | --: | ---\n가 | 1 | 나")[0].aligns, ["center", "right", undefined])
    assert.equal(parseMarkdownToBlocks("이름 | 값\n--- | ---\n가 | 1")[0].aligns, undefined)
  })

  it("이스케이프한 | 는 칸을 가르지 않는다", () => {
    assert.deepEqual(tables("식 | 뜻\n---|---\na \\| b | 또는"), [[["식", "뜻"], ["a | b", "또는"]]])
  })

  it("앞뒤 문단은 표 밖에 남는다", () => {
    assert.deepEqual(types("앞\n\n이름 | 값\n--- | ---\n가 | 1\n뒤 문단\n\n끝"), ["paragraph", "table", "paragraph", "paragraph"])
    assert.deepEqual(types("이름 | 값\n--- | ---\n가 | 1\n# 제목 | 둘"), ["table", "heading"])
  })

  it("구분 줄이 없거나 칸 수가 다르면 글이다", () => {
    assert.deepEqual(types("서울 | 부산\n대구 | 광주"), ["paragraph", "paragraph"])
    assert.deepEqual(types("서울 | 부산 | 대구\n--- | ---"), ["paragraph", "paragraph"])
    assert.deepEqual(types("서울 \\| 부산\n--- | ---"), ["paragraph", "paragraph"])
    assert.deepEqual(types("서울 | 부산\n---"), ["heading"])
    assert.deepEqual(types("```\n이름 | 값\n--- | ---\n```"), ["code_block"])
  })

  it("HWPX 로 만들어 다시 읽으면 표로 나온다", async () => {
    const r = await parse(await markdownToHwpx("이름 | **값**\n--- | ---\n가 | 1"))
    assert.ok(r.success)
    assert.equal(r.markdown.trim(), "| 이름 | **값** |\n| --- | --- |\n| 가 | 1 |")
  })

  it("구분 줄만 늘어선 글도 줄 수에 비례한다", () => {
    const t = performance.now()
    parseMarkdownToBlocks("--- | --- | ---\n".repeat(30_000))
    parseMarkdownToBlocks("가 | 나\n" + "-|".repeat(50_000) + "x\n" + "가|".repeat(50_000))
    const ms = performance.now() - t
    assert.ok(ms < budget(2_000), `${ms.toFixed(0)}ms`)
  })
})
