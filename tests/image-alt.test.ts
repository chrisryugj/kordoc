/** 그림 대체 텍스트(IR 그림 블록 alt, imageAlt 옵션)의 마크다운·HTML 표 칸 렌더 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { blocksToMarkdown } from "../src/index.js"
import type { IRBlock } from "../src/types.js"

const URL_ = "https://example.com/a"

describe("그림 대체 텍스트 렌더", () => {
  it("표 밖 — 그림 바로 다음 줄에 *그림: 설명*, QR 값은 그 뒤", () => {
    const md = blocksToMarkdown([{ type: "image", text: "image_001.png", alt: "인지질 이중층", qr: [URL_] }])
    assert.ok(md.includes(`![image](image_001.png)\n*그림: 인지질 이중층*\n<${URL_}>`), md)
  })

  it("alt 가 없으면 종전과 같다", () => {
    assert.equal(blocksToMarkdown([{ type: "image", text: "image_001.png" }]).trim(), "![image](image_001.png)")
  })

  it("표 칸 — GFM 은 <br>*그림: 설명*, HTML 표는 alt=\"image\" 를 두고 <br><em>그림: 설명</em>", () => {
    const image: IRBlock = { type: "image", text: "image_001.png", alt: "세포 <막> 그림" }
    const table = (rows: number): IRBlock => ({ type: "table", table: { rows, cols: 2, hasHeader: false, cells: [
      [{ text: "안내", colSpan: 1, rowSpan: 1 }, { text: "", colSpan: 1, rowSpan: 1, blocks: [image] }],
      ...(rows > 1 ? [[{ text: "가", colSpan: 2, rowSpan: 1 }, { text: "", colSpan: 0, rowSpan: 0 }]] : []),
    ] } })
    const gfm = blocksToMarkdown([table(1)], { tableFormat: "gfm" })
    assert.ok(gfm.includes("![image](image_001.png)<br>*그림: 세포 <막> 그림* |"), gfm)
    const html = blocksToMarkdown([table(2)])
    assert.ok(html.includes(`<img src="image_001.png" alt="image"><br><em>그림: 세포 &lt;막&gt; 그림</em>`), html)
  })
})
