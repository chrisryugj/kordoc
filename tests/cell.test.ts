import assert from "node:assert/strict"
import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import CFB from "cfb"
import JSZip from "jszip"
import MarkdownIt from "markdown-it"
import { blocksToChunks, detectOle2Format, markdownToHwpx, parse, parseCell, renderHtml, type ParseOptions } from "../src/index.js"
import { MAX_SHEETS, workerReply } from "../src/cell/projection.js"
import { registerParseTools } from "../src/mcp/tools-parse.js"
import { toArrayBuffer } from "../src/utils.js"
import { DOMParser } from "../src/xml/dom.js"
import { cellFixture as fixture, withLedgerLabel } from "./fixtures/cell.js"

test("Cell8 keeps saved values, hidden content, sparse coordinates, merge, comment and hyperlink", async () => {
  const input = await readFile(fixture("ledger"))
  const result = await parse(input, { memos: true })
  if (!result.success) assert.fail(result.error)
  assert.equal(result.fileType, "cell")
  assert.equal(result.pageCount, 2)
  assert.deepEqual(result.pages?.map(page => page.pageNumber), [1, 2])
  assert.match(result.pages?.[0].markdown ?? "", /Private Notes[\s\S]+hidden sheet value/)
  assert.match(result.markdown, /hidden source/)
  assert.match(result.markdown, /2024-01-01T12:00:00/)
  assert.match(result.markdown, /Grand total<\/td><td><\/td><td><\/td><td>12\.5/)
  assert.match(result.markdown, /https:\/\/example\.invalid\/untack/)
  assert.match(result.markdown, /Reviewed in HanCell\./)
  assert.equal(result.memos?.[0].anchor, "한글 café")
  const table = result.blocks[result.memos?.[0].blockIndex ?? -1]?.table
  assert.equal(table?.cells[0][0].colSpan, 6)
  assert.deepEqual(table?.sourceRows?.slice(0, 4), [0, 2, 3, 4])
  assert.deepEqual(table?.sourceCols, [0, 1, 2, 3, 4, 5])
  assert.ok(result.warnings?.some(warning => warning.code === "PARTIAL_PARSE" && warning.page === 2))
})

test("Cell8 page filtering preserves sheet ordinals, page count, and selected warning attribution", async () => {
  const progress: [number, number][] = []
  const result = await parse(fixture("ledger"), { pages: "2", onProgress: (page, count) => progress.push([page, count]) })
  if (!result.success) assert.fail(result.error)
  assert.equal(result.pageCount, 2)
  assert.deepEqual(progress, [[2, 2]])
  assert.deepEqual(result.pages?.map(page => page.pageNumber), [2])
  assert.ok(result.blocks.every(block => block.pageNumber === 2))
  assert.doesNotMatch(result.markdown, /Private Notes|hidden sheet value/)
  assert.match(result.markdown, /Ledger/)
  assert.ok(result.warnings?.some(warning => warning.page === 2 && warning.code === "PARTIAL_PARSE"))

  const missing = await parse(fixture("ledger"), { pages: "4" })
  if (!missing.success) assert.fail(missing.error)
  assert.equal(missing.pageCount, 2)
  assert.deepEqual(missing.blocks, [])
  assert.ok(missing.warnings?.some(warning => warning.code === "PARTIAL_PARSE" && warning.message.includes("겹치지")))
})

test("Cell8 signals extraction status without diagnostics and preserves drawing paragraphs", async () => {
  const partial = await parseCell(toArrayBuffer(await readFile(fixture("partial"))))
  if (!partial.success) assert.fail(partial.error)
  assert.ok(partial.warnings?.some(warning => warning.code === "PARTIAL_PARSE"))
  assert.match(partial.markdown, /#N\/A/)
  const drawing = await parse(fixture("drawings"))
  if (!drawing.success) assert.fail(drawing.error)
  assert.match(drawing.markdown, /Review note\n한글 🚀/)
  assert.match(drawing.markdown, /Hidden drawing content/)
})

test("Cell8 adds saved chart values only when requested", async () => {
  const input = fixture("chart")
  const result = await parse(input, { charts: true })
  if (!result.success) assert.fail(result.error)
  const table = result.blocks.find(block => block.type === "table")?.table
  assert.match(table?.caption ?? "", /분기별 수량/)
  assert.deepEqual(table?.cells.slice(1).map(row => row.map(cell => cell.text)), [
    ["1월", "4.5"], ["2월", ""], ["3월", "8.5"],
  ])
  for (const options of [undefined, { charts: true, layoutTables: "keep" as const }]) {
    const regular = await parse(input, options)
    if (!regular.success) assert.fail(regular.error)
    assert.ok(!regular.blocks.some(block => block.type === "table"))
  }
})

test("Cell8 identifies a locked workbook and preserves native Excel dispatch", async () => {
  const encrypted = await readFile(fixture("protected"))
  assert.equal(detectOle2Format(toArrayBuffer(encrypted)), "cell")
  const locked = await parse(encrypted, { password: "wrong-password" })
  if (locked.success) assert.fail("Password-protected Cell8 unexpectedly parsed")
  assert.equal(locked.fileType, "cell")
  assert.equal(locked.code, "ENCRYPTED")

  const xls = await readFile(new URL("./fixtures/xls/budget.xls", import.meta.url))
  assert.equal(detectOle2Format(toArrayBuffer(xls)), "xls")
  const legacyExcel = await parse(xls)
  if (!legacyExcel.success) assert.fail(legacyExcel.error)
  assert.equal(legacyExcel.fileType, "xls")
  assert.match(legacyExcel.markdown, /12500000000/)

  const zip = new JSZip()
  zip.file("xl/workbook.xml", '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Excel inside" sheetId="1" r:id="rId1"/></sheets></workbook>')
  zip.file("xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>')
  zip.file("xl/worksheets/sheet1.xml", '<worksheet><sheetData><row r="1"><c r="A1"><v>73</v></c></row></sheetData></worksheet>')
  const dir = await mkdtemp(join(tmpdir(), "kordoc-cell-excel-"))
  try {
    const file = join(dir, "excel.cell")
    await writeFile(file, await zip.generateAsync({ type: "nodebuffer" }))
    const renamed = await parse(file)
    if (!renamed.success) assert.fail(renamed.error)
    assert.equal(renamed.fileType, "xlsx")
    assert.match(renamed.markdown, /Excel inside[\s\S]+73/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("a nested BOF and root workbook stream name alone do not identify Cell8", () => {
  const bof = Buffer.from("0908100001100500000000000000000000000000", "hex")
  const nested = CFB.utils.cfb_new()
  CFB.utils.cfb_add(nested, "Nested/Workbook", bof)
  assert.equal(detectOle2Format(toArrayBuffer(CFB.write(nested, { type: "buffer" }))), "xls")
  const wrongKind = CFB.utils.cfb_new()
  bof[6] = 0x10
  CFB.utils.cfb_add(wrongKind, "Workbook", bof)
  assert.equal(detectOle2Format(toArrayBuffer(CFB.write(wrongKind, { type: "buffer" }))), "xls")
})

test("Cell8 admission rejects excess jobs and accepts a retry after draining", async () => {
  const input = await readFile(fixture("partial"))
  const results = await Promise.all(Array.from({ length: 12 }, () => parse(input)))
  assert.ok(results.some(result => result.success))
  assert.ok(results.some(result => !result.success && result.fileType === "cell" && result.error.includes("완료 후 다시 시도")))
  assert.equal((await parse(input)).success, true)
})

function cellRecord(id: number, body = Buffer.alloc(0)): Buffer {
  const header = Buffer.alloc(4)
  header.writeUInt16LE(id)
  header.writeUInt16LE(body.length, 2)
  return Buffer.concat([header, body])
}

function syntheticCell8(records: Buffer[], sheetNames = ["S"]): Buffer {
  const bof = (kind: number) => {
    const body = Buffer.alloc(16)
    body.writeUInt16LE(0x1001)
    body.writeUInt16LE(kind, 2)
    return cellRecord(0x0809, body)
  }
  const globals = bof(5)
  const eof = cellRecord(0x000a)
  const bounds = sheetNames.map(name => {
    const bound = Buffer.alloc(8 + Buffer.byteLength(name, "utf16le"))
    bound.writeUInt16LE(name.length, 6)
    bound.write(name, 8, "utf16le")
    return cellRecord(0x0085, bound)
  })
  const sheet = Buffer.concat([bof(0x10), ...records, eof])
  let offset = globals.length + bounds.reduce((total, bound) => total + bound.length, 0) + eof.length
  for (const bound of bounds) {
    bound.writeUInt32LE(offset, 4)
    offset += sheet.length
  }
  const stream = Buffer.concat([globals, ...bounds, eof, ...sheetNames.map(() => sheet)])
  const cfb = CFB.utils.cfb_new()
  CFB.utils.cfb_add(cfb, "Workbook", stream)
  return CFB.write(cfb, { type: "buffer" })
}

function savedLabel(row: number, column: number, value: string): Buffer {
  const body = Buffer.alloc(11)
  body.writeUInt32LE(row)
  body.writeUInt16LE(column, 4)
  body.writeUInt16LE(value.length, 8)
  body[10] = 1
  return cellRecord(0x0204, Buffer.concat([body, Buffer.from(value, "utf16le")]))
}

test("Cell8 renders shape-like literals and saved spaces in whole-document and per-sheet Markdown", async () => {
  const withNul = "A\u00000\u0000B https://example.invalid"
  const input = syntheticCell8([
    savedLabel(0, 0, "label"), savedLabel(0, 1, "spaced"),
    savedLabel(1, 0, "원입니다."), savedLabel(1, 1, "현 장 대 응"),
    savedLabel(2, 0, withNul),
  ], ["시 트 이 름"])
  const modes: ParseOptions[] = [{}, { tableFormat: "gfm" }, { htmlTables: true }]
  for (const options of modes) {
    const result = await parse(input, options)
    if (!result.success) assert.fail(result.error)
    assert.equal(result.blocks.find(block => block.table)?.table?.cells[2][0].text, withNul)
    assert.equal(result.pages?.length, 1)
    for (const markdown of [result.markdown, result.pages?.[0].markdown ?? ""]) {
      assert.match(markdown, /원입니다\./)
      assert.match(markdown, /현 장 대 응/)
      assert.match(markdown, /시 트 이 름/)
      assert.match(markdown, /A0B https:\/\/example\.invalid/)
      assert.ok(!markdown.includes("\0"))
    }
  }
})

test("Cell8 unlinked cell strings stay literal through Markdown, plain text and HTML", async () => {
  const labels = ["![물품](A-101)", "[주문](https://shop.example/1)", "[참조](#A1)", "설명<img>끝", "R&D &amp; Co", "A\\|B"]
  const input = syntheticCell8(labels.flatMap((label, i) => [savedLabel(i, 0, label), savedLabel(i, 1, String(i))]))
  const renderer = new MarkdownIt({ html: true })
  const modes: ParseOptions[] = [{}, { tableFormat: "gfm" }, { htmlTables: true }, { htmlTables: true, htmlCellLinks: true }]
  for (const mode of modes) {
    for (const plain of [false, true]) {
      const options = { ...mode, plain }
      const result = await parse(input, options)
      if (!result.success) assert.fail(result.error)
      const chunk = blocksToChunks(result.blocks, options).find(c => c.type === "table")
      for (const md of [result.markdown, result.pages?.[0].markdown ?? "", chunk?.text ?? ""]) {
        const html = renderer.render(md).replaceAll("&#93;", "]")
        assert.doesNotMatch(html, /<img |<a /)
        for (const label of labels) assert.ok(html.includes(renderer.utils.escapeHtml(label)), html)
      }
    }
  }
})

test("Cell8 HTML auto-links bare URLs without rewriting adjacent literal link syntax", async () => {
  const before = "먼저 www.example.org 다음 [판매](https://shop.example/1)"
  const after = "[참조](#A1) [메일](mailto:abc@example.org) 마지막 www.example.org"
  const input = syntheticCell8([savedLabel(0, 0, before), savedLabel(1, 0, after)])
  const result = await parse(input, { htmlTables: true, htmlCellLinks: true })
  if (!result.success) assert.fail(result.error)
  const anchor = '<a href="http://www.example.org">www.example.org</a>'
  for (const md of [result.markdown, result.pages?.[0].markdown ?? ""]) {
    for (const label of [before, after]) assert.ok(md.includes(label.replace("www.example.org", anchor)), md)
  }
})

test("Cell8 bare URLs keep query parameters and display text when rendered as HTML", async () => {
  const url = "https://example.org/search?q=tax&year=2025&item[sort]=abc&item[0][abc]=42"
  const literal = "[판매](https://shop.example/1?a=1&b=2) ![사진](A.jpg) &amp; &#91; A\\|B"
  const input = syntheticCell8([savedLabel(0, 0, url), savedLabel(0, 1, literal)])
  const { escapeHtml } = new MarkdownIt().utils
  const modes: ParseOptions[] = [{}, { tableFormat: "gfm" }, { plain: true }, { htmlTables: true, htmlCellLinks: true }]
  for (const options of modes) {
    const result = await parse(input, options)
    if (!result.success) assert.fail(result.error)
    for (const markdown of [result.markdown, result.pages?.[0].markdown ?? ""]) {
      const html = renderHtml(markdown)
      const links = [...html.matchAll(/<a href="([^"]+)">(.*?)<\/a>/g)]
      assert.equal(links.length, 1)
      const target = new URL(links[0][1].replaceAll("&amp;", "&"))
      assert.equal(target.searchParams.get("year"), "2025")
      assert.equal(target.searchParams.get("item[sort]"), "abc", markdown)
      assert.equal(target.searchParams.get("item[0][abc]"), "42", markdown)
      assert.equal(links[0][2], escapeHtml(url))
      assert.ok(html.includes(escapeHtml(literal)), html)
    }
  }
})

test("Cell8 single-column and sparse values keep signs and separators as text", async () => {
  const labels = ["사과", "-----", "1. 항목", "> 30%", "+ 입금", "- 환불", "계정", "===", "줄바꿈\n- 환불"]
  const renderer = new MarkdownIt({ html: true })
  for (const column of [0, 99]) {
    const input = syntheticCell8(labels.map((label, i) => savedLabel(i, column, label)))
    const result = await parse(input, { keepTrailingEmptyCols: true })
    if (!result.success) assert.fail(result.error)
    const html = renderer.render(result.markdown)
    assert.doesNotMatch(html, /<(?:hr|ol|ul|blockquote)\b/)
    for (const label of labels) assert.ok(html.includes(renderer.utils.escapeHtml(label)), html)
  }
})

test("Cell8 sheet headings and breadcrumbs keep literal names", async () => {
  const names = ["A #", " 12월 ", "R&D &copy;", "&#65;", "한글\u3000", "<img>"]
  const input = syntheticCell8([savedLabel(0, 0, "1")], names)
  const renderer = new MarkdownIt({ html: true })
  for (const plain of [false, true]) {
    const result = await parse(input, { plain })
    if (!result.success) assert.fail(result.error)
    const html = renderer.render(result.markdown)
    const headings = [...html.matchAll(/<h2>(.*)<\/h2>/g)].map(m => renderer.utils.unescapeAll(m[1]))
    assert.deepEqual(headings, names)
    const tables = blocksToChunks(result.blocks).filter(chunk => chunk.type === "table")
    assert.deepEqual(tables.map(t => t.breadcrumb), names.map(name => [name]))
  }
})

test("Cell8 preserves Unicode whitespace and literal newlines across table and paragraph layouts", async () => {
  const values = ["\u3000", "\n", "\r\n", "\n\n", "앞\r- 뒷줄", "A\n\nB", "\n글", "글\n", "\u00a0금액\u2029", "\u2028"]
  const renderer = new MarkdownIt({ html: true })
  for (const columns of [1, 2]) {
    const input = syntheticCell8(values.flatMap((v, r) => columns === 1
      ? [savedLabel(r, 0, v)] : [savedLabel(r, 0, v), savedLabel(r, 1, "x")]))
    const result = await parse(input, { tableFormat: "gfm" })
    if (!result.success) assert.fail(result.error)
    const html = renderer.render(result.markdown)
    assert.doesNotMatch(html, /<(?:ul|ol|blockquote)\b/)
    const decode = (s: string) => renderer.utils.unescapeAll(s.replaceAll("<br>", "\n"))
    const expected = values.map(v => v.replace(/\r\n?/g, "\n"))
    if (columns === 1) {
      assert.equal(decode(html.match(/<p>([\s\S]*)<\/p>/)?.[1] ?? ""), expected.join("\n"))
    } else {
      const cells = [...html.matchAll(/<t[hd]>([\s\S]*?)<\/t[hd]>/g)]
      assert.deepEqual(cells.filter((_, i) => i % 2 === 0).map(m => decode(m[1])), expected)
    }
  }
})

test("Cell8 whitespace-only tables retain their requested chunk cells", async () => {
  for (const values of [["  ", " "], ["\u3000", "\r\n"], ["\n", "\u00a0"]]) {
    const result = await parse(syntheticCell8(values.map((v, i) => savedLabel(i, 0, v))))
    if (!result.success) assert.fail(result.error)
    const table = blocksToChunks(result.blocks, { includeTableCells: true }).find(c => c.type === "table")
    assert.deepEqual(table?.table?.cells, values.map(v => [v]))
  }
})

test("Cell8 preserves independently saved hyperlinks on bracketed labels", async () => {
  const source = await readFile(fixture("ledger"))
  const href = "https://example.invalid/untack"
  const renderer = new MarkdownIt({ html: true })
  const modes: ParseOptions[] = [{ tableFormat: "gfm" }, { htmlCellLinks: true }, { htmlTables: true, htmlCellLinks: true }]
  const labels = [
    "[2026] Sales", "\\[x\\] | Sale", "[tmp](/home)", "[ref]: title",
    "[2026] Path\\", "R&D &amp; Co", "A\\|B for you", "[Budget] $20", "[x] **AbC**!",
  ]
  for (const label of labels) {
    const input = withLedgerLabel(source, label)
    const shown = renderer.utils.escapeHtml(label)
    for (const options of modes) {
      const result = await parse(input, { ...options, pages: "2" })
      if (!result.success) assert.fail(result.error)
      const link = result.blocks.flatMap(block => block.table?.cells.flat() ?? []).find(cell => cell.text === label.replace(/\$/g, "\\$"))
      assert.equal(link?.href, href)
      for (const markdown of [result.markdown, result.pages?.[0].markdown ?? ""]) {
        assert.ok(renderer.render(markdown).includes('<a href="' + href + '">' + shown + '</a>'), markdown)
      }
    }

    for (const htmlTables of [false, true]) {
      const plain = await parse(input, { plain: true, htmlCellLinks: true, htmlTables, pages: "2" })
      if (!plain.success) assert.fail(plain.error)
      for (const markdown of [plain.markdown, plain.pages?.[0].markdown ?? ""]) {
        const display = renderer.render(markdown).replace(/&#(42|93);/g, (_, value: string) => String.fromCharCode(Number(value)))
        assert.ok(display.includes(shown), markdown)
        assert.ok(!markdown.includes(href), markdown)
      }
    }
  }
})

test("Cell8 sparse sheet paragraphs retain literal hyperlink labels", async t => {
  const source = await readFile(fixture("ledger"))
  // Ledger의 F3 LABELSST를 1000열로 옮겨 빈 열을 보존하면 표 대신 문단으로 읽는다.
  const header = source.indexOf(Buffer.from("fd000c00020000000500", "hex"))
  assert.ok(header >= 0)
  source.writeUInt16LE(999, header + 8)
  const renderer = new MarkdownIt({ html: true })
  const href = "https://example.invalid/untack"
  for (const label of ["[별표 1] Terms", "[2026] Path\\"]) {
    await t.test(label, async () => {
      const input = withLedgerLabel(source, label)
      for (const plain of [false, true]) {
        const result = await parse(input, { keepTrailingEmptyCols: true, pages: "2", plain })
        if (!result.success) assert.fail(result.error)
        assert.ok(result.warnings?.some(w => w.code === "TRUNCATED_TABLE"))
        assert.ok(result.blocks.some(b => b.type === "paragraph" && b.href === href && b.text === label))
        const expected = plain ? label : '<a href="' + href + '">' + label + '</a>'
        for (const md of [result.markdown, result.pages?.[0].markdown ?? ""]) {
          assert.ok(renderer.render(md).includes("<p>" + expected + "</p>"), md)
        }
      }
    })
  }
})

function cell8Catalog(count: number): Buffer {
  const names = Array.from({ length: count }, (_, i) => `Sheet${i + 1}`)
  return syntheticCell8([savedLabel(0, 0, "saved value")], names)
}

test("Cell8 validates original and retained counts independently of the diagnostic language", async () => {
  const { loadUntackSpreadsheet } = await import("../src/cell/untack/untack.mjs")
  const sourceSheetCount = MAX_SHEETS + 1
  const input = cell8Catalog(sourceSheetCount)
  const extract = await loadUntackSpreadsheet({ input })
  const workbook = extract(input, { sheetLimit: MAX_SHEETS, sheetIndices: [] })
  const limit = workbook.diagnostics.find((item: { code: string }) => item.code === "sheet_limit_reached")
  assert.ok(limit)
  limit.message = "시트 수 상한을 초과했습니다."
  const reply = (total: number) => workerReply.safeParse({
    kind: "success", workbook: { ...workbook, sourceSheetCount: total },
  })
  const result = reply(sourceSheetCount)
  assert.ok(result.success && result.data.kind === "success")
  assert.equal(result.data.workbook.sourceSheetCount, sourceSheetCount)
  assert.equal(reply(MAX_SHEETS).success, false)
  assert.equal(reply(-1).success, false)
  workbook.diagnostics.push(limit)
  assert.equal(reply(sourceSheetCount).success, false)
})

test("Cell8 reports source sheet count separately from the extraction cap", async () => {
  const result = await parse(cell8Catalog(100), { pages: "100" })
  if (!result.success) assert.fail(result.error)
  assert.equal(result.pageCount, 100)
  assert.doesNotMatch(JSON.stringify(result.warnings ?? []), /Retained the first/)
  assert.deepEqual(result.pages?.map(page => page.pageNumber), [100])

  const input = cell8Catalog(101)
  const progress: [number, number][] = []
  const edge = await parse(input, { pages: "100-101", onProgress: (page, total) => progress.push([page, total]) })
  if (!edge.success) assert.fail(edge.error)
  assert.equal(edge.pageCount, 101)
  assert.equal(edge.metadata?.pageCount, 101)
  assert.deepEqual(edge.pages?.map(page => page.pageNumber), [100])
  assert.deepEqual(progress, [[100, 101]])

  const capped = await parse(input, { pages: [101] })
  if (!capped.success) assert.fail(capped.error)
  assert.deepEqual(capped.blocks, [])
  assert.match(JSON.stringify(capped.warnings), /시트 수 상한/)
  assert.doesNotMatch(JSON.stringify(capped.warnings), /겹치지/)

  const missing = await parse(input, { pages: [102] })
  if (!missing.success) assert.fail(missing.error)
  assert.match(JSON.stringify(missing.warnings), /1~101.*겹치지/)
})

test("Cell8 returns a typed error for oversized encoded projections", async () => {
  // JSON encodes U+0001 as a six-byte escape.
  const labels = Array.from({ length: 1500 }, (_, row) => {
    const text = Buffer.from("\x01".repeat(2048), "utf16le")
    const body = Buffer.alloc(11)
    body.writeUInt32LE(row)
    body.writeUInt16LE(2048, 8)
    body[10] = 1
    return cellRecord(0x0204, Buffer.concat([body, text]))
  })

  const result = await parse(syntheticCell8(labels))
  if (result.success) assert.fail("Cell8 output limit did not apply")
  assert.equal(result.fileType, "cell")
  assert.equal(result.code, "OUTPUT_TOO_LARGE")
})

async function withParseClient(run: (client: Client) => Promise<void>): Promise<void> {
  const server = new McpServer({ name: "cell8-test", version: "1.0.0" })
  const client = new Client({ name: "cell8-test-client", version: "1.0.0" })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  registerParseTools(server)
  await server.connect(serverTransport)
  await client.connect(clientTransport)
  try {
    await run(client)
  } finally {
    await client.close()
    await server.close()
  }
}

async function callParseTool(client: Client, name: string, args: Record<string, unknown>) {
  const response = await client.callTool({ name, arguments: args })
  assert.notEqual(response.isError, true, JSON.stringify(response))
  assert.ok(Array.isArray(response.content))
  return { text: response.content.map(item => item.text).join(""), structured: response.structuredContent }
}

test("MCP detects and reads Cell8 and exposes sheet metadata", async () => {
  await withParseClient(async client => {
    for (const [name, expected] of [
      ["detect_format", /: cell$/],
      ["parse_document", /포맷: CELL[\s\S]+Ledger/],
      ["parse_metadata", /"format": "cell"[\s\S]+"pageCount": 2/],
    ] as const) {
      const response = await callParseTool(client, name, { file_path: fixture("ledger") })
      assert.match(response.text, expected)
    }
    const locked = await client.callTool({ name: "parse_metadata", arguments: { file_path: fixture("protected") } })
    assert.equal(locked.isError, true)
    assert.match(JSON.stringify(locked), /암호화된 한셀 파일/)
  })
})

test("MCP reports the Cell8 catalog cap and qualifies a cap-only selection", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-cell-sheet-cap-"))
  try {
    await withParseClient(async client => {
      for (const count of [100, 101]) {
        const file_path = join(dir, `catalog-${count}.cell`)
        await writeFile(file_path, cell8Catalog(count))
        const metadata = await callParseTool(client, "parse_metadata", { file_path })
        const parsed = JSON.parse(metadata.text)
        assert.equal(parsed.pageCount, count)
        if (count === 101) assert.match(JSON.stringify(parsed.warnings), /Retained the first 100 of 101 workbook sheets/)
        else assert.equal(parsed.warnings, undefined)

        const selected = await callParseTool(client, "parse_pages", { file_path, pages: String(count) })
        assert.match(selected.text, new RegExp(`페이지: ${count}`))
        if (count === 101) assert.match(selected.text, /시트 수 상한/)
        else assert.match(selected.text, /saved value/)
      }
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("MCP pages, tables, and chunks expose Cell8 partial parse warnings", async t => {
  const file_path = fixture("partial")
  const parsed = await parse(file_path)
  if (!parsed.success) assert.fail(parsed.error)
  const warnings = parsed.warnings ?? []
  assert.ok(warnings.length > 0)
  await withParseClient(async client => {
    await t.test("parse_pages", async () => {
      const { text } = await callParseTool(client, "parse_pages", { file_path, pages: "1" })
      assert.match(text, /#N\/A/)
      assert.ok(text.includes(warnings[0].message), text)
    })
    await t.test("parse_table", async () => {
      const { text } = await callParseTool(client, "parse_table", { file_path, table_index: 0 })
      assert.match(text, /#N\/A/)
      assert.ok(text.includes(warnings[0].message), text)
    })
    await t.test("parse_chunks", async () => {
      const { text, structured } = await callParseTool(client, "parse_chunks", { file_path, include_table_cells: true })
      assert.ok(Array.isArray(JSON.parse(text)))
      assert.match(text, /#N\/A/)
      assert.deepEqual(structured, { warnings })
    })
  })
})

test("MCP bounds native Cell8 chunk output without splitting a JSON entry", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-cell-chunk-cap-"))
  try {
    const file_path = join(dir, "long-text.cell")
    const reading = "Text of the saved cell. ".repeat(25)
    await writeFile(file_path, syntheticCell8(Array.from({ length: 440 }, (_, row) => [
      savedLabel(row, 0, "Row " + (row + 1)),
      savedLabel(row, 1, reading),
    ]).flat(), ["Readings"]))
    await withParseClient(async client => {
      const { text, structured } = await callParseTool(client, "parse_chunks", { file_path, include_table_cells: true })
      assert.match(text, /Readings/)
      const page = JSON.parse(text)
      assert.equal(page.total, 2)
      assert.equal(page.next_offset, 1)
      assert.equal(page.chunks[0].type, "heading")
      assert.ok(text.length + (structured ? JSON.stringify(structured).length : 0) <= 200_000)
      const next = await callParseTool(client, "parse_chunks", { file_path, include_table_cells: true, chunk_offset: page.next_offset })
      const last = JSON.parse(next.text)
      assert.equal(last.offset, 1)
      assert.equal(last.next_offset, undefined)
      assert.equal(last.chunks[0].type, "table")
      assert.equal(last.chunks[0].text_truncated, true)
      assert.equal(last.chunks[0].cells_truncated, true)
      assert.ok(next.text.length + (next.structured ? JSON.stringify(next.structured).length : 0) <= 200_000)
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test("parseCell leaves link and table postprocessing to parse", async () => {
  const input = toArrayBuffer(await readFile(fixture("ledger")))
  const options = { pages: "2" }
  const direct = await parseCell(input, options)
  if (!direct.success) assert.fail(direct.error)
  assert.match(direct.markdown, /\[Example link\]\(https:\/\/example\.invalid\/untack\)/)
  assert.doesNotMatch(direct.markdown, /Private Notes/)
  for (const flags of [{ plain: true }, { htmlCellLinks: true }]) {
    const result = await parseCell(input, { ...options, ...flags })
    if (!result.success) assert.fail(result.error)
    assert.equal(result.markdown, direct.markdown)
  }
  const gfm = await parseCell(input, { ...options, tableFormat: "gfm", plain: true })
  if (!gfm.success) assert.fail(gfm.error)
  assert.match(gfm.markdown, /^\|.*\[Example link\]\(https:\/\/example\.invalid\/untack\)/m)
  const simple = toArrayBuffer(syntheticCell8([savedLabel(0, 0, "A"), savedLabel(0, 1, "B")]))
  const raw = await parseCell(simple, { htmlTables: true })
  const formatted = await parse(simple, { htmlTables: true })
  if (!raw.success) assert.fail(raw.error)
  if (!formatted.success) assert.fail(formatted.error)
  assert.match(raw.markdown, /\| A \| B \|/)
  assert.match(formatted.markdown, /<table>/)
})

test("Cell8 formatted HTML preserves whitespace in headers, values and space-only cells", async () => {
  const renderer = new MarkdownIt({ html: true })
  const values = [
    "  17  ", "    ", "\t", "\tA B\t", "  www.example.org  ",
    "  \r\n**total**", "before\rafter", "앞 \u2028뒤\t\u2029끝", "\r\n", "**tail**\r\n\r\n",
  ]
  const expected = values.map(value => value.replace(/\r\n?/g, "\n"))
  const input = syntheticCell8(values.map((text, i) => savedLabel(i, 0, text)))
  for (const plain of [false, true]) {
    const result = await parse(input, { htmlTables: true, htmlCellLinks: true, plain })
    if (!result.success) assert.fail(result.error)
    for (const markdown of [result.markdown, result.pages?.[0].markdown ?? ""]) {
      const cells = [...renderer.render(markdown).matchAll(/<t[hd]>\n   ([^\n]*)\n  <\/t[hd]>/g)]
      const text = cells.map(m => renderer.utils.unescapeAll(m[1].replace(/<\/?a\b[^>]*>/g, "").replaceAll("<br>", "\n")))
      assert.deepEqual(text, expected)
      if (!plain) assert.match(markdown, /<a href="http:\/\/www\.example\.org">www\.example\.org<\/a>/)
    }
  }
})

test("parseCell validates the same page and OCR options as parse", async () => {
  const input = toArrayBuffer(await readFile(fixture("ledger")))
  for (const options of [{ pages: "1~2abc" }, { ocrLineCandidates: 1 }, { htmlTables: true, tableFormat: "gfm" as const }]) {
    const direct = await parseCell(input, options)
    const common = await parse(input, options)
    if (direct.success || common.success) assert.fail("invalid options must fail")
    assert.equal(direct.fileType, "cell")
    assert.equal(direct.error, common.error)
  }
})

test("Cell8 applies the shared grid budget after dropping empty rows and columns", async () => {
  const numbers = (count: number, column: (row: number) => number) =>
    Array.from({ length: count }, (_, row) => {
      const body = Buffer.alloc(16)
      body.writeUInt32LE(row)
      body.writeUInt16LE(column(row), 4)
      body.writeDoubleLE(row + 1, 8)
      return cellRecord(0x0203, body)
    })
  const diagonal = await parse(syntheticCell8(numbers(65, row => row)))
  if (!diagonal.success) assert.fail(diagonal.error)
  assert.ok(diagonal.warnings?.some(w => w.code === "TRUNCATED_TABLE" && w.page === 1))
  assert.deepEqual(diagonal.blocks.filter(b => b.type === "paragraph").map(b => b.text),
    Array.from({ length: 65 }, (_, i) => String(i + 1)))
  assert.ok(!diagonal.blocks.some(b => b.table))

  const lastColumn = await parse(syntheticCell8(numbers(350, () => 16_383)))
  if (!lastColumn.success) assert.fail(lastColumn.error)
  const table = lastColumn.blocks.find(b => b.table)?.table
  assert.deepEqual(table?.sourceCols, [16_383])
  assert.equal(table?.rows, 350)
  assert.equal(table?.cells[349][0].text, "350")
})

test("Cell8 keeps the last saved row when the full grid exceeds the table budget", async () => {
  const { MAX_TABLE_CELLS, SPARSE_GRID_RATIO } = await import("../src/table/builder.js")
  const rowCap = Math.floor(MAX_TABLE_CELLS / SPARSE_GRID_RATIO)
  const records = Array.from({ length: rowCap }, (_, row) => savedLabel(row, row % SPARSE_GRID_RATIO, "x"))
  const lastRow = rowCap + 10
  records.push(savedLabel(lastRow, 1, "TOTAL"))
  const result = await parse(syntheticCell8(records))
  if (!result.success) assert.fail(result.error)
  const values = result.blocks.filter(b => b.type === "paragraph")
  assert.equal(values.length, rowCap + 1)
  assert.equal(values.at(-1)?.text, "TOTAL")
  assert.deepEqual(values.at(-1)?.sourceCell, { row: lastRow, col: 1 })
  assert.match(result.markdown, /TOTAL/)
  assert.ok(result.warnings?.some(w => w.code === "TRUNCATED_TABLE" && w.page === 1))
})

test("Cell8 sparse sheet paragraphs preserve unlinked labels and source coordinates", async () => {
  const input = syntheticCell8([savedLabel(4, 99, "[별표 1] Terms"), savedLabel(6, 99, "(제1조 관련)")])
  const result = await parse(input, { keepTrailingEmptyCols: true })
  if (!result.success) assert.fail(result.error)
  assert.ok(result.warnings?.some(w => w.code === "TRUNCATED_TABLE"))
  assert.doesNotMatch(result.markdown, /## \[별표/)
  assert.ok(new MarkdownIt().render(result.markdown).includes("<p>[별표 1] Terms</p>"))
  assert.deepEqual(result.blocks.filter(b => b.type === "paragraph").map(b => b.sourceCell),
    [{ row: 4, col: 99 }, { row: 6, col: 99 }])
})

test("Cell8 saved chart labels stay literal in tables and over-budget paragraphs", async () => {
  const { appendCharts } = await import("../src/cell/parser.js")
  const { blocksToMarkdown, MAX_TABLE_CELLS, newTableCellBudget } = await import("../src/table/builder.js")
  const title = "[제목](https://example.com) [링크]( https://example.com ) [주소](www.example.com)"
  const name = "[계열](https://example.com) R&D &amp;"
  const category = "![항목](image.png)"
  const value = "[값](<https://example.com>) [참고](//example.com)"
  const series = [{ kind: "bar", name, categories: [{ index: 0, value: category }], values: [{ index: 0, value }] }]
  const { escapeHtml } = new MarkdownIt().utils
  for (const used of [0, MAX_TABLE_CELLS]) {
    const blocks: import("../src/types.js").IRBlock[] = []
    appendCharts({ order: 0, charts: [{ title, series }] }, blocks, { ...newTableCellBudget(), used }, [])
    assert.equal(blocks[0].type, used ? "paragraph" : "table")
    for (const options of [{}, { tableFormat: "gfm" as const }, { htmlTables: true }]) {
      const markdown = blocksToMarkdown(blocks, options)
      if (!used) assert.equal(markdown.includes("<table>"), "htmlTables" in options)
      const html = renderHtml(markdown)
      assert.doesNotMatch(html, /<a |<img /)
      for (const label of [title, name, category, value]) {
        assert.ok(html.includes(escapeHtml(label)), html)
      }
    }
  }
})

test("Cell8 sparse charts share the sheet budget and retain all values as paragraphs", async () => {
  const { appendCharts } = await import("../src/cell/parser.js")
  const { newTableCellBudget } = await import("../src/table/builder.js")
  const series = Array.from({ length: 195 }, (_, index) => ({
    kind: "bar", name: "Series " + index, categories: [], values: [{ index, value: "value" + index }],
  }))
  const budget = newTableCellBudget()
  const blocks: import("../src/types.js").IRBlock[] = []
  const warnings: import("../src/types.js").ParseWarning[] = []
  appendCharts({ order: 2, charts: [{ title: "Sparse", series }] }, blocks, budget, warnings)
  assert.equal(budget.used, 0)
  assert.equal(budget.refused, 1)
  assert.ok(warnings.some(w => w.code === "TRUNCATED_TABLE" && w.page === 3))
  assert.ok(blocks.every(b => b.type === "paragraph" && b.pageNumber === 3))
  assert.match(blocks[0].text ?? "", /Sparse/)
  assert.ok(blocks.some(b => b.text?.includes("value194")))
})

test("Cell8 non-contiguous selections include only requested sheets, including blank ones", async () => {
  for (const records of [[], [savedLabel(0, 0, "금액")]]) {
    const input = syntheticCell8(records, ["A", "B", "C", "D"])
    for (const pages of ["1,3", [3, 1]]) {
      const progress: number[] = []
      const result = await parse(input, { pages, onProgress: n => progress.push(n) })
      if (!result.success) assert.fail(result.error)
      assert.equal(result.pageCount, 4)
      assert.deepEqual(progress, [1, 3])
      assert.deepEqual(result.pages?.map(page => page.pageNumber), [1, 3])
      assert.match(result.pages[1].markdown, /## C/)
    }
  }
})

test("Cell8 numeric page zero behaves like an out-of-range page without returning hidden data", async () => {
  const input = await readFile(fixture("ledger"))
  for (const pages of [0, "0", [0]]) {
    const result = await parse(input, { pages })
    if (!result.success) assert.fail(result.error)
    assert.equal(result.markdown, "")
    assert.deepEqual(result.blocks, [])
    assert.ok(result.warnings?.some(w => w.message.includes("겹치지 않습니다")))
  }
})

async function ledgerLinkPayload(): Promise<Buffer> {
  const ledger = CFB.read(await readFile(fixture("ledger")), { type: "buffer" })
  const stream = Buffer.from(CFB.find(ledger, "Workbook").content)
  const start = stream.indexOf(Buffer.from("b80194000d0000000d00000001000100", "hex"))
  assert.ok(start >= 0)
  return Buffer.from(stream.subarray(start + 4, start + 4 + 148))
}

test("Cell8 uses a single hyperlink's display only when its cell has no value", async () => {
  const link = cellRecord(0x01b8, await ledgerLinkPayload())
  for (const label of [undefined, "", "제목"]) {
    const input = syntheticCell8(label === undefined ? [link] : [savedLabel(13, 1, label), link])
    const result = await parse(input)
    if (!result.success) assert.fail(result.error)
    const table = result.blocks.find(b => b.table)?.table
    const shown = label || "Example link"
    assert.equal(table?.cells[0][0].text, shown)
    assert.equal(table?.cells[0][0].href, "https://example.invalid/untack")
    assert.deepEqual(table?.sourceRows, [13])
    assert.deepEqual(table?.sourceCols, [1])
    assert.ok(result.markdown.includes(`[${shown}](https://example.invalid/untack)`))
  }
})

test("Cell8 keeps a link-only column and its memo beyond the last saved value", async () => {
  const label = " <u>$2</u>  "
  const payload = withLedgerLabel(await ledgerLinkPayload(), label)
  const input = syntheticCell8([savedLabel(0, 0, "제목"), cellRecord(0x01b8, payload), ...savedComment(13, 1)])
  const result = await parse(input, { keepTrailingEmptyCols: true, memos: true })
  if (!result.success) assert.fail(result.error)
  const table = result.blocks.find(b => b.table)?.table
  assert.deepEqual(table?.sourceCols, [0, 1])
  assert.equal(table?.cells[1][1].href, "https://example.invalid/untack")
  assert.equal(result.memos?.[0].anchor, label.trim())
  assert.equal(result.memos?.[0].paragraph, label.trim())
  assert.deepEqual(result.memos?.[0].sourceCell, { sheetNumber: 1, address: "B14" })
})

const mergeB14E14 = cellRecord(0x00e5, Buffer.from("01000d0000000d00000001000400", "hex"))

test("Cell8 merged cells prefer saved text over a link display and retain the head link", async () => {
  const link = cellRecord(0x01b8, await ledgerLinkPayload())
  for (const saved of [[savedLabel(13, 2, "SAVED_TOTAL")], []]) {
    const result = await parse(syntheticCell8([...saved, link, mergeB14E14]))
    if (!result.success) assert.fail(result.error)
    const table = result.blocks.find(b => b.table)?.table
    const shown = saved.length ? "SAVED_TOTAL" : "Example link"
    assert.equal(table?.cells[0][0].text, shown)
    assert.equal(table?.cells[0][0].href, "https://example.invalid/untack")
    assert.deepEqual(table?.sourceCols, [1])
    assert.ok(result.markdown.includes(`[${shown}](https://example.invalid/untack)`), result.markdown)
  }
})

test("Cell8 uses a range link display once only for an exact merge without a saved value", async () => {
  const payload = await ledgerLinkPayload()
  payload.writeUInt16LE(4, 10) // B14:E14
  const link = cellRecord(0x01b8, payload)
  for (const column of [undefined, 1, 2]) {
    const saved = column === undefined ? [] : [savedLabel(13, column, "합계")]
    const result = await parse(syntheticCell8([...saved, mergeB14E14, link]), { keepTrailingEmptyCols: true })
    if (!result.success) assert.fail(result.error)
    const table = result.blocks.find(b => b.table)?.table
    const shown = column === undefined ? "Example link" : "합계"
    assert.deepEqual(table?.sourceRows, [13])
    assert.equal(table?.cells[0][1].colSpan, 4)
    assert.equal(table?.cells[0][1].text, shown)
    assert.equal(table?.cells[0][1].href, "https://example.invalid/untack")
    assert.equal(result.markdown.split(`[${shown}](https://example.invalid/untack)`).length, 2)
    if (column !== undefined) assert.doesNotMatch(result.markdown, /Example link/)
  }
  payload.writeUInt16LE(5, 10) // B14:F14
  const wider = await parse(syntheticCell8([mergeB14E14, cellRecord(0x01b8, payload)]))
  if (!wider.success) assert.fail(wider.error)
  assert.ok(!wider.blocks.some(b => b.table))
})

test("Cell8 location-only hyperlinks remain local in IR, Markdown and HTML", async () => {
  const payload = (await ledgerLinkPayload()).subarray(0, 66) // 주소 개체 없이 표시 글과 위치만
  payload.writeUInt32LE(0x1c, 32)
  const modes: ParseOptions[] = [{}, { tableFormat: "gfm" }, { htmlTables: true, htmlCellLinks: true }]
  for (const location of ["Ledger!B4", "#Ledger!B4", "Plan (A)!B4"]) {
    const length = Buffer.alloc(4)
    length.writeUInt32LE(location.length + 1)
    const link = cellRecord(0x01b8, Buffer.concat([payload, length, Buffer.from(location + "\0", "utf16le")]))
    const input = syntheticCell8([savedLabel(13, 0, "1"), savedLabel(13, 1, "참조"), link])
    const href = location.startsWith("Plan") ? "#Plan%20%28A%29!B4" : "#Ledger!B4"
    for (const mode of modes) for (const plain of [false, true]) {
      const result = await parse(input, { ...mode, plain })
      if (!result.success) assert.fail(result.error)
      assert.equal(result.blocks.find(b => b.table)?.table?.cells[0][1].href, href)
      for (const md of [result.markdown, result.pages?.[0].markdown ?? ""]) {
        assert.ok(md.includes("참조"), md)
        if (plain) assert.ok(!md.includes(href), md)
        else assert.ok(renderHtml(md).includes(`<a href="${href}">참조</a>`), md)
      }
    }
  }
})

test("Cell8 external links preserve a separate location in IR and rendered links", async () => {
  for (const location of ["section3", "#Budget!B14"]) {
    const payload = await ledgerLinkPayload()
    payload.writeUInt32LE(payload.readUInt32LE(32) | 8, 32)
    const length = Buffer.alloc(4)
    length.writeUInt32LE(location.length + 1)
    const link = cellRecord(0x01b8, Buffer.concat([payload, length, Buffer.from(location + "\0", "utf16le")]))
    const result = await parse(syntheticCell8([savedLabel(13, 1, "제목"), link]))
    if (!result.success) assert.fail(result.error)
    const href = "https://example.invalid/untack#" + location.replace(/^#/, "")
    assert.equal(result.blocks.find(b => b.table)?.table?.cells[0][0].href, href)
    assert.ok(result.markdown.includes(`[제목](${href})`), result.markdown)
  }
})

test("Cell8 keeps the saved column when the merge head has no display", async () => {
  for (const comments of [[], savedComment(13, 1)]) {
    const result = await parse(syntheticCell8([savedLabel(13, 2, "합계"), mergeB14E14, ...comments]), { memos: true })
    if (!result.success) assert.fail(result.error)
    assert.deepEqual(result.blocks.find(b => b.table)?.table?.sourceCols, [2])
    if (comments.length) assert.equal(result.memos?.[0].anchor, "합계")
  }
})

for (const display of [true, false]) {
  test(`Cell8 merges a head link (display=${display}) with the saved value and memo locations`, async () => {
    const payload = await ledgerLinkPayload()
    const link = display ? payload : Buffer.concat([payload.subarray(0, 36), payload.subarray(66)])
    if (!display) link.writeUInt32LE(1, 32)
    const value = "분기 합계"
    const input = syntheticCell8([
      savedLabel(13, 2, value), cellRecord(0x01b8, link), mergeB14E14, savedLabel(100, 16383, "끝"),
      ...savedComment(13, 1), ...savedComment(13, 2, 2), ...savedComment(13, 4, 3),
    ], ["Jan", "Feb"])
    for (const keepTrailingEmptyCols of [false, true]) {
      const result = await parse(input, { pages: "2", memos: true, keepTrailingEmptyCols })
      if (!result.success) assert.fail(result.error)
      const blockIndex = result.blocks.findIndex(b => keepTrailingEmptyCols ? b.text === value : b.table)
      const block = result.blocks[blockIndex]
      const shown = keepTrailingEmptyCols ? block : block.table!.cells[0][0]
      assert.equal(shown.text, value)
      assert.equal(shown.href, "https://example.invalid/untack")
      if (keepTrailingEmptyCols) assert.deepEqual(block.sourceCell, { row: 13, col: 2 })
      assert.doesNotMatch(result.markdown, /Example link/)
      assert.ok(result.markdown.includes("[분기 합계](https://example.invalid/untack)"), result.markdown)
      assert.deepEqual(result.memos?.map(m => m.sourceCell?.address).sort(), ["B14", "C14", "E14"])
      for (const memo of result.memos!) {
        assert.equal(memo.sourceCell?.sheetNumber, 2)
        assert.equal(memo.anchor, value)
        assert.equal(memo.paragraph, value)
        assert.equal(memo.blockIndex, blockIndex)
      }
    }
  })
}

test("Cell8 sparse merge memos follow each saved paragraph and use the merge value for blank cells", async () => {
  const mergeB14B17 = cellRecord(0x00e5, Buffer.from("01000d0000001000000001000100", "hex"))
  const head = "1분기 합계", detail = "3월분 $5 <u>"
  const link = cellRecord(0x01b8, await ledgerLinkPayload())
  for (const links of [[], [link]]) {
    const input = syntheticCell8([
      savedLabel(13, 1, head), savedLabel(15, 1, detail), savedLabel(100, 16383, "끝"), ...links, mergeB14B17,
      ...savedComment(13, 1), ...savedComment(15, 1, 2), ...savedComment(16, 1, 3),
    ])
    for (const keepTrailingEmptyCols of [false, true]) {
      const result = await parse(input, { memos: true, keepTrailingEmptyCols })
      if (!result.success) assert.fail(result.error)
      assert.deepEqual(result.memos?.map(m => m.sourceCell?.address).sort(), ["B14", "B16", "B17"])
      for (const memo of result.memos!) {
        const own = keepTrailingEmptyCols && memo.sourceCell?.address === "B16"
        const block = result.blocks[memo.blockIndex ?? -1]
        if (keepTrailingEmptyCols) assert.deepEqual(block?.sourceCell, { row: own ? 15 : 13, col: 1 })
        else assert.equal(block?.table?.cells[0][0].text, head)
        assert.equal(memo.anchor, own ? detail : head)
        assert.equal(memo.paragraph, own ? detail : head)
      }
    }
  }
})

test("Cell8 range hyperlinks cover populated cells even with a blank upper-left cell", async () => {
  // B14 링크의 대상은 그대로 두고 적용 범위만 A1:B3으로 바꾼다.
  const payload = await ledgerLinkPayload()
  payload.writeUInt32LE(0, 0)
  payload.writeUInt32LE(2, 4)
  payload.writeUInt16LE(0, 8)
  for (const head of [[], [savedLabel(0, 0, "첫째")]]) {
    const input = syntheticCell8([
      ...head, savedLabel(1, 1, "둘째"), savedLabel(2, 0, "셋째"), savedLabel(2, 2, "범위 밖"),
      cellRecord(0x01b8, payload),
    ])
    const result = await parse(input)
    if (!result.success) assert.fail(result.error)
    const cells = result.blocks.find(b => b.table)?.table?.cells.flat() ?? []
    assert.equal(cells.filter(c => c.href).length, head.length + 2)
    for (const cell of cells) {
      const expected = cell.text && cell.text !== "범위 밖" ? "https://example.invalid/untack" : undefined
      assert.equal(cell.href, expected, cell.text)
    }
    assert.match(result.markdown, /\[둘째\]\(https:\/\/example\.invalid\/untack\)/)
  }
})

test("Cell8 keepTrailingEmptyCols retains the entire merged width past the last populated column", async () => {
  const merge = cellRecord(0x00e5, Buffer.from("0100000000000000000000000400", "hex")) // A1:E1
  for (const tail of [[], [savedLabel(0, 4, "")]]) {
    const input = syntheticCell8([savedLabel(0, 0, "합계"), ...tail, merge])
    for (const keepTrailingEmptyCols of [false, true]) {
      const result = await parse(input, { keepTrailingEmptyCols })
      if (!result.success) assert.fail(result.error)
      const table = result.blocks.find(b => b.table)?.table
      assert.deepEqual(table?.sourceCols, keepTrailingEmptyCols ? [0, 1, 2, 3, 4] : [0])
      assert.equal(table?.cells[0][0].colSpan, keepTrailingEmptyCols ? 5 : 1)
    }
  }
})

function savedComment(row: number, column: number, id = 1, text = "확인"): Buffer[] {
  // Cell8의 메모 개체(OBJ)·메모 글(TXO)·위치와 작성자(NOTE).
  const obj = Buffer.alloc(52)
  obj.writeUInt16LE(0x15)
  obj.writeUInt16LE(18, 2)
  obj.writeUInt16LE(0x19, 4)
  obj.writeUInt16LE(id, 6)
  obj.writeUInt16LE(0x4011, 8)
  obj.writeUInt16LE(13, 22)
  obj.writeUInt16LE(22, 24)
  const header = Buffer.from("00020100000002000200000000", "hex")
  header.writeUInt16LE(text.length, 10)
  const txo = Buffer.concat([
    header, Buffer.from(text, "utf16le"),
    Buffer.from("00000700080008000000000000000000", "hex"),
  ])
  const note = Buffer.alloc(15)
  note.writeUInt32LE(row)
  note.writeUInt16LE(column, 4)
  note.writeUInt16LE(id, 8)
  note.writeUInt16LE(1, 10)
  note.write("김", 13, "utf16le")
  return [cellRecord(0x005d, obj), cellRecord(0x01b6, txo), cellRecord(0x001c, note)]
}

test("Cell8 memo anchors use saved text and point to the exact sparse cell on each selected sheet", async () => {
  const value = "단가 $5 <u> \\$"
  const input = syntheticCell8([savedLabel(0, 0, value), savedLabel(4, 199, value), ...savedComment(4, 199)], ["A", "B", "C"])
  for (const keepTrailingEmptyCols of [true, false]) {
    const result = await parse(input, { pages: "1,3", keepTrailingEmptyCols, memos: true })
    if (!result.success) assert.fail(result.error)
    assert.equal(result.memos?.length, 2)
    for (const [i, memo] of result.memos!.entries()) {
      assert.equal(memo.text, "확인")
      assert.equal(memo.author, "김")
      assert.deepEqual(memo.sourceCell, { sheetNumber: i ? 3 : 1, address: "GR5" })
      assert.ok(result.markdown.includes(`시트 ${i ? 3 : 1} GR5`))
      const block = result.blocks[memo.blockIndex ?? -1]
      assert.equal(block?.pageNumber, i ? 3 : 1)
      if (keepTrailingEmptyCols) assert.deepEqual(block.sourceCell, { row: 4, col: 199 })
      else assert.equal(block.type, "table")
      assert.equal(memo.anchor, value)
      assert.equal(memo.paragraph, value)
    }
  }
})

test("Cell8 memo locations distinguish blank cells on selected sheets without a table", async () => {
  const input = syntheticCell8(savedComment(3, 2), ["A", "B", "C"])
  const result = await parse(input, { pages: "1,3", memos: true })
  if (!result.success) assert.fail(result.error)
  assert.deepEqual(result.memos?.map(m => m.sourceCell), [
    { sheetNumber: 1, address: "C4" }, { sheetNumber: 3, address: "C4" },
  ])
  for (const memo of result.memos!) {
    assert.equal(memo.anchor, "C4")
    assert.equal(memo.paragraph, "")
    assert.equal(memo.blockIndex, undefined)
  }
  assert.match(result.markdown, /시트 1 C4.*확인[\s\S]*시트 3 C4.*확인/)
})

test("Cell8 memo context respects the shared length limit without truncating the cell", async () => {
  const value = "가".repeat(3100)
  const result = await parse(syntheticCell8([savedLabel(0, 0, value), ...savedComment(0, 0)]))
  if (!result.success) assert.fail(result.error)
  assert.equal(result.memos?.[0].anchor.length, 2000)
  assert.equal(result.memos?.[0].paragraph.length, 2500)
  assert.equal(result.blocks[1].table?.cells[0][0].text, value)
})

test("Cell8 memo count limit applies once across sheets with one warning", async () => {
  const records = Array.from({ length: 201 }, (_, row) => [
    savedLabel(row, 0, "셀" + row), ...savedComment(row, 0, row + 1),
  ]).flat()
  const result = await parse(syntheticCell8(records, Array.from({ length: 50 }, (_, i) => "S" + i)))
  if (!result.success) assert.fail(result.error)
  assert.equal(result.memos?.length, 10_000)
  const warnings = result.warnings?.filter(w => w.code === "PARTIAL_PARSE" && w.message.includes("뒤 메모"))
  assert.equal(warnings?.length, 1)
  assert.match(warnings![0].message, /뒤 메모 50개/)
})

test("Cell8 memo Markdown keeps literal text in the anchor and the comment", async () => {
  const value = "<u>원문</u> &copy; ![사진](A.jpg)"
  const input = syntheticCell8([savedLabel(0, 0, value), ...savedComment(0, 0, 1, "검토 " + value)])
  const renderer = new MarkdownIt({ html: true })
  for (const plain of [true, false]) {
    const result = await parse(input, { memos: true, plain })
    if (!result.success) assert.fail(result.error)
    const html = renderer.render(result.markdown)
    assert.doesNotMatch(html, /<img |<u>/)
    assert.ok(renderer.utils.unescapeAll(html).includes("「" + value + "」 — 검토 " + value), html)
    assert.equal(result.memos?.[0].text, "검토 " + value)
  }
})

test("Cell8 keeps bare query keys, values and padding separate in rendered links", async () => {
  const urls = ["filter[지역]=seoul", "q=[세금]", "$select=name", "items[]=123456******7890", "q=tax", "조건[지역]=[서울]"]
    .map(query => "https://example.org/list?" + query + "&year=2025")
  urls.push("https://example.org/files/2025[final].pdf?download=1", "https://example.org/search?q=tax&amp;year=2025",
    "https://example.org/search?year=2025&item[]=A|B&sort=asc", "https://example.org/doc?year=2025\\$select")
  const input = syntheticCell8(urls.flatMap((url, i) => [savedLabel(i, 0, i === 4 ? url + " " : url), savedLabel(i, 1, String(i))]))
  const modes: ParseOptions[] = [{}, { tableFormat: "gfm" }, { htmlTables: true, htmlCellLinks: true }]
  const { escapeHtml } = new MarkdownIt().utils
  for (const mode of modes) for (const plain of [false, true]) {
    const result = await parse(input, { ...mode, plain })
    if (!result.success) assert.fail(result.error)
    for (const md of [result.markdown, result.pages?.[0].markdown ?? ""]) {
      const html = renderHtml(md)
      const links = [...html.matchAll(/<a href="([^"]+)">(.*?)<\/a>/g)]
      if (plain && mode.htmlTables) {
        assert.equal(links.length, 0)
        for (const url of urls) assert.ok(html.replaceAll("&#42;", "*").includes(escapeHtml(url)), md)
        continue
      }
      assert.deepEqual(links.map(m => m[2]), urls.map(escapeHtml))
      assert.deepEqual(links.map(m => decodeURI(m[1].replaceAll("&amp;", "&"))), urls)
    }
  }
})

test("Cell8 preserves masked digits in URL labels on explicit links", async () => {
  const label = "https://example.kr/query?phone=010-****-****"
  const link = cellRecord(0x01b8, await ledgerLinkPayload())
  const input = syntheticCell8([savedLabel(13, 1, label), link])
  const modes: ParseOptions[] = [{}, { tableFormat: "gfm" }]
  for (const options of modes) {
    const result = await parse(input, options)
    if (!result.success) assert.fail(result.error)
    const anchor = renderHtml(result.markdown).match(/<a href="[^"]+">.*?<\/a>/)?.[0]
    assert.equal(anchor, `<a href="https://example.invalid/untack">${label}</a>`)
  }
})

test("Cell8 leaves line padding outside URLs and preserves an explicit target on a URL label", async () => {
  const url = "https://example.org/list?q=tax"
  const input = syntheticCell8([
    savedLabel(13, 0, url + " \n=[값](https://example.com)"),
    savedLabel(13, 1, url + " "), cellRecord(0x01b8, await ledgerLinkPayload()),
  ])
  const result = await parse(input, { tableFormat: "gfm" })
  if (!result.success) assert.fail(result.error)
  const html = renderHtml(result.markdown)
  assert.deepEqual([...html.matchAll(/<a href="([^"]+)">/g)].map(m => m[1]), [url, "https://example.invalid/untack"])
  assert.ok(html.includes(`${url}</a> <br>=[값](https://example.com)`), result.markdown)
  assert.ok(html.includes(`>${url} </a>`), result.markdown)
})

test("Cell8 linked labels with brackets retain their text and saved HWPX target", async () => {
  const labels = ["금액=[금액]", "https://example.org/search?filter[지역]=seoul&year=2025", "https://example.org/doc?item[]=A|B"]
  const payload = await ledgerLinkPayload()
  const input = syntheticCell8(labels.flatMap((label, i) => {
    const link = Buffer.from(payload)
    link.writeUInt32LE(i)
    link.writeUInt32LE(i, 4)
    return [savedLabel(i, 1, label), savedLabel(i, 2, String(i)), cellRecord(0x01b8, link)]
  }))
  const result = await parse(input)
  if (!result.success) assert.fail(result.error)
  const zip = await JSZip.loadAsync(await markdownToHwpx(result.markdown))
  const xml = await zip.file("Contents/section0.xml")!.async("string")
  const doc = new DOMParser().parseFromString(xml, "text/xml")
  const cells = Array.from(doc.getElementsByTagName("hp:tr"), row => row.getElementsByTagName("hp:tc")[0])
  assert.deepEqual(cells.map(cell => Array.from(cell.getElementsByTagName("hp:stringParam"))
    .filter(p => p.getAttribute("name") === "Path").map(p => p.textContent)), labels.map(() => ["https://example.invalid/untack"]))
  assert.deepEqual(cells.map(cell => Array.from(cell.getElementsByTagName("hp:t"), t => t.textContent).join("")), labels)
})
