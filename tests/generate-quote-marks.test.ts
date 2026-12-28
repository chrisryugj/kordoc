/** 마크다운 → HWPX: 빈칸 없는 표지·들여 쓴 줄·겹친 표지도 인용이다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"
import { markdownToHwpx, parse } from "../src/index.js"

const quotes = (md: string) => parseMarkdownToBlocks(md).map(b => [b.type, b.text])

describe("마크다운 인용 표지", () => {
  it("표지 뒤 빈칸이 없어도 인용이다", () => {
    assert.deepEqual(quotes(">하나\n>둘"), [["blockquote", "하나\n둘"]])
    assert.deepEqual(quotes("본문\n>하나\n본문"), [["paragraph", "본문"], ["blockquote", "하나"], ["paragraph", "본문"]])
  })

  it("들여 쓴 인용의 표지가 글에 남지 않는다", () => {
    assert.deepEqual(quotes("  > 하나\n  > 둘\n > 셋"), [["blockquote", "하나\n둘\n셋"]])
  })

  it("겹친 표지는 모두 걷고 한 인용으로 둔다", () => {
    assert.deepEqual(quotes("> 겉\n> > 겹\n>> 겹 둘"), [["blockquote", "겉\n겹\n겹 둘"]])
  })

  it("빈 표지 줄로 시작해도 되고, 가운데 빈 표지 줄은 종전처럼 인용을 가른다", () => {
    assert.deepEqual(quotes(">\n> 하나\n>\n> 둘"), [["blockquote", "하나"], ["blockquote", "둘"]])
  })

  it("이스케이프한 표지와 글 가운데 부등호는 글자다", () => {
    assert.deepEqual(quotes("\\> 글자\n\n가 > 나"), [["paragraph", "\\> 글자"], ["paragraph", "가 > 나"]])
    assert.deepEqual(quotes("> \\> 글자"), [["blockquote", "\\> 글자"]])
    assert.deepEqual(quotes(">= 90점 이상"), [["paragraph", ">= 90점 이상"]])
  })

  it("HWPX 로 만들어 다시 읽어도 표지가 글자로 나오지 않는다", async () => {
    const r = await parse(await markdownToHwpx(">하나\n\n본문\n\n> > 둘"))
    assert.ok(r.success)
    assert.equal(r.markdown.trim(), "> 하나\n\n본문\n\n> 둘")
  })
})
