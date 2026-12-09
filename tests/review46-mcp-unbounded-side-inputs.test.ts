/**
 * 재현: generate_document 의 layout_path(PDF)·profile_path(JSON) 는 readValidatedFile 을 거치지 않고 readFile 로 통째 읽는다
 * (tools-generate.ts 180·188행). 다른 입력은 500MB(MAX_FILE_SIZE)·필드 파일 10MB 상한에서 "파일이 너무 큽니다" 로 멈추는데
 * 이 두 입력은 크기 확인 없이 메모리에 올린다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { open } from "node:fs/promises"
import { join } from "node:path"
import { call, withRoot } from "./review46-mcp.js"

const MB = 1024 * 1024

async function sparse(path: string, bytes: number) {
  const fh = await open(path, "w")
  await fh.truncate(bytes)
  await fh.close()
}

test("결함: layout_path 520MB PDF 를 크기 확인 없이 읽는다", async () => {
  await withRoot(async root => {
    const big = join(root, "big.pdf")
    await sparse(big, 520 * MB)
    const ref = await call("parse_document", { file_path: big })
    assert.match(ref.text, /너무 큽니다/)
    global.gc?.()
    const base = process.memoryUsage().rss
    let peak = base
    const timer = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss) }, 10)
    const r = await call("generate_document", { markdown: "# 제목\n\n본문", output_path: join(root, "out.hwpx"), preset: "보고서", layout_path: big })
    clearInterval(timer)
    peak = Math.max(peak, process.memoryUsage().rss)
    assert.match(r.text, /너무 큽니다/, "layout_path 는 크기 상한 없이 읽혔다")
  })
})

test("결함: profile_path 30MB JSON 을 크기 확인 없이 읽는다(fields_file 은 10MB 상한)", async () => {
  await withRoot(async root => {
    const big = join(root, "profile.json")
    await sparse(big, 30 * MB)
    const r = await call("generate_document", { markdown: "본문", output_path: join(root, "out2.hwpx"), profile_path: big })
    assert.match(r.text, /너무 큽니다/, "profile_path 는 크기 상한 없이 읽혔다")
  })
})
