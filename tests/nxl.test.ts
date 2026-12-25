import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { Client } from "@modelcontextprotocol/sdk/client/index.js"
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js"
import { parse, parseXls } from "../src/index.js"
import { toArrayBuffer } from "../src/utils.js"
import { registerParseTools } from "../src/mcp/tools-parse.js"
import { SUPPORTED_EXTENSIONS } from "../src/watch.js"
import { label, makeXls, mergeCells } from "./review51-xls.js"

const workbook = Buffer.from(makeXls([
  {
    name: "재고",
    records: [
      label(2, 3, "연필"),
      label(10, 9, "공책"),
      ...mergeCells([[2, 6, 3, 7], [7, 8, 4, 5], [6, 5, 1, 2], [1, 2, 8, 7], [1, 2, 255, 256], [1, 2, 256, 257]]),
    ],
  },
  { name: "보관", records: [label(0, 0, "흰색 지우개")], state: 1 },
]))

test("BIFF8 .nxl은 원본 병합 좌표를 보존하고 경로와 Buffer의 결과가 같다", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-nxl-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const result = await parse(workbook)
  if (!result.success) assert.fail(result.error)
  assert.equal(result.fileType, "xls")
  assert.equal(result.pageCount, 2)
  assert.ok(result.warnings?.some(w => w.code === "INVISIBLE_TEXT"))
  const tables = result.blocks.flatMap(b => b.table ? [b.table] : [])
  assert.equal(tables.length, 2)
  assert.deepEqual(tables[0].sourceRows, [2, 10])
  assert.deepEqual(tables[0].sourceCols, [3, 9])
  assert.equal(tables[0].cells[0][0].rowSpan, 1)
  assert.equal(tables[0].cells[0][0].colSpan, 1)
  assert.deepEqual(tables[0].sourceMerges, [
    { r1: 2, c1: 3, r2: 6, c2: 7 },
    { r1: 7, c1: 4, r2: 8, c2: 5 },
  ])
  assert.equal(tables[1].sourceMerges, undefined)
  for (const extension of [".xls", ".nxl", ".NXL"]) {
    const path = join(dir, "inventory" + extension)
    await writeFile(path, workbook)
    assert.deepEqual(await parse(path), result)
  }
})

test("MCP 문서 도구는 .nxl과 .NXL을 읽고 BIFF8을 xls로 분류한다", async t => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-nxl-mcp-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const server = new McpServer({ name: "kordoc", version: "1" })
  const client = new Client({ name: "nxl-test", version: "1" })
  t.after(async () => { await client.close(); await server.close() })
  registerParseTools(server)
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await client.connect(clientTransport)

  for (const extension of [".nxl", ".NXL"]) {
    const path = join(dir, "inventory" + extension)
    await writeFile(path, workbook)
    const call = async (name: string, extra: Record<string, string | number> = {}) => {
      const response = await client.callTool({ name, arguments: { file_path: path, ...extra } })
      assert.equal(response.isError, undefined, JSON.stringify(response))
      const content = (response.content as Array<{ type: string; text: string }>)[0]
      assert.equal(content.type, "text")
      return content.text
    }
    assert.match(await call("detect_format"), /: xls$/)
    assert.match(await call("parse_document"), /연필/)
    assert.deepEqual(JSON.parse(await call("parse_metadata")), { format: "xls", pageCount: 2 })
    const page = await call("parse_pages", { pages: "2" })
    assert.match(page, /지우개/)
    assert.doesNotMatch(page, /연필/)
    assert.match(await call("parse_table", { table_index: 0 }), /공책/)
    assert.match(await call("parse_chunks"), /연필/)
  }
})

test("watch는 .nxl을 받아들이고 CLI는 기존 .NXL 파일에 마크다운을 덮지 않는다", async t => {
  assert.ok(SUPPORTED_EXTENSIONS.has(".nxl"))
  const dir = await mkdtemp(join(tmpdir(), "kordoc-nxl-cli-"))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const input = join(dir, "input.nxl")
  const output = join(dir, "output.NXL")
  await writeFile(input, workbook)
  await writeFile(output, workbook)
  const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
  const result = spawnSync(process.execPath, ["--import", "tsx", cli, input, "-o", output], { encoding: "utf8", timeout: 60_000 })
  assert.equal(result.status, 1, result.stderr)
  assert.match(result.stderr, /-o 확장자\(\.NXL\)/)
  assert.deepEqual(await readFile(output), workbook)
})

const nexcel = fileURLToPath(new URL("./fixtures/cell/mixed-nexcel.nxl", import.meta.url))

test("넥셀 BIFF8은 떨어진 시트를 고르면 사이에 빈 쪽을 넣지 않는다", async () => {
  const bytes = await readFile(nexcel)
  const all = await parse(bytes)
  if (!all.success) assert.fail(all.error)
  assert.ok(all.pages)
  assert.deepEqual(all.pages.map(page => page.pageNumber), [1, 2, 3, 4])

  const selected = await parse(nexcel, { pages: "1,4" })
  if (!selected.success) assert.fail(selected.error)
  assert.equal(selected.pageCount, 4)
  assert.deepEqual(selected.pages, [all.pages[0], all.pages[3]])
  assert.deepEqual(await parse(bytes, { pages: "1,4" }), selected)
})

for (const pages of ["", 0]) {
  test(`넥셀 BIFF8은 pages: ${JSON.stringify(pages)}를 지정하면 시트를 읽지 않고 경고한다`, async () => {
    const bytes = await readFile(nexcel)
    const result = await parse(nexcel, { pages })
    if (!result.success) assert.fail(result.error)
    assert.equal(result.pageCount, 4)
    assert.deepEqual(result.blocks, [])
    assert.equal(result.markdown, "")
    assert.ok(result.warnings?.some(w => w.code === "PARTIAL_PARSE" && w.message.includes("겹치지 않습니다")))
    assert.deepEqual(await parse(bytes, { pages }), result)
    const direct = await parseXls(toArrayBuffer(bytes), { pages })
    if (!direct.success) assert.fail(direct.error)
    assert.equal(direct.pageCount, 4)
    assert.deepEqual(direct.blocks, [])
    assert.equal(direct.markdown, "")
  })
}

test("넥셀 BIFF8은 빈 열을 줄여도 원래 시트 번호와 병합 범위를 보존한다", async () => {
  const result = await parse(nexcel, { pages: "4" })
  if (!result.success) assert.fail(result.error)
  assert.equal(result.fileType, "xls")
  assert.equal(result.pageCount, 4)
  assert.deepEqual(result.pages?.map(page => page.pageNumber), [4])
  assert.match(result.markdown, /^## Matrix 0/)
  assert.match(result.markdown, /1904-01-02T12:00:00/)
  assert.match(result.markdown, /000120/)
  assert.match(result.markdown, /자료 🚀/)
  const table = result.blocks.find(block => block.type === "table")?.table
  assert.deepEqual(table?.sourceCols, [0, 1, 3])
  assert.deepEqual(table?.sourceMerges, [{ r1: 1, c1: 3, r2: 2, c2: 4 }])
})
