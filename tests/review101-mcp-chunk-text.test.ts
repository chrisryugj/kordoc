// 101차: parse_chunks 청크 하나가 응답 상한을 넘으면 글을 줄여 싣는데, 줄일 길이를 JSON 길이로 계산해 줄바꿈이 많은 청크(제목 없는
// 긴 문서)는 글이 빈 채로 왔다. 실문서 hwp5/big_file.hwp: 글 245만 자인 청크 하나가 text "" 로 답했다
import { test } from "node:test"
import assert from "node:assert/strict"
import { chunkPage } from "../src/mcp/tools-parse.js"

test("상한보다 큰 청크: 줄바꿈·따옴표가 많아도 상한 안에 드는 만큼 글을 싣는다", () => {
  for (const line of ["짧은 줄\n\n", '"인용"\\\t', "가나다라마바사"]) {
    const text = line.repeat(20_000)
    const s = chunkPage([{ id: "c1", text }, { id: "c2", text: "뒤" }], undefined, 20_000)
    assert.ok(s.length <= 20_000, String(s.length))
    const page = JSON.parse(s) as { next_offset?: number; chunks: Array<{ text: string; text_truncated?: boolean }> }
    assert.equal(page.chunks[0].text_truncated, true)
    assert.ok(text.startsWith(page.chunks[0].text))
    // 종전: 이스케이프가 상한보다 많으면 글이 "" 였다. 상한을 거의 채워야 한다
    assert.ok(s.length > 19_900, `${JSON.stringify(line)}: 응답 ${s.length}자, 글 ${page.chunks[0].text.length}자`)
    assert.equal(page.next_offset, 1)
  }
})
