import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse } from "../src/index.js"

const W =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL_IMAGE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

async function buildDocxWithImageTarget(target: string, entryPath: string): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  zip.file("word/document.xml", `<w:document ${W}><w:body><w:p><w:r><w:drawing><a:blip r:embed="r1"/></w:drawing></w:r></w:p></w:body></w:document>`)
  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="${REL_IMAGE}" Target="${target}"/></Relationships>`,
  )
  zip.file(entryPath, PNG)
  return zip.generateAsync({ type: "arraybuffer" })
}

describe("DOCX NEVER_READ_RE normalized path check", () => {
  it("skips word/embeddings/* referenced via dot segments (media/../embeddings/*)", async () => {
    for (const [target, entry] of [
      ["media/../embeddings/ole1.xlsx", "word/embeddings/ole1.xlsx"],
      ["media/../embeddings/ole1.dat", "word/embeddings/ole1.dat"],
      ["media/./../embeddings/ole1.png", "word/embeddings/ole1.png"],
    ] as const) {
      const r = await parse(await buildDocxWithImageTarget(target, entry), { images: true })
      assert.equal(r.success, true)
      if (!r.success) continue
      assert.deepEqual(r.blocks.filter(b => b.type === "image"), [], target)
      assert.equal(r.images, undefined, target)
      assert.deepEqual(
        r.warnings?.filter(w => w.code === "SKIPPED_IMAGE").map(w => w.message),
        [`그림이 아닌 파트라 읽지 않음: ${entry}`],
        target,
      )
    }
  })

  it("still extracts valid images under word/media/* referenced via dot segments", async () => {
    const r = await parse(await buildDocxWithImageTarget("media/../media/photo.png", "word/media/photo.png"), { images: true })
    assert.equal(r.success, true)
    if (!r.success) return
    assert.deepEqual(r.blocks.filter(b => b.type === "image").map(b => b.text), ["image_001.png"])
    assert.equal(r.images?.length, 1)
    assert.equal(r.warnings?.some(w => w.code === "SKIPPED_IMAGE") ?? false, false)
  })
})
