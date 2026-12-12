// 62차: MCP parse_chunks 가 응답 상한(200,000자)에서 JSON 글을 그냥 잘라 파싱할 수 없는 JSON 을 냈고, 상한 뒤 청크를 받을 인자가 없었다
import { describe, it, test } from "node:test"
import assert from "node:assert/strict"
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { chunkPage } from "../src/mcp/tools-parse.js"
import { call, withRoot } from "./review46-mcp.js"
import { makeDocx, p } from "./review46-ooxml.js"

describe("MCP parse_chunks 상한", () => {
  it("chunkPage: 상한 안이면 배열, 넘으면 청크 경계에서 끊은 유효 JSON 과 next_offset", () => {
    const chunks = Array.from({ length: 50 }, (_, i) => ({ id: `c${i}`, text: "가".repeat(100) }))
    assert.ok(Array.isArray(JSON.parse(chunkPage(chunks, undefined, 1_000_000))))
    const got: string[] = []
    let offset: number | undefined
    for (let guard = 0; guard < 50; guard++) {
      const s = chunkPage(chunks, offset, 2_000)
      assert.ok(s.length <= 2_000, String(s.length))
      const o = JSON.parse(s) as { total: number; offset: number; next_offset?: number; chunks: Array<{ id: string }> }
      assert.equal(o.total, 50)
      got.push(...o.chunks.map(c => c.id))
      if (o.next_offset === undefined) break
      offset = o.next_offset
    }
    assert.deepEqual(got, chunks.map(c => c.id))
    const big = JSON.parse(chunkPage([{ id: "x", text: "나".repeat(5_000) }], undefined, 2_000))
    assert.equal(big.chunks[0].text_truncated, true)
  })
})

test("parse_chunks: 상한을 넘는 문서도 유효한 JSON 과 이어 받을 chunk_offset", async () => {
  await withRoot(async root => {
    const f = join(root, "big.docx")
    const paras: string[] = [p("□ 추진 배경")]
    for (let i = 0; i < 6000; i++) paras.push(p(`설명 문단 ${i}: 서울특별시 광진구 어느길 ${i}번지 시설 점검 결과를 보고합니다`))
    await writeFile(f, await makeDocx(paras.join("")))
    const r = await call("parse_chunks", { file_path: f, granularity: "block" })
    assert.ok(!r.isError, r.text.slice(0, 200))
    const first = JSON.parse(r.text) as { total: number; next_offset?: number; chunks: unknown[] }
    assert.equal(first.total, 6001)
    assert.ok(first.next_offset !== undefined && first.next_offset === first.chunks.length)
    const second = JSON.parse((await call("parse_chunks", { file_path: f, granularity: "block", chunk_offset: first.next_offset })).text) as { offset: number }
    assert.equal(second.offset, first.next_offset)
  })
})
