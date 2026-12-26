/** DrawingML 차트·SmartArt 읽기 (src/shared/chart-xml.ts) + DOCX·XLSX·PPTX 연결 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { parseChartXml, chartBlock, smartArtBlocks } from "../src/shared/chart-xml.js"
import { blocksToMarkdown, flattenLayoutTables, MAX_TABLE_CELLS, newTableCellBudget } from "../src/table/builder.js"
import { budgetedChartBlocks } from "../src/shared/chart-budget.js"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { registerParseTools } from "../src/mcp/tools-parse.js"

const C = `xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"`
const pts = (vals: string[]) => `<c:ptCount val="${vals.length}"/>` + vals.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")
const ser = (name: string, cats: string[], vals: string[]) =>
  `<c:ser><c:idx val="0"/><c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache>${pts([name])}</c:strCache></c:strRef></c:tx>`
  + `<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$9</c:f><c:strCache>${pts(cats)}</c:strCache></c:strRef></c:cat>`
  + `<c:val><c:numRef><c:f>Sheet1!$B$2:$B$9</c:f><c:numCache><c:formatCode>General</c:formatCode>${pts(vals)}</c:numCache></c:numRef></c:val></c:ser>`
const xy = (name: string, xs: string[], ys: string[]) => `<c:ser><c:tx><c:v>${name}</c:v></c:tx>`
  + `<c:xVal><c:numRef><c:numCache>${pts(xs)}</c:numCache></c:numRef></c:xVal>`
  + `<c:yVal><c:numRef><c:numCache>${pts(ys)}</c:numCache></c:numRef></c:yVal></c:ser>`
/** x 를 다른 계열과 나눠 쓰지 않는 계열: x 는 j × 100 + i, y 는 i */
const own = (name: string, j: number, n: number) => xy(name, Array.from({ length: n }, (_, i) => String(j * 100 + i)), Array.from({ length: n }, (_, i) => String(i)))
const chartXml = (title: string, plot: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><c:chartSpace ${C}><c:chart>${title}<c:autoTitleDeleted val="0"/><c:plotArea><c:layout/>${plot}</c:plotArea></c:chart></c:chartSpace>`
const richTitle = (t: string) => `<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${t}</a:t></a:r></a:p></c:rich></c:tx></c:title>`
const BAR = chartXml(richTitle("연도별 민원"), `<c:barChart><c:barDir val="col"/>${ser("접수", ["2024년", "2025년"], ["12", "0.52000000000000002"])}${ser("처리", ["2024년", "2025년"], ["10", "3"])}</c:barChart>`)

describe("차트 XML", () => {
  it("제목·종류·항목·계열을 읽고 계열 이름에 수식(c:f)을 섞지 않는다", () => {
    const c = parseChartXml(BAR)!
    assert.equal(c.title, "연도별 민원")
    assert.deepEqual(c.kinds, ["세로 막대형"])
    assert.deepEqual(c.categories, ["2024년", "2025년"])
    assert.deepEqual(c.series, [{ name: "접수", values: ["12", "0.52"] }, { name: "처리", values: ["10", "3"] }])
  })

  it("표 블록: 캡션은 제목과 종류, 첫 열은 항목", () => {
    const md = blocksToMarkdown([chartBlock(parseChartXml(BAR)!)])
    assert.match(md, /\*\*차트: 연도별 민원 \(세로 막대형\)\*\*/)
    assert.match(md, /\| 항목 \| 접수 \| 처리 \|/)
    assert.match(md, /\| 2025년 \| 0\.52 \| 3 \|/)
  })

  it("다단 항목은 바깥 단부터 「 / 」로 잇고 바깥 이름을 묶음 끝까지 이어 쓴다", () => {
    const multi = `<c:ser><c:tx><c:v>인원</c:v></c:tx><c:cat><c:multiLvlStrRef><c:f>x</c:f><c:multiLvlStrCache><c:ptCount val="3"/>`
      + `<c:lvl>${pts(["상반기", "하반기", "상반기"])}</c:lvl><c:lvl><c:ptCount val="3"/><c:pt idx="0"><c:v>2024</c:v></c:pt><c:pt idx="2"><c:v>2025</c:v></c:pt></c:lvl>`
      + `</c:multiLvlStrCache></c:multiLvlStrRef></c:cat><c:val><c:numRef><c:numCache>${pts(["1", "2", "3"])}</c:numCache></c:numRef></c:val></c:ser>`
    const c = parseChartXml(chartXml("", `<c:lineChart>${multi}</c:lineChart>`))!
    assert.deepEqual(c.categories, ["2024 / 상반기", "2024 / 하반기", "2025 / 상반기"])
    assert.equal(c.series[0].name, "인원")
    assert.equal(c.title, undefined)
  })

  it("분산형은 x 값이 항목 열, y 값이 계열", () => {
    const sc = `<c:ser><c:tx><c:v>측정</c:v></c:tx><c:xVal><c:numRef><c:numCache>${pts(["0.7", "1.8"])}</c:numCache></c:numRef></c:xVal>`
      + `<c:yVal><c:numRef><c:numCache>${pts(["2.7", "3.2"])}</c:numCache></c:numRef></c:yVal></c:ser>`
    const c = parseChartXml(chartXml("", `<c:scatterChart>${sc}</c:scatterChart>`))!
    assert.deepEqual(c.kinds, ["분산형"])
    assert.deepEqual(c.categories, ["0.7", "1.8"])
    assert.deepEqual(c.series[0].values, ["2.7", "3.2"])
  })

  it("분산형 계열마다 x 가 다르면 x 값마다 한 행에 맞춰 놓는다", () => {
    const c = parseChartXml(chartXml("", `<c:scatterChart>${xy("가", ["1", "2"], ["10", "20"])}${xy("나", ["2", "3", "3"], ["5", "6", "7"])}</c:scatterChart>`))!
    assert.deepEqual(c.categories, ["1", "2", "3", "3"])
    assert.deepEqual(c.series, [{ name: "가", values: ["10", "20", "", ""] }, { name: "나", values: ["", "5", "6", "7"] }])
  })

  it("분산형 계열들의 x 가 달라 맞춘 표가 빈칸투성이면 x 목록이 같은 계열끼리 표 하나: 측정·예측처럼 x 가 같은 계열은 나란히 남는다", () => {
    // 다섯 조건마다 측정·예측 두 계열이 같은 x 를 쓴다. 이름이 같은 계열도 표가 따로라 섞이지 않는다
    const plot = Array.from({ length: 5 }, (_, j) => own("측정", j, 20) + own("예측", j, 20)).join("")
    const c = parseChartXml(chartXml(richTitle("용해도"), `<c:scatterChart>${plot}</c:scatterChart>`))!
    assert.equal(c.categories.length, 100)  // 항목·값은 종전대로 x 값마다 한 행에 맞춰 둔다
    const blocks = budgetedChartBlocks(c, undefined)
    assert.deepEqual(blocks.map(b => [b.type, b.table?.caption, b.table?.rows, b.table?.cols]), Array(5).fill(["table", "차트: 용해도 (분산형)", 21, 3]))
    const md = blocksToMarkdown(blocks)
    assert.equal(md.match(/^\| 항목 \| 측정 \| 예측 \|$/gm)?.length, 5)
    assert.match(md, /\| 항목 \| 측정 \| 예측 \|\n\| --- \| --- \| --- \|\n\| 200 \| 0 \| 0 \|/)
    assert.doesNotMatch(md, /\|  \|/)
  })

  it("분산형을 나눠도 글자 수가 절반 이하로 줄지 않으면 종전대로 표 하나: 계열이 적거나 계열마다 점이 한둘이면 캡션만 되풀이된다", () => {
    const one = (plot: string, title = "") => budgetedChartBlocks(parseChartXml(chartXml(title, `<c:scatterChart>${plot}</c:scatterChart>`))!, undefined).length
    assert.equal(one(own("가", 0, 20) + own("나", 1, 20) + own("다", 2, 20)), 1)
    assert.equal(one(Array.from({ length: 8 }, (_, j) => own(`계열${j}`, j, 3)).join(""), richTitle("온도별 이산화탄소 용해도 측정 결과와 예측 모델 계산값의 비교 (압력 0.1~10 MPa, 온도 283~323 K 조건)")), 1)
  })

  it("나눠 낸 분산형 표: x 가 없는 계열의 점은 제 순번을 지키고, 점 하나에 이름이 긴 계열의 표도 레이아웃 표로 풀리지 않는다", () => {
    // 가·나는 x 가 없고 y 의 빈 자리가 서로 다르다. 순번을 당기면 가의 셋째 점 30 이 나의 둘째 점 21 과 한 행에 놓인다
    const gap = (name: string, ys: Array<string | null>) => `<c:ser><c:tx><c:v>${name}</c:v></c:tx><c:yVal><c:numRef><c:numCache><c:ptCount val="${ys.length}"/>`
      + `${ys.map((y, i) => y === null ? "" : `<c:pt idx="${i}"><c:v>${y}</c:v></c:pt>`).join("")}</c:numCache></c:numRef></c:yVal></c:ser>`
    const long = "가".repeat(300)
    const plot = gap("가", ["10", null, "30", "40"]) + gap("나", ["11", "21", null, "41"]) + xy(long, ["7"], ["8"]) + Array.from({ length: 10 }, (_, j) => own(`계열${j}`, j + 1, 20)).join("")
    const blocks = budgetedChartBlocks(parseChartXml(chartXml("", `<c:scatterChart>${plot}</c:scatterChart>`))!, undefined)
    assert.equal(blocks.length, 13)
    const md = blocksToMarkdown(blocks)
    assert.match(md, /\| 항목 \| 가 \|\n\| --- \| --- \|\n\| 1 \| 10 \|\n\| 3 \| 30 \|\n\| 4 \| 40 \|/)
    assert.match(md, /\| 항목 \| 나 \|\n\| --- \| --- \|\n\| 1 \| 11 \|\n\| 2 \| 21 \|\n\| 4 \| 41 \|/)
    assert.deepEqual(flattenLayoutTables(blocks).map(b => b.type), Array(13).fill("table"))
  })

  it("나눠 내는 분산형도 칸 예산은 나누기 전 격자로 한 번만 쓴다: 묻는 양이 달라지면 뒤따르는 본문 표가 예산에서 밀린다", () => {
    // 첫 계열은 캐시 자리(ptCount)가 96 이고 점은 하나뿐이다. 빈 자리는 행이 아니다
    const sparse = `<c:ser><c:tx><c:v>계열0</c:v></c:tx><c:xVal><c:numRef><c:numCache><c:ptCount val="96"/><c:pt idx="0"><c:v>5</c:v></c:pt></c:numCache></c:numRef></c:xVal>`
      + `<c:yVal><c:numRef><c:numCache><c:ptCount val="96"/><c:pt idx="0"><c:v>7</c:v></c:pt></c:numCache></c:numRef></c:yVal></c:ser>`
    const c = parseChartXml(chartXml("", `<c:scatterChart>${sparse}${Array.from({ length: 39 }, (_, j) => own(`계열${j + 1}`, j + 1, 30)).join("")}</c:scatterChart>`))!
    // 사본은 계열 자신의 점을 모른다: 나누지 않은 종전 결과
    const whole = newTableCellBudget()
    const aligned = budgetedChartBlocks({ ...c }, whole)
    assert.equal(aligned.length, 1)
    const budget = newTableCellBudget()
    const blocks = budgetedChartBlocks(c, budget)
    assert.deepEqual(blocks.map(b => b.table?.rows), [2, ...Array(39).fill(31)])
    assert.deepEqual([budget.used, budget.refused], [whole.used, 0])
    assert.ok(blocksToMarkdown(blocks).length * 2 < blocksToMarkdown(aligned).length)
    // 예산이 찼으면 종전과 같은 문단이다
    const full = newTableCellBudget()
    full.used = MAX_TABLE_CELLS
    const wholeFull = newTableCellBudget()
    wholeFull.used = MAX_TABLE_CELLS
    assert.deepEqual(budgetedChartBlocks(c, full), budgetedChartBlocks({ ...c }, wholeFull))
    assert.deepEqual([full.used, full.refused], [MAX_TABLE_CELLS, 1])
  })

  it("글 없는 c:title 은 자동 제목: 계열이 하나면 계열 이름", () => {
    const auto = `<c:title><c:overlay val="0"/></c:title>`
    assert.equal(parseChartXml(chartXml(auto, `<c:pieChart>${ser("비율", ["가"], ["1"])}</c:pieChart>`))!.title, "비율")
    assert.equal(parseChartXml(chartXml(auto, `<c:pieChart>${ser("A", ["가"], ["1"])}${ser("B", ["가"], ["2"])}</c:pieChart>`))!.title, undefined)
  })

  it("파일이 적은 ptCount·idx 가 터무니없이 커도 배열을 그만큼 잡지 않는다", () => {
    const huge = chartXml("", `<c:barChart><c:barDir val="col"/><c:ser><c:val><c:numRef><c:numCache><c:ptCount val="50000000"/>`
      + `<c:pt idx="0"><c:v>7</c:v></c:pt><c:pt idx="4294967294"><c:v>9</c:v></c:pt><c:pt idx="1.5"><c:v>3</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart>`)
    const c = parseChartXml(huge)!
    assert.ok(c.series[0].values.length <= 10_000)
    assert.equal(c.series[0].values[0], "7")
    assert.match(blocksToMarkdown([chartBlock(c)]), /\| 1 \| 7 \|/)
  })

  it("계열이 없거나 깨진 XML 은 null", () => {
    assert.equal(parseChartXml(chartXml("", `<c:barChart/>`)), null)
    assert.equal(parseChartXml("<c:chartSpace"), null)
  })
})

const DGM = `xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"`
const node = (id: string, t: string) => `<dgm:pt modelId="${id}"><dgm:prSet/><dgm:spPr/><dgm:t><a:bodyPr/><a:p><a:r><a:t>${t}</a:t></a:r></a:p></dgm:t></dgm:pt>`
const SMART = `<?xml version="1.0"?><dgm:dataModel ${DGM}><dgm:ptLst><dgm:pt modelId="0" type="doc"><dgm:prSet/><dgm:spPr/><dgm:t><a:p/></dgm:t></dgm:pt>`
  + `${node("1", "총괄")}${node("2", "담당")}${node("3", "건축")}${node("4", "전기")}<dgm:pt modelId="9" type="parTrans"><dgm:t><a:p><a:r><a:t>숨은 글</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst>`
  + `<dgm:cxnLst><dgm:cxn modelId="a" srcId="0" destId="2" srcOrd="1"/><dgm:cxn modelId="b" srcId="0" destId="1" srcOrd="0"/>`
  + `<dgm:cxn modelId="c" srcId="2" destId="4" srcOrd="1"/><dgm:cxn modelId="d" srcId="2" destId="3" srcOrd="0"/></dgm:cxnLst></dgm:dataModel>`

describe("SmartArt 데이터", () => {
  it("노드 글을 연결 순서대로 중첩 목록으로, 연결선 점(parTrans)의 글은 뺀다", () => {
    const md = blocksToMarkdown(smartArtBlocks(SMART))
    assert.equal(md.trim(), "- 총괄\n- 담당\n  - 건축\n  - 전기")
  })
})

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const graphic = (rid: string) => `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">`
  + `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${REL}" r:id="${rid}"/></a:graphicData></a:graphic>`

/** 앞 문단 · 차트(mc:AlternateContent Choice·Fallback 둘 다) · 뒤 문단인 DOCX */
function docxWithChart(): JSZip {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`)
  zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`)
  zip.file("word/document.xml", `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>`
    + `<w:p><w:r><w:t>앞 문단</w:t></w:r></w:p>`
    + `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="c14"><w:drawing><wp:inline>${graphic("rId5")}</wp:inline></w:drawing></mc:Choice><mc:Fallback><w:drawing><wp:inline>${graphic("rId5")}</wp:inline></w:drawing></mc:Fallback></mc:AlternateContent></w:r></w:p>`
    + `<w:p><w:r><w:t>뒤 문단</w:t></w:r></w:p></w:body></w:document>`)
  zip.file("word/_rels/document.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId5" Type="${REL}/chart" Target="charts/chart1.xml"/></Relationships>`)
  zip.file("word/charts/chart1.xml", BAR)
  return zip
}

describe("형식별 연결", () => {
  it("DOCX: 문단의 차트를 그 자리에 표로, mc:Fallback 사본은 한 번만", async () => {
    const zip = docxWithChart()
    const r = await parse(await zip.generateAsync({ type: "arraybuffer" }), { charts: true })
    assert.ok(r.success)
    if (!r.success) return
    const md = r.markdown
    assert.equal(md.match(/\*\*차트: 연도별 민원/g)?.length, 1)
    assert.ok(md.indexOf("앞 문단") < md.indexOf("차트: 연도별 민원") && md.indexOf("차트: 연도별 민원") < md.indexOf("뒤 문단"))
    // 원본 표 구조 모드(패치·양식 경로)는 차트를 표로 내지 않는다 — 표 서수가 원본 표와 같아야 한다
    const keep = await parse(await zip.generateAsync({ type: "arraybuffer" }), { layoutTables: "keep", charts: true })
    assert.ok(keep.success && !keep.blocks.some(b => b.type === "table"))
    // 기본(charts 끔)은 출력 불변
    const off = await parse(await zip.generateAsync({ type: "arraybuffer" }))
    assert.ok(off.success && !off.blocks.some(b => b.type === "table"))
  })

  it("DOCX: 표 칸 안 차트는 표 바로 뒤에, 글상자 안 차트는 글상자 글 뒤에 — 한 번씩", async () => {
    const zip = docxWithChart()
    const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"`
    const inline = `<w:r><w:drawing><wp:inline>${graphic("rId5")}</wp:inline></w:drawing></w:r>`
    zip.file("word/document.xml", `<?xml version="1.0"?><w:document ${W}><w:body>`
      + `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>칸 글</w:t></w:r></w:p><w:p>${inline}</w:p></w:tc></w:tr></w:tbl>`
      + `<w:p><w:r><w:t>사이 문단</w:t></w:r></w:p>`
      + `<w:p><w:r><w:drawing><wp:anchor><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>상자 글</w:t></w:r></w:p><w:p>${inline}</w:p></w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>`
      + `</w:body></w:document>`)
    const r = await parse(await zip.generateAsync({ type: "arraybuffer" }), { charts: true })
    assert.ok(r.success)
    if (!r.success) return
    const md = r.markdown
    assert.equal(md.match(/\*\*차트: 연도별 민원/g)?.length, 2)
    const first = md.indexOf("차트: 연도별 민원"), second = md.indexOf("차트: 연도별 민원", first + 1)
    assert.ok(md.indexOf("칸 글") < first && first < md.indexOf("사이 문단"))
    assert.ok(md.indexOf("상자 글") < second)
  })

  it("XLSX: 시트 → 그리기 → 차트 관계를 따라 시트 표 뒤에 차트 표", async () => {
    const zip = new JSZip()
    zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`)
    zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`)
    zip.file("xl/workbook.xml", `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="통계" sheetId="1" r:id="rId1"/></sheets></workbook>`)
    zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`)
    zip.file("xl/worksheets/sheet1.xml", `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>칸 글</t></is></c></row></sheetData><drawing r:id="rId1"/></worksheet>`)
    zip.file("xl/worksheets/_rels/sheet1.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/></Relationships>`)
    zip.file("xl/drawings/drawing1.xml", `<?xml version="1.0"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"><xdr:twoCellAnchor><xdr:graphicFrame>${graphic("rId3")}</xdr:graphicFrame></xdr:twoCellAnchor></xdr:wsDr>`)
    zip.file("xl/drawings/_rels/drawing1.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId3" Type="${REL}/chart" Target="../charts/chart1.xml"/></Relationships>`)
    zip.file("xl/charts/chart1.xml", BAR)
    const r = await parse(await zip.generateAsync({ type: "arraybuffer" }), { charts: true })
    assert.ok(r.success)
    if (!r.success) return
    assert.ok(r.markdown.indexOf("칸 글") >= 0 && r.markdown.indexOf("칸 글") < r.markdown.indexOf("차트: 연도별 민원"))
    assert.equal(r.blocks.find(b => b.table?.caption?.startsWith("차트"))?.pageNumber, 1)
  })

  it("XLSX: 칸 없는 차트 시트(chartsheet)도 제 시트 자리에 차트 표", async () => {
    const zip = new JSZip()
    zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>`)
    zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`)
    zip.file("xl/workbook.xml", `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="자료" sheetId="1" r:id="rId1"/><sheet name="차트1" sheetId="2" r:id="rId2"/></sheets></workbook>`)
    zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/chartsheet" Target="chartsheets/sheet1.xml"/></Relationships>`)
    zip.file("xl/worksheets/sheet1.xml", `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>칸 글</t></is></c></row></sheetData></worksheet>`)
    zip.file("xl/chartsheets/sheet1.xml", `<?xml version="1.0"?><chartsheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><drawing r:id="rId1"/></chartsheet>`)
    zip.file("xl/chartsheets/_rels/sheet1.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/drawing" Target="../drawings/drawing1.xml"/></Relationships>`)
    zip.file("xl/drawings/drawing1.xml", `<?xml version="1.0"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"><xdr:absoluteAnchor><xdr:graphicFrame>${graphic("rId3")}</xdr:graphicFrame></xdr:absoluteAnchor></xdr:wsDr>`)
    zip.file("xl/drawings/_rels/drawing1.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId3" Type="${REL}/chart" Target="../charts/chart1.xml"/></Relationships>`)
    zip.file("xl/charts/chart1.xml", BAR)
    const r = await parse(await zip.generateAsync({ type: "arraybuffer" }), { charts: true })
    assert.ok(r.success)
    if (!r.success) return
    assert.ok(r.markdown.indexOf("## 차트1") < r.markdown.indexOf("차트: 연도별 민원"))
    assert.equal(r.blocks.find(b => b.table?.caption?.startsWith("차트"))?.pageNumber, 2)
  })

  it("PPTX: 그래픽 틀의 차트를 표로 읽고 미지원 경고를 내지 않는다", async () => {
    const zip = new JSZip()
    const P = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}"`
    zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`)
    zip.file("_rels/.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`)
    zip.file("ppt/presentation.xml", `<?xml version="1.0"?><p:presentation ${P}><p:sldIdLst><p:sldId id="256" r:id="rId10"/></p:sldIdLst></p:presentation>`)
    zip.file("ppt/_rels/presentation.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId10" Type="${REL}/slide" Target="slides/slide1.xml"/></Relationships>`)
    zip.file("ppt/slides/slide1.xml", `<?xml version="1.0"?><p:sld ${P}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>`
      + `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="차트"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/>${graphic("rId2")}</p:graphicFrame></p:spTree></p:cSld></p:sld>`)
    zip.file("ppt/slides/_rels/slide1.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId2" Type="${REL}/chart" Target="../charts/chart1.xml"/></Relationships>`)
    zip.file("ppt/charts/chart1.xml", BAR)
    const r = await parse(await zip.generateAsync({ type: "arraybuffer" }), { charts: true })
    assert.ok(r.success)
    if (!r.success) return
    assert.match(r.markdown, /\| 2024년 \| 12 \| 10 \|/)
    assert.ok(!(r.warnings ?? []).some(w => w.code === "UNSUPPORTED_ELEMENT"))
  })
})

describe("parse_document charts 인수", () => {
  it("charts: true 면 차트 표를 내고, 빼면 기본 출력 그대로", async () => {
    let callback: (args: Record<string, unknown>) => Promise<{ content: { text: string }[] }> = async () => ({ content: [] })
    registerParseTools({ tool(name: string, ...args: any[]) { if (name === "parse_document") callback = args.at(-1) } } as any)
    const dir = mkdtempSync(join(tmpdir(), "kordoc-mcp-chart-"))
    try {
      const file = join(dir, "chart.docx")
      writeFileSync(file, await docxWithChart().generateAsync({ type: "nodebuffer" }))
      const on = (await callback({ file_path: file, charts: true })).content.map(c => c.text).join("\n")
      const off = (await callback({ file_path: file })).content.map(c => c.text).join("\n")
      assert.match(on, /차트: 연도별 민원/)
      assert.doesNotMatch(off, /차트: 연도별 민원/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
