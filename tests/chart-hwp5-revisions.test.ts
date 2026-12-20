import assert from "node:assert/strict"
import { createCipheriv } from "node:crypto"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { deflateRawSync, inflateRawSync } from "node:zlib"
import CFB from "cfb"
import JSZip from "jszip"
import { hwpxToHwp, parse } from "../src/index.js"
import { tbl, tc } from "../src/hwpx/gen-gongmun-extra.js"
import { loadRhwp } from "../src/hwpx/rhwp.js"
import { parseHwp5Document } from "../src/hwp5/parser.js"
import { chartLayoutTesting } from "../src/render/chart-layout.js"
import { _decryptDistributePayload, _extractAesKey } from "../src/hwp5/crypto.js"
import { derivePasswordKey } from "../src/hwp5/pw-crypto.js"
import { FLAG_COMPRESSED, FLAG_DISTRIBUTION, FLAG_ENCRYPTED, FLAG_TRACK_CHANGES, readRecords, TAG_PARA_HEADER, TAG_PARA_LINE_SEG, TAG_SHAPE_COMPONENT_OLE } from "../src/hwp5/record.js"
import type { ParseOptions } from "../src/types.js"

// 실제 OLE 차트와 Delete 기록, 작성자, 삭제 범위가 연결된 재현 문서.
const single = readFileSync(new URL("./fixtures/chart-hwp5/single-show.hwp", import.meta.url))
const legacy = readFileSync(new URL("./fixtures/chart-hwp5/legacy-show.hwp", import.meta.url))
const body = "/BodyText/Section0"
const view = "/ViewText/Section0"

function rewrite(
  input: Buffer,
  transform: (path: string, data: Buffer) => Buffer | null,
  additional: Array<[string, Buffer]> = [],
): Buffer {
  const source = CFB.parse(input)
  const result = CFB.utils.cfb_new()
  const root = source.FullPaths[0]
  source.FullPaths.forEach((fullPath: string, index: number) => {
    const entry = source.FileIndex[index]
    if (entry.type !== 2 || !entry.content || entry.name === "\x01Sh33tJ5") return
    const path = "/" + fullPath.slice(root.length)
    const data = transform(path, Buffer.from(entry.content))
    if (data) CFB.utils.cfb_add(result, path, data, { unsafe: true })
  })
  for (const [path, data] of additional) CFB.utils.cfb_add(result, path, data, { unsafe: true })
  return CFB.write(result, { type: "buffer" })
}

function stream(input: Buffer, path: string): Buffer {
  const entry = CFB.find(CFB.parse(input), path)
  assert.ok(entry?.content)
  return Buffer.from(entry.content)
}

function plainHeader(data: Buffer): Buffer {
  data.writeUInt32LE(data.readUInt32LE(36) & ~FLAG_TRACK_CHANGES, 36)
  return data
}

async function chartPngs(input: Buffer, options?: ParseOptions): Promise<Buffer[]> {
  const result = await parse(input, { chartImages: true, ...options })
  assert.ok(result.success, JSON.stringify(result))
  assert.ok(!result.warnings?.some(warning => warning.code === "SKIPPED_IMAGE"), JSON.stringify(result.warnings))
  return (result.images ?? []).filter(image => image.filename.startsWith("image_chart_")).map(image => Buffer.from(image.data))
}

test("HWP5 skips chart layout when the complete final body has no OLE records", async () => {
  assert.ok(await loadRhwp())
  // 조판은 worker 스레드에서 돈다: 이 스레드의 rhwp 를 지켜보면 늘 0 이라 엔진이 연 문서 수를 센다
  const opened = chartLayoutTesting.opened
  const plain = rewrite(single, (path, bytes) => path === view ? null : path === "/FileHeader" ? plainHeader(bytes) : bytes)
  for (const input of [plain, single]) {
    const expected = await parse(input)
    assert.ok(expected.success)
    assert.deepEqual(await parse(input, { chartImages: true }), expected)
  }
  assert.equal(chartLayoutTesting.opened, opened)
  assert.ok((await chartPngs(legacy)).length > 0)
  assert.ok(chartLayoutTesting.opened > opened, "차트가 남은 본문은 조판한다")
})

test("HWP5 still warns when the chart-free tracked body cannot be verified", async () => {
  const truncated = rewrite(single, (path, bytes) => path === body
    ? deflateRawSync(Buffer.concat([inflateRawSync(bytes), Buffer.from([1])]))
    : bytes)
  const missing = rewrite(single, (_, bytes) => bytes, [["/BodyText/Section2", stream(single, view)]])
  for (const [input, page] of [[truncated, 1], [missing, undefined]] as const) {
    const result = await parse(input, { chartImages: true })
    assert.ok(result.success)
    assert.deepEqual(result.warnings?.filter(warning => warning.code === "SKIPPED_IMAGE").map(warning => warning.page), [page])
    assert.ok(!result.images?.some(image => image.filename.startsWith("image_chart_")))
  }
})

for (const [name, seed, remaining] of [["OOXML", single, 0], ["legacy nested in a table", legacy, 1]] as const) {
  test(`HWP5 ${name} charts follow the final body with revision markup shown or hidden`, async () => {
    const draftBody = stream(seed, view)
    const accepted = rewrite(seed, (path, bytes) => path === view ? null : path === "/FileHeader" ? plainHeader(bytes) : bytes)
    const live = rewrite(accepted, (path, bytes) => path === body ? draftBody : bytes)
    const shown = await chartPngs(seed)
    const acceptedPngs = await chartPngs(accepted)
    const livePngs = await chartPngs(live)
    assert.equal(acceptedPngs.length, remaining)
    assert.equal(livePngs.length, remaining + 1)
    assert.deepEqual(shown, acceptedPngs)
    assert.deepEqual(acceptedPngs, livePngs.slice(1))

    const hidden = rewrite(seed, (path, bytes) => {
      if (path !== "/DocInfo") return bytes
      const info = inflateRawSync(bytes)
      const revision = readRecords(info).find(record => record.tagId === 0x60 && record.data.length > 22 && record.data.readUInt32LE(0) === 0x11)
      assert.ok(revision)
      assert.equal(revision.data[22], 0)
      revision.data[22] = 1
      return deflateRawSync(info)
    })
    assert.deepEqual(await chartPngs(hidden), acceptedPngs)
    const inBody = rewrite(seed, (path, bytes) => path === body ? draftBody : path === view ? null : bytes)
    assert.deepEqual(await chartPngs(inBody), acceptedPngs)
    const staleView = rewrite(seed, (path, bytes) => path === "/FileHeader" ? plainHeader(bytes) : bytes)
    assert.deepEqual(await chartPngs(staleView, { pages: "1" }), acceptedPngs)
  })
}

test("HWP5 skips the charts in a damaged tracked section and preserves the neighboring section", async () => {
  const draft = stream(legacy, view)
  const damaged = deflateRawSync(Buffer.concat([inflateRawSync(draft), Buffer.from([1])]))
  const expected = await chartPngs(legacy)
  assert.equal(expected.length, 1)

  for (const damagedPage of [1, 2]) {
    const healthyPage = 3 - damagedPage
    const input = rewrite(legacy, (path, bytes) => {
      if (path === body) return damagedPage === 1 ? damaged : draft
      if (path === "/DocInfo") {
        const info = inflateRawSync(bytes)
        assert.equal(info.readUInt16LE(4), 1)
        info.writeUInt16LE(2, 4)
        return deflateRawSync(info)
      }
      return bytes
    }, [
      ["/BodyText/Section1", damagedPage === 2 ? damaged : draft],
      ["/ViewText/Section1", draft],
    ])
    for (const pages of [undefined, [healthyPage], [damagedPage]]) {
      const result = await parse(input, { chartImages: true, pages })
      assert.ok(result.success)
      assert.equal(result.metadata.pageCount, 2)
      const skipped = result.warnings?.filter(warning => warning.code === "SKIPPED_IMAGE")
      assert.deepEqual(skipped?.map(warning => warning.page), [damagedPage])
      const images = result.images?.filter(image => image.filename.startsWith("image_chart_")) ?? []
      const chartBlocks = result.blocks.filter(block => block.type === "image" && block.text?.startsWith("image_chart_"))
      if (pages?.[0] === damagedPage) {
        assert.equal(images.length, 0)
        assert.equal(chartBlocks.length, 0)
      } else {
        assert.deepEqual(images.map(image => image.filename), [`image_chart_${healthyPage}_1.png`])
        assert.deepEqual(images.map(image => Buffer.from(image.data)), expected)
        assert.deepEqual(chartBlocks.map(block => block.pageNumber), [healthyPage])
      }
    }
  }
})

async function oleChartDocument(onContinuationLine = false, fillerCount = 12, tableCell?: "saved" | "unknown"): Promise<Buffer> {
  const fixture = (name: string) => JSZip.loadAsync(readFileSync(new URL(`./fixtures/hwpx-chart-render/${name}.hwpx`, import.meta.url)))
  const zip = await fixture("height-17000")
  const donor = await fixture("ole-control")
  const sectionPath = "Contents/section0.xml"
  const section = await zip.file(sectionPath)!.async("string")
  const donorSection = await donor.file(sectionPath)!.async("string")
  const native = section.match(/<hp:chart\b[\s\S]*?<\/hp:chart>/)?.[0]
  const ole = donorSection.match(/<hp:ole\b[\s\S]*?<\/hp:ole>/)?.[0]
  const geometry = native?.match(/<hp:sz\b[\s\S]*(?=<\/hp:chart>)/)?.[0]
  assert.ok(native && ole && geometry)
  const manifestPath = "Contents/content.hpf"
  const manifest = await zip.file(manifestPath)!.async("string")
  zip.file(manifestPath, manifest.replace("</opf:manifest>", '<opf:item id="ole1" href="BinData/ole1.ole" media-type="application/ole" isEmbeded="0"/></opf:manifest>'))
  zip.file("BinData/ole1.ole", await donor.file("BinData/ole1.ole")!.async("uint8array"))
  const replacement = ole.replace(/<hp:sz\b[\s\S]*(?=<\/hp:ole>)/, geometry).replace('textWrap="SQUARE"', 'textWrap="TOP_AND_BOTTOM"')
  const target = "Ordinary paragraph 34</hp:t>"
  assert.ok(section.includes(target))
  let updated = section.replace(native, replacement)
  if (onContinuationLine) {
    const lead = section.match(/<hp:p\b[^>]*><hp:run\b[^>]*><hp:t>Ordinary paragraph 31<\/hp:t><\/hp:run><hp:linesegarray>[^<]*<hp:lineseg\b[^>]*\/><\/hp:linesegarray><\/hp:p>/)?.[0]
    assert.ok(lead)
    // 캐시와 실제 조판 모두 두 쪽을 유지하도록 앞 쪽 본문에 문단을 더 넣는다.
    const filler = Array.from({ length: fillerCount }, (_, i) => lead.replace("Ordinary paragraph 31", `Extra ${i}`)
      .replace('vertpos="55800"', `vertpos="${55900 + i * 100}"`)).join("")
    const smallChart = replacement.replace('width="32250"', 'width="1000"').replace('height="17000"', 'height="1000"')
    updated = section.replace(native, "").replace(lead, lead + filler)
    if (tableCell) {
      const cachedLines = lead.match(/<hp:linesegarray>.*?<\/hp:linesegarray>/)?.[0]
      assert.ok(cachedLines)
      const lines = cachedLines.replace('vertpos="55800"', 'vertpos="0"')
      const cell = `<hp:p paraPrIDRef="12" styleIDRef="0"><hp:run charPrIDRef="19">${smallChart}</hp:run>${lines}</hp:p>`
      const table = tbl([tc({ bf: 1, row: 0, col: 0, w: 14000, h: 2400, paras: cell, vAlign: "TOP" })], 14000, 2400, 1)
      const tableTarget = "Ordinary paragraph 35</hp:t>"
      assert.ok(updated.includes(tableTarget))
      updated = updated.replace(tableTarget, tableTarget + table)
        .replace(/(Ordinary paragraph 36<\/hp:t><\/hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos=")3600"/, '$10"')
    } else {
      updated = updated.replace(target, target + smallChart)
    }
  }
  zip.file(sectionPath, updated.replace("<hs:sec ", '<hs:sec xmlns:hc="http://www.hancom.co.kr/hwpml/2011/core" '))
  const binary = Buffer.from(await hwpxToHwp(await zip.generateAsync({ type: "uint8array" })))
  return tableCell === "unknown" ? rewrite(binary, (path, bytes) => {
    if (path !== body) return bytes
    const data = inflateRawSync(bytes)
    const cells = readRecords(data).filter(record => record.tagId === TAG_PARA_LINE_SEG && record.level === 3)
    assert.equal(cells.length, 1)
    const line = cells[0].data
    assert.equal(line.length, 36)
    const offset = line.byteOffset - data.byteOffset
    return deflateRawSync(Buffer.concat([data.subarray(0, offset - 4), data.subarray(offset + line.length)]))
  }) : binary
}

for (const chart of ["body", "saved table cell", "unknown table cell"] as const) {
  test(`HWP5 keeps its logical pages across a renderer page-count mismatch with an OLE chart in the ${chart}`, async () => {
    const input = await oleChartDocument(true, 0, chart === "body" ? undefined : chart === "saved table cell" ? "saved" : "unknown")
    const rhwp = await loadRhwp()
    assert.ok(rhwp)
    const rendered = new rhwp.HwpDocument(input)
    const physicalPages = chart === "body" ? 1 : 2
    try { assert.equal(rendered.pageCount(), physicalPages) } finally { rendered.free() }
    for (const pages of [undefined, [2], [1]]) {
      const result = await parse(input, { chartImages: true, pages })
      assert.ok(result.success)
      assert.equal(result.metadata.pageMode, "layout")
      assert.equal(result.metadata.pageCount, physicalPages + 1)
      const images = result.blocks.filter(block => block.type === "image" && block.text?.startsWith("image_chart_"))
      const warnings = result.warnings?.filter(warning => warning.code === "SKIPPED_IMAGE") ?? []
      if (chart === "unknown table cell") {
        assert.deepEqual(images.map(block => block.pageNumber), pages ? [] : [undefined])
        assert.equal(warnings.length, 1)
      } else {
        assert.deepEqual(images.map(block => [block.pageNumber, block.text]), pages?.[0] === 1 ? [] : [[2, "image_chart_2_1.png"]])
        assert.deepEqual(warnings, [])
      }
    }
  })
}

for (const chartPage of [1, 2]) {
  const title = chartPage === 1 ? "reflowed body OLE chart" : "body OLE chart on the continuation line"
  test(`HWP5 anchors a ${title} to the saved page`, async () => {
    const input = await oleChartDocument(chartPage === 2)
    for (const pages of [undefined, [1], [2]]) {
      const result = await parse(input, { charts: true, chartImages: true, pages })
      assert.ok(result.success)
      assert.equal(result.metadata.pageMode, "layout")
      assert.equal(result.metadata.pageCount, 2)
      assert.ok(!result.warnings?.some(warning => warning.code === "SKIPPED_IMAGE"), JSON.stringify(result.warnings))
      const images = result.blocks.filter(block => block.type === "image" && block.text?.startsWith("image_chart_"))
      const tables = result.blocks.filter(block => block.type === "table")
      const visible = !pages || pages.includes(chartPage)
      assert.deepEqual(images.map(block => [block.pageNumber, block.text]), visible ? [[chartPage, `image_chart_${chartPage}_1.png`]] : [])
      assert.deepEqual(tables.map(block => block.pageNumber), visible ? [chartPage] : [])
    }
  })
}

test("HWP5 preserves a later chart after a multi-page section with an incomplete record", async () => {
  const original = await oleChartDocument()
  const healthy = stream(original, body)
  const trailingHeader = Buffer.alloc(4)
  trailingHeader.writeUInt32LE(TAG_PARA_HEADER | (22 << 20))
  const damaged = deflateRawSync(Buffer.concat([inflateRawSync(healthy), trailingHeader]))
  const input = rewrite(original, (path, bytes) => {
    if (path === body) return damaged
    if (path === "/FileHeader") bytes.writeUInt32LE(bytes.readUInt32LE(36) | FLAG_TRACK_CHANGES, 36)
    if (path === "/DocInfo") {
      const info = inflateRawSync(bytes)
      assert.equal(info.readUInt16LE(4), 1)
      info.writeUInt16LE(2, 4)
      return deflateRawSync(info)
    }
    return bytes
  }, [["/BodyText/Section1", healthy]])
  const result = await parse(input, { chartImages: true, pages: [3] })
  assert.ok(result.success)
  assert.equal(result.metadata.pageCount, 4)
  assert.deepEqual(result.warnings?.filter(warning => warning.code === "SKIPPED_IMAGE").map(warning => warning.page), [1])
  assert.deepEqual(result.images?.filter(image => image.filename.startsWith("image_chart_")).map(image => image.filename), ["image_chart_3_1.png"])
  assert.deepEqual(result.blocks.filter(block => block.type === "image" && block.text?.startsWith("image_chart_")).map(block => block.pageNumber), [3])
})

function encryptDistributedSection(section: Buffer, padding = Buffer.alloc((16 - section.length % 16) % 16)): Buffer {
  const payload = Buffer.from(Array.from({ length: 256 }, (_, index) => (index * 37 + 11) & 0xff))
  const key = _extractAesKey(_decryptDistributePayload(payload))
  const tag = Buffer.alloc(4)
  tag.writeUInt32LE(0x1c | (payload.length << 20))
  const aes = createCipheriv("aes-128-ecb", key, null).setAutoPadding(false)
  return Buffer.concat([tag, payload, aes.update(Buffer.concat([section, padding])), aes.final()])
}

test("HWP5 distributed documents render charts from the decrypted final body", async () => {
  const encrypted = encryptDistributedSection(stream(legacy, body))
  const distributed = rewrite(legacy, (path, bytes) => {
    if (path === view) return encrypted
    if (path === body) return stream(legacy, view)
    if (path === "/FileHeader") bytes.writeUInt32LE(bytes.readUInt32LE(36) | FLAG_DISTRIBUTION, 36)
    return bytes
  })
  const expected = await chartPngs(legacy)
  assert.equal(expected.length, 1)
  assert.deepEqual(await chartPngs(distributed), expected)
})

test("HWP5 uncompressed distributed chart sections allow the final AES zero padding", async () => {
  // 재현 파일에서 복호한 651바이트 본문을 그대로 써서 0 패딩 5바이트를 재현한다.
  const final = readFileSync(new URL("./fixtures/chart-hwp5/live-section.bin", import.meta.url))
  assert.equal(final.length, 651)
  const live = rewrite(single, (path, bytes) => {
    if (path === body) return deflateRawSync(final)
    if (path === view) return null
    return path === "/FileHeader" ? plainHeader(bytes) : bytes
  })
  const uncompressed = (padding: Buffer) => rewrite(single, (path, bytes) => {
    if (path === "/FileHeader") {
      bytes.writeUInt32LE((bytes.readUInt32LE(36) & ~FLAG_COMPRESSED) | FLAG_DISTRIBUTION, 36)
      return bytes
    }
    if (path === view) return encryptDistributedSection(final, padding)
    if (path === body || path === "/DocInfo" || path.startsWith("/BinData/")) return inflateRawSync(bytes)
    return bytes
  })
  const expected = await chartPngs(live)
  assert.equal(expected.length, 1)
  assert.deepEqual(await chartPngs(uncompressed(Buffer.alloc(5))), expected)

  for (const padding of [Buffer.from([0, 0, 0, 0, 1]), Buffer.alloc(21)]) {
    const damaged = await parse(uncompressed(padding), { chartImages: true })
    assert.ok(damaged.success)
    assert.ok(damaged.warnings?.some(warning => warning.code === "SKIPPED_IMAGE"))
    assert.ok(!damaged.images?.some(image => image.filename.startsWith("image_chart_")))
  }
})

test("HWP5 chart markup does not bypass password protection", async () => {
  const password = "chart-test-password"
  const key = derivePasswordKey(Buffer.from(password))
  const encrypted = rewrite(legacy, (path, bytes) => {
    if (path === "/FileHeader") {
      bytes.writeUInt32LE(bytes.readUInt32LE(36) | FLAG_ENCRYPTED, 36)
      bytes.writeUInt32LE(4, 44)
      return bytes
    }
    const cipher = createCipheriv("aes-128-cfb1", key, Buffer.alloc(16))
    return Buffer.concat([cipher.update(bytes), cipher.final()])
  })
  const expected = await chartPngs(legacy)
  assert.equal(expected.length, 1)
  assert.deepEqual(await chartPngs(encrypted, { password }), expected)
  assert.equal((await parse(encrypted, { chartImages: true })).success, false)
  assert.equal((await parse(encrypted, { chartImages: true, password: "wrong" })).success, false)
})

test("HWP5 reports a chart warning when the authoritative section path is ambiguous", async () => {
  const damaged = Buffer.from(legacy)
  damaged.writeUInt16LE(2, 26)
  const result = await parse(damaged, { chartImages: true })
  assert.ok(result.success)
  assert.ok(result.warnings?.some(warning => warning.code === "LENIENT_CFB_RECOVERY"))
  assert.ok(result.warnings?.some(warning => warning.code === "SKIPPED_IMAGE"))
  assert.ok(!result.images?.some(image => image.filename.startsWith("image_chart_")))
})

test("HWP5 reads an embedded chart at the extension declared in DocInfo", async () => {
  const input = await oleChartDocument()
  const storage = CFB.parse(input)
  const path = storage.FullPaths.find((name: string) => /\/BinData\/BIN\w+\.ole$/i.test(name))
  assert.ok(path)
  const bytes = rewrite(input, (name, data) => {
    if (name === path.slice(path.indexOf("/"))) return null
    if (name !== "/DocInfo") return data
    const info = inflateRawSync(data)
    const record = readRecords(info).find(r => r.tagId === 18 && r.data.subarray(6, 12).toString("utf16le").toUpperCase() === "OLE")
    assert.ok(record)
    record.data.write("BIN", 6, "utf16le")
    return deflateRawSync(info)
  }, [[path.slice(path.indexOf("/")).replace(/\.ole$/i, ".BIN"), stream(input, path.slice(path.indexOf("/")))]])
  const result = await parse(bytes, { charts: true })
  assert.ok(result.success)
  assert.equal(result.blocks.filter(b => b.table?.caption?.startsWith("차트")).length, 1)
})

test("HWP5 skips empty layers only when page controls account for every source OLE", async t => {
  const rhwp = await loadRhwp()
  assert.ok(rhwp)
  const aligned = await oleChartDocument(true)
  const drifted = await oleChartDocument()
  const unaccounted = rewrite(aligned, (path, data) => {
    if (path !== body) return data
    const records = inflateRawSync(data)
    const ole = readRecords(records).find(record => record.tagId === TAG_SHAPE_COMPONENT_OLE)!
    const header = Buffer.alloc(4)
    header.writeUInt32LE(TAG_SHAPE_COMPONENT_OLE | (6 << 10) | (ole.size << 20))
    return deflateRawSync(Buffer.concat([records, header, ole.data]))
  })
  const source = parseHwp5Document(unaccounted, { chartImages: true })
  assert.ok(source.chartAnchorPages?.size)
  assert.equal(source.completeChartOleRefs, undefined)
  const expected = await chartPngs(aligned)
  assert.equal(expected.length, 1)
  chartLayoutTesting.noWorker = true
  t.after(() => { chartLayoutTesting.noWorker = undefined })
  const prototype = rhwp.HwpDocument.prototype
  const layers = t.mock.method(prototype, "getPageLayerTreeWithProfile")
  const checkedPages = () => {
    const pages = layers.mock.calls.map(call => call.arguments[0] + 1)
    layers.mock.resetCalls()
    return pages
  }
  assert.deepEqual(await chartPngs(aligned), expected)
  assert.deepEqual(checkedPages(), [2])
  assert.equal((await chartPngs(drifted)).length, 1)
  assert.deepEqual(checkedPages(), [1, 2])

  const layout = prototype.getPageControlLayout
  const doc = new rhwp.HwpDocument(aligned)
  const ole = JSON.parse(layout.call(doc, 1)).controls.find((control: { type: string }) => control.type === "ole")
  doc.free()
  assert.ok(ole)
  for (const bad of ["{", "{}", [], [ole, ole], [{ ...ole, w: 0 }], [{ ...ole, paraIdx: ole.paraIdx + 1 }],
    [{ ...ole, note: {} }], [{ ...ole, headerFooter: { kind: "header", outerParaIdx: 1, outerControlIdx: 0 } }]]) {
    const mock = t.mock.method(prototype, "getPageControlLayout", function (this: typeof doc, index: number) {
      if (index === 0) return layout.call(this, index)
      return typeof bad === "string" ? bad : JSON.stringify({ controls: bad })
    })
    assert.deepEqual(await chartPngs(aligned), expected)
    assert.deepEqual(checkedPages(), [1, 2])
    mock.mock.restore()
  }

  let failures = 0
  t.mock.method(prototype, "getPageControlLayout", function (this: typeof doc, index: number) {
    if (index === 0 && !failures++) throw new Error("layout failed")
    return layout.call(this, index)
  })
  const result = await parse(aligned, { chartImages: true })
  assert.ok(result.success)
  assert.deepEqual(result.warnings?.filter(w => w.code === "SKIPPED_IMAGE").map(w => w.page), [1])
  assert.equal(failures, 1)
  assert.deepEqual(checkedPages(), [2])
})
