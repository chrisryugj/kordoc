import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { registerFormTools } from "../src/mcp/tools-form.js"
import { markdownToHwpx, parse, resolveBuiltinTemplate, readBuiltinTemplate } from "../src/index.js"

async function withFormTools(
  run: (
    root: string,
    call: (name: "parse_form" | "fill_form", args: Record<string, unknown>) => Promise<{ isError?: boolean; text: string }>,
  ) => Promise<void>,
) {
  const root = await mkdtemp(join(tmpdir(), "kordoc-mcp-form-gaps-"))
  const previousRoot = process.env.KORDOC_ROOT
  try {
    process.env.KORDOC_ROOT = root
    const handlers = new Map<string, any>()
    registerFormTools({ tool(name: string, ...args: any[]) { handlers.set(name, args.at(-1)) } } as any)
    await run(root, async (name, args) => {
      const result = await handlers.get(name)!(args)
      return { isError: result.isError, text: result.content.map((c: { text: string }) => c.text).join("\n") }
    })
  } finally {
    if (previousRoot === undefined) delete process.env.KORDOC_ROOT
    else process.env.KORDOC_ROOT = previousRoot
    await rm(root, { recursive: true, force: true })
  }
}

test("parse_form: HWPX CLICK_HERE (누름틀) 필드를 clickHereFields 로 반환한다 (#443)", async () => {
  await withFormTools(async (root, call) => {
    const gian = readBuiltinTemplate(resolveBuiltinTemplate("gian")!)
    const file = join(root, "gian.hwpx")
    await writeFile(file, Buffer.from(gian))
    const r = await call("parse_form", { file_path: file })
    assert.ok(!r.isError, r.text)
    const parsed = JSON.parse(r.text) as { fields: unknown[]; clickHereFields?: Array<{ name: string }> }
    assert.ok(Array.isArray(parsed.clickHereFields) && parsed.clickHereFields.length >= 20)
    const names = new Set(parsed.clickHereFields!.map(f => f.name))
    assert.ok(names.has("제목"))
    assert.ok(names.has("기안자"))
  })
})

test("parse_form: 값이 빈 인라인 '라벨:' 항목도 필드로 반환한다 (#444)", async () => {
  await withFormTools(async (root, call) => {
    const file = join(root, "inline-blank.hwpx")
    await writeFile(file, Buffer.from(await markdownToHwpx("성명: \n\n전화번호: \n\n주소: \n")))
    const r = await call("parse_form", { file_path: file })
    assert.ok(!r.isError, r.text)
    const parsed = JSON.parse(r.text) as { fields: Array<{ label: string; value: string }> }
    const labels = new Set(parsed.fields.map(f => f.label))
    assert.ok(labels.has("성명"))
    assert.ok(labels.has("전화번호"))
    assert.ok(labels.has("주소"))
  })
})

test("fill_form: markdown 및 hwpx 출력 포맷에서도 CLICK_HERE 템플릿을 채운다 (#445)", async () => {
  await withFormTools(async (root, call) => {
    const mdRes = await call("fill_form", {
      template: "gian",
      fields: { 제목: "업무 보고", 기안자: "홍길동" },
      output_format: "markdown",
    })
    assert.ok(!mdRes.isError, mdRes.text)
    assert.match(mdRes.text, /채워진 필드: 2개/)
    assert.match(mdRes.text, /업무 보고/)
    assert.match(mdRes.text, /홍길동/)

    const outHwpx = join(root, "gian-filled.hwpx")
    const hwpxRes = await call("fill_form", {
      template: "gian",
      fields: { 제목: "정기 보고", 기안자: "김철수" },
      output_format: "hwpx",
      output_path: outHwpx,
    })
    assert.ok(!hwpxRes.isError, hwpxRes.text)
    assert.match(hwpxRes.text, /채워진 필드: 2개/)
    const reparsed = await parse(outHwpx)
    assert.ok(reparsed.success)
    if (reparsed.success) {
      assert.match(reparsed.markdown, /정기 보고/)
      assert.match(reparsed.markdown, /김철수/)
    }
  })
})
