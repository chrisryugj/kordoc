/**
 * 63차 리뷰: SmartArt(DOCX·PPTX·XLSX 공용 smartArtBlocks, charts 옵션)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { budget } from "./time-budget.js"
import { DOCX_SA_REL, DOCX_SA_RUN, P, R, SA_NODE, docx, smartArtData, timed } from "./review63k-ooxml-fixtures.js"

test("SmartArt 연결 8만 개가 한 부모를 가리킴: 제곱 시간이 아니다", async () => {
  // 종전: 연결마다 자식 배열을 펼쳐 복사했다(리뷰 실측 8만 개 6.4초, 32만 개 117.7초)
  let cx = ""
  for (let i = 0; i < 80000; i++) cx += `<dgm:cxn srcId="D" destId="k${i}"/>`
  const buf = await docx(P(R("앞") + DOCX_SA_RUN), DOCX_SA_REL, { "word/diagrams/data1.xml": smartArtData(SA_NODE("n0", "x"), cx) })
  const [r, ms] = await timed(() => parse(buf, { charts: true }))
  assert.equal(r.success, true)
  assert.ok(ms < budget(2000), `${Math.round(ms)}ms`)
})
