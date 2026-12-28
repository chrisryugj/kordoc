/** 마크다운 → HWPX: 목록·인용 안에 들여 쓴 코드 블록 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"
import { markdownToHwpx, parse } from "../src/index.js"
import { budget } from "./time-budget.js"

const blocks = (md: string) => parseMarkdownToBlocks(md).map(b => [b.type, b.text])

describe("들여 쓴 코드 블록", () => {
  it("목록 아래 네 칸이나 탭으로 들여 쓴 블록: 들여쓰기만 빼고 코드로 읽는다", () => {
    for (const pad of ["    ", "      ", "\t"])
      assert.deepEqual(blocks(`- 항목\n\n${pad}\`\`\`js\n${pad}if (a) {\n${pad}  b[1]\n${pad}}\n${pad}\`\`\`\n- 다음`),
        [["list_item", "항목"], ["code_block", "if (a) {\n  b[1]\n}"], ["list_item", "다음"]], JSON.stringify(pad))
  })

  it("인용 안의 블록도 코드로 읽고 앞뒤 인용 글은 나눈다", () => {
    assert.deepEqual(blocks("> 앞\n> ```\n>   a = 1\n>\n> b\n> ```\n> 뒤"),
      [["blockquote", "앞"], ["code_block", "  a = 1\n\nb"], ["blockquote", "뒤"]])
  })

  it("닫는 줄이 없으면 뒤 글을 삼키지 않고 종전처럼 글로 둔다", () => {
    assert.deepEqual(blocks("- 항목\n\n    ```js\n\n본문"), [["list_item", "항목"], ["paragraph", "```js"], ["paragraph", "본문"]])
    assert.deepEqual(blocks("> ```\n> 글"), [["blockquote", "```\n글"]])
  })

  it("HWPX 에 표지가 글자로 찍히지 않고, 표지가 많아도 글 길이에 비례한다", async () => {
    const r = await parse(await markdownToHwpx("1. 설치\n\n    ```bash\n    npm i <!-- 남김 -->\n    ```\n\n2. 실행"))
    assert.ok(r.success)
    assert.match(r.markdown, /npm i <!-- 남김 -->/)
    assert.doesNotMatch(r.markdown, /```bash|\\`/)
    const t = performance.now()
    parseMarkdownToBlocks("    ```a\n본문\n    ~~~b\n".repeat(3) + "    ````x\n본문\n".repeat(50_000))
    parseMarkdownToBlocks(Array.from({ length: 60_000 }, (_, i) => i % 2 ? "    본문" : "    ~~~~ 가").join("\n") + "\n    ```js")
    assert.ok(performance.now() - t < budget(4000))
  })
})
