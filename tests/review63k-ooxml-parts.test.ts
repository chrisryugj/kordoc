/**
 * 63차 리뷰: DOCX 관계가 가리키는 파트 읽기(압축 해제 상한 우회·같은 파트 증폭·깨진 차트 파트)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { CHART_XML, DOCX_CHART_RUN, P, R, REL, WPART, docx } from "./review63k-ooxml-fixtures.js"

const HDR = (t: string) => WPART("hdr", P(R(t)))

test("DOCX 머리글 관계가 word/embeddings·word/media 파트를 가리키면 XML 로 읽지 않는다(압축 해제 사전 검사가 빼고 세는 폴더)", async () => {
  // 종전: 1.9MB DOCX 가 머리글 20개 × 95MB = 1.9GB 를 상한(100MB) 밖에서 풀었다. 같은 파트를 word/ 에 두면 ZIP_BOMB 로 거부된다
  const r = await parse(await docx(P(R("본문")) + '<w:sectPr><w:headerReference w:type="default" r:id="rH0"/><w:footerReference w:type="default" r:id="rH1"/></w:sectPr>',
    `<Relationship Id="rH0" Type="${REL}/header" Target="embeddings/h0.xml"/><Relationship Id="rH1" Type="${REL}/footer" Target="media/f0.xml"/>`,
    { "word/embeddings/h0.xml": HDR("머리글0"), "word/media/f0.xml": HDR("바닥글0") }), { images: false })
  const md = r.markdown ?? ""
  assert.ok(md.includes("본문"))
  assert.ok(!md.includes("머리글0") && !md.includes("바닥글0"), md)
  assert.equal((r.warnings ?? []).filter(w => w.message.includes("그림·개체 폴더")).length, 2)
})

test("DOCX 차트 관계가 word/embeddings 파트를 가리켜도 풀지 않는다(charts)", async () => {
  const r = await parse(await docx(P(R("본문") + DOCX_CHART_RUN("rC0")), `<Relationship Id="rC0" Type="${REL}/chart" Target="embeddings/charts/chart1.xml"/>`,
    { "word/embeddings/charts/chart1.xml": CHART_XML("숨은차트") }), { charts: true })
  assert.ok(!(r.markdown ?? "").includes("숨은차트"), "embeddings 파트를 차트로 풀었다")
})

test("제자리(word/charts·word/header) 파트는 종전대로 읽는다", async () => {
  const r = await parse(await docx(P(R("본문") + DOCX_CHART_RUN("rC0")) + '<w:sectPr><w:headerReference w:type="default" r:id="rH0"/></w:sectPr>',
    `<Relationship Id="rC0" Type="${REL}/chart" Target="charts/chart1.xml"/><Relationship Id="rH0" Type="${REL}/header" Target="header1.xml"/>`,
    { "word/charts/chart1.xml": CHART_XML("보이는차트"), "word/header1.xml": HDR("머리글") }), { charts: true })
  const md = r.markdown ?? ""
  assert.ok(md.includes("보이는차트") && md.includes("머리글"), md)
})
