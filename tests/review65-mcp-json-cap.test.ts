// 65차: extract_tables(cells)·parse_form 이 응답 상한(200,000자)에서 JSON 글을 그냥 잘라 읽을 수 없는 JSON 을 내고, 두 도구에 없는 쪽 범위로
// 나눠 읽으라고 안내했다(89쪽 보도자료: 표 206개, 전체 568,547자). parse_chunks 는 62차에 고쳤다
import { test } from "node:test"
import assert from "node:assert/strict"
import { writeFile, readFile } from "node:fs/promises"
import { join } from "node:path"
import { markdownToHwpx } from "../src/index.js"
import { jsonPage } from "../src/mcp/json-page.js"
import { call, withRoot } from "./review46-mcp.js"

const CAP = 200_000
type Page = { total: number; offset: number; next_offset?: number; confidence?: number; fields: Array<{ label: string; value: string; value_truncated?: true }>; tables: Array<{ table: { rows: number; cells?: string[][]; cells_truncated?: true } }> }

/** next_offset 을 따라 끝까지 받는다 */
async function readAll(tool: string, args: Record<string, unknown>, arg: string, json: (text: string) => string): Promise<Page[]> {
  const pages: Page[] = []
  for (let offset: number | undefined; pages.length < 50;) {
    const r = await call(tool, { ...args, ...(offset === undefined ? {} : { [arg]: offset }) })
    assert.ok(!r.isError, r.text.slice(0, 200))
    assert.ok(r.text.length <= CAP, String(r.text.length))
    const page = JSON.parse(json(r.text)) as Page
    pages.push(page)
    assert.equal(page.offset, offset ?? 0)
    if (page.next_offset === undefined) return pages
    assert.ok(page.next_offset > page.offset)
    offset = page.next_offset
  }
  throw new Error("끝나지 않음")
}

test("parse_form: 상한을 넘으면 필드 경계에서 끊은 JSON 과 이어 받을 field_offset, 안이면 종전 그대로", async () => {
  await withRoot(async root => {
    const f = join(root, "form.hwpx")
    const rows = (n: number) => Array.from({ length: n }, (_, i) => `| 성명 | 홍길동${i} ${"서울특별시 광진구 어느길 ".repeat(3)}${i}번지 |\n|---|---|\n| 전화번호 | 02-000-${String(i).padStart(4, "0")} |\n\n문단 ${i}\n`).join("\n")
    await writeFile(f, Buffer.from(await markdownToHwpx(rows(1_500))))
    const pages = await readAll("parse_form", { file_path: f }, "field_offset", t => t)
    assert.ok(pages.length > 1)
    const fields = pages.flatMap(x => x.fields)
    assert.equal(fields.length, pages[0].total)
    assert.equal(fields.filter(x => x.label === "성명").length, 1_500)
    assert.match(fields.filter(x => x.label === "성명")[1_499].value, /홍길동1499 /)
    assert.equal(typeof pages[0].confidence, "number")

    await writeFile(f, Buffer.from(await markdownToHwpx(rows(3))))
    const small = JSON.parse((await call("parse_form", { file_path: f })).text)
    assert.deepEqual(Object.keys(small), ["fields", "confidence"])
    const rest = JSON.parse((await call("parse_form", { file_path: f, field_offset: 4 })).text) as Page
    assert.deepEqual([rest.total, rest.offset, rest.next_offset, rest.fields.length], [6, 4, undefined, 2])
  })
})

test("extract_tables cells: 상한을 넘으면 표 경계에서 끊은 JSON 과 이어 받을 table_offset", async () => {
  await withRoot(async root => {
    const f = join(root, "tables.hwpx")
    const table = (i: number) => `| 구분 | 항목 | 금액 |\n|---|---|---|\n` + Array.from({ length: 12 }, (_, r) => `| 표${i} | ${"세부 사업 ".repeat(8)}${r} | ${i * 100 + r} |`).join("\n") + `\n\n문단 ${i}\n`
    await writeFile(f, Buffer.from(await markdownToHwpx(Array.from({ length: 150 }, (_, i) => table(i)).join("\n"))))
    const body = (t: string) => t.slice(t.indexOf("\n") + 1)
    const pages = await readAll("extract_tables", { file_path: f, cells: true }, "table_offset", body)
    assert.ok(pages.length > 1)
    const tables = pages.flatMap(x => x.tables)
    assert.equal(tables.length, 150)
    assert.deepEqual(tables.map(t => t.table.cells![1][0]), Array.from({ length: 150 }, (_, i) => `표${i}`))
    // 상한 안이면 종전처럼 표 배열
    assert.ok(Array.isArray(JSON.parse(body((await call("extract_tables", { file_path: f })).text))))
  })
})

test("extract_tables cells: 표 하나가 상한보다 크면 앞 행만 싣고 cells_truncated, 전체는 output_dir 의 tables.json", async () => {
  await withRoot(async root => {
    const f = join(root, "big.hwpx")
    const rows = Array.from({ length: 3_000 }, (_, r) => `| ${r} | ${"세부 사업 내용 ".repeat(8)}${r} |`).join("\n")
    await writeFile(f, Buffer.from(await markdownToHwpx(`| 번호 | 내용 |\n|---|---|\n${rows}\n`)))
    const [page, ...more] = await readAll("extract_tables", { file_path: f, cells: true, output_dir: join(root, "out") }, "table_offset", t => t.slice(t.indexOf("\n") + 1))
    assert.equal(more.length, 0)
    const { table } = page.tables[0]
    assert.equal(table.rows, 3_001)
    assert.equal(table.cells_truncated, true)
    assert.ok(table.cells!.length > 500 && table.cells!.length < 3_001, String(table.cells!.length))
    const saved = JSON.parse(await readFile(join(root, "out", "tables.json"), "utf8"))
    assert.equal(saved[0].table.cells.length, 3_001)
  })
})

test("jsonPage: 한 항목이 상한보다 커도 유효한 JSON, offset 이 끝을 넘으면 빈 목록", () => {
  const items = [{ v: "가" }, { v: "\n\"".repeat(5_000) }, { v: "나" }]
  const cut = (x: { v: string }, keep: number) => ({ v: x.v.slice(0, Math.floor(x.v.length * keep)), cut: true })
  const at = (offset?: number) => { const s = jsonPage(JSON.stringify(items, null, 2), "items", items, {}, offset, cut, 1_000); assert.ok(s.length <= 1_000); return JSON.parse(s) }
  assert.deepEqual(at(), { total: 3, offset: 0, next_offset: 1, items: [{ v: "가" }] })
  const one = at(1)
  assert.ok(one.items[0].cut && one.items[0].v.length > 100 && one.next_offset === 2)
  assert.deepEqual(at(2), { total: 3, offset: 2, items: [{ v: "나" }] })
  assert.deepEqual(at(9), { total: 3, offset: 3, items: [] })
})
