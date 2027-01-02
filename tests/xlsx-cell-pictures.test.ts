/** XLSX 칸 안에 넣은 그림(「셀에 배치」·IMAGE 함수, [MS-XLSX] 2.3.6.1.8·2.3.6.1.11): xlsxImages 일 때 저장된 #VALUE! 대신 그림 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import type { ParseOptions } from "../src/types.js"
import { budget } from "./time-budget.js"

const MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const RICH = "http://schemas.microsoft.com/office/spreadsheetml/2017/richdata"
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a2f6e5d10000000049454e44ae426082", "hex")
const RELS = (body: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`
const image = (id: string, target: string, more = "") => `<Relationship Id="${id}" Type="${REL}/image" Target="${target}"${more}/>`
const text = (ref: string, t: string) => `<c r="${ref}" t="inlineStr"><is><t>${t}</t></is></c>`
const rich = (ref: string, vm: number) => `<c r="${ref}" t="e" vm="${vm}"><v>#VALUE!</v></c>`

/** 리치 값 0·1=칸 그림(1 은 설명 있음), 2=바이트가 있는 IMAGE, 3=주소만 있는 IMAGE, 4=분할 오류 */
const PARTS: Record<string, string | Buffer> = {
  "xl/metadata.xml": `<metadata xmlns="${MAIN}" xmlns:xlrd="${RICH}"><metadataTypes count="2"><metadataType name="XLDAPR"/><metadataType name="XLRICHVALUE"/></metadataTypes>`
    + `<futureMetadata name="XLRICHVALUE" count="5">${[0, 1, 2, 3, 4].map(i => `<bk><extLst><ext uri="{3e2802c4-a4d2-4d8b-9148-e3be6c30e623}"><xlrd:rvb i="${i}"/></ext></extLst></bk>`).join("")}</futureMetadata>`
    + `<valueMetadata count="5">${[0, 1, 2, 3, 4].map(i => `<bk><rc t="2" v="${i}"/></bk>`).join("")}</valueMetadata></metadata>`,
  "xl/richData/rdrichvaluestructure.xml": `<rvStructures xmlns="${RICH}"><s t="_localImage"><k n="_rvRel:LocalImageIdentifier" t="i"/><k n="CalcOrigin" t="i"/><k n="Text" t="s"/></s>`
    + `<s t="_webimage"><k n="WebImageIdentifier" t="i"/><k n="CalcOrigin" t="i"/></s><s t="_error"><k n="colOffset" t="i"/><k n="errorType" t="i"/></s></rvStructures>`,
  "xl/richData/rdrichvalue.xml": `<rvData xmlns="${RICH}"><rv s="0"><v>0</v><v>5</v></rv><rv s="0"><v>1</v><v>5</v><v>정문 앞 사진</v></rv><rv s="1"><v>0</v><v>1</v></rv><rv s="1"><v>1</v><v>1</v></rv><rv s="2"><v>1</v><v>8</v></rv></rvData>`,
  "xl/richData/richValueRel.xml": `<richValueRels xmlns="http://schemas.microsoft.com/office/spreadsheetml/2022/richvaluerel" xmlns:r="${REL}"><rel r:id="rId2"/><rel r:id="rId1"/></richValueRels>`,
  "xl/richData/_rels/richValueRel.xml.rels": RELS(image("rId1", "../media/image1.png") + image("rId2", "../media/image2.png")),
  "xl/richData/rdRichValueWebImage.xml": `<webImagesSrd xmlns="http://schemas.microsoft.com/office/spreadsheetml/2020/richdatawebimage" xmlns:r="${REL}"><webImageSrd><address r:id="rId1"/><blip r:id="rId2"/></webImageSrd><webImageSrd><address r:id="rId1"/></webImageSrd></webImagesSrd>`,
  "xl/richData/_rels/rdRichValueWebImage.xml.rels": RELS(`<Relationship Id="rId1" Type="${REL}/hyperlink" Target="https://example.com/a.png" TargetMode="External"/>` + image("rId2", "../media/image3.png")),
  "xl/media/image1.png": PNG, "xl/media/image2.png": PNG, "xl/media/image3.png": PNG,
}

async function xlsx(rows: string, parts: Record<string, string | Buffer> = PARTS): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  zip.file("xl/workbook.xml", `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`)
  zip.file("xl/_rels/workbook.xml.rels", RELS(`<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>`))
  zip.file("xl/worksheets/sheet1.xml", `<worksheet xmlns="${MAIN}"><sheetData>${rows}</sheetData></worksheet>`)
  for (const [path, data] of Object.entries(parts)) zip.file(path, data)
  return zip.generateAsync({ type: "arraybuffer" })
}
async function read(file: ArrayBuffer, options: ParseOptions = { xlsxImages: true }) {
  const r = await parse(file, options)
  assert.ok(r.success)
  return r
}
const row = (n: number, cells: string) => `<row r="${n}">${cells}</row>`
const line = (md: string, head: string) => md.split("\n").find(l => l.startsWith(`| ${head} |`))
const ROWS = row(1, text("A1", "이름") + text("B1", "사진")) + row(2, text("A2", "가") + rich("B2", 1)) + row(3, text("A3", "나") + rich("B3", 2))
  + row(4, text("A4", "다") + rich("B4", 3)) + row(5, text("A5", "라") + rich("B5", 1))

describe("XLSX 칸 안 그림", () => {
  it("칸 그림·IMAGE 함수 그림을 그 칸에 낸다 (관계 차례대로 찾고, 같은 그림은 같은 이름)", async () => {
    const r = await read(await xlsx(ROWS))
    assert.deepEqual(["가", "나", "다", "라"].map(h => line(r.markdown, h)), ["| 가 | ![image](image_001.png) |", "| 나 | ![image](image_002.png) |", "| 다 | ![image](image_003.png) |", "| 라 | ![image](image_001.png) |"])
    assert.deepEqual(r.images?.map(i => i.source), ["xl/media/image2.png", "xl/media/image1.png", "xl/media/image3.png"])
  })

  it("xlsxImages 를 끄면 종전 출력 그대로", async () => {
    const r = await read(await xlsx(ROWS), {})
    assert.equal(line(r.markdown, "가"), "| 가 | #VALUE! |")
    assert.equal(r.images, undefined)
  })

  it("imageAlt 면 칸 그림의 설명도", async () => {
    const r = await read(await xlsx(ROWS), { xlsxImages: true, imageAlt: true })
    assert.equal(line(r.markdown, "나"), "| 나 | ![image](image_002.png)<br>*그림: 정문 앞 사진* |")
    assert.equal(line(r.markdown, "가"), "| 가 | ![image](image_001.png) |")
  })

  it("바이트 없는 IMAGE 는 알리고 글을 두며, 그림이 아닌 리치 값(분할 오류)과 보통 오류는 그대로", async () => {
    const r = await read(await xlsx(row(1, text("A1", "가") + rich("B1", 4) + rich("C1", 5) + `<c r="D1" t="e"><v>#N/A</v></c>` + rich("E1", 99))))
    assert.equal(line(r.markdown, "가"), "| 가 | #VALUE! | #VALUE! | #N/A | #VALUE! |")
    assert.deepEqual(r.warnings?.map(w => w.code), ["SKIPPED_IMAGE"])
    assert.ok(!r.warnings![0].message.includes("example.com"))
  })

  it("리치 값 파트가 없거나 깨져도 시트 글은 나온다", async () => {
    const broken: Array<Record<string, string | Buffer>> = [{}, { ...PARTS, "xl/richData/rdrichvalue.xml": "<rvData" }, { ...PARTS, "xl/metadata.xml": "글" }, { ...PARTS, "xl/media/image2.png": "그림 아님" }]
    for (const parts of broken) assert.match(line((await read(await xlsx(ROWS, parts))).markdown, "가")!, /^\| 가 \| (?:#VALUE!|!\[image\]\(image_\d+\.png\)) \|$/)
    for (const name of Object.keys(PARTS)) {
      const { [name]: _gone, ...rest } = PARTS
      assert.ok(line((await read(await xlsx(ROWS, rest))).markdown, "가"), name)
    }
  })

  it("칸 수만 개가 저마다 다른 번호를 써도 시간이 칸 수에 비례한다", async () => {
    const n = 20_000
    const many = { ...PARTS,
      "xl/metadata.xml": `<metadata xmlns="${MAIN}" xmlns:xlrd="${RICH}"><metadataTypes><metadataType name="XLRICHVALUE"/></metadataTypes><futureMetadata name="XLRICHVALUE">${`<bk><extLst><ext><xlrd:rvb i="0"/></ext></extLst></bk>`.repeat(n)}</futureMetadata><valueMetadata>${Array.from({ length: n }, (_, i) => `<bk><rc t="1" v="${i}"/></bk>`).join("")}</valueMetadata></metadata>` }
    const file = await xlsx(Array.from({ length: n }, (_, i) => row(i + 1, rich(`A${i + 1}`, i + 1))).join(""), many)
    const t = performance.now()
    const r = await read(file)
    assert.equal(r.images?.length, 1)
    assert.ok(!r.markdown.includes("#VALUE!"))
    assert.ok(performance.now() - t < budget(8_000))
  })

  it("rc 가 많은 번호 하나를 칸 여럿이 가리켜도 칸마다 다시 훑지 않는다", async () => {
    const n = 20_000
    const many = { ...PARTS, "xl/metadata.xml": `<metadata xmlns="${MAIN}" xmlns:xlrd="${RICH}"><metadataTypes><metadataType name="XLDAPR"/><metadataType name="XLRICHVALUE"/></metadataTypes><futureMetadata name="XLRICHVALUE"><bk><extLst><ext><xlrd:rvb i="0"/></ext></extLst></bk></futureMetadata><valueMetadata><bk>${`<rc t="1" v="0"/>`.repeat(n)}<rc t="2" v="0"/></bk></valueMetadata></metadata>` }
    const file = await xlsx(Array.from({ length: n }, (_, i) => row(i + 1, rich(`A${i + 1}`, 1))).join(""), many)
    const t = performance.now()
    assert.equal((await read(file)).markdown.split("![image](image_001.png)").length - 1, n)
    assert.ok(performance.now() - t < budget(8_000))
  })

  it("큰 리치 값 하나를 번호·칸 여럿이 가리켜도 설명 글이 예산을 넘지 않고 다시 읽지도 않는다", async () => {
    const n = 2_000, alt = "긴 설명 ".repeat(20_000)
    const many = { ...PARTS,
      "xl/richData/rdrichvalue.xml": `<rvData xmlns="${RICH}"><rv s="0"><v>0</v><v>5</v><v>${alt}</v>${"<v/>".repeat(50_000)}</rv></rvData>`,
      "xl/metadata.xml": `<metadata xmlns="${MAIN}" xmlns:xlrd="${RICH}"><metadataTypes><metadataType name="XLRICHVALUE"/></metadataTypes><futureMetadata name="XLRICHVALUE"><bk><extLst><ext><xlrd:rvb i="0"/></ext></extLst></bk></futureMetadata><valueMetadata>${`<bk><rc t="1" v="0"/></bk>`.repeat(n)}</valueMetadata></metadata>` }
    const file = await xlsx(Array.from({ length: n }, (_, i) => row(i + 1, rich(`A${i + 1}`, i + 1))).join(""), many)
    const t = performance.now()
    const r = await read(file, { xlsxImages: true, imageAlt: true })
    assert.ok(r.markdown.length < 20_000_000, String(r.markdown.length))
    assert.equal(r.markdown.split("![image](image_001.png)").length - 1, n)
    assert.ok(r.warnings?.some(w => w.code === "PARTIAL_PARSE" && w.message.includes("칸 그림 설명")))
    assert.ok(performance.now() - t < budget(8_000))
  })
})
