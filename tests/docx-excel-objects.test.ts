/** DOCX 에 끼운 엑셀 개체(w:object 의 o:OLEObject → word/embeddings 의 통합 문서)를 charts 옵션으로 시트 표로 (src/shared/excel-object.ts) */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import JSZip from "jszip"
import { parseDocx } from "../src/index.js"
import type { ParseOptions } from "../src/types.js"
import { budget } from "./time-budget.js"
import { workbook } from "./helpers/embedded-workbook.js"

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const NS = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"`
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const XLS = readFileSync(new URL("./fixtures/xls/budget.xls", import.meta.url))

const text = (t: string) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`
/** Word 가 저장하는 꼴: 미리보기 그림을 든 v:shape 뒤에 o:OLEObject */
const object = (progId = "Excel.Sheet.12", type = "Embed") => `<w:p><w:r><w:object w:dxaOrig="1" w:dyaOrig="1"><v:shape id="_x0000_i1025"><v:imagedata r:id="rIdP" o:title=""/></v:shape>`
  + `<o:OLEObject Type="${type}" ProgID="${progId}" ShapeID="_x0000_i1025" DrawAspect="Content" ObjectID="_1" r:id="rIdO"/></w:object></w:r></w:p>`

async function read(body: string, part: string, data: Uint8Array, options: ParseOptions = { charts: true }) {
  const zip = new JSZip()
  const rels = (b: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${b}</Relationships>`
  zip.file("[Content_Types].xml", `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`)
  zip.file("_rels/.rels", rels(`<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>`))
  zip.file("word/document.xml", `<w:document ${NS}><w:body>${body}</w:body></w:document>`)
  zip.file("word/_rels/document.xml.rels", rels(`<Relationship Id="rIdO" Type="${REL}/package" Target="embeddings/${part}"/><Relationship Id="rIdP" Type="${REL}/image" Target="media/image1.png"/>`))
  zip.file(`word/embeddings/${part}`, data)
  zip.file("word/media/image1.png", PNG)
  const result = await parseDocx(await zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" }), options)
  assert.ok(result.success)
  return result
}
const BOOK = workbook({ 예산: [["항목", "금액"], ["인건비", "1200"]], 비고: [["구분", "내용"], ["가", "나"]] })

describe("DOCX 엑셀 개체", () => {
  it("켜면 그 자리에 시트마다 표(미리보기 그림 대신), 끄면 그림 그대로", async () => {
    const body = text("앞 글") + object() + text("뒤 글")
    const on = await read(body, "book1.xlsx", await BOOK)
    assert.deepEqual(on.blocks.map(b => b.type), ["paragraph", "table", "table", "paragraph"])
    assert.deepEqual(on.blocks.slice(1, 3).map(b => b.table!.caption), ["엑셀 개체: 예산", "엑셀 개체: 비고"])
    assert.deepEqual(on.blocks[1].table!.cells.map(r => r.map(c => c.text)), [["항목", "금액"], ["인건비", "1200"]])
    assert.ok(on.blocks.every(b => b.pageNumber === undefined), "시트 순번이 쪽 번호로 새지 않는다")
    assert.equal(on.images, undefined)
    for (const options of [{}, { charts: true, layoutTables: "keep" as const }]) {
      const off = await read(body, "book1.xlsx", await BOOK, options)
      assert.deepEqual(off.blocks.map(b => b.type), ["paragraph", "image", "paragraph"])
    }
  })

  it("옛 형식(.xls 통합 문서, 이름은 oleObject1.bin)도 같은 표", async () => {
    const r = await read(object("Excel.Sheet.8"), "oleObject1.bin", XLS)
    assert.equal(r.blocks[0].type, "table")
    assert.match(r.blocks[0].table!.caption!, /^엑셀 개체: ./)
  })

  it("통합 문서의 숨긴 시트는 표에 표시하고, 경고는 쪽 번호 없이 엑셀 개체라고 적어 바깥 문서에 낸다", async () => {
    const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
    const book = await workbook({ 예산: [["항목", "금액"], ["인건비", "1200"]], 비고: [["구분", "내용"], ["가온시", "협의 중"]] }, {
      "xl/workbook.xml": `<workbook xmlns="${main}" xmlns:r="${REL}"><sheets><sheet name="예산" sheetId="1" r:id="rId1"/><sheet name="비고" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>`,
    })
    const r = await read(object(), "book1.xlsx", book)
    assert.deepEqual(r.blocks.map(b => b.invisibleText?.map(m => [m.reason, m.text])), [undefined, [["hidden", "구분 내용 가온시 협의 중"]]])
    assert.deepEqual(r.warnings?.filter(w => w.code === "INVISIBLE_TEXT"), [{ code: "INVISIBLE_TEXT", message: "엑셀 개체 보이지 않는 글 1/1곳(숨긴 시트, 10자): 구분 내용 가온시 협의 중" }])
    assert.equal((await read(object(), "book1.xlsx", book, {})).warnings?.some(w => w.code === "INVISIBLE_TEXT") ?? false, false, "표를 내지 않으면 알리지 않는다")
  })

  it("표 칸 안 개체는 그 표 바로 뒤에, 칸에는 미리보기 그림이 남지 않는다", async () => {
    const r = await read(`<w:tbl><w:tr><w:tc>${text("칸 글")}${object()}</w:tc><w:tc>${text("옆 칸")}</w:tc></w:tr></w:tbl>`, "book1.xlsx", await BOOK)
    assert.deepEqual(r.blocks.map(b => b.table?.caption), [undefined, "엑셀 개체: 예산", "엑셀 개체: 비고"])
    assert.equal(r.blocks[0].table!.cells[0][0].text, "칸 글")
  })

  it("표 칸 안 글상자에 든 개체도 그 표 바로 뒤에 낸다(그림도 표도 없이 빠지지 않는다)", async () => {
    const box = (inner: string) => `<w:p><w:r><w:pict><v:shape id="b1"><v:textbox><w:txbxContent>${inner}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`
    const cell = `<w:tbl><w:tr><w:tc>${text("칸 글")}${box(text("상자 글") + object())}</w:tc><w:tc>${text("옆 칸")}</w:tc></w:tr></w:tbl>`
    const on = await read(cell + text("뒤 글"), "book1.xlsx", await BOOK)
    assert.deepEqual(on.blocks.map(b => b.table?.caption ?? b.type), ["table", "엑셀 개체: 예산", "엑셀 개체: 비고", "paragraph"])
    assert.equal(on.blocks[0].table!.cells[0][0].text, "칸 글\n상자 글")
    // 본문 글상자는 글상자 글 자리에 한 번만
    const body = await read(box(text("상자 글") + object()) + text("뒤 글"), "book1.xlsx", await BOOK)
    assert.deepEqual(body.blocks.map(b => b.table?.caption ?? b.text), ["상자 글", "엑셀 개체: 예산", "엑셀 개체: 비고", "뒤 글"])
  })

  it("엑셀이 아닌 개체·바깥 파일 링크·깨진 통합 문서는 미리보기 그림", async () => {
    assert.deepEqual((await read(object("Equation.DSMT4"), "oleObject1.bin", await BOOK)).blocks.map(b => b.type), ["image"])
    assert.deepEqual((await read(object("Excel.Sheet.12", "Link"), "book1.xlsx", await BOOK)).blocks.map(b => b.type), ["image"])
    const broken = await read(object(), "book1.xlsx", new Uint8Array([0x50, 0x4b, 3, 4, 9, 9]))
    assert.deepEqual(broken.blocks.map(b => b.type), ["image"])
    assert.ok(broken.warnings?.some(w => w.code === "PARTIAL_PARSE" && w.message.startsWith("DOCX 엑셀 개체(word/embeddings/book1.xlsx)")))
  })

  it("숨긴 글(w:vanish) 안 개체의 표는 내지 않는다(같은 통합 문서를 쓰는 보이는 개체는 낸다)", async () => {
    const hidden = object().replace("<w:r>", "<w:r><w:rPr><w:vanish/></w:rPr>")
    assert.ok((await read(hidden, "book1.xlsx", await BOOK)).blocks.every(b => b.type !== "table"))
    assert.equal((await read(object() + hidden, "book1.xlsx", await BOOK)).blocks.filter(b => b.type === "table").length, 2)
  })

  it("개체 1,000개가 같은 통합 문서를 가리켜도 한 번만 읽는다", async () => {
    const t = performance.now()
    const r = await read(object().repeat(1000), "book1.xlsx", await BOOK)
    assert.equal(r.blocks.length, 2000)
    assert.ok(performance.now() - t < budget(5000))
  })
})
