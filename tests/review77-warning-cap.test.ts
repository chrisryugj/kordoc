/**
 * 77회차: 반복 경고 상한(src/shared/warning-cap.ts)을 DOCX·PPTX·HWPX·HWP5·HWP3 그림·개체 경고에도.
 * 형식마다 같은 사유 경고 30건짜리 조작 문서 → 처음 10건 + "… 경고 20건 생략 (같은 사유: …)" 한 줄
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { parseHwpxDocument } from "../src/hwpx/parser.js"
import { extractImagesFromZip } from "../src/hwpx/images.js"
import { resolveImageBlocks } from "../src/hwp5/images.js"
import { parseHwp3Document } from "../src/hwp3/parser.js"
import { parseSection, createHwp5DocState } from "../src/hwp5/parser.js"
import { readRecords, TAG_PARA_HEADER, TAG_CTRL_HEADER, TAG_SHAPE_COMPONENT, TAG_SHAPE_COMPONENT_PICTURE, type HwpDocInfo } from "../src/hwp5/record.js"
import type { IRBlock, ParseWarning } from "../src/types.js"

const N = 30
const messages = (w: ParseWarning[] | undefined, code = "SKIPPED_IMAGE") => (w ?? []).filter(x => x.code === code).map(x => x.message)
function capped(list: string[], label: string, reason: string) {
  assert.equal(list.length, 11, list.join("\n"))
  assert.equal(list[10], `${label} 경고 20건 생략 (같은 사유: ${reason})`)
}

describe("반복 경고 상한: DOCX·PPTX", () => {
  it("DOCX: 그림 관계 30개가 그림 아닌 파트(.bin)를 가리키면 10줄 + 요약", async () => {
    const zip = new JSZip()
    const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    const blips = Array.from({ length: N }, (_, i) => `<w:p><w:r><w:drawing><a:blip r:embed="r${i}"/></w:drawing></w:r></w:p>`).join("")
    zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
    zip.file("word/document.xml", `<w:document ${W}><w:body><w:p><w:r><w:t>본문</w:t></w:r></w:p>${blips}</w:body></w:document>`)
    zip.file("word/_rels/document.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${Array.from({ length: N }, (_, i) => `<Relationship Id="r${i}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="embeddings/ole${i}.bin"/>`).join("")}</Relationships>`)
    for (let i = 0; i < N; i++) zip.file(`word/embeddings/ole${i}.bin`, "x")
    const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
    assert.ok(r.success, r.success ? "" : r.error)
    capped(messages(r.warnings), "DOCX 그림", "그림이 아닌 파트라 읽지 않음")
  })

  it("PPTX: 그림 30개가 그림 아닌 파트(.bin)를 가리키면 10줄 + 요약", async () => {
    const zip = new JSZip()
    const P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
    const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
    const pics = Array.from({ length: N }, (_, i) => `<p:pic><p:nvPicPr><p:cNvPr id="${i + 2}" name="p"/></p:nvPicPr><p:blipFill><a:blip r:embed="r${i}"/></p:blipFill></p:pic>`).join("")
    zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
    zip.file("ppt/presentation.xml", `<p:presentation ${P}><p:sldIdLst><p:sldId id="256" r:id="s1"/></p:sldIdLst></p:presentation>`)
    zip.file("ppt/_rels/presentation.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s1" Type="${REL}/slide" Target="slides/slide1.xml"/></Relationships>`)
    zip.file("ppt/slides/slide1.xml", `<p:sld ${P}><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>본문</a:t></a:r></a:p></p:txBody></p:sp>${pics}</p:spTree></p:cSld></p:sld>`)
    zip.file("ppt/slides/_rels/slide1.xml.rels", `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${Array.from({ length: N }, (_, i) => `<Relationship Id="r${i}" Type="${REL}/image" Target="../embeddings/ole${i}.bin"/>`).join("")}</Relationships>`)
    for (let i = 0; i < N; i++) zip.file(`ppt/embeddings/ole${i}.bin`, "x")
    const r = await parse(await zip.generateAsync({ type: "arraybuffer" }))
    assert.ok(r.success, r.success ? "" : r.error)
    capped(messages(r.warnings), "PPTX 그림", "그림이 아닌 파트라 읽지 않음")
  })
})

describe("반복 경고 상한: HWPX", () => {
  it("그림 파일이 없는 그림 30개 → 10줄 + 요약", async () => {
    const blocks: IRBlock[] = Array.from({ length: N }, (_, i) => ({ type: "image", text: `none${i}`, pageNumber: 1 }))
    const warnings: ParseWarning[] = []
    await extractImagesFromZip(new JSZip(), blocks, { total: 0 }, warnings)
    capped(messages(warnings), "HWPX 그림", "이미지 파일 없음")
  })

  it("그림 참조·글 없는 그림 틀 30개(스킵된 요소: pic) → 10줄 + 요약", async () => {
    const NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
    const rects = Array.from({ length: N }, () => `<hp:pic id="1"/>`).join("")
    const zip = new JSZip()
    zip.file("mimetype", "application/hwp+zip")
    zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${NS}><hp:p id="0"><hp:run><hp:t>본문</hp:t>${rects}</hp:run></hp:p></hs:sec>`)
    const r = await parseHwpxDocument(await zip.generateAsync({ type: "arraybuffer" }))
    capped(messages(r.warnings), "HWPX 개체", "스킵된 요소: pic")
  })
})

describe("반복 경고 상한: HWP5·HWP3", () => {
  it("HWP5: BinData 없는 그림 30개 → 10줄 + 요약", () => {
    const blocks: IRBlock[] = Array.from({ length: N }, (_, i) => ({ type: "image", text: String(i + 1), pageNumber: 1 }))
    const warnings: ParseWarning[] = []
    resolveImageBlocks(new Map(), blocks, warnings)
    capped(messages(warnings), "HWP 그림", "BinData 없음")
  })

  it("HWP5: 외부 연결 그림 30개 → 10줄 + 요약", () => {
    const rec = (tagId: number, level: number, data: Buffer) => {
      const h = Buffer.alloc(4)
      h.writeUInt32LE((tagId & 0x3ff) | ((level & 0x3ff) << 10) | (data.length << 20), 0)
      return Buffer.concat([h, data])
    }
    const recs = Array.from({ length: N }, (_, i) => {
      const pic = Buffer.alloc(80)
      pic.writeUInt16LE(i + 1, 71)
      return [rec(TAG_PARA_HEADER, 0, Buffer.alloc(12)), rec(TAG_CTRL_HEADER, 1, Buffer.concat([Buffer.from(" osg", "ascii"), Buffer.alloc(40)])),
        rec(TAG_SHAPE_COMPONENT, 2, Buffer.from("cip$", "ascii")), rec(TAG_SHAPE_COMPONENT_PICTURE, 3, pic)]
    }).flat()
    const docInfo: HwpDocInfo = { charShapes: [], paraShapes: [], styles: [], binData: Array.from({ length: N }, () => ({ kind: "link" as const })), numberings: [], bullets: [], borderEdges: [] } as unknown as HwpDocInfo
    const warnings: ParseWarning[] = []
    parseSection(readRecords(Buffer.concat(recs)), docInfo, warnings, 1, createHwp5DocState())
    capped(messages(warnings), "HWP 그림", "외부 연결 이미지")
  })

  it("HWP3: 바이트 없는 그림 30개 → 10줄 + 요약", () => {
    const sig = Buffer.alloc(30)
    Buffer.from("HWP Document File V3.00", "ascii").copy(sig)
    const END = Buffer.alloc(43)
    const pics = Array.from({ length: N }, (_, i) => {
      const head = Buffer.alloc(8)
      head.writeUInt16LE(11, 0)
      head.writeUInt16LE(11, 6)
      const info = Buffer.alloc(348)
      info[74] = 2
      Buffer.from(`E$$${String(i).padStart(5, "0")}.png`, "ascii").copy(info, 83)
      const header = Buffer.alloc(43)
      header[0] = 1
      header.writeUInt16LE(4, 1)
      return Buffer.concat([header, head, info, END])
    })
    const body = Buffer.concat([Buffer.alloc(16), ...pics, END, Buffer.alloc(4)])
    const r = parseHwp3Document(new Uint8Array(Buffer.concat([sig, Buffer.alloc(128), Buffer.alloc(1008), body])).buffer)
    capped(messages(r.warnings), "HWP3 그림", "그림 데이터 없음(외부 연결 그림·OLE 개체)")
  })
})
