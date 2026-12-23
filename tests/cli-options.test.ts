/** CLI 루트 옵션 가로채기 보완 회귀 — plugin-1(fill -o), plugin-5(watch -d)
 *
 * commander 는 루트 커맨드에 정의된 동명 옵션(-o/-d/--format/--silent)을 서브커맨드
 * 뒤에 와도 루트가 소비한다. fill·watch 액션에 `opts.X ?? program.opts().X` 폴백이
 * 없으면 -o/-d 가 흡수돼 결과가 파일 대신 stdout 으로 새고 exit 0 으로 무증상 실패한다.
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawn, spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, existsSync, statSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { textPdf } from "./fixtures/sdk-docs.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const DUMMY = fileURLToPath(new URL("./fixtures/dummy.hwpx", import.meta.url))

function runCli(args: string[], env = process.env) {
  return spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], {
    encoding: "utf-8", timeout: 30000, env,
  })
}

test("--ocr-mode off 는 이미지 입력의 자동 OCR 을 끈다", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-ocr-mode-"))
  try {
    const image = join(dir, "input.png")
    writeFileSync(image, Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
      "base64",
    ))
    const env = { ...process.env, KORDOC_OFFLINE: "1", KORDOC_MODEL_CACHE: join(dir, "cache") }
    const args = [image, "--format", "json", "--silent"]
    const automatic = runCli(args, env)
    assert.equal(automatic.status, 1, automatic.stderr)
    assert.match(automatic.stderr, /KORDOC_OFFLINE.*PP-OCR/)

    const disabled = runCli([...args, "--ocr-mode=off"], env)
    assert.equal(disabled.status, 0, disabled.stderr)
    assert.equal(JSON.parse(disabled.stdout).success, true)
    assert.doesNotMatch(disabled.stdout + disabled.stderr, /OCR_FAILED|PP-OCR|KORDOC_OFFLINE/)

    for (const flags of [["--no-ocr"], ["--ocr", "--no-ocr"]]) {
      const legacy = runCli([...args, ...flags], env)
      assert.equal(legacy.status, 0, legacy.stderr)
      assert.equal(legacy.stdout, disabled.stdout)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("PDF 의 --ocr-mode auto, on, force 는 OCR 대상과 모델 사용을 구분한다", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-pdf-ocr-mode-"))
  try {
    const sparse = join(dir, "sparse.pdf")
    const native = join(dir, "native.pdf")
    writeFileSync(sparse, textPdf([[300, 300]], "Scan"))
    writeFileSync(native, textPdf([[300, 300]]))
    const env = { ...process.env, KORDOC_OFFLINE: "1", KORDOC_MODEL_CACHE: join(dir, "cache") }
    const run = (file: string, ...flags: string[]) => {
      const result = runCli([file, "--format", "json", "--silent", ...flags], env)
      assert.equal(result.status, 0, result.stderr)
      assert.equal(JSON.parse(result.stdout).success, true)
      return result.stdout
    }

    const automatic = run(sparse)
    assert.match(automatic, /NEEDS_OCR/)
    assert.doesNotMatch(automatic, /OCR_FAILED/)
    assert.equal(run(sparse, "--ocr-mode", "auto"), automatic)
    const sparseText = run(sparse, "--ocr-mode", "on")
    assert.match(sparseText, /OCR_FAILED/)
    assert.equal(run(sparse, "--ocr"), sparseText)
    assert.equal(run(sparse, "--no-ocr", "--ocr"), sparseText)

    const normalText = run(native, "--ocr-mode", "on")
    assert.match(normalText, /Native text layer line/)
    assert.doesNotMatch(normalText, /OCR_FAILED/)

    const forced = run(native, "--ocr-mode", "force")
    assert.match(forced, /OCR_FAILED/)
    assert.equal(run(native, "--ocr-force"), forced)
    assert.equal(run(native, "--ocr-force", "--ocr"), forced)

    const disabled = run(native, "--ocr-mode", "off")
    assert.equal(run(native, "--no-ocr", "--ocr-force"), disabled)
    assert.equal(run(native, "--ocr-force", "--no-ocr"), disabled)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("--ocr-mode 는 올바른 값이 필요하고 이전 OCR 플래그와 혼용할 수 없다", () => {
  const invalid = runCli([DUMMY, "--ocr-mode=unknown"])
  assert.equal(invalid.status, 1, invalid.stderr)
  assert.match(invalid.stderr, /Allowed choices are auto, on, off, force/)
  const missing = runCli([DUMMY, "--ocr-mode"])
  assert.equal(missing.status, 1, missing.stderr)
  assert.match(missing.stderr, /--ocr-mode <mode>.*argument missing/)
  for (const flag of ["--ocr", "--no-ocr", "--ocr-force"]) {
    for (const flags of [["--ocr-mode=auto", flag], [flag, "--ocr-mode=auto"]]) {
      const conflict = runCli([DUMMY, ...flags])
      assert.equal(conflict.status, 1, conflict.stderr)
      assert.ok(conflict.stderr.includes(`option '--ocr-mode <mode>' cannot be used with option '${flag}'`), conflict.stderr)
    }
  }
})

test("변환 도움말은 OCR 옵션을 한 곳에 표시한다", () => {
  const rootHelp = runCli(["--help"])
  assert.equal(rootHelp.status, 0, rootHelp.stderr)
  const group = rootHelp.stdout.match(/^OCR options:\n([\s\S]*?)^Commands:/m)
  assert.ok(group, rootHelp.stdout)
  const optionNames = (help: string) => Array.from(help.matchAll(/^  (--[\w-]+)(?=\s|$)/gm), match => match[1])
  const ocrOptionNames = (help: string) => optionNames(help).filter(name => /^--(?:ocr(?:-|$)|no-ocr$|formula-ocr$|page-images$)/.test(name))
  assert.deepEqual(ocrOptionNames(rootHelp.stdout), ocrOptionNames(group[1]))
  assert.deepEqual(ocrOptionNames(group[1]), [
    "--ocr-mode", "--formula-ocr", "--ocr-watermark", "--ocr-lines", "--ocr-lines-all", "--ocr-line-candidates", "--ocr-chars",
    "--page-images", "--ocr-det", "--ocr-det-sha256", "--ocr-det-long-side", "--ocr-rec", "--ocr-rec-sha256",
    "--ocr-rec-dict", "--ocr-rec-dict-sha256",
  ])

  const serveHelp = runCli(["serve", "--help"])
  assert.equal(serveHelp.status, 0, serveHelp.stderr)
  assert.doesNotMatch(serveHelp.stdout, /^OCR options:/m)
  assert.deepEqual(ocrOptionNames(serveHelp.stdout), ["--ocr-workers"])
})

test("plugin-1: fill 서브커맨드 뒤 -o 가 루트에 흡수되지 않고 파일을 쓴다", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-fill-"))
  try {
    const out = join(dir, "out.hwpx")
    const vals = join(dir, "vals.json")
    writeFileSync(vals, JSON.stringify({ 성명: "홍길동" }))
    const stdout = execFileSync(
      process.execPath,
      ["--import", "tsx", CLI, "fill", DUMMY, "-j", vals, "-o", out],
      { stdio: ["ignore", "pipe", "ignore"], timeout: 30000 },
    )
    assert.ok(existsSync(out), "fill … -o 결과 파일이 생성되어야 함")
    assert.ok(statSync(out).size > 0, "결과 파일이 비어있지 않아야 함")
    assert.equal(stdout.length, 0, "결과가 stdout(HWPX 바이너리 덤프)으로 새지 않아야 함")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("fill -j 는 UTF-8 BOM 으로 시작하는 JSON 도 읽는다 (Windows 메모장·PowerShell 저장본)", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-fill-bom-"))
  try {
    const out = join(dir, "out.hwpx")
    const vals = join(dir, "vals.json")
    writeFileSync(vals, "﻿" + JSON.stringify({ 성명: "홍길동" }))
    const r = spawnSync(
      process.execPath,
      ["--import", "tsx", CLI, "fill", DUMMY, "-j", vals, "-o", out],
      { encoding: "utf-8", timeout: 30000 },
    )
    assert.equal(r.status, 0, `exit 0 이어야 함 — stderr: ${r.stderr}`)
    assert.ok(existsSync(out), "결과 파일이 생성되어야 함")
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("plugin-5: watch 서브커맨드 뒤 -d 가 루트에 흡수되지 않고 outDir 로 전달된다", async () => {
  const inDir = mkdtempSync(join(tmpdir(), "kordoc-watch-in-"))
  const outDir = mkdtempSync(join(tmpdir(), "kordoc-watch-out-"))
  const child = spawn(
    process.execPath,
    ["--import", "tsx", CLI, "watch", inDir, "-d", outDir],
    { stdio: ["ignore", "ignore", "pipe"] },
  )
  try {
    // outDir 이 watch 로 전달되어야만 '출력:' 로그가 뜬다 (watch.ts:32 `if (outDir)`).
    const sawOutputLog = await new Promise<boolean>((resolve) => {
      let buf = ""
      const timer = setTimeout(() => resolve(false), 20000)
      child.stderr.on("data", (d) => {
        buf += String(d)
        if (buf.includes("[kordoc watch] 출력:")) {
          clearTimeout(timer)
          resolve(true)
        }
      })
      child.on("exit", () => {
        clearTimeout(timer)
        resolve(buf.includes("[kordoc watch] 출력:"))
      })
    })
    assert.ok(sawOutputLog, "watch … -d 가 outDir 로 전달되어 '출력:' 로그가 나와야 함")
  } finally {
    child.kill("SIGKILL")
    rmSync(inDir, { recursive: true, force: true })
    rmSync(outDir, { recursive: true, force: true })
  }
})

test("generate: 잘못된 --pt/--line-spacing은 실패하고 HWPX를 쓰지 않는다", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-generate-invalid-"))
  try {
    const input = join(dir, "input.md")
    writeFileSync(input, "# 제목\n\n본문")
    for (const [flag, value] of [["--pt", "abc"], ["--line-spacing", "nope"]]) {
      const out = join(dir, `${flag.slice(2)}.hwpx`)
      const result = spawnSync(
        process.execPath,
        ["--import", "tsx", CLI, "generate", input, "-o", out, flag, value, "--silent"],
        { encoding: "utf-8", timeout: 30000 },
      )
      assert.notEqual(result.status, 0, `${flag} ${value}는 exit 0이면 안 됨`)
      assert.ok(!existsSync(out), `${flag} ${value} 입력으로 결과 파일을 쓰면 안 됨`)
      assert.match(result.stderr, new RegExp(flag.slice(2).replace("-", ""), "i"))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
