import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { parse, parseOdt } from "../src/index.js"

const office = "urn:oasis:names:tc:opendocument:xmlns:office:1.0"
const text = "urn:oasis:names:tc:opendocument:xmlns:text:1.0"
const table = "urn:oasis:names:tc:opendocument:xmlns:table:1.0"
const draw = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0"
const link = "http://www.w3.org/1999/xlink"
const manifestNs = "urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"
const ns = `xmlns:o="${office}" xmlns:t="${text}" xmlns:g="${table}" xmlns:d="${draw}" xmlns:l="${link}"`

/** 1×1 PNG */
const PNG = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8cfc0f01f0005000201a2f6e5d10000000049454e44ae426082", "hex")
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 0xff, 0xd9])
/** LibreOffice 개체 미리보기 같은 그림 아닌 메타파일 */
const SVM = Buffer.from("VCLMTF\x00\x00\x01\x00", "latin1")

function document(body: string): string {
  return `<o:document-content ${ns} o:version="1.3"><o:body><o:text>${body}</o:text></o:body></o:document-content>`
}

function frame(inner: string): string {
  return `<d:frame d:name="그림1">${inner}</d:frame>`
}

async function archive(body: string, parts: Record<string, Buffer | string> = {}, types: Record<string, string> = {}): Promise<ArrayBuffer> {
  const zip = new JSZip()
  zip.file("mimetype", "application/vnd.oasis.opendocument.text", { compression: "STORE" })
  zip.file("content.xml", document(body))
  const entries = Object.entries(types).map(([path, type]) => `<m:file-entry m:full-path="${path}" m:media-type="${type}"/>`).join("")
  zip.file("META-INF/manifest.xml", `<m:manifest xmlns:m="${manifestNs}"><m:file-entry m:full-path="/" m:media-type="application/vnd.oasis.opendocument.text"/>${entries}</m:manifest>`)
  for (const [name, data] of Object.entries(parts)) zip.file(name, data)
  return zip.generateAsync({ type: "arraybuffer" })
}

async function ok(file: ArrayBuffer, options?: Parameters<typeof parse>[1]) {
  const parsed = await parse(file, options)
  if (!parsed.success) assert.fail(parsed.error)
  return parsed
}

describe("ODT 그림", () => {
  it("문단 안 프레임 그림을 그 자리 그림 블록과 images 로 낸다", async () => {
    const file = await archive(`<t:p>그림 앞 ${frame(`<d:image l:href="Pictures/a.png"/>`)}그림 뒤</t:p><t:p>끝</t:p>`, { "Pictures/a.png": PNG })
    const parsed = await ok(file)
    assert.deepEqual(parsed.blocks.map(b => [b.type, b.text]), [["paragraph", "그림 앞"], ["image", "image_001.png"], ["paragraph", "그림 뒤"], ["paragraph", "끝"]])
    assert.match(parsed.markdown, /^그림 앞\n+!\[image\]\(image_001\.png\)\n+그림 뒤\n+끝$/)
    assert.equal(parsed.images?.length, 1)
    assert.equal(parsed.images?.[0].mimeType, "image/png")
    assert.equal(parsed.images?.[0].source, "Pictures/a.png")
    assert.deepEqual(Buffer.from(parsed.images![0].data), PNG)
    assert.equal(parsed.warnings, undefined)
    assert.deepEqual(await parseOdt(file), parsed)
  })

  it("같은 그림은 한 번만 담고, 확장자 없는 파트는 manifest 형식·바이트로 가린다", async () => {
    const file = await archive(
      `${frame(`<d:image l:href="./Pictures/a.png"/>`)}${frame(`<d:image l:href="Pictures/b"/>`)}${frame(`<d:image l:href="Pictures/a.png"/>`)}${frame(`<d:image l:href="Pictures/c"/>`)}`,
      { "Pictures/a.png": PNG, "Pictures/b": JPEG, "Pictures/c": PNG },
      { "Pictures/b": "image/jpeg" },
    )
    const parsed = await ok(file)
    assert.deepEqual(parsed.blocks.map(b => b.text), ["image_001.png", "image_002.jpg", "image_001.png", "image_003.png"])
    assert.deepEqual(parsed.images?.map(i => [i.filename, i.mimeType, i.source]), [
      ["image_001.png", "image/png", "Pictures/a.png"], ["image_002.jpg", "image/jpeg", "Pictures/b"], ["image_003.png", "image/png", "Pictures/c"],
    ])
  })

  it("파트 이름의 확장자가 그림 형식이 아니면 manifest 형식·바이트로 정한 확장자로 낸다", async () => {
    const parts = { "Pictures/a.html": PNG, "Pictures/b.sh": Buffer.from("echo 1"), "Pictures/c.exe": Buffer.from("echo 1") }
    const parsed = await ok(await archive(Object.keys(parts).map(p => frame(`<d:image l:href="${p}"/>`)).join(""), parts, { "Pictures/b.sh": "image/jpeg" }))
    assert.deepEqual(parsed.images?.map(i => [i.filename, i.source]), [["image_001.png", "Pictures/a.html"], ["image_002.jpg", "Pictures/b.sh"]])
  })

  it("프레임은 첫 대체 표현만 읽고, 읽지 못한 그림은 번호를 차지하지 않고 다음 표현으로 넘어간다", async () => {
    const file = await archive([
      // 글상자가 먼저면 그림은 읽지 않는다
      frame(`<d:text-box><t:p>글상자</t:p></d:text-box><d:image l:href="Pictures/unused.png"/>`),
      // 개체(차트 등)는 읽지 않으므로 대체 그림을 낸다. 그림 아닌 미리보기는 건너뛴다
      frame(`<d:object l:href="./Object 1"/><d:image l:href="./ObjectReplacements/Object 1"/>`),
      frame(`<d:object l:href="./Object 2"/><d:image l:href="Pictures/chart.png"/>`),
      // 없는 파트·패키지 밖·바깥 주소는 읽지 않는다
      frame(`<d:image l:href="Pictures/missing.png"/>`),
      frame(`<d:image l:href="../outside.png"/>`),
      frame(`<d:image l:href="https://example.org/a.png"/><d:text-box><t:p>대체 글</t:p></d:text-box>`),
    ].join(""), { "Pictures/unused.png": PNG, "ObjectReplacements/Object 1": SVM, "Pictures/chart.png": PNG, "outside.png": PNG })
    const parsed = await ok(file)
    assert.deepEqual(parsed.blocks.map(b => [b.type, b.text]), [["paragraph", "글상자"], ["image", "image_001.png"], ["paragraph", "대체 글"]])
    assert.deepEqual(parsed.images?.map(i => i.source), ["Pictures/chart.png"])
    const skipped = parsed.warnings?.filter(w => w.code === "SKIPPED_IMAGE").map(w => w.message) ?? []
    assert.equal(skipped.length, 4)
    assert.ok(skipped.some(m => m.includes("ObjectReplacements/Object 1") && m.includes("그림 형식을 알 수 없음")))
    assert.ok(skipped.some(m => m.includes("Pictures/missing.png")))
    assert.ok(!skipped.some(m => m.includes("example.org") || m.includes("outside.png")))
  })

  it("스크립트가 든 SVG 는 그림으로 내지 않는다", async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`
    const parsed = await ok(await archive(frame(`<d:image l:href="Pictures/x.svg"/>`), { "Pictures/x.svg": svg }))
    assert.deepEqual(parsed.images?.map(i => [i.filename, i.mimeType]), [["image_001.bin", "application/octet-stream"]])
    const clean = await ok(await archive(frame(`<d:image l:href="Pictures/y.svg"/>`), { "Pictures/y.svg": `<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>` }))
    assert.deepEqual(clean.images?.map(i => [i.filename, i.mimeType]), [["image_001.svg", "image/svg+xml"]])
  })

  it("images: false 면 자리 표시만 남기고 바이트는 싣지 않는다", async () => {
    const file = await archive(`<t:p>앞${frame(`<d:image l:href="Pictures/a.png"/>`)}</t:p>`, { "Pictures/a.png": PNG })
    const parsed = await ok(file, { images: false })
    assert.match(parsed.markdown, /^앞\n+!\[image\]\(image_001\.png\)$/)
    assert.equal(parsed.images, undefined)
  })

  it("images: false 여도 자리 표시는 images: true 와 같다 (확장자·manifest 형식이 없는 파트도 바이트로 가린다)", async () => {
    const file = await archive(`${frame(`<d:image l:href="Pictures/b"/>`)}${frame(`<d:image l:href="Pictures/a.png"/>`)}`, { "Pictures/a.png": PNG, "Pictures/b": JPEG })
    const withBytes = await ok(file)
    const noBytes = await ok(file, { images: false })
    assert.deepEqual(withBytes.blocks.map(b => b.text), ["image_001.jpg", "image_002.png"])
    assert.deepEqual(noBytes.blocks.map(b => b.text), withBytes.blocks.map(b => b.text))
    assert.equal(noBytes.images, undefined)
  })

  it("패키지에 넣지 않고 office:binary-data(base64)로 품은 그림도 낸다", async () => {
    const file = await archive(`<t:p>앞</t:p>${frame(`<d:image><o:binary-data>\n${PNG.toString("base64").replace(/(.{20})/g, "$1\n")}</o:binary-data></d:image>`)}${frame(`<d:image><o:binary-data>!!!</o:binary-data></d:image><d:text-box><t:p>대체 글</t:p></d:text-box>`)}`)
    const parsed = await ok(file)
    assert.deepEqual(parsed.blocks.map(b => [b.type, b.text]), [["paragraph", "앞"], ["image", "image_001.png"], ["paragraph", "대체 글"]])
    assert.deepEqual(Buffer.from(parsed.images![0].data), PNG)
    assert.ok(parsed.warnings?.some(w => w.code === "SKIPPED_IMAGE" && w.message.includes("binary-data")))
    assert.ok(!parsed.warnings?.some(w => w.message.includes("패키지 밖")))
    const noBytes = await ok(file, { images: false })
    assert.deepEqual(noBytes.blocks.map(b => b.text), ["앞", "image_001.png", "대체 글"])
    assert.equal(noBytes.images, undefined)
  })

  it("표 칸 안 그림은 칸 블록으로 내고, 각주 안 그림은 내지 않는다", async () => {
    const file = await archive(
      `<g:table><g:table-row><g:table-cell><t:p>칸 글${frame(`<d:image l:href="Pictures/a.png"/>`)}</t:p></g:table-cell><g:table-cell><t:p>옆</t:p></g:table-cell></g:table-row></g:table>` +
      `<t:p>본문<t:note t:note-class="footnote"><t:note-citation>1</t:note-citation><t:note-body><t:p>각주${frame(`<d:image l:href="Pictures/b.png"/>`)}</t:p></t:note-body></t:note></t:p>`,
      { "Pictures/a.png": PNG, "Pictures/b.png": PNG },
    )
    const parsed = await ok(file)
    const cell = parsed.blocks[0].table!.cells[0][0]
    assert.equal(cell.text, "칸 글")
    assert.deepEqual(cell.blocks?.map(b => [b.type, b.text]), [["paragraph", "칸 글"], ["image", "image_001.png"]])
    assert.match(parsed.markdown, /칸 글[\s\S]*image_001\.png/)
    assert.equal(parsed.blocks[1].footnoteText, "각주")
    assert.deepEqual(parsed.images?.map(i => i.source), ["Pictures/a.png"])
  })
})

describe("ODT 그림 설명 (imageAlt)", () => {
  const v = `xmlns:v="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"`
  const pic = (inner: string, path = "Pictures/a.png") => `<d:frame d:name="그림1" ${v}>${inner}<d:image l:href="${path}"/></d:frame>`

  it("svg:desc 를, 없으면 svg:title 을 그림 블록 alt 와 다음 줄로 낸다", async () => {
    const file = await archive(
      `<t:p>앞</t:p>${pic(`<v:title>제목</v:title><v:desc>  분기별   매출 그래프 </v:desc>`)}${pic(`<v:title>회사 로고</v:title>`, "Pictures/b.png")}`,
      { "Pictures/a.png": PNG, "Pictures/b.png": PNG },
    )
    const parsed = await ok(file, { imageAlt: true })
    assert.deepEqual(parsed.blocks.filter(b => b.type === "image").map(b => b.alt), ["분기별 매출 그래프", "회사 로고"])
    assert.match(parsed.markdown, /!\[image\]\(image_001\.png\)\n\*그림: 분기별 매출 그래프\*/)
    assert.match(parsed.markdown, /!\[image\]\(image_002\.png\)\n\*그림: 회사 로고\*/)
    // images: false 여도 낸다
    const noBytes = await ok(file, { imageAlt: true, images: false })
    assert.deepEqual(noBytes.blocks.filter(b => b.type === "image").map(b => b.alt), ["분기별 매출 그래프", "회사 로고"])
  })

  it("옵션을 끄면 출력이 그대로이고, 경로·파일 이름·자동 이름 설명은 켜도 뺀다", async () => {
    const file = await archive([
      pic(`<v:desc>C:\\Users\\홍길동\\사진\\a.png</v:desc>`),
      pic(`<v:desc>IMG_1234.JPG</v:desc>`),
      pic(`<v:desc>그림 3</v:desc><v:title>사람이 쓴 제목</v:title>`),
      pic(`<v:desc>12345</v:desc>`),
    ].join(""), { "Pictures/a.png": PNG })
    const plain = await ok(file)
    assert.ok(plain.blocks.every(b => b.alt === undefined))
    assert.doesNotMatch(plain.markdown, /그림:/)
    const parsed = await ok(file, { imageAlt: true })
    // 설명이 걸러지면 제목을 쓴다
    assert.deepEqual(parsed.blocks.map(b => b.alt), [undefined, undefined, "사람이 쓴 제목", undefined])
  })

  it("설명 글의 $·첨자 태그 모양 글자는 DOCX·PPTX 그림 설명처럼 글자로 담는다", async () => {
    const file = await archive(pic(`<v:desc>가격 $5 &lt;sub&gt;x&lt;/sub&gt;</v:desc>`), { "Pictures/a.png": PNG })
    const parsed = await ok(file, { imageAlt: true })
    assert.equal(parsed.blocks[0].alt, "가격 \\$5 \\<sub>x\\</sub>")
    assert.ok(!parsed.markdown.includes("$5 <sub>"), parsed.markdown)
  })

  it("표 칸 안 그림 설명은 칸 안에 <br> 로 붙는다", async () => {
    const file = await archive(`<g:table><g:table-row><g:table-cell><t:p>칸${pic(`<v:desc>칸 그림</v:desc>`)}</t:p></g:table-cell><g:table-cell><t:p>옆</t:p></g:table-cell></g:table-row></g:table>`, { "Pictures/a.png": PNG })
    const parsed = await ok(file, { imageAlt: true })
    assert.equal(parsed.blocks[0].table!.cells[0][0].blocks?.[1].alt, "칸 그림")
    assert.match(parsed.markdown, /image_001\.png\)<br>\*그림: 칸 그림\*/)
  })
})
