/**
 * 명단 일괄 채우기 — 엑셀·CSV 명단 한 줄마다 서식을 채워 사람마다 HWPX 하나씩 (fill_form rows_file · CLI fill --rows)
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, writeFile, rm, readdir } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseCsv, readRoster, rosterFileNames, fillRoster } from "../src/form/batch.js"
import { registerFormTools } from "../src/mcp/tools-form.js"
import { markdownToHwpx, parse } from "../src/index.js"

const enc = (s: string): ArrayBuffer => { const b = new TextEncoder().encode(s); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer }

test("parseCsv: 큰따옴표 묶음 · \"\" · 묶음 안 쉼표와 줄바꿈 · BOM · CRLF", () => {
  const rows = parseCsv("﻿성명,주소\r\n김하늘,\"서울, 광진구\"\r\n\"이 \"\"바다\"\"\",\"두\n줄\"\n")
  assert.deepEqual(rows, [["성명", "주소"], ["김하늘", "서울, 광진구"], ['이 "바다"', "두\n줄"]])
})

test("readRoster: 열 이름 + 사람 행, 빈 행은 건너뛰고 칸 수는 열에 맞춘다", async () => {
  const r = await readRoster(enc("성명,과정\n김하늘,AI 기초\n,\n이바다\n"), ".csv")
  assert.deepEqual(r.columns, ["성명", "과정"])
  assert.deepEqual(r.rows, [["김하늘", "AI 기초"], ["이바다", ""]])
  await assert.rejects(readRoster(enc("성명\n"), ".csv"), /사람 행|표를 찾지/)
})

test("rosterFileNames: 기본은 성명 열, 틀의 {열}, 못 쓰는 글자 · 빈 이름 · 겹치는 이름", () => {
  const roster = { columns: ["번호", "성명"], rows: [["1", "김하늘"], ["2", "a/b:c"], ["3", ""], ["4", "김하늘"]] }
  assert.deepEqual(rosterFileNames(roster), ["김하늘", "a_b_c", "003", "김하늘_2"])
  assert.deepEqual(rosterFileNames(roster, "{번호}_{성명}_수료증").slice(0, 2), ["1_김하늘_수료증", "2_a_b_c_수료증"])
})

test("fillRoster: 줄마다 같은 서식을 따로 채운다 (앞 줄 값이 다음 파일에 남지 않음)", async () => {
  const form = await markdownToHwpx("| 성명 |  |\n|---|---|\n| 과정 |  |\n")
  const roster = { columns: ["성명", "과정"], rows: [["김하늘", "AI 기초"], ["이바다", ""]] }
  const got: Array<{ name: string; md: string }> = []
  await fillRoster(form, roster, {}, async ({ name, result }) => {
    const p = await parse(result.buffer)
    got.push({ name, md: p.success ? p.markdown : "" })
  })
  assert.deepEqual(got.map(g => g.name), ["김하늘", "이바다"])
  assert.match(got[0].md, /김하늘/); assert.match(got[0].md, /AI 기초/)
  assert.match(got[1].md, /이바다/); assert.doesNotMatch(got[1].md, /김하늘|AI 기초/)
})

/** fill_form 콜백을 가짜 서버로 잡아 임시 KORDOC_ROOT 안에서 돌린다 (mcp-fill-fields-file 과 같은 방식) */
async function fixture(run: (root: string, fill: (args: Record<string, unknown>) => Promise<{ isError?: boolean; text: string }>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), "kordoc-batch-"))
  const previousRoot = process.env.KORDOC_ROOT
  try {
    process.env.KORDOC_ROOT = root
    let callback: any
    registerFormTools({ tool(name: string, ...args: any[]) { if (name === "fill_form") callback = args.at(-1) } } as any)
    await writeFile(join(root, "form.hwpx"), Buffer.from(await markdownToHwpx("| 성명 |  |\n|---|---|\n| 과정 |  |\n")))
    await run(root, async args => {
      const result = await callback({ output_format: "hwpx-preserve", ...args })
      return { isError: result.isError, text: result.content.map((c: { text: string }) => c.text).join("\n") }
    })
  } finally {
    if (previousRoot === undefined) delete process.env.KORDOC_ROOT
    else process.env.KORDOC_ROOT = previousRoot
    await rm(root, { recursive: true, force: true })
  }
}

test("fill_form rows_file: 명단 한 줄마다 파일 하나, 응답에는 값 대신 열마다 채운 수", async () => {
  await fixture(async (root, fill) => {
    await writeFile(join(root, "명단.csv"), "성명,과정,비고\n김하늘,AI 기초,x\n이바다,AI 기초,\n")
    const out = join(root, "out")
    const r = await fill({ file_path: join(root, "form.hwpx"), rows_file: join(root, "명단.csv"), output_dir: out, file_name: "{성명}_수료증" })
    assert.ok(!r.isError, r.text)
    assert.match(r.text, /명단 2줄 → HWPX 2개/)
    assert.match(r.text, /성명 2\/2, 과정 2\/2/)
    assert.match(r.text, /칸을 찾지 못한 열: 비고/)
    assert.doesNotMatch(r.text, /김하늘|이바다|AI 기초/)
    assert.deepEqual((await readdir(out)).sort(), ["김하늘_수료증.hwpx", "이바다_수료증.hwpx"])
    const p = await parse(join(out, "이바다_수료증.hwpx"))
    assert.ok(p.success && /이바다/.test(p.markdown) && /AI 기초/.test(p.markdown))
  })
})

test("fill_form rows_file: output_dir 없음 · fields 와 같이 씀 · 명단 확장자는 거부", async () => {
  await fixture(async (root, fill) => {
    await writeFile(join(root, "명단.csv"), "성명\n김하늘\n")
    assert.match((await fill({ file_path: join(root, "form.hwpx"), rows_file: join(root, "명단.csv") })).text, /output_dir/)
    assert.ok((await fill({ file_path: join(root, "form.hwpx"), rows_file: join(root, "명단.csv"), output_dir: root, fields: { 성명: "x" } })).isError)
    const outside = join(tmpdir(), `kordoc-batch-outside-${process.pid}`)
    const r = await fill({ file_path: join(root, "form.hwpx"), rows_file: join(root, "명단.csv"), output_dir: outside })
    assert.ok(r.isError); assert.match(r.text, /KORDOC_ROOT/)
    await assert.rejects(readdir(outside), "허용 폴더 밖에 폴더를 만들지 않는다")
    await writeFile(join(root, "명단.txt"), "성명\n김하늘\n")
    assert.ok((await fill({ file_path: join(root, "form.hwpx"), rows_file: join(root, "명단.txt"), output_dir: root })).isError)
  })
})
