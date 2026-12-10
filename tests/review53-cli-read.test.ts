/**
 * 53차 리뷰 재현 M2 나머지: CLI 하위 명령이 사용자 입력 파일을 readFileSync 로 읽었다(generate·measure·levels·profile·lint·lint-blocks·
 * redact·render·render-worker·pack·fill·seal·memo·patch·compare·validate·to-hwpx). 일반 파일인지도, 크기도 보지 않아 FIFO 는 쓰는 쪽이
 * 올 때까지 멈추고 /dev/zero 는 끝없이 읽혔다. 고친 뒤 모두 src/shared/input-file.ts 로 읽어 바로 "일반 파일이 아닙니다" 로 끝난다.
 * 시험은 쓰는 쪽이 없는 FIFO 를 준다: 고치기 전 코드는 데이터 없이 열기에서 멈출 뿐이라(제한 시간에 끊는다) 끝없는 입력을 읽지 않는다.
 * 표준 입력("-")은 끝없는 파이프를 고치기 전 코드로 읽지 않도록 상한 함수만 흉내 입력으로 본다
 */
import { describe, it, before, after } from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { markdownToHwpx } from "../src/index.js"
import * as inputFile from "../src/shared/input-file.js"
import { runGuarded } from "./review53-input.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64")

describe("CLI 하위 명령: FIFO 입력을 열자마자 일반 파일이 아니라고 알린다", { skip: process.platform === "win32" }, () => {
  let dir: string
  const p = (name: string) => join(dir, name)
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "kordoc-r53-cli-"))
    for (const ext of ["md", "hwpx", "hwp", "pdf", "json", "kpack", "png"]) execFileSync("mkfifo", [p(`pipe.${ext}`)])
    writeFileSync(p("doc.md"), "# 제목\n\n본문 문장입니다.\n")
    writeFileSync(p("doc.hwpx"), new Uint8Array(await markdownToHwpx("# 제목\n\n본문 문장입니다.")))
    writeFileSync(p("seal.png"), PNG)
  })
  after(() => rmSync(dir, { recursive: true, force: true }))

  const cases: [string, () => string[], string?][] = [
    ["generate 원고", () => ["generate", p("pipe.md"), "-o", p("o1.hwpx")]],
    ["generate --template", () => ["generate", p("doc.md"), "-o", p("o2.hwpx"), "--template", p("pipe.hwpx")]],
    ["generate --pack", () => ["generate", p("doc.md"), "-o", p("o3.hwpx"), "--pack", p("pipe.kpack")]],
    ["generate --levels-from", () => ["generate", p("doc.md"), "-o", p("o4.hwpx"), "--levels-from", p("pipe.hwpx")]],
    ["generate --layout", () => ["generate", p("doc.md"), "-o", p("o5.hwpx"), "--layout", p("pipe.pdf")]],
    ["generate --profile", () => ["generate", p("doc.md"), "-o", p("o6.hwpx"), "--profile", p("pipe.json")]],
    ["measure", () => ["measure", p("pipe.pdf")]],
    ["levels", () => ["levels", p("pipe.hwpx")]],
    ["profile", () => ["profile", p("pipe.hwpx")]],
    ["lint", () => ["lint", p("pipe.md")]],
    ["lint --pack", () => ["lint", p("doc.md"), "--pack", p("pipe.kpack")]],
    ["lint-blocks", () => ["lint-blocks", p("pipe.json")]],
    ["redact", () => ["redact", p("pipe.hwpx"), "--dry-run"]],
    ["render", () => ["render", p("pipe.hwpx"), "-o", p("o7.svg")]],
    ["render-worker", () => ["render-worker"], "worker"],
    ["pack build", () => ["pack", "build", p("pipe.hwpx"), "--name", "기관", "-o", p("o8.kpack")]],
    ["pack build --into", () => ["pack", "build", p("doc.hwpx"), "--name", "기관", "--into", p("pipe.kpack"), "-o", p("o9.kpack")]],
    ["pack info", () => ["pack", "info", p("pipe.kpack")]],
    ["fill 서식", () => ["fill", p("pipe.hwpx"), "-f", "성명=홍길동", "-o", p("o10.hwpx")]],
    ["fill -j", () => ["fill", p("doc.hwpx"), "-j", p("pipe.json"), "-o", p("o11.hwpx")]],
    ["seal 문서", () => ["seal", p("pipe.hwpx"), "--image", p("seal.png"), "-o", p("o12.hwpx")]],
    ["seal --image", () => ["seal", p("doc.hwpx"), "--image", p("pipe.png"), "-o", p("o13.hwpx")]],
    ["memo", () => ["memo", p("pipe.hwpx"), "--anchor", "본문", "--text", "메모", "-o", p("o14.hwpx")]],
    ["patch 원본", () => ["patch", p("pipe.hwpx"), p("doc.md"), "-o", p("o15.hwpx")]],
    ["patch 편집본", () => ["patch", p("doc.hwpx"), p("pipe.md"), "-o", p("o16.hwpx")]],
    ["compare", () => ["compare", p("pipe.hwpx"), p("doc.hwpx")]],
    ["validate", () => ["validate", p("pipe.hwpx")]],
    ["to-hwpx", () => ["to-hwpx", p("pipe.hwp"), "-o", p("o17.hwpx")]],
  ]
  for (const [name, args, mode] of cases) {
    it(name, async () => {
      const input = mode === "worker" ? JSON.stringify({ id: 1, file: p("pipe.hwpx"), out: p("o18.svg") }) + "\n" + JSON.stringify({ cmd: "quit" }) + "\n" : undefined
      const g = await runGuarded(CLI, args(), { maxRssMB: 1024, timeoutMs: 15_000, input })
      assert.equal(g.killed, undefined, `${g.killed} 뒤에 끊었다(FIFO 를 열고 멈춤)`)
      assert.match(g.stdout + g.stderr, /일반 파일이 아닙니다/, (g.stdout + g.stderr).slice(-400))
    })
  }
})

describe("표준 입력(-) 상한", () => {
  it("끝없는 입력은 상한을 넘은 조각에서 멈춘다(readInputStdin, 흉내 입력)", async () => {
    let read = 0
    async function* endless() { for (;;) { read += 65536; yield Buffer.alloc(65536) } }
    await assert.rejects(inputFile.readInputStdin(1024 * 1024, endless()), /파일이 너무 큽니다/)
    assert.ok(read <= 1024 * 1024 + 65536, `${read} 바이트를 읽었다`)
  })

  it("정상 표준 입력은 그대로 읽는다(generate -)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-r53-cli-"))
    try {
      const g = await runGuarded(CLI, ["generate", "-", "-o", join(dir, "out.hwpx")], { maxRssMB: 1024, timeoutMs: 60_000, input: "# 제목\n\n표준 입력 본문\n" })
      assert.equal(g.status, 0, g.stderr)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
