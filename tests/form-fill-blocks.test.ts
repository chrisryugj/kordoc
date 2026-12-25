/**
 * 칸 목록과 마크다운·새 HWPX 채우기를 MCP·CLI·fillForm 이 같은 함수로 한다 (#443~#445).
 * PR #446 은 MCP 두 도구를 고쳤고, 같은 누락이 CLI fill 과 fillForm 에도 있었다: 일반기안문을 마크다운으로 채우면 0칸, "성명:" 줄은 --dry-run 목록에 없음
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fillForm, hwpxToHwp, markdownToHwpx, parse, readBuiltinTemplate, resolveBuiltinTemplate } from "../src/index.js"
import { fillBlocks, listFormFields } from "../src/form/fill-blocks.js"
import { jsonPage } from "../src/mcp/json-page.js"
import { PREVIEW_IMAGE_NOTE } from "../src/roundtrip/preview-text.js"
import { call, withRoot } from "./review46-mcp.js"

const gian = () => readBuiltinTemplate(resolveBuiltinTemplate("gian")!)
const VALUES = { 제목: "업무 보고", 기안자: "홍길동" }
const read = async (b: ArrayBuffer) => {
  const r = await parse(b, { keepTrailingEmptyCols: true, layoutTables: "keep", reflowPages: false })
  assert.ok(r.success)
  return r.blocks
}
const cli = (args: string[]) => spawnSync(process.execPath, ["--import", "tsx", join(import.meta.dirname, "../src/cli.ts"), ...args], { encoding: "utf8" })

describe("fillForm·CLI fill: 누름틀 서식을 마크다운·새 HWPX 로 채운다", () => {
  it("fillForm markdown·hwpx", async () => {
    const md = await fillForm(gian(), VALUES, "markdown")
    assert.match(md.output as string, /제목 업무 보고/)
    assert.deepEqual(md.fill.filled.map(f => f.label), ["제목", "기안자"])
    assert.deepEqual([md.fill.unmatched, md.fill.warnings, "rejected" in md.fill], [[], undefined, false], "중간 HWPX 의 미리보기 안내는 싣지 않는다")
    const hwpx = await fillForm(gian(), VALUES, "hwpx")
    const again = await parse(hwpx.output as ArrayBuffer)
    assert.ok(again.success)
    assert.match(again.markdown, /업무 보고[\s\S]*홍길동/)
  })

  it("HWP 5.x 누름틀 서식도 같다", async () => {
    const hwp = await hwpxToHwp(gian())
    const buf = new Uint8Array(hwp).buffer as ArrayBuffer
    const form = await listFormFields(buf, await read(buf))
    assert.equal(form.clickHereFields?.length, 23)
    const r = await fillBlocks(buf, await read(buf), VALUES)
    assert.deepEqual([r.filled.length, r.clickHere, r.warnings?.includes(PREVIEW_IMAGE_NOTE) ?? false], [2, 23, false])
  })

  it("누름틀이 없는 서식은 종전대로 읽은 블록을 채운다", async () => {
    const buf = await markdownToHwpx("| 성명 |  |\n|---|---|\n| 전화번호 |  |\n")
    const blocks = await read(buf)
    const r = await fillBlocks(buf, blocks, { 성명: "홍길동" })
    assert.deepEqual([r.clickHere, r.filled.length, r.unmatched, r.rejected], [0, 1, [], []])
    assert.equal("clickHereFields" in await listFormFields(buf, blocks), false)
  })

  it("CLI: --dry-run 은 빈 \"이름표:\" 줄도 내고, --format markdown 은 누름틀을 채운다", async () => {
    const dir = await mkdtemp(join(tmpdir(), "kordoc-fill-blocks-"))
    try {
      const form = join(dir, "form.hwpx"), out = join(dir, "out.md")
      await writeFile(form, Buffer.from(await markdownToHwpx("성명: \n\n전화번호: \n")))
      const listed = cli(["fill", form, "--dry-run", "--silent"])
      assert.equal(listed.status, 0, listed.stderr)
      assert.deepEqual(JSON.parse(listed.stdout).fields.map((f: { label: string }) => f.label), ["성명", "전화번호"])
      const filled = cli(["fill", "--template", "gian", "-f", "제목=업무 보고,기안자=홍길동", "--format", "markdown", "-o", out])
      assert.equal(filled.status, 0, filled.stderr)
      assert.match(filled.stderr, /누름틀 23개[\s\S]*2개 필드 채움/)
      assert.match(await readFile(out, "utf8"), /제목 업무 보고[\s\S]*홍길동/)
    } finally { await rm(dir, { recursive: true, force: true }) }
  })
})

describe("MCP parse_form·fill_form", () => {
  it("누름틀도 field_offset 으로 이어 받는다: 순번은 fields 뒤", async () => {
    await withRoot(async root => {
      const file = join(root, "gian.hwpx")
      await writeFile(file, Buffer.from(gian()))
      const all = JSON.parse((await call("parse_form", { file_path: file })).text)
      const rest = JSON.parse((await call("parse_form", { file_path: file, field_offset: 20 })).text)
      assert.deepEqual([rest.total, rest.offset, rest.next_offset, rest.fields], [23, 20, undefined, []])
      assert.deepEqual(rest.clickHereFields, all.clickHereFields.slice(20))
    })
  })

  it("상한이 작으면 두 목록을 순번대로 나눠 담고 상한을 넘지 않는다", () => {
    const fields = Array.from({ length: 30 }, (_, i) => ({ label: `칸${i}`, value: "가".repeat(i % 7) }))
    const names = Array.from({ length: 30 }, (_, i) => ({ name: `틀${i}`, value: "나".repeat(i % 5) }))
    type Item = { label?: string; name?: string; value: string }
    const split = (list: unknown[]) => ({ fields: (list as Item[]).filter(f => f.label), clickHereFields: (list as Item[]).filter(f => f.name) })
    const got: Item[] = []
    for (let offset: number | undefined = 0; offset !== undefined;) {
      const text: string = jsonPage<Item>("", split, [...fields, ...names], {}, offset, f => f, 700)
      assert.ok(text.length <= 700, `${text.length}`)
      const page = JSON.parse(text)
      got.push(...page.fields, ...page.clickHereFields)
      offset = page.next_offset
    }
    assert.deepEqual(got, [...fields, ...names])
  })

  it("맞는 이름이 없어도 누름틀 서식이면 서식이 아니라고 하지 않고, mask_values 는 값을 싣지 않는다", async () => {
    const none = await call("fill_form", { template: "gian", fields: { 없는칸: "값" }, output_format: "markdown" })
    assert.ok(!none.isError, none.text)
    assert.match(none.text, /채워진 필드: 0개 \| 매칭 실패: 없는칸 \| 누름틀: 23개/)
    const masked = await call("fill_form", { template: "gian", fields: VALUES, output_format: "markdown", mask_values: true })
    assert.match(masked.text, /채워진 필드: 2개/)
    assert.doesNotMatch(masked.text, /홍길동|업무 보고/)
  })
})
