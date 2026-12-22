/**
 * 53차 리뷰 재현 M2: 일반 파일이 아닌 입력 경로를 상한 없이 읽었다.
 * - parse-worker(src/cli/worker-parse.ts)는 stat 크기로만 500MB 를 보고 readFile, parse(경로)(src/parse.ts)는 크기도 안 봤다.
 *   /dev/zero·FIFO 는 stat 크기가 0 이라 검사를 지나 끝없이 읽힌다(node 하나 30GB). CLI·MCP 파일 읽기도 같은 꼴이었다
 * 고친 뒤: 먼저 열고(O_NONBLOCK) 연 fd 의 fstat 으로 일반 파일인지 보고, 읽기는 상한 + 1 바이트에서 멈춘다(src/shared/input-file.ts).
 *
 * 끝없는 입력을 고치기 전 코드로 실제로 읽지 않는다. "흉내" 시험은 fs 를 흉내 낸다(크기 0 인 stat + 끝없는 읽기, 읽은 바이트 수만 센다).
 * "실제 장치" 시험은 고친 코드를 자식 프로세스에서 /dev/zero·FIFO 로 돌린다(RSS 감시)
 */
import { describe, it, before, after } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import fsp from "node:fs/promises"
import { syncBuiltinESMExports } from "node:module"
import { execFileSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseWorkerFile } from "../src/cli/worker-parse.js"
import { parse } from "../src/index.js"
import { convertFiles } from "../src/cli/convert.js"
import { readValidatedFile, PARSE_EXTENSIONS } from "../src/mcp/shared.js"
import { childScript, runGuarded } from "./review53-input.js"
import { budget } from "./time-budget.js"

const MAX = 500 * 1024 * 1024
const NAME = "kordoc-r53-endless.hwp"
const CHUNK = 64 * 1024

/** /dev/zero 흉내: 이름이 NAME 인 경로만 크기 0 인 문자 장치로 보이고, 읽으면 끝없이 0 이 나온다(읽은 바이트 수만 센다) */
function fakeEndless() {
  const state = { read: 0 }
  const hit = (p: unknown) => String(p).endsWith(NAME)
  const stats = { size: 0, isFile: () => false, isDirectory: () => false, isCharacterDevice: () => true, isFIFO: () => false, isBlockDevice: () => false, isSocket: () => false, isSymbolicLink: () => false }
  // 끝없는 읽기를 흉내만 낸다: 상한을 1MB 넘게 센 뒤 멈춘다(실제로 잡는 메모리는 없다)
  const drain = () => { while (state.read <= MAX + 1024 * 1024) state.read += CHUNK; throw new Error("흉내: 끝없는 입력") }
  const real = { stat: fsp.stat, readFile: fsp.readFile, open: fsp.open, readFileSync: fs.readFileSync }
  const handle = {
    stat: async () => stats,
    read: async (buf: Buffer, off: number, len: number) => { state.read += len; if (state.read > MAX + 1024 * 1024) throw new Error("흉내: 끝없는 입력"); return { bytesRead: len, buffer: buf } },
    close: async () => {},
  }
  Object.assign(fsp, {
    stat: (p: never, ...rest: never[]) => hit(p) ? Promise.resolve(stats) : (real.stat as (...a: unknown[]) => unknown)(p, ...rest),
    readFile: (p: never, ...rest: never[]) => hit(p) ? Promise.resolve().then(drain) : (real.readFile as (...a: unknown[]) => unknown)(p, ...rest),
    open: (p: never, ...rest: never[]) => hit(p) ? Promise.resolve(handle) : (real.open as (...a: unknown[]) => unknown)(p, ...rest),
  })
  Object.assign(fs, { readFileSync: (p: never, ...rest: never[]) => hit(p) ? drain() : (real.readFileSync as (...a: unknown[]) => unknown)(p, ...rest) })
  syncBuiltinESMExports()
  return { state, restore: () => { Object.assign(fsp, { stat: real.stat, readFile: real.readFile, open: real.open }); Object.assign(fs, { readFileSync: real.readFileSync }); syncBuiltinESMExports() } }
}

describe("흉내: 크기 0 인 장치 경로를 상한 없이 읽는다", () => {
  let dir: string, target: string
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "kordoc-r53-"))
    target = join(dir, NAME)
    writeFileSync(target, "") // 경로 검사(realpath·확장자)를 지나도록 빈 파일을 두고, 읽기만 흉내 낸다
  })
  after(() => rmSync(dir, { recursive: true, force: true }))

  const cases: [string, (p: string) => Promise<{ ok: boolean; error?: string }>][] = [
    ["parse-worker", async p => { const r = await parseWorkerFile(p, {}); return { ok: r.success, error: r.success ? undefined : r.error } }],
    ["parse(경로)", async p => { const r = await parse(p); return { ok: r.success, error: r.success ? undefined : r.error } }],
    ["MCP readValidatedFile", p => readValidatedFile(p, undefined, PARSE_EXTENSIONS).then(() => ({ ok: true }), (e: Error) => ({ ok: false, error: e.message }))],
    ["CLI 변환", async p => { let text = ""; const ok = await convertFiles([p], { silent: true }, t => { text += t }); return { ok, error: (JSON.parse(text) as { error?: string }).error } }],
  ]
  for (const [name, run] of cases) {
    it(`${name}: 열자마자 일반 파일이 아니라고 알리고 한 바이트도 읽지 않는다`, async () => {
      const fake = fakeEndless()
      let r: { ok: boolean; error?: string }
      try { r = await run(target) } finally { fake.restore() }
      assert.ok(fake.state.read <= MAX + 1, `${fake.state.read} 바이트를 읽었다(상한 ${MAX})`)
      assert.equal(fake.state.read, 0)
      assert.equal(r.ok, false)
      assert.match(r.error ?? "", /일반 파일이 아닙니다/)
    })
  }

  it("연 뒤 자라는 파일은 상한 + 1 바이트에서 멈춘다(readInputFile)", async () => {
    const { readInputFile } = await import("../src/shared/input-file.js")
    const realOpen = fsp.open
    let read = 0
    // 크기 10 인 일반 파일로 보이지만 읽으면 끝없이 나온다
    const stats = { size: 10, isFile: () => true }
    Object.assign(fsp, { open: async () => ({ stat: async () => stats, read: async (_b: Buffer, _o: number, len: number) => { read += len; return { bytesRead: len } }, close: async () => {} }) })
    syncBuiltinESMExports()
    try {
      await assert.rejects(readInputFile(target, 100), /파일이 너무 큽니다/)
    } finally {
      Object.assign(fsp, { open: realOpen })
      syncBuiltinESMExports()
    }
    assert.equal(read, 101)
  })
})

describe("실제 장치(고친 코드, 자식 프로세스)", { skip: process.platform === "win32" }, () => {
  const child = childScript("review53-read-child.ts")
  let dir: string, fifo: string
  before(() => {
    dir = mkdtempSync(join(tmpdir(), "kordoc-r53-"))
    fifo = join(dir, "pipe.hwp")
    execFileSync("mkfifo", [fifo])
  })
  after(() => rmSync(dir, { recursive: true, force: true }))

  for (const entry of ["read", "worker", "parse", "cli"]) {
    for (const which of ["/dev/zero", "FIFO"]) {
      it(`${entry} ${which}: 일반 파일이 아니라고 바로 알린다`, async () => {
        const g = await runGuarded(child, [entry, which === "FIFO" ? fifo : which], { maxRssMB: 1024, timeoutMs: 30_000 })
        const o = g.out as { ok: boolean; success?: boolean; error?: string; ms: number; maxRssMB: number } | undefined
        assert.ok(o, JSON.stringify(g))
        assert.equal(o.success ?? o.ok, false, JSON.stringify(o))
        assert.match(o.error ?? "", /일반 파일이 아닙니다/)
        assert.ok(o.ms < budget(5_000) && g.psMaxRssMB < 500, `${o.ms}ms, 최대 RSS ${g.psMaxRssMB}MB`)
      })
    }
  }

  it("MCP: 확장자가 맞는 FIFO 를 읽거나 머리만 볼 때도 멈추지 않는다", async () => {
    for (const entry of ["mcp", "detect"]) {
      const g = await runGuarded(child, [entry, fifo], { maxRssMB: 1024, timeoutMs: 30_000 })
      const o = g.out as { ok: boolean; error?: string; ms: number } | undefined
      assert.ok(o, `${entry}: ${JSON.stringify(g)}`)
      assert.equal(o.ok, false, JSON.stringify(o))
      assert.match(o.error ?? "", /일반 파일이 아닙니다/)
      assert.ok(o.ms < budget(5_000), `${entry}: ${o.ms}ms`)
    }
  })
})
