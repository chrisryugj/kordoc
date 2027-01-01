/** 마크다운 → HWPX: 띄어 쓴 구분선 "* * *"·"- - -"·"_ _ _"(CommonMark 4.1)도 "---" 와 같은 가로줄이다 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parse } from "../src/index.js"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"
import { budget, stopwatch } from "./time-budget.js"

const types = (md: string) => parseMarkdownToBlocks(md).map(b => b.type)
async function back(md: string): Promise<string> {
  const r = await parse(Buffer.from(await markdownToHwpx(md)))
  assert.ok(r.success)
  return r.markdown
}

describe("띄어 쓴 구분선", () => {
  it("--- 로 적은 원고와 같은 문서가 된다", async () => {
    const plain = await back("앞 글\n\n---\n\n뒤 글")
    for (const rule of ["* * *", "- - -", "_ _ _", "*  *  *  *", "-\t-\t-", "   * * *  ", "** * **"]) assert.equal(await back(`앞 글\n\n${rule}\n\n뒤 글`), plain, rule)
  })

  it("글 바로 아래에 와도 가로줄이고, 제목 밑줄이 되지 않는다", () => {
    assert.deepEqual(types("앞 글\n* * *\n뒤 글"), ["paragraph", "hr", "paragraph"])
    assert.deepEqual(types("앞 글\n- - -\n뒤 글"), ["paragraph", "hr", "paragraph"])
  })

  it("줄을 넘는 굵게가 구분선을 건너 이어지지 않는다", () => {
    assert.deepEqual(parseMarkdownToBlocks("**앞\n* * *\n뒤**").map(b => b.text), ["**앞", undefined, "뒤**"])
  })

  it("부호가 둘뿐이거나 글·다른 부호가 섞인 줄, 이어지는 글로 들여 쓴 줄은 그대로다", () => {
    for (const line of ["* * 가", "- - 가", "* - *", "- - - 가"]) assert.ok(!types(line).includes("hr"), line)
    assert.ok(!types("- 항목\n\n      * * *").includes("hr"))
    assert.deepEqual(types("- 가\n- 나\n- 다"), ["list_item", "list_item", "list_item"])
  })

  it("부호와 빈칸이 아주 긴 줄도 바로 판정한다", () => {
    const took = stopwatch()
    parseMarkdownToBlocks(`${"* ".repeat(50_000)}가`)
    parseMarkdownToBlocks(`* *${" ".repeat(100_000)}가`)
    assert.ok(took() < budget(3_000))
  })
})
