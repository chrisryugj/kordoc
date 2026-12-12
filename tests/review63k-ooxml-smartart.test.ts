/**
 * 63차 리뷰: SmartArt(DOCX·PPTX·XLSX 공용 smartArtBlocks, charts 옵션)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { budget } from "./time-budget.js"
import { DOCX_SA_REL, DOCX_SA_RUN, P, R, SA_NODE, docx, smartArtData, timed } from "./review63k-ooxml-fixtures.js"

test("SmartArt 3단 조직도: 셋째 단 노드 글이 제 자리에 남는다", async () => {
  const nodes = SA_NODE("a", "원장") + SA_NODE("b1", "기획실") + SA_NODE("b2", "총무과") + SA_NODE("c1", "예산팀") + SA_NODE("c2", "인사팀")
  const cx = '<dgm:cxn srcId="D" destId="a"/><dgm:cxn srcId="a" destId="b1" srcOrd="0"/><dgm:cxn srcId="a" destId="b2" srcOrd="1"/><dgm:cxn srcId="b1" destId="c1"/><dgm:cxn srcId="b2" destId="c2"/>'
  const r = await parse(await docx(P(R("조직")) + P(DOCX_SA_RUN), DOCX_SA_REL, { "word/diagrams/data1.xml": smartArtData(nodes, cx) }), { charts: true })
  assert.equal(r.success, true)
  assert.ok((r.markdown ?? "").includes("- 원장\n  - 기획실\n    - 예산팀\n  - 총무과\n    - 인사팀"), JSON.stringify(r.markdown))
})

test("SmartArt 연결 8만 개가 한 부모를 가리킴: 제곱 시간이 아니다", async () => {
  // 종전: 연결마다 자식 배열을 펼쳐 복사했다(리뷰 실측 8만 개 6.4초, 32만 개 117.7초)
  let cx = ""
  for (let i = 0; i < 80000; i++) cx += `<dgm:cxn srcId="D" destId="k${i}"/>`
  const buf = await docx(P(R("앞") + DOCX_SA_RUN), DOCX_SA_REL, { "word/diagrams/data1.xml": smartArtData(SA_NODE("n0", "x"), cx) })
  const [r, ms] = await timed(() => parse(buf, { charts: true }))
  assert.equal(r.success, true)
  assert.ok(ms < budget(2000), `${Math.round(ms)}ms`)
})
