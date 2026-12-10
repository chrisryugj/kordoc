/**
 * 59차 리뷰: precheckZipSize 는 중앙 디렉터리의 엔트리 이름으로 그림·개체 파트(ppt/embeddings/*·*.bin 등, 합계에서 뺌)를 가렸는데
 * JSZip 은 지역 헤더의 이름(중앙 디렉터리 유니코드 경로 확장이 있으면 그것)을 "."·".." 를 풀어 파일을 만든다.
 * 중앙 디렉터리 이름만 개체 폴더로 바꾼 그림 16개(각 64MB, 파일 1MB)가 100MB 상한을 지나 1GB 를 풀었다(RSS 1.3GB).
 * 이제 JSZip 이 쓸 이름과 틀림없이 같을 때만 그림·개체로 치고, 아니면 합계에 센다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import zlib from "node:zlib"
import { parse } from "../src/index.js"
import { precheckZipSize } from "../src/utils.js"

const NS = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
const RELS = (body: string) => `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`
// PPTX 파서와 같은 판정식
const MEDIA = { re: /^ppt\/(?:media|embeddings)\//, skip: false, never: /^ppt\/(?:embeddings\/.*|media\/.+\.(?:mp4|m4v|mov|avi|wmv|mpe?g|mkv|webm|mp3|wav|m4a|wma|aac|ogg|flac|mid|bin))$/i }

interface Entry { local: string; central: string; data: Buffer; method: number; size: number; crc: number; extra?: Buffer }

function zipOf(files: Entry[]): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = []
  let off = 0
  for (const f of files) {
    const ln = Buffer.from(f.local), cn = Buffer.from(f.central), ex = f.extra ?? Buffer.alloc(0)
    const h = Buffer.alloc(30)
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(f.method, 8); h.writeUInt32LE(f.crc, 14)
    h.writeUInt32LE(f.data.length, 18); h.writeUInt32LE(f.size, 22); h.writeUInt16LE(ln.length, 26)
    const c = Buffer.alloc(46)
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(f.method, 10); c.writeUInt32LE(f.crc, 16)
    c.writeUInt32LE(f.data.length, 20); c.writeUInt32LE(f.size, 24); c.writeUInt16LE(cn.length, 28); c.writeUInt16LE(ex.length, 30); c.writeUInt32LE(off, 42)
    parts.push(h, ln, f.data); central.push(c, cn, ex)
    off += 30 + ln.length + f.data.length
  }
  const cd = Buffer.concat(central)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 8); eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(off, 16)
  return Buffer.concat([...parts, cd, eocd])
}

/** 그림 n 개(0 바이트 mb MB), name(k) 가 [지역 이름, 중앙 이름, 확장] */
function pptx(n: number, mb: number, name: (k: number) => [string, string, Buffer?]): Buffer {
  const raw = Buffer.alloc(mb * 1024 * 1024)
  const comp = zlib.deflateRawSync(raw)
  const crc = zlib.crc32(raw)
  let pics = "", rels = ""
  for (let k = 1; k <= n; k++) {
    pics += `<p:pic><p:nvPicPr><p:cNvPr id="${k + 1}" name="p${k}"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId${k}"/></p:blipFill><p:spPr/></p:pic>`
    rels += `<Relationship Id="rId${k}" Type="${REL}/image" Target="../media/image${k}.png"/>`
  }
  const files: Entry[] = []
  const plain = (nm: string, s: string) => { const d = Buffer.from(s); files.push({ local: nm, central: nm, data: d, method: 0, size: d.length, crc: zlib.crc32(d) }) }
  plain("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
  plain("ppt/presentation.xml", `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`)
  plain("ppt/_rels/presentation.xml.rels", RELS(`<Relationship Id="rId1" Type="${REL}/slide" Target="slides/slide1.xml"/>`))
  plain("ppt/slides/slide1.xml", `<p:sld ${NS}><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${pics}</p:spTree></p:cSld></p:sld>`)
  plain("ppt/slides/_rels/slide1.xml.rels", RELS(rels))
  for (let k = 1; k <= n; k++) {
    const [local, central, extra] = name(k)
    files.push({ local, central, extra, data: comp, method: 8, size: raw.length, crc })
  }
  return zipOf(files)
}

/** 유니코드 경로 확장(0x7075): 판 1, 지역 이름의 CRC, 이름 */
function upath(localName: string, real: string): Buffer {
  const nm = Buffer.from(real)
  const b = Buffer.alloc(4 + 5 + nm.length)
  b.writeUInt16LE(0x7075, 0); b.writeUInt16LE(5 + nm.length, 2); b.writeUInt8(1, 4); b.writeUInt32LE(zlib.crc32(Buffer.from(localName)), 5); nm.copy(b, 9)
  return b
}

const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer
const LIMIT = 4 * 1024 * 1024 // 그림 3개 × 2MB 가 넘는 상한

test("이름이 같은 개체 파트(.bin)는 지금처럼 합계에서 뺀다 (대조)", () => {
  const r = precheckZipSize(ab(pptx(3, 2, k => [`ppt/embeddings/ole${k}.bin`, `ppt/embeddings/ole${k}.bin`])), LIMIT, 10000, MEDIA)
  assert.ok(r.totalUncompressed < 1024 * 1024)
})

test("중앙 디렉터리 이름만 개체 폴더로 바꾼 그림은 합계에 센다", () => {
  // 고치기 전: 중앙 이름(ppt/embeddings/oleK.bin)으로 가려 합계에서 빠졌다
  assert.throws(() => precheckZipSize(ab(pptx(3, 2, k => [`ppt/media/image${k}.png`, `ppt/embeddings/ole${k}.bin`])), LIMIT, 10000, MEDIA), /비압축 크기 초과/)
})

test("유니코드 경로 확장으로 그림 이름을 대는 개체 파트도 합계에 센다", () => {
  const nm = (k: number): [string, string, Buffer] => [`ppt/embeddings/ole${k}.bin`, `ppt/embeddings/ole${k}.bin`, upath(`ppt/embeddings/ole${k}.bin`, `ppt/media/image${k}.png`)]
  assert.throws(() => precheckZipSize(ab(pptx(3, 2, nm)), LIMIT, 10000, MEDIA), /비압축 크기 초과/)
})

test("'..' 로 그림 폴더에 풀리는 개체 이름도 합계에 센다", () => {
  const nm = (k: number): [string, string] => [`ppt/embeddings/../media/image${k}.png`, `ppt/embeddings/../media/image${k}.png`]
  assert.throws(() => precheckZipSize(ab(pptx(3, 2, nm)), LIMIT, 10000, MEDIA), /비압축 크기 초과/)
})

test("parse: 중앙 디렉터리 이름만 바꾼 그림 3개(각 40MB)는 PPTX 압축 해제 상한(100MB)에 걸린다", async () => {
  const r = await parse(ab(pptx(3, 40, k => [`ppt/media/image${k}.png`, `ppt/embeddings/ole${k}.bin`])))
  assert.equal(r.success, false)
  assert.match(r.error ?? "", /비압축 크기 초과/)
})
