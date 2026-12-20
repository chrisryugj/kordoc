import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { budget } from "./time-budget.js"

const NS = "urn:oasis:names:tc:opendocument:xmlns:"
const ns = `xmlns:o="${NS}office:1.0" xmlns:t="${NS}text:1.0" xmlns:g="${NS}table:1.0" xmlns:d="${NS}drawing:1.0" xmlns:c="${NS}chart:1.0" xmlns:l="http://www.w3.org/1999/xlink"`
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a2f6e5d10000000049454e44ae426082", "hex")

const row = (...cells: Array<string | number>) => `<g:table-row>${cells.map(v => typeof v === "number"
  ? `<g:table-cell o:value-type="float" o:value="${v}"><t:p>${v}</t:p></g:table-cell>`
  : `<g:table-cell o:value-type="string"><t:p>${v}</t:p></g:table-cell>`).join("")}</g:table-row>`

/** LibreOffice 꼴 차트 개체: 자체 표 local-table + 계열 범위 */
function chartXml(opts: { cls?: string; title?: string; plot?: string; rows?: string } = {}): string {
  const plot = opts.plot ?? `<c:axis c:dimension="x"><c:categories g:cell-range-address="local-table.$A$2:.$A$4"/></c:axis><c:axis c:dimension="y"/>
    <c:series c:values-cell-range-address="local-table.$B$2:.$B$4" c:label-cell-address="local-table.$B$1"/>
    <c:series c:values-cell-range-address="local-table.$C$2:.$C$4" c:label-cell-address="local-table.$C$1" c:class="chart:line"/>`
  const rows = opts.rows ?? `<g:table-header-rows>${row("", "매출", "비용")}</g:table-header-rows><g:table-rows>${row("1분기", 10, 4.5)}${row("2분기", 12.25, 5)}${row("3분기", 0.1 + 0.2, 6)}</g:table-rows>`
  return `<o:document-content ${ns}><o:body><o:chart><c:chart c:class="${opts.cls ?? "chart:bar"}">${opts.title === undefined ? "" : `<c:title><t:p>${opts.title}</t:p></c:title>`}
    <c:plot-area>${plot}</c:plot-area>
    <g:table g:name="local-table"><g:table-header-columns><g:table-column/></g:table-header-columns><g:table-columns><g:table-column g:number-columns-repeated="2"/></g:table-columns>${rows}</g:table>
  </c:chart></o:chart></o:body></o:document-content>`
}

const frame = (obj = "./Object 1", img = "./ObjectReplacements/Object 1") => `<d:frame><d:object l:href="${obj}"/><d:image l:href="${img}"/></d:frame>`

async function archive(body: string, parts: Record<string, Buffer | string>): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", `<o:document-content ${ns} o:version="1.3"><o:body><o:text>${body}</o:text></o:body></o:document-content>`)
  for (const [name, data] of Object.entries(parts)) zip.file(name, data)
  return zip.generateAsync({ type: "arraybuffer" })
}

async function ok(file: ArrayBuffer, options?: Parameters<typeof parse>[1]) {
  const parsed = await parse(file, options)
  if (!parsed.success) assert.fail(parsed.error)
  return parsed
}

describe("ODT 차트 (charts)", () => {
  it("차트 개체의 자체 표를 범위대로 캡션 달린 표로 낸다", async () => {
    const file = await archive(`<t:p>앞</t:p><t:p>${frame()}</t:p><t:p>뒤</t:p>`, {
      "Object 1/content.xml": chartXml({ title: "분기 실적" }), "ObjectReplacements/Object 1": PNG,
    })
    const parsed = await ok(file, { charts: true })
    const t = parsed.blocks.find(b => b.type === "table")!.table!
    assert.equal(t.caption, "차트: 분기 실적 (세로 막대형·꺾은선형)")
    assert.deepEqual(t.cells.map(r => r.map(c => c.text)), [["항목", "매출", "비용"], ["1분기", "10", "4.5"], ["2분기", "12.25", "5"], ["3분기", "0.3", "6"]])
    assert.deepEqual(parsed.blocks.map(b => b.type), ["paragraph", "table", "paragraph"])
    // 차트를 표로 냈으니 미리보기 그림은 내지 않는다
    assert.equal(parsed.images, undefined)
  })

  it("옵션을 끄면 차트 대신 미리보기 그림을 내고(종전과 같이 대체 표현), layoutTables keep 도 내지 않는다", async () => {
    const file = await archive(frame(), { "Object 1/content.xml": chartXml(), "ObjectReplacements/Object 1": PNG })
    const off = await ok(file)
    assert.deepEqual(off.blocks.map(b => [b.type, b.text]), [["image", "image_001.png"]])
    const keep = await ok(file, { charts: true, layoutTables: "keep" })
    assert.ok(!keep.blocks.some(b => b.type === "table"))
  })

  it("범위가 없으면 첫 행을 계열 이름, 첫 열을 항목으로 보고, 행으로 놓인 계열·반복 칸도 읽는다", async () => {
    const plain = await ok(await archive(frame(), { "Object 1/content.xml": chartXml({ cls: "chart:circle", plot: "" }) }), { charts: true })
    const t1 = plain.blocks[0].table!
    assert.equal(t1.caption, "차트 (원형)")
    assert.deepEqual(t1.cells[0].map(c => c.text), ["항목", "매출", "비용"])
    assert.equal(t1.cells.length, 4)

    // 계열이 행: 이름은 A 열, 값은 B~D 열, 항목은 1행
    const byRow = chartXml({
      plot: `<c:axis c:dimension="x"><c:categories g:cell-range-address="local-table.$B$1:.$D$1"/></c:axis>
        <c:series c:values-cell-range-address="'local-table'.$B$2:'local-table'.$D$2" c:label-cell-address="local-table.$A$2"/>`,
      rows: `${row("", "가", "나", "다")}<g:table-row><g:table-cell><t:p>합계</t:p></g:table-cell><g:table-cell o:value-type="float" o:value="7" g:number-columns-repeated="3"/></g:table-row>`,
    })
    const rows = await ok(await archive(frame(), { "Object 1/content.xml": byRow }), { charts: true })
    assert.deepEqual(rows.blocks[0].table!.cells.map(r => r.map(c => c.text)), [["항목", "합계"], ["가", "7"], ["나", "7"], ["다", "7"]])
  })

  it("차트가 아닌 개체·깨진 개체는 표로 내지 않고 다음 대체 표현으로, 같은 개체는 한 번만 읽는다", async () => {
    const formula = `<o:document-content ${ns}><o:body><o:formula/></o:body></o:document-content>`
    const file = await archive(frame("./Object 2", "Pictures/a.png") + frame("./Object 3", "Pictures/a.png") + frame() + frame(), {
      "Object 2/content.xml": formula, "Object 3/content.xml": "<깨진", "Pictures/a.png": PNG, "Object 1/content.xml": chartXml(),
    })
    const parsed = await ok(file, { charts: true })
    assert.deepEqual(parsed.blocks.map(b => b.type), ["image", "image", "table", "table"])
    assert.ok(parsed.warnings?.some(w => w.code === "MALFORMED_XML" && w.message.includes("Object 3")))
  })

  it("막대 방향·3차원은 그림 영역 스타일(chart:vertical·chart:three-dimensional)로 DrawingML 차트와 같은 낱말로 단다", async () => {
    const styled = (props: string) => chartXml({ title: "t" })
      .replace("<o:body>", `<o:automatic-styles><s:style s:name="pa" s:family="chart"><s:chart-properties ${props}/></s:style></o:automatic-styles><o:body>`)
      .replace("<c:plot-area>", `<c:plot-area c:style-name="pa">`)
      .replace(`<o:document-content ${ns}>`, `<o:document-content ${ns} xmlns:s="${NS}style:1.0">`)
    const caption = async (xml: string) => (await ok(await archive(frame(), { "Object 1/content.xml": xml }), { charts: true })).blocks[0].table!.caption
    assert.equal(await caption(chartXml({ title: "t" })), "차트: t (세로 막대형·꺾은선형)")
    assert.equal(await caption(styled(`c:vertical="true"`)), "차트: t (가로 막대형·꺾은선형)")
    assert.equal(await caption(styled(`c:three-dimensional="true"`)), "차트: t (세로 3차원 막대형·3차원 꺾은선형)")
  })

  it("자체 표가 없는 차트(문서 표에 묶인 차트 등)는 빈 칸 표 대신 다음 대체 표현으로", async () => {
    const noTable = chartXml().replace(/<g:table g:name="local-table">[\s\S]*<\/g:table>/, "")
    assert.ok(!noTable.includes("<g:table "))
    const parsed = await ok(await archive(frame(), { "Object 1/content.xml": noTable, "ObjectReplacements/Object 1": PNG }), { charts: true })
    assert.deepEqual(parsed.blocks.map(b => [b.type, b.text]), [["image", "image_001.png"]])
  })

  it("계열 상한 밖 계열은 범위를 펼치지 않는다 (계열 20만 개 × 1만 점이 20억 칸을 훑지 않게)", async () => {
    // 압축하면 50KB 남짓인 개체 하나
    const series = `<c:series c:values-cell-range-address="local-table.$B$1:.$B$10000"/>`.repeat(200_000)
    const file = await archive(frame(), { "Object 1/content.xml": chartXml({ plot: series, rows: row("x", 1) }) })
    const started = performance.now()
    const parsed = await ok(file, { charts: true })
    const elapsed = performance.now() - started
    assert.ok(parsed.warnings?.some(w => w.code === "TRUNCATED_TABLE" && w.message.includes("계열 200000개 가운데 앞 199개")))
    // 고치기 전 이 맥에서 8초 남짓, 고친 뒤 0.5초 안팎. CI Node 20 은 고친 뒤에도 1.9~3.4초라 CI 상한은 budget 으로 넓힌다
    assert.ok(elapsed < budget(3000), `${Math.round(elapsed)}ms`)
  })

  it("차트 글의 $·태그 모양 글자는 본문처럼 이스케이프하고, 행 반복은 점 상한에서 멈춘다", async () => {
    const xml = chartXml({
      title: "$10 &lt;b&gt;", plot: `<c:series c:values-cell-range-address="local-table.$B$2:.$B$60000" c:label-cell-address="local-table.$B$1"/>`,
      rows: `${row("", "값")}<g:table-row g:number-rows-repeated="100000000">${row("x", 1).slice("<g:table-row>".length)}`,
    })
    const parsed = await ok(await archive(frame(), { "Object 1/content.xml": xml }), { charts: true })
    const block = parsed.blocks[0]
    const caption = block.table?.caption ?? block.text ?? ""
    assert.match(caption, /^차트: \\\$10 /)
    assert.ok(parsed.markdown.startsWith("**차트: \\$10 \\<b> (세로 막대형)**"))
    // 값 범위는 6만 행을 가리켜도 점 상한(1만)까지만
    assert.equal(block.table!.rows, 10_001)
  })
})
