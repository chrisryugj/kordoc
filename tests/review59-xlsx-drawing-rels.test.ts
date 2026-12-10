/**
 * 59차 리뷰: XLSX 도형 글(sheetShapeTexts)·칸 메모(sheetComments)·차트(sheetChartBlocks)는 시트 관계마다 대상 파트를 다시 풀어
 * 읽고, 도형 글은 시트 표 글자 예산(1,600만 자)에도 들지 않았다. 시트 관계 400개가 10만 자 도형 파트 하나를 가리키는 3.6KB XLSX 가
 * 마크다운 4,000만 자(RSS 918MB). 경고도 없었다. 이제 파트 경로로 한 번만 읽고 뒤 관계는 PARTIAL_PARSE, 도형 글은 예산에 든다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { sheetShapeTexts } from "../src/xlsx/sheet-charts.js"

const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const RELS = (body: string) => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`
const DR = 'xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const C = `xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`
const CHART = `<c:chartSpace ${C}><c:chart><c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>민원</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:barDir val="col"/>`
  + `<c:ser><c:idx val="0"/><c:cat><c:strRef><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>2025년</c:v></c:pt></c:strCache></c:strRef></c:cat>`
  + `<c:val><c:numRef><c:numCache><c:ptCount val="1"/><c:pt idx="0"><c:v>12</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`

/** 시트 관계 n 개가 모두 같은 kind 파트(글 L 자)를 가리킨다. chart 면 그리기 파트의 차트 틀 n 개도 같은 차트를 가리킨다 */
async function xlsx(L: number, n: number, kind: "drawing" | "comments" | "chart"): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  zip.file("xl/worksheets/sheet1.xml", `<worksheet ${NS}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>본문</t></is></c></row></sheetData></worksheet>`)
  let rels = ""
  for (let k = 0; k < n; k++) {
    rels += kind === "comments"
      ? `<Relationship Id="rIdC${k}" Type="${REL}/comments" Target="../comments1.xml"/>`
      : `<Relationship Id="rIdD${k}" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/>`
  }
  zip.file("xl/worksheets/_rels/sheet1.xml.rels", RELS(rels))
  if (kind === "drawing") {
    zip.file("xl/drawings/drawing1.xml", `<xdr:wsDr ${DR}><xdr:twoCellAnchor><xdr:sp><xdr:txBody><a:p><a:r><a:t>${"가".repeat(L)}</a:t></a:r></a:p></xdr:txBody></xdr:sp></xdr:twoCellAnchor></xdr:wsDr>`)
  } else if (kind === "chart") {
    const frames = Array.from({ length: n }, () => `<xdr:twoCellAnchor><xdr:graphicFrame><a:graphic><a:graphicData><c:chart r:id="rIdX"/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:twoCellAnchor>`).join("")
    zip.file("xl/drawings/drawing1.xml", `<xdr:wsDr ${DR}>${frames}</xdr:wsDr>`)
    zip.file("xl/drawings/_rels/drawing1.xml.rels", RELS(`<Relationship Id="rIdX" Type="${REL}/chart" Target="../charts/chart1.xml"/>`))
    zip.file("xl/charts/chart1.xml", CHART)
  } else {
    zip.file("xl/comments1.xml", `<comments ${NS}><authors><author>a</author></authors><commentList><comment ref="A1" authorId="0"><text><r><t>${"가".repeat(L)}</t></r></text></comment></commentList></comments>`)
  }
  zip.file("xl/workbook.xml", `<workbook ${NS}><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`)
  zip.file("xl/_rels/workbook.xml.rels", RELS(`<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>`))
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}

const partial = (r: { warnings?: Array<{ code: string; message: string }> }) => (r.warnings ?? []).some(w => w.code === "PARTIAL_PARSE" && /다시 읽지 않았습니다/.test(w.message))

test("시트 관계 여럿이 같은 도형 파트를 가리켜도 도형 글을 한 번만 내고 PARTIAL_PARSE 를 낸다", async () => {
  const r = await parse(await xlsx(10_000, 100, "drawing"))
  assert.ok(r.success)
  // 고치기 전: 마크다운 100만 자(도형 글 1만 자 × 100), 경고 없음
  assert.ok(r.markdown.length < 20_000, `마크다운 ${r.markdown.length.toLocaleString()}자`)
  assert.equal(r.markdown.split("가".repeat(10_000)).length - 1, 1)
  assert.ok(partial(r))
  // charts 를 켜도 같은 관계를 두 번 세지 않는다(차트 찾기·도형 글 읽기가 같은 그리기 파트를 읽는다)
  const c = await parse(await xlsx(10, 100, "drawing"), { charts: true })
  assert.ok((c.warnings ?? []).some(w => /관계 99개/.test(w.message)), JSON.stringify(c.warnings))
})

test("시트 관계 여럿이 같은 메모 파트를 가리켜도 메모를 한 번만 낸다", async () => {
  const r = await parse(await xlsx(1_000, 100, "comments"))
  assert.ok(r.success)
  // 고치기 전: 같은 메모 100개
  assert.equal(r.memos?.length, 1)
  assert.ok(partial(r))
})

test("charts: 시트 관계·차트 틀 여럿이 같은 그리기·차트 파트를 가리켜도 차트를 한 번만 낸다", async () => {
  const r = await parse(await xlsx(0, 50, "chart"), { charts: true })
  assert.ok(r.success)
  // 고치기 전: 관계 50 × 차트 틀 50 = 차트 표 2,500개
  assert.equal(r.markdown.split("차트: 민원").length - 1, 1)
  assert.ok(partial(r))
})

test("도형 글도 시트 표 글자 예산에 든다: 넘는 도형 글부터 뺀다", async () => {
  const zip = new JSZip()
  zip.file("xl/worksheets/_rels/sheet1.xml.rels", RELS(`<Relationship Id="rId1" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/>`))
  const sp = (t: string) => `<xdr:twoCellAnchor><xdr:sp><xdr:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></xdr:txBody></xdr:sp></xdr:twoCellAnchor>`
  zip.file("xl/drawings/drawing1.xml", `<xdr:wsDr ${DR}>${sp("가나다")}${sp("라마바사")}${sp("아")}</xdr:wsDr>`)
  const budget = { left: 5 }
  assert.deepEqual(await sheetShapeTexts(zip, "xl/worksheets/sheet1.xml", undefined, budget), ["가나다"])
  assert.equal(budget.left, 0)
  assert.equal((budget as { shapeCut?: number }).shapeCut, 2)
})
