/**
 * 문서 비교(compare)가 바뀐 문서를 "모두 동일"(CLI exit 0)로 내던 세 가지: 차트·SmartArt 값, 같은 자리의 그림 교체, 표 캡션.
 * 셋 다 compare 가 이미 읽을 수 있거나 읽어 둔 값인데 같은 블록 판정(prepareBlock key)에 들지 않았다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { writeFile } from "node:fs/promises"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { deflateSync } from "node:zlib"
import JSZip from "jszip"
import { compare, diffBlocks, hwpToHwpx, hwpxToHwp, markdownToHwpx } from "../src/index.js"
import type { IRBlock } from "../src/types.js"
import { call, withRoot } from "./review46-mcp.js"
import { budget, stopwatch } from "./time-budget.js"

const ab = (u: Uint8Array | ArrayBuffer): ArrayBuffer => new Uint8Array(u).slice().buffer as ArrayBuffer
const SAME = { added: 0, removed: 0, modified: 0 }
const changes = async (a: ArrayBuffer, b: ArrayBuffer, options?: Parameters<typeof compare>[2]) => {
  const { added, removed, modified } = (await compare(a.slice(0), b.slice(0), options)).stats
  return { added, removed, modified }
}

/** ZIP 파트 글을 바꾼 사본 */
async function edited(file: ArrayBuffer, part: RegExp, change: (xml: string) => string): Promise<ArrayBuffer> {
  const zip = await JSZip.loadAsync(file)
  let hits = 0
  for (const name of Object.keys(zip.files).filter(n => part.test(n))) {
    const xml = await zip.file(name)!.async("string"), next = change(xml)
    if (next !== xml) { hits++; zip.file(name, next) }
  }
  assert.ok(hits > 0, "전제: 바뀐 파트가 있다")
  return zip.generateAsync({ type: "arraybuffer" })
}

// ─── 차트 ───────────────────────────────────────────

const R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const A = "http://schemas.openxmlformats.org/drawingml/2006/main"
const CH = "http://schemas.openxmlformats.org/drawingml/2006/chart"
const PKG = "http://schemas.openxmlformats.org/package/2006"
const rels = (...items: Array<[id: string, type: string, target: string]>) =>
  `<?xml version="1.0"?><Relationships xmlns="${PKG}/relationships">${items.map(([id, type, target]) => `<Relationship Id="${id}" Type="${R}/${type}" Target="${target}"/>`).join("")}</Relationships>`
const types = (part: string, type: string) =>
  `<?xml version="1.0"?><Types xmlns="${PKG}/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}.main+xml"/></Types>`
const pts = (vals: string[]) => `<c:ptCount val="${vals.length}"/>${vals.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}`
const chart = (value: string) => `<?xml version="1.0"?><c:chartSpace xmlns:c="${CH}" xmlns:a="${A}"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>연도별 예산</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:barDir val="col"/>`
  + `<c:ser><c:tx><c:strRef><c:strCache>${pts(["예산"])}</c:strCache></c:strRef></c:tx><c:cat><c:strRef><c:strCache>${pts(["2024년", "2025년"])}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache>${pts(["120", value])}</c:numCache></c:numRef></c:val></c:ser>`
  + `</c:barChart></c:plotArea></c:chart></c:chartSpace>`
const graphic = `<a:graphic xmlns:a="${A}"><a:graphicData uri="${CH}"><c:chart xmlns:c="${CH}" xmlns:r="${R}" r:id="rId5"/></a:graphicData></a:graphic>`
const pack = (parts: Record<string, string | Uint8Array>): Promise<ArrayBuffer> => {
  const zip = new JSZip()
  for (const [name, data] of Object.entries(parts)) zip.file(name, data)
  return zip.generateAsync({ type: "arraybuffer" })
}

const WORD = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:r="${R}"`
const docx = (inline: string, rel: [string, string, string], part: string, data: string | Uint8Array) => pack({
  "[Content_Types].xml": types("/word/document.xml", "wordprocessingml.document"),
  "_rels/.rels": rels(["rId1", "officeDocument", "word/document.xml"]),
  "word/document.xml": `<?xml version="1.0"?><w:document ${WORD}><w:body><w:p><w:r><w:t>앞 문단</w:t></w:r></w:p><w:p><w:r><w:drawing><wp:inline>${inline}</wp:inline></w:drawing></w:r></w:p><w:p><w:r><w:t>뒤 문단</w:t></w:r></w:p></w:body></w:document>`,
  "word/_rels/document.xml.rels": rels(rel),
  [part]: data,
})
const chartDocx = (value: string) => docx(graphic, ["rId5", "chart", "charts/chart1.xml"], "word/charts/chart1.xml", chart(value))
const xlsx = (frame: string, rel: [string, string, string], part: string, data: string | Uint8Array) => pack({
  "[Content_Types].xml": types("/xl/workbook.xml", "spreadsheetml.sheet"),
  "_rels/.rels": rels(["rId1", "officeDocument", "xl/workbook.xml"]),
  "xl/workbook.xml": `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheets><sheet name="통계" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": rels(["rId1", "worksheet", "worksheets/sheet1.xml"]),
  "xl/worksheets/sheet1.xml": `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${R}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>칸 글</t></is></c></row></sheetData><drawing r:id="rId1"/></worksheet>`,
  "xl/worksheets/_rels/sheet1.xml.rels": rels(["rId1", "drawing", "../drawings/drawing1.xml"]),
  "xl/drawings/drawing1.xml": `<?xml version="1.0"?><xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"><xdr:twoCellAnchor>${frame}</xdr:twoCellAnchor></xdr:wsDr>`,
  "xl/drawings/_rels/drawing1.xml.rels": rels(rel),
  [part]: data,
})
const chartXlsx = (value: string) => xlsx(`<xdr:graphicFrame>${graphic}</xdr:graphicFrame>`, ["rId5", "chart", "../charts/chart1.xml"], "xl/charts/chart1.xml", chart(value))
const SLIDE = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="${A}" xmlns:r="${R}"`
const chartPptx = (value: string) => pack({
  "[Content_Types].xml": types("/ppt/presentation.xml", "presentationml.presentation"),
  "_rels/.rels": rels(["rId1", "officeDocument", "ppt/presentation.xml"]),
  "ppt/presentation.xml": `<?xml version="1.0"?><p:presentation ${SLIDE}><p:sldIdLst><p:sldId id="256" r:id="rId10"/></p:sldIdLst></p:presentation>`,
  "ppt/_rels/presentation.xml.rels": rels(["rId10", "slide", "slides/slide1.xml"]),
  "ppt/slides/slide1.xml": `<?xml version="1.0"?><p:sld ${SLIDE}><p:cSld><p:spTree><p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="2" name="차트"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm/>${graphic}</p:graphicFrame></p:spTree></p:cSld></p:sld>`,
  "ppt/slides/_rels/slide1.xml.rels": rels(["rId5", "chart", "../charts/chart1.xml"]),
  "ppt/charts/chart1.xml": chart(value),
})
const chartHwpx = ab(readFileSync(new URL("./fixtures/hwpx-chart-render/height-17000.hwpx", import.meta.url)))
const chartHwpxEdited = () => edited(chartHwpx, /^Chart\/.*\.xml$/, xml => xml.replace("<c:v>10</c:v>", "<c:v>9999</c:v>"))

const DGM = "http://schemas.openxmlformats.org/drawingml/2006/diagram"
const smartDocx = (text: string) => docx(
  `<a:graphic xmlns:a="${A}"><a:graphicData uri="${DGM}"><dgm:relIds xmlns:dgm="${DGM}" xmlns:r="${R}" r:dm="rId5"/></a:graphicData></a:graphic>`,
  ["rId5", "diagramData", "diagrams/data1.xml"], "word/diagrams/data1.xml",
  `<?xml version="1.0"?><dgm:dataModel xmlns:dgm="${DGM}" xmlns:a="${A}"><dgm:ptLst><dgm:pt modelId="0" type="doc"/><dgm:pt modelId="1"><dgm:t><a:p><a:r><a:t>${text}</a:t></a:r></a:p></dgm:t></dgm:pt></dgm:ptLst><dgm:cxnLst><dgm:cxn modelId="a" srcId="0" destId="1" srcOrd="0"/></dgm:cxnLst></dgm:dataModel>`)

describe("compare: 차트 값", () => {
  it("HWPX: 차트 값만 바뀐 문서는 변경 1, 바뀐 칸을 낸다", async () => {
    const r = await compare(chartHwpx.slice(0), await chartHwpxEdited())
    assert.equal(r.stats.modified, 1)
    assert.equal(r.stats.added + r.stats.removed, 0)
    const cells = r.diffs.find(d => d.type === "modified")!.cellDiffs!.flat().filter(c => c.type === "modified")
    assert.deepEqual(cells.map(c => [c.before, c.after]), [["10", "9999"]])
  })

  for (const [name, build] of [["DOCX", chartDocx], ["XLSX", chartXlsx], ["PPTX", chartPptx]] as const) {
    it(`${name}: 차트 값만 바뀐 문서는 변경 1, 같은 문서는 0`, async () => {
      assert.deepEqual(await changes(await build("300"), await build("900")), { ...SAME, modified: 1 })
      assert.deepEqual(await changes(await build("300"), await build("300")), SAME)
    })
  }

  it("DOCX: SmartArt 글만 바뀐 문서도 바뀜", async () => {
    assert.deepEqual(await changes(await smartDocx("담당 부서 총무과"), await smartDocx("담당 부서 건축과")), { ...SAME, modified: 1 })
  })

  it("charts: false 를 주면 따른다", async () => {
    assert.deepEqual(await changes(await chartDocx("300"), await chartDocx("900"), { charts: false }), SAME)
  })

  it("본문 여러 곳이 같은 차트를 가리키는 HWPX 도 비교를 멈추지 않는다", async () => {
    const twice = ab(readFileSync(new URL("./fixtures/hwpx-chart-render/multiole-chart-tracked-declared.hwpx", import.meta.url)))
    assert.deepEqual(await changes(twice, twice), SAME)
  })

  it("차트를 읽지 않는 형식과 견줄 때는 차트를 뺀다 (HWPX ↔ PDF 에 가짜 삭제가 없다)", async () => {
    const pdf = ab(readFileSync(new URL("./fixtures/compare-plain.pdf", import.meta.url)))
    const r = await compare(chartHwpx.slice(0), pdf)
    assert.ok(!r.diffs.some(d => d.before?.table?.caption?.startsWith("차트")))
  })

  it("HWP ↔ HWPX 도 차트를 뺀다: 서로 바꾼 문서에 가짜 바뀜이 없다", async () => {
    for (const name of ["legacy-show", "single-show"]) {
      const hwp = readFileSync(new URL(`./fixtures/chart-hwp5/${name}.hwp`, import.meta.url))
      assert.deepEqual(await changes(ab(hwp), ab(await hwpToHwpx(new Uint8Array(hwp)))), SAME, name)
    }
    assert.deepEqual(await changes(chartHwpx, ab(await hwpxToHwp(new Uint8Array(chartHwpx)))), SAME)
  })

  it("깨진 차트가 든 문서는 같다고 하지 않고 까닭을 대며 멈춘다", async () => {
    const broken = await docx(graphic, ["rId5", "chart", "charts/chart1.xml"], "word/charts/chart1.xml", "<c:chartSpace")
    await assert.rejects(compare(broken.slice(0), broken.slice(0)), /문서A의 일부를 읽지 못해.*word\/charts\/chart1\.xml/)
    assert.deepEqual(await changes(broken, broken, { charts: false }), SAME)
  })

  it("CLI 는 exit 1 과 차트 이름·바뀐 칸, compare_documents 도 같다", async () => {
    await withRoot(async root => {
      const [a, b] = [join(root, "a.docx"), join(root, "b.docx")]
      await writeFile(a, Buffer.from(await chartDocx("300")))
      await writeFile(b, Buffer.from(await chartDocx("900")))
      const cli = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "compare", a, b], { encoding: "utf8" })
      assert.equal(cli.status, 1, cli.stdout + cli.stderr)
      assert.match(cli.stdout, /~ \[표\] 차트: 연도별 예산 \(세로 막대형\)\n/)
      assert.match(cli.stdout, /3행 2열: 300 → 900/)
      const { text } = await call("compare_documents", { file_path_a: a, file_path_b: b })
      assert.match(text, /변경: 1/)
      assert.match(text, /^~ \[테이블\] 차트: 연도별 예산 \(세로 막대형\)/m)
      assert.match(text, /3행 2열: 300 → 900/)
    })
  })
})

// ─── 그림 ───────────────────────────────────────────

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (buf: Uint8Array): number => (buf.reduce((c, x) => crcTable[(c ^ x) & 255] ^ (c >>> 8), 0xffffffff) ^ 0xffffffff) >>> 0
/** 한 색 8×8 PNG */
function png(r: number, g: number, b: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]), out = Buffer.alloc(body.length + 8)
    out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc(body), body.length + 4)
    return out
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(8, 0); head.writeUInt32BE(8, 4); head[8] = 8; head[9] = 2
  const row = [0, ...Array.from({ length: 8 }, () => [r, g, b]).flat()]
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.from(Array.from({ length: 8 }, () => row).flat()))), chunk("IEND", new Uint8Array())]))
}
const RED = png(255, 0, 0), BLUE = png(0, 0, 255), GREEN = png(0, 160, 0)
const PAGE = "앞 문단\n\n![직인](a.png)\n\n가운데 문단\n\n![약도](b.png)\n\n뒤 문단"
const TABLE = "| 구분 | 사진 |\n| --- | --- |\n| 정문 | ![사진](a.png) |"
const pictured = async (md: string, images: Record<string, Uint8Array>) => ab(await markdownToHwpx(md, { images }))

describe("compare: 그림", () => {
  it("HWPX·HWP: 같은 자리의 그림을 다른 그림으로 바꾸면 변경 1", async () => {
    const a = await pictured(PAGE, { "a.png": RED, "b.png": BLUE }), b = await pictured(PAGE, { "a.png": RED, "b.png": GREEN })
    assert.deepEqual(await changes(a, b), { ...SAME, modified: 1 })
    assert.deepEqual(await changes(a, a), SAME)
    const hwp = async (x: ArrayBuffer) => ab(await hwpxToHwp(new Uint8Array(x)))
    assert.deepEqual(await changes(await hwp(a), await hwp(b)), { ...SAME, modified: 1 })
  })

  it("앞에 그림을 하나 넣어 뒤 그림 번호가 밀려도 추가 1 뿐이다", async () => {
    const a = await pictured(PAGE, { "a.png": RED, "b.png": BLUE })
    const b = await pictured(`![새 그림](c.png)\n\n${PAGE}`, { "c.png": GREEN, "a.png": RED, "b.png": BLUE })
    assert.deepEqual(await changes(a, b), { ...SAME, added: 1 })
  })

  it("표 칸 안 그림: 바꾸면 그 칸이 변경, 번호만 밀리면 그대로", async () => {
    const a = await pictured(TABLE, { "a.png": RED }), b = await pictured(TABLE, { "a.png": GREEN })
    const r = await compare(a.slice(0), b.slice(0))
    assert.equal(r.stats.modified, 1)
    assert.deepEqual(r.diffs[0].cellDiffs!.map(row => row.map(c => c.type)), [["unchanged", "unchanged"], ["unchanged", "modified"]])
    const shifted = await pictured(`![새 그림](c.png)\n\n${TABLE}`, { "c.png": GREEN, "a.png": RED })
    assert.deepEqual(await changes(a, shifted), { ...SAME, added: 1 })
  })

  it("DOCX: 같은 파일 이름의 그림만 바뀌어도 변경 1", async () => {
    const blip = `<a:graphic xmlns:a="${A}"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId5"/></pic:blipFill></pic:pic></a:graphicData></a:graphic>`
    const build = (data: Uint8Array) => docx(blip, ["rId5", "image", "media/image1.png"], "word/media/image1.png", data)
    assert.deepEqual(await changes(await build(RED), await build(GREEN)), { ...SAME, modified: 1 })
    assert.deepEqual(await changes(await build(RED), await build(RED)), SAME)
  })

  it("ODT: 칸 글에 참조가 없는 표 칸 그림도 바꾸면 그 칸이 변경", async () => {
    const odt = (data: Uint8Array) => pack({
      mimetype: "application/vnd.oasis.opendocument.text",
      "content.xml": `<?xml version="1.0"?><office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:body><office:text>`
        + `<table:table><table:table-row><table:table-cell><text:p>정문</text:p></table:table-cell><table:table-cell><text:p><draw:frame><draw:image xlink:href="Pictures/a.png"/></draw:frame></text:p></table:table-cell></table:table-row><table:table-row><table:table-cell><text:p>후문</text:p></table:table-cell><table:table-cell><text:p>없음</text:p></table:table-cell></table:table-row></table:table></office:text></office:body></office:document-content>`,
      "Pictures/a.png": data,
    })
    const r = await compare(await odt(RED), await odt(GREEN))
    assert.equal(r.stats.modified, 1)
    assert.deepEqual(r.diffs[0].cellDiffs!.map(row => row.map(c => c.type)), [["unchanged", "modified"], ["unchanged", "unchanged"]])
    assert.deepEqual(await changes(await odt(RED), await odt(RED)), SAME)
  })

  it("닫히지 않은 그림 표기가 많은 글도 제곱으로 느려지지 않는다", () => {
    const block: IRBlock = { type: "paragraph", text: "![".repeat(200_000) }
    const images = [{ filename: "image_001.png", data: RED, mimeType: "image/png" }]
    const took = stopwatch()
    assert.equal(diffBlocks([block], [block], { images: [images, images] }).stats.unchanged, 1)
    assert.ok(took() < budget(5_000))
  })

  it("XLSX: 시트 그림이 바뀌면 변경 1, xlsxImages: false 면 견주지 않는다", async () => {
    const build = (data: Uint8Array) => xlsx(`<xdr:pic><xdr:blipFill><a:blip xmlns:a="${A}" xmlns:r="${R}" r:embed="rId5"/></xdr:blipFill></xdr:pic>`, ["rId5", "image", "../media/image1.png"], "xl/media/image1.png", data)
    assert.deepEqual(await changes(await build(RED), await build(GREEN)), { ...SAME, modified: 1 })
    assert.deepEqual(await changes(await build(RED), await build(RED)), SAME)
    assert.deepEqual(await changes(await build(RED), await build(GREEN), { xlsxImages: false }), SAME)
  })

  it("images: false 를 주면 그림 바이트를 견주지 않는다", async () => {
    const a = await pictured(PAGE, { "a.png": RED, "b.png": BLUE }), b = await pictured(PAGE, { "a.png": RED, "b.png": GREEN })
    assert.deepEqual(await changes(a, b, { images: false }), SAME)
  })

  it("형식 간(HWPX ↔ HWP)은 종전처럼 그림 바이트를 견주지 않는다", async () => {
    const a = await pictured(PAGE, { "a.png": RED, "b.png": BLUE })
    assert.deepEqual(await changes(a, ab(await hwpxToHwp(new Uint8Array(a)))), SAME)
  })

  it("CLI·compare_documents 는 그림이 바뀌었다고 알린다", async () => {
    await withRoot(async root => {
      const [a, b] = [join(root, "a.hwpx"), join(root, "b.hwpx")]
      await writeFile(a, Buffer.from(await pictured(PAGE, { "a.png": RED, "b.png": BLUE })))
      await writeFile(b, Buffer.from(await pictured(PAGE, { "a.png": RED, "b.png": GREEN })))
      const cli = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "compare", a, b], { encoding: "utf8" })
      assert.equal(cli.status, 1, cli.stdout + cli.stderr)
      assert.match(cli.stdout, /~ image_002\.png\n {2}→ image_002\.png\n {2}\(.*그림.*바뀜\)\n/)
      assert.match((await call("compare_documents", { file_path_a: a, file_path_b: b })).text, /^~ image_002\.png \(99%\)\n {2}\(.*그림.*바뀜\)$/m)
      await writeFile(a, Buffer.from(await pictured(TABLE, { "a.png": RED })))
      await writeFile(b, Buffer.from(await pictured(TABLE, { "a.png": GREEN })))
      assert.match((await call("compare_documents", { file_path_a: a, file_path_b: b })).text, /^ {2}2행 2열: 그림이 바뀜$/m)
    })
  })
})

// ─── 표 캡션 ────────────────────────────────────────

const captioned = async (caption: string): Promise<ArrayBuffer> => edited(ab(await markdownToHwpx("앞 문단\n\n| 항목 | 금액 |\n| --- | --- |\n| 인건비 | 100 |\n\n뒤 문단")), /section0\.xml$/, xml =>
  xml.replace(/(<hp:tbl\b[\s\S]*?)(<hp:inMargin\b)/, `$1<hp:caption side="TOP" fullSz="0" width="8504" gap="850" lastWidth="0"><hp:subList id=""><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${caption}</hp:t></hp:run></hp:p></hp:subList></hp:caption>$2`))

describe("compare: 표 캡션", () => {
  it("HWPX·HWP: 캡션만 바뀐 표는 변경 1", async () => {
    const a = await captioned("표 1. 2025년 예산(백만원)"), b = await captioned("표 1. 2026년 예산(천원)")
    assert.deepEqual(await changes(a, b), { ...SAME, modified: 1 })
    assert.deepEqual(await changes(a, a), SAME)
    const hwpB = ab(await hwpxToHwp(new Uint8Array(b)))
    assert.deepEqual(await changes(a, hwpB), { ...SAME, modified: 1 }, "HWPX ↔ HWP 도 캡션을 견준다")
    assert.deepEqual(await changes(b, hwpB), SAME)
  })

  it("CLI 는 이전·이후 캡션을 보인다", async () => {
    await withRoot(async root => {
      const [a, b] = [join(root, "a.hwpx"), join(root, "b.hwpx")]
      await writeFile(a, Buffer.from(await captioned("표 1. 2025년 예산")))
      await writeFile(b, Buffer.from(await captioned("표 1. 2026년 예산")))
      const cli = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "compare", a, b], { encoding: "utf8" })
      assert.equal(cli.status, 1, cli.stdout + cli.stderr)
      assert.match(cli.stdout, /~ \[표\] 표 1\. 2025년 예산\n {2}→ \[표\] 표 1\. 2026년 예산\n/)
    })
  })

  it("diffBlocks: 캡션이 바뀐 표는 modified, 칸 안 표도 같다", () => {
    const table = (caption: string): IRBlock => ({ type: "table", table: { rows: 1, cols: 1, hasHeader: false, caption, cells: [[{ text: "가", colSpan: 1, rowSpan: 1 }]] } })
    const outer = (caption: string): IRBlock => ({ type: "table", table: { rows: 1, cols: 1, hasHeader: false, cells: [[{ text: "가", colSpan: 1, rowSpan: 1, blocks: [table(caption)] }]] } })
    assert.equal(diffBlocks([table("표 1")], [table("표 2")]).stats.modified, 1)
    assert.equal(diffBlocks([outer("표 1")], [outer("표 2")]).stats.modified, 1)
    assert.equal(diffBlocks([table("표  1")], [table("표 1")]).stats.unchanged, 1)
  })
})
