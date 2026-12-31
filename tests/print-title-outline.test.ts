/** PDF: 제목 줄로 책갈피를 만들고 문서 정보에 제목을 적는다 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { markdownToPdf, renderHtml } from "../src/index.js"
import { findChromiumPath } from "../src/print/renderer.js"

const title = (md: string, t?: string): string | undefined => /<title>(.*?)<\/title>/s.exec(renderHtml(md, { title: t }))?.[1]

describe("renderHtml 의 <title>", () => {
  it("첫 제목 줄을 글로 적는다", () => {
    assert.equal(title("앞 글\n\n## **2026년** 업무 `계획`\n\n# 다음"), "2026년 업무 계획")
    assert.equal(title("# 물가 A&B <지수>"), "물가 A&amp;B &lt;지수&gt;")
  })

  it("title 옵션이 먼저고, 제목이 없으면 적지 않는다", () => {
    assert.equal(title("# 본문 제목", "보고서 </title><b>"), "보고서 &lt;/title&gt;&lt;b&gt;")
    assert.equal(title("글뿐"), undefined)
    assert.equal(title("# 본문 제목", ""), undefined)
  })
})

describe("markdownToPdf 의 책갈피", { skip: !findChromiumPath() && !process.env.PUPPETEER_EXECUTABLE_PATH }, () => {
  it("제목 수준대로 겹친 책갈피와 문서 제목이 든다", async () => {
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs")
    const doc = await getDocument({ data: new Uint8Array(await markdownToPdf("# 업무 계획\n\n## 추진 배경\n\n글\n\n## 추진 일정\n\n### 상반기\n\n글")), useSystemFonts: true }).promise
    try {
      type Node = { title: string; items: Node[] }
      const tree = (ns: Node[]): unknown[] => ns.map(n => n.items.length ? [n.title, tree(n.items)] : n.title)
      assert.deepEqual(tree(await doc.getOutline() as Node[]), [["업무 계획", ["추진 배경", ["추진 일정", ["상반기"]]]]])
      assert.equal(((await doc.getMetadata()).info as { Title?: string }).Title, "업무 계획")
    } finally {
      await doc.destroy()
    }
  })

  it("제목 줄이 없는 원고도 PDF 가 된다", async () => {
    assert.equal((await markdownToPdf("글뿐")).subarray(0, 4).toString(), "%PDF")
  })
})
