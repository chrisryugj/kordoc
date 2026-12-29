/** 마크다운 → HWPX·PDF(renderHtml): 주소가 아닌 괄호 글, 할 일 상자, 끝 칸이 빈 표 줄 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parse, renderHtml } from "../src/index.js"
import { parseMarkdownToBlocks } from "../src/hwpx/md-runs.js"

const body = (md: string) => /<body>([\s\S]*)<\/body>/.exec(renderHtml(md))![1].trim()
async function text(md: string, options?: Parameters<typeof markdownToHwpx>[1]): Promise<string> {
  const r = await parse(await markdownToHwpx(md, options))
  assert.ok(r.success)
  return r.markdown.replace(/\\/g, "").trim()
}

describe("대괄호 뒤 괄호 글", () => {
  const notes = ["[추진계획](안) 보고", "[오늘의 주요 일정](25일·화)", "[결과](2026. 12. 29.) 참고", "[시행](案)", "[단가](※)"]

  it("주소일 수 없으면 글자로 남긴다", async () => {
    for (const md of notes) {
      assert.equal((await text(`가\n\n${md}\n\n나`)).split("\n\n")[1], md)
      assert.ok((await text(`가\n\n${md}\n\n나`, { gongmun: { preset: "보고서" } })).includes(md), md)
    }
  })

  it("두 줄에 걸쳐도 남긴다", async () => {
    assert.equal(await text("앞 [추진계획\n수립](안) 보고"), "앞 [추진계획\n\n수립](안) 보고")
  })

  it("PDF 에도 남긴다", () => {
    for (const md of notes) assert.equal(body(md), `<p>${md}</p>`)
  })

  it("상대 주소와 앵커는 전처럼 링크로 읽는다", async () => {
    assert.equal(await text("[안내](docs/a.md)·[붙임](../붙임)·[그림](./1) 참고"), "안내·붙임·그림 참고")
    assert.equal(await text("[개요](#개요) 참고"), "[개요](#개요) 참고")
    assert.match(body("[안내](docs/a.md) 참고"), /<a href="docs\/a\.md">안내<\/a>/)
    assert.match(body("[개요](#개요) 참고"), /<a href="#/)
  })
})

describe("할 일 상자", () => {
  it("PDF 도 HWPX 와 같은 글자로 낸다", async () => {
    const md = "- [ ] 접수\n- [x] **검토**\n- [ ] 예 [ ] 아니오\n- \\[ \\] 글자"
    assert.deepEqual([...body(md).matchAll(/<li>(.*)<\/li>/g)].map(m => m[1]), ["☐ 접수", "☑ <strong>검토</strong>", "[ ] 예 [ ] 아니오", "[ ] 글자"])
    assert.equal(await text(md), "- ☐ 접수\n\n- ☑ **검토**\n\n- [ ] 예 [ ] 아니오\n\n- [ ] 글자")
  })

  it("목록 밖의 대괄호는 그대로다", () => {
    assert.equal(body("[ ] 문단"), "<p>[ ] 문단</p>")
  })
})

describe("바깥 | 없는 표의 빈 끝 칸", () => {
  it("빈칸을 채우게 둔 줄도 표의 줄이다", () => {
    const blocks = parseMarkdownToBlocks("항목 | 값\n--- | ---\n주소 | \n전화번호 |\n성명 | 박누리\n아래 문단")
    assert.deepEqual(blocks.map(b => b.type), ["table", "paragraph"])
    assert.deepEqual(blocks[0].rows, [["항목", "값"], ["주소"], ["전화번호"], ["성명", "박누리"]])
  })

  it("만든 문서의 빈칸을 채울 수 있다", async () => {
    assert.equal(await text("항목 | 값\n--- | ---\n주소 | \n성명 | 박누리"), "| 항목 | 값 |\n| --- | --- |\n| 주소 |  |\n| 성명 | 박누리 |")
  })
})
