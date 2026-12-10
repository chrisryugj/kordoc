/**
 * 58차 리뷰: pptxOrder "position" 의 hasContent 가 그룹 겹마다 아래 모든 도형(문단까지)을 다시 훑어 겹 수 × 도형 글이었다
 * (읽는 순서 자르기 예산 밖). 도형마다 한 번만 판정하고, 자르지 않을 겹(도형 MAX_ORDERED_SHAPES 초과)은 판정을 멈춘다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { XFRM, pptx, shape, slide } from "./review58-pptx.js"

const empty = `<p:sp><p:nvSpPr><p:cNvPr id="9" name="e"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${XFRM}</p:spPr></p:sp>`
const group = (inner: string) => `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="5" name="g"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr>${XFRM}</p:grpSpPr>${inner}</p:grpSp>`

/** 그룹 d 겹, 겹마다 [안쪽 그룹, 빈 도형], 맨 안쪽 도형 하나에 공백뿐인 문단 e 개 */
function deepGroups(d: number, e: number): Promise<ArrayBuffer> {
  let tree = shape(3, "<a:p><a:r><a:t> </a:t></a:r></a:p>".repeat(e)) + empty
  for (let k = 0; k < d; k++) tree = group(tree) + empty
  return pptx(slide(tree))
}

test("position 순서가 그룹 겹마다 아래 도형 글을 다시 훑지 않는다(겹 100 × 문단 5만에서 저장 순서의 3배 아래)", async () => {
  const buf = await deepGroups(100, 50_000)
  await parse(buf) // 데우기
  await parse(buf, { pptxOrder: "position" })
  let t = performance.now()
  assert.ok((await parse(buf)).success)
  const xml = performance.now() - t
  t = performance.now()
  assert.ok((await parse(buf, { pptxOrder: "position" })).success)
  const position = performance.now() - t
  assert.ok(position < xml * 3, `저장 순서 ${xml.toFixed(0)}ms, 위치 순서 ${position.toFixed(0)}ms (${(position / xml).toFixed(1)}배)`)
})

test("위치 순서 결과는 그대로: 글 없는 도형은 뒤, 겹 안은 위치 순서, 제목은 맨 앞", async () => {
  const at = (id: number, y: number, text: string, ph?: string) =>
    `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="s${id}"/><p:cNvSpPr/><p:nvPr>${ph ? `<p:ph type="${ph}"/>` : ""}</p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="${y}"/><a:ext cx="100" cy="10"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp>`
  const inner = group(at(6, 50, "그룹 아래") + empty + at(7, 0, "그룹 위"))
  const buf = await pptx(slide(at(2, 300, "맨 아래") + inner + at(3, 200, "가운데") + at(4, 900, "제목", "title")))
  const r = await parse(buf, { pptxOrder: "position" })
  assert.ok(r.success)
  assert.deepEqual(r.blocks.map(b => b.text), ["제목", "그룹 위", "그룹 아래", "가운데", "맨 아래"])
})
