/**
 * 59차 리뷰(남은 결함): 라이브러리 암호 안내("password 옵션에 열기 암호를 지정하세요.")가 CLI 에 그대로 나왔다.
 * 루트 변환·to-hwpx·render 는 --password(환경 변수 KORDOC_PASSWORD)를 받지만 memo·seal·fill·patch·redact 등은 받지 않아
 * 없는 옵션을 시키는 안내였다. 암호를 받는 명령은 --password 로, 받지 않는 명령은 암호를 해제한 사본으로 안내한다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { HWP5_PASSWORD_REQUIRED } from "../src/hwp5/parser.js"
import { PASSWORD_OPTION_HINT } from "../src/utils.js"
import { buildPiiHwp5 } from "./fixtures/redact-fixtures.js"

const require = createRequire(import.meta.url)
const CFB = require("cfb")
const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const LOCKED_HWPX = fileURLToPath(new URL("./fixtures/password/HWP5-password-123456.hwpx", import.meta.url))
const LOCKED_HWP3 = fileURLToPath(new URL("./fixtures/password/HWP3-password-123456.hwp", import.meta.url))
const CORPUS_HWP5 = fileURLToPath(new URL("../bench/corpus/rhwp/hwp3-sample16-hwp5-2024-password-123456.hwp", import.meta.url))
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")

/** 암호 HWP5: 코퍼스 문서가 있으면 그것, 없으면 열기 암호 플래그(FileHeader 속성 비트 1)를 켠 합성 HWP5 */
function writeLockedHwp5(path: string): void {
  if (existsSync(CORPUS_HWP5)) { copyFileSync(CORPUS_HWP5, path); return }
  const cfb = CFB.read(Buffer.from(buildPiiHwp5()), { type: "buffer" })
  const fh = CFB.find(cfb, "/FileHeader")
  const content = Buffer.from(fh.content)
  content.writeUInt32LE(content.readUInt32LE(36) | 2, 36)
  fh.content = content
  writeFileSync(path, CFB.write(cfb, { type: "buffer" }) as Buffer)
}

const run = (args: string[], env: NodeJS.ProcessEnv = {}) => {
  const e = { ...process.env, ...env }
  if (!("KORDOC_PASSWORD" in env)) delete e.KORDOC_PASSWORD
  return spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], { encoding: "utf-8", timeout: 120000, env: e })
}

const ACCEPTS = /--password 옵션\(또는 환경 변수 KORDOC_PASSWORD\)에 열기 암호를 넣어 다시 실행하세요/
const REFUSES = /이 명령은 열기 암호를 받지 않습니다\. kordoc unlock <파일> --password <암호> 로 암호를 푼 사본을 만들어 다시 실행하세요/
const LOCKED = /암호로 보호된 HWP(X 파일|3? 문서)입니다/

test("라이브러리 암호 안내는 공유 상수로 끝난다 (CLI·MCP 가 같은 문장으로 바꾼다)", () => {
  assert.ok(HWP5_PASSWORD_REQUIRED.endsWith(PASSWORD_OPTION_HINT), HWP5_PASSWORD_REQUIRED)
})

test("CLI 암호 문서 안내: 명령이 --password 를 받는지에 맞게", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r59-cli-password-"))
  try {
    const h5 = join(dir, "a.hwp"), h3 = join(dir, "c.hwp"), hx = join(dir, "b.hwpx"), md = join(dir, "e.md"), png = join(dir, "s.png")
    writeLockedHwp5(h5)
    copyFileSync(LOCKED_HWP3, h3)
    copyFileSync(LOCKED_HWPX, hx)
    writeFileSync(md, "본문\n")
    writeFileSync(png, PNG)
    const o = (name: string) => join(dir, name)
    const cases: Array<[string[], RegExp]> = [
      // 암호를 받는 명령: 루트 변환(일괄 작업 프로세스 포함)·to-hwpx·render
      [[h5], ACCEPTS],
      [[hx], ACCEPTS],
      [[h3], ACCEPTS],
      [[h5, hx, "--jobs", "2", "-d", o("out")], ACCEPTS],
      [["to-hwpx", h5, "-o", o("t.hwpx")], ACCEPTS],
      [["render", hx, "-o", o("r.svg")], ACCEPTS],
      // 받지 않는 명령: 쓰기 명령들
      [["memo", h5, "--anchor", "가", "--text", "메모", "-o", o("m.hwp")], REFUSES],
      [["memo", hx, "--anchor", "가", "--text", "메모", "-o", o("m.hwpx")], REFUSES],
      [["seal", h5, "--image", png, "-o", o("s.hwp")], REFUSES],
      [["seal", hx, "--image", png, "-o", o("s.hwpx")], REFUSES],
      [["fill", h5, "-f", "성명=홍길동", "-o", o("f.hwp")], REFUSES],
      [["fill", hx, "-f", "성명=홍길동", "-o", o("f.hwpx")], REFUSES],
      [["patch", h5, md, "-o", o("p.hwp")], REFUSES],
      [["patch", hx, md, "-o", o("p.hwpx")], REFUSES],
      [["redact", "--dry-run", h5], REFUSES],
      [["redact", "--dry-run", hx], REFUSES],
      [["redact", h3], REFUSES],
    ]
    for (const [args, hint] of cases) {
      const r = run(args)
      const label = args.map(a => a.startsWith(dir) ? a.slice(dir.length + 1) : a).join(" ")
      assert.notEqual(r.status, 0, `${label}: ${r.stderr}`)
      assert.match(r.stderr, LOCKED, `${label}: ${r.stderr}`)
      // 고치기 전: 모든 명령이 "password 옵션에 열기 암호를 지정하세요." (CLI 에는 그런 옵션 이름이 없다)
      assert.doesNotMatch(r.stderr, /password 옵션에 열기 암호를 지정하세요/, `${label}: ${r.stderr}`)
      assert.match(r.stderr, hint, `${label}: ${r.stderr}`)
    }
    for (const f of ["m.hwp", "m.hwpx", "s.hwp", "s.hwpx", "f.hwp", "f.hwpx", "p.hwp", "p.hwpx"]) assert.equal(existsSync(o(f)), false, f)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("CLI 안내대로 --password·KORDOC_PASSWORD 를 주면 열린다", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r59-cli-password-ok-"))
  try {
    const hx = join(dir, "b.hwpx")
    copyFileSync(LOCKED_HWPX, hx)
    for (const r of [run([hx, "--password", "123456"]), run([hx], { KORDOC_PASSWORD: "123456" })]) {
      assert.equal(r.status, 0, r.stderr)
      assert.ok(r.stdout.trim().length > 0)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
