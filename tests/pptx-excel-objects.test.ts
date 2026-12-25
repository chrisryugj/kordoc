/** PPTX 에 끼운 엑셀 개체(p:oleObj → ppt/embeddings 의 통합 문서)를 charts 옵션으로 시트 표로 (src/shared/excel-object.ts) */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import JSZip from "jszip"
import { parsePptx } from "../src/index.js"
import { excelObjectBlocks, excelObjects } from "../src/shared/excel-object.js"
import { newTableCellBudget } from "../src/table/builder.js"
import type { IRBlock, ParseOptions, ParseWarning } from "../src/types.js"
import { budget } from "./time-budget.js"
import { workbook } from "./helpers/embedded-workbook.js"

const NS = `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" `
  + `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"`
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const XLS = readFileSync(new URL("./fixtures/xls/budget.xls", import.meta.url))

const text = (t: string) => `<p:sp><p:nvSpPr><p:cNvPr id="1" name="s"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sp>`
const PIC = `<p:pic><p:nvPicPr><p:cNvPr id="0" name=""/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rIdP"/></p:blipFill><p:spPr/></p:pic>`
/** PowerPoint 가 저장하는 꼴: 그림 없는 Choice, 그림 든 Fallback */
const object = (progId: string, id = "rIdO") => {
  const ole = (pic: string) => `<p:oleObj name="개체" r:id="${id}" progId="${progId}"><p:embed/>${pic}</p:oleObj>`
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="개체 3"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr><p:xfrm><a:off x="0" y="0"/><a:ext cx="1" cy="1"/></p:xfrm>`
    + `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/presentationml/2006/ole"><mc:AlternateContent><mc:Choice Requires="v">${ole("")}</mc:Choice><mc:Fallback>${ole(PIC)}</mc:Fallback></mc:AlternateContent></a:graphicData></a:graphic></p:graphicFrame>`
}

async function deck(slides: string[], part: string, data: Uint8Array, target = `Target="../embeddings/${part}"`) {
  const zip = new JSZip()
  const rels = (body: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`
  zip.file("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>`)
  zip.file("ppt/presentation.xml", `<p:presentation ${NS}><p:sldIdLst>${slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 1}"/>`).join("")}</p:sldIdLst></p:presentation>`)
  zip.file("ppt/_rels/presentation.xml.rels", rels(slides.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/slide" Target="slides/slide${i + 1}.xml"/>`).join("")))
  slides.forEach((shapes, i) => {
    zip.file(`ppt/slides/slide${i + 1}.xml`, `<p:sld ${NS}><p:cSld><p:spTree>${shapes}</p:spTree></p:cSld></p:sld>`)
    zip.file(`ppt/slides/_rels/slide${i + 1}.xml.rels`, rels(`<Relationship Id="rIdO" Type="${REL}/package" ${target}/><Relationship Id="rIdP" Type="${REL}/image" Target="../media/image1.png"/>`))
  })
  zip.file(`ppt/embeddings/${part}`, data)
  zip.file("ppt/media/image1.png", PNG)
  return await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" })
}
async function read(slides: string[], part: string, data: Uint8Array, options: ParseOptions = { charts: true }, target?: string) {
  const result = await parsePptx(await deck(slides, part, data, target), options)
  assert.ok(result.success)
  return result
}
const cells = (b: IRBlock) => b.table!.cells.map(r => r.map(c => c.text))
const BOOK = workbook({ 예산: [["항목", "금액"], ["인건비", "1200"]], 비고: [["구분", "내용"], ["가", "나"]] })

describe("PPTX 엑셀 개체", () => {
  it("켜면 그 자리에 시트마다 표(미리보기 그림 대신), 끄면 그림 그대로", async () => {
    const slides = [text("앞 글") + object("Excel.Sheet.12") + text("뒤 글")]
    const on = await read(slides, "book1.xlsx", await BOOK)
    assert.deepEqual(on.blocks.map(b => b.type), ["paragraph", "table", "table", "paragraph"])
    assert.deepEqual(on.blocks.slice(1, 3).map(b => b.table!.caption), ["엑셀 개체: 예산", "엑셀 개체: 비고"])
    assert.deepEqual(cells(on.blocks[1]), [["항목", "금액"], ["인건비", "1200"]])
    assert.ok(on.blocks.every(b => b.pageNumber === 1))
    assert.equal(on.images, undefined)
    assert.equal(on.warnings, undefined)
    for (const options of [{}, { charts: true, layoutTables: "keep" as const }]) {
      const off = await read(slides, "book1.xlsx", await BOOK, options)
      assert.deepEqual(off.blocks.map(b => b.type), ["paragraph", "image", "paragraph"])
    }
  })

  it("옛 형식(.xls 통합 문서, 이름은 oleObject1.bin)도 같은 표", async () => {
    const r = await read([object("Excel.Sheet.8")], "oleObject1.bin", XLS)
    assert.equal(r.blocks[0].type, "table")
    assert.match(r.blocks[0].table!.caption!, /^엑셀 개체: ./)
  })

  it("두 슬라이드가 같은 개체를 쓰면 쪽마다 그 쪽 번호로", async () => {
    const r = await read([object("Excel.Sheet.12"), object("Excel.Sheet.12")], "book1.xlsx", await BOOK)
    assert.deepEqual(r.blocks.map(b => b.pageNumber), [1, 1, 2, 2])
  })

  it("엑셀이 아닌 개체·깨진 통합 문서·바깥 파일 링크는 미리보기 그림", async () => {
    const word = await read([object("Word.Document.12")], "doc1.docx", await BOOK)
    assert.deepEqual(word.blocks.map(b => b.type), ["image"])
    const broken = await read([object("Excel.Sheet.12")], "book1.xlsx", new Uint8Array([0x50, 0x4b, 3, 4, 9, 9]))
    assert.deepEqual(broken.blocks.map(b => b.type), ["image"])
    assert.ok(broken.warnings?.some(w => w.code === "PARTIAL_PARSE" && w.message.startsWith("PPTX 1쪽 엑셀 개체(ppt/embeddings/book1.xlsx)")))
    const linked = await read([object("Excel.Sheet.12")], "book1.xlsx", await BOOK, { charts: true }, `Target="file:///C:/a.xlsx" TargetMode="External"`)
    assert.deepEqual(linked.blocks.map(b => b.type), ["image"])
  })

  it("개체 1,000개가 같은 통합 문서를 가리켜도 한 번만 읽는다", async () => {
    const t = performance.now()
    const r = await read([object("Excel.Sheet.12").repeat(1000)], "book1.xlsx", await BOOK)
    assert.equal(r.blocks.length, 2000)
    assert.ok(performance.now() - t < budget(5000))
  })

  it("풀면 64MB 를 넘는 통합 문서는 풀지 않고 알린다", async () => {
    const bomb = await workbook({ 가: [["나"]] }, { "xl/worksheets/big.xml": new Uint8Array(65 * 1024 * 1024) })
    const r = await read([object("Excel.Sheet.12") + object("Excel.Sheet.12")], "book1.xlsx", bomb)
    assert.deepEqual(r.blocks.map(b => b.type), ["image", "image"])
    assert.equal(r.warnings?.filter(w => w.code === "PARTIAL_PARSE").length, 1)
  })

  it("크기를 2GB 넘게 적은 개체 파트(JSZip 은 음수로 읽는다)는 풀지 않는다", async () => {
    const zip = await JSZip.loadAsync(await deck([object("Excel.Sheet.12")], "book1.xlsx", await BOOK))
    const entry = zip.file("ppt/embeddings/book1.xlsx") as unknown as { _data: { uncompressedSize: number } }
    entry._data.uncompressedSize = -(2 ** 31)
    const warnings: ParseWarning[] = []
    const objects = excelObjects(zip, newTableCellBudget())
    assert.deepEqual(await excelObjectBlocks(objects, "ppt/embeddings/book1.xlsx", warnings, "PPTX 1쪽", 1), [])
    assert.equal(objects.bytes, 0)
    assert.match(warnings[0].message, /상한\(64MB\)/)
  })

  it("ZIP 목록 자리를 속여 풀릴 크기를 알 수 없는 통합 문서는 읽지 않는다", async () => {
    const lost = Buffer.from(await BOOK), end = lost.length - 22
    const zip64 = Buffer.from(lost), shifted = Buffer.concat([Buffer.from("PK 앞에 덧붙인 바이트"), lost])
    zip64.writeUInt16LE(0xffff, end + 4)
    lost.writeUInt32LE(0xffffffff, end + 16) // 끝 레코드의 중앙 디렉터리 자리
    for (const book of [lost, zip64, shifted]) {
      const r = await read([object("Excel.Sheet.12")], "book1.xlsx", book)
      assert.deepEqual(r.blocks.map(b => b.type), ["image"])
      assert.ok(r.warnings?.some(w => w.message.includes("ZIP 목록을 읽을 수 없습니다")))
    }
  })

  it("긴 시트 이름(캡션)도 본문 글자 예산에 센다", async () => {
    const book = await workbook({ ["가".repeat(100_000)]: [["나", "다"], ["라", "마"]] })
    await assert.rejects(async () => read([object("Excel.Sheet.12").repeat(200)], "book1.xlsx", book))
  })
})
