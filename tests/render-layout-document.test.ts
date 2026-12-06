import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx } from "../src/index.js"
import { layoutDocument, renderDocumentToScene } from "../src/render/index.js"

const long = Array.from({ length: 120 }, (_, i) => `${i + 1}번째 문단은 쪽을 여러 장 채우도록 길게 씁니다. 같은 문장을 되풀이해 줄을 늘립니다.`).join("\n\n")

test("layoutDocument: 한 번 조판한 결과에서 아무 쪽이나 꺼내도 renderDocumentToScene 과 같은 SVG", async () => {
  const hwpx = Buffer.from(await markdownToHwpx(long))
  const doc = await layoutDocument(hwpx)
  const n = doc.scene.pages.length
  assert.ok(n >= 3, `여러 쪽이어야 한다 (${n}쪽)`)
  for (const page of [1, 2, n]) {
    const once = await renderDocumentToScene(hwpx, { pages: [page] })
    assert.equal(doc.pageSvg(page), once.pageSvgs.get(page))
  }
  assert.equal(doc.scene.pages.length, (await renderDocumentToScene(hwpx)).scene.pages.length)
  assert.equal(doc.pageSvg(0), undefined)
  assert.equal(doc.pageSvg(n + 1), undefined)
  assert.equal(doc.pageSvg(1.5), undefined)
})
