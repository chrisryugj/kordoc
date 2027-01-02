/** {{변수}} 채우기를 fillHwpx·fillForm·명단·CLI·MCP 에서 쓰는 길 (src/form/fill-hwpx.ts) */
import { test } from "node:test"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { promisify } from "node:util"
import { fillHwpx as fillLabels } from "../src/form/filler-hwpx.js"
import { fillRoster } from "../src/form/batch.js"
import { extractVars, fillForm, fillHwpx, fillWithUniqueGuard, markdownToHwpx, parse } from "../src/index.js"
import { registerFormTools } from "../src/mcp/tools-form.js"

const TEMPLATE = "{{제목}}\n\n| 담당자 |  |\n|---|---|\n| 연락처 | {{연락처}} |\n\n| 연번 | 성명 | 소속 |\n|---|---|---|\n| {{#명단}}{{@번호}} | {{성명}} | {{소속}}{{/명단}} |\n\n{{#비고}}비고: {{.}}{{/비고}}\n"
const PEOPLE = [{ 성명: "김가온", 소속: "총무과" }, { 성명: "박하늘", 소속: "기획과" }]
const mdOf = async (buf: ArrayBuffer | Buffer): Promise<string> => { const r = await parse(buf); assert.ok(r.success); return r.success ? r.markdown : "" }

test("fillHwpx: 변수를 채우고 남은 값은 이름표 칸에 넣는다", async () => {
  const src = await markdownToHwpx(TEMPLATE)
  const r = await fillHwpx(src, { 제목: "명단 알림", 담당자: "이나라", 연락처: { value: "01012345678", format: "phone:hyphen" }, 명단: PEOPLE, 비고: false, 없는칸: [{ 가: "1" }] })
  const md = await mdOf(r.buffer)
  assert.match(md, /명단 알림/)
  assert.match(md, /담당자.*이나라/)
  assert.match(md, /010-1234-5678/)
  assert.match(md, /\| 1 \| 김가온 \| 총무과 \|\n\| 2 \| 박하늘 \| 기획과 \|/)
  assert.doesNotMatch(md, /비고|\{\{/)
  assert.deepEqual(r.unmatched, ["없는칸"])
  assert.deepEqual(r.filled.filter(f => f.label === "성명").map(f => f.key), ["명단", "명단"])
})

test("fillHwpx: 변수가 없는 서식은 종전과 같은 바이트, 못 넣는 값은 종전처럼 오류", async () => {
  const src = await markdownToHwpx("| 성명 |  |\n|---|---|\n| 주소 |  |\n")
  const [a, b] = [await fillHwpx(src, { 성명: "홍길동", 전화: "1" }), await fillLabels(src, { 성명: "홍길동", 전화: "1" })]
  assert.ok(Buffer.from(a.buffer).equals(Buffer.from(b.buffer)))
  assert.deepEqual({ ...a, buffer: 0 }, { ...b, buffer: 0 })
  await assert.rejects(fillHwpx(src, { 성명: [{ 이름: "홍길동" }] }), /"성명" 의 값은/)
})

test("같은 변수가 여러 곳에 있어도 모호한 칸으로 거부하지 않는다", async () => {
  const src = await markdownToHwpx("{{성명}} 귀하\n\n신청인 {{성명}}\n\n| 주소 |  |\n|---|---|\n| 전화 |  |\n")
  const r = await fillWithUniqueGuard({ 성명: "홍길동", 주소: "가온시" }, (vals, blocked) => fillHwpx(src, vals, blocked))
  assert.deepEqual(r.rejected, [])
  assert.match(await mdOf(r.buffer), /홍길동 귀하[\s\S]*신청인 홍길동[\s\S]*주소.*가온시/)
})

test("fillWithUniqueGuard: 감싼 글을 빼려고 준 null 에서 멈추지 않는다", async () => {
  const src = await markdownToHwpx("{{#비고}}비고: {{.}}{{/비고}}\n\n| 주소 |  |\n|---|---|\n| 전화 |  |\n")
  const r = await fillWithUniqueGuard({ 비고: null, 주소: "가온시" } as never, (vals, blocked) => fillHwpx(src, vals, blocked)), md = await mdOf(r.buffer)
  assert.match(md, /주소.*가온시/)
  assert.doesNotMatch(md, /비고/)
})

test("글 자리에 목록을 주면 나온 차례대로 넣고, 남은 값이 있으면 알린다", async () => {
  const src = await markdownToHwpx("{{성명}}, {{성명}}")
  const r = await fillHwpx(src, { 성명: ["가", "나", "다"] })
  assert.match(await mdOf(r.buffer), /가, 나/)
  assert.match(r.warnings!.join("\n"), /\{\{성명\}\} 의 값 3개 가운데 2개만 넣었습니다/)
  const listed = await fillHwpx(await markdownToHwpx("{{#성명}}{{.}}, {{/성명}}"), { 성명: ["가", "나", "다"] })
  assert.doesNotMatch((listed.warnings ?? []).join("\n"), /가운데/)
})

test("fillForm: 마크다운·새 HWPX 로 낼 때도 변수를 채운다", async () => {
  const src = Buffer.from(await markdownToHwpx(TEMPLATE)), values = { 제목: "명단 알림", 명단: PEOPLE, 비고: "없음" }
  for (const format of ["markdown", "hwpx", "hwpx-preserve"] as const) {
    const r = await fillForm(src, values, format), md = typeof r.output === "string" ? r.output : await mdOf(r.output as ArrayBuffer)
    assert.match(md, /명단 알림[\s\S]*김가온[\s\S]*박하늘[\s\S]*비고: 없음/, format)
    assert.match(md, /\{\{연락처\}\}/, format)
    assert.match(r.fill.warnings!.join("\n"), /값이 없어 그대로 둔 변수: \{\{연락처\}\}/, format)
  }
})

test("명단: 한 줄마다 변수를 채운다", async () => {
  const src = await markdownToHwpx("# 수료증\n\n{{성 명}} ({{소속}})"), out: string[] = []
  await fillRoster(src, { columns: ["성명", "소속"], rows: PEOPLE.map(p => [p.성명, p.소속]) }, {}, async ({ name, result }) => { out.push(`${name}: ${(await mdOf(result.buffer)).replace(/\s+/g, " ")}`) })
  assert.deepEqual(out, ["김가온: # 수료증 김가온 (총무과)", "박하늘: # 수료증 박하늘 (기획과)"])
})

test("extractVars·CLI·MCP: 변수 목록을 내고 목록 값으로 줄을 늘린다", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-vars-")), root = process.env.KORDOC_ROOT
  try {
    const src = await markdownToHwpx(TEMPLATE), form = join(dir, "form.hwpx"), values = join(dir, "values.json"), out = join(dir, "out.hwpx")
    await writeFile(form, Buffer.from(src))
    await writeFile(values, JSON.stringify({ 제목: "명단 알림", 명단: PEOPLE }))
    const variables = await extractVars(src)
    assert.deepEqual(variables.map(v => `${v.kind} ${v.name}`), ["value 제목", "value 연락처", "section 명단", "section 비고"])

    const cli = (...args: string[]) => promisify(execFile)(process.execPath, ["--import", "tsx", "src/cli.ts", "fill", form, ...args])
    assert.deepEqual(JSON.parse((await cli("--dry-run", "--silent")).stdout).variables, variables)
    await cli("-j", values, "-o", out, "--require-unique", "--silent")
    assert.match(await mdOf(await readFile(out)), /\| 2 \| 박하늘 \| 기획과 \|/)

    process.env.KORDOC_ROOT = dir
    const tools = new Map<string, (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>>()
    registerFormTools({ tool(name: string, ...args: any[]) { tools.set(name, args.at(-1)) } } as any)
    const call = async (name: string, args: Record<string, unknown>): Promise<string> => { const r = await tools.get(name)!(args), text = r.content.map(c => c.text).join("\n"); assert.ok(!r.isError, text); return text }
    assert.deepEqual(JSON.parse(await call("parse_form", { file_path: form })).variables, variables)
    const page = JSON.parse(await call("parse_form", { file_path: form, field_offset: 0 }))
    assert.deepEqual(page.variables, variables)
    assert.equal(page.total, page.fields.length + variables.length)
    const out2 = join(dir, "out2.hwpx"), text = await call("fill_form", { file_path: form, fields_file: values, output_path: out2, output_format: "hwpx-preserve" })
    assert.doesNotMatch(text, /김가온|박하늘/) // 값 파일로 준 값은 답에 싣지 않는다
    assert.match(await mdOf(await readFile(out2)), /\| 2 \| 박하늘 \| 기획과 \|/)
  } finally {
    if (root === undefined) delete process.env.KORDOC_ROOT
    else process.env.KORDOC_ROOT = root
    await rm(dir, { recursive: true, force: true })
  }
})
