/**
 * 58차 리뷰: CLI 가 stderr 에 "OK" 를 찍은 뒤 결과 직렬화에서 실패(OUTPUT_TOO_LARGE)하면 OK 다음에 실패 JSON 이 나왔다.
 * OK 는 직렬화가 된 뒤에 찍는다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { convertFiles } from "../src/cli/convert.js"

const fixture = fileURLToPath(new URL("./fixtures/dummy.hwpx", import.meta.url))

/** 성공 결과를 직렬화하는 JSON.stringify 만 V8 문자열 한계처럼 실패시키고 stderr 를 모은다 */
async function convertWithHugeResult(format: string): Promise<{ ok: boolean; stderr: string; stdout: string }> {
  const stringify = JSON.stringify
  const write = process.stderr.write
  let stderr = ""
  JSON.stringify = ((value: unknown, ...rest: unknown[]) => {
    if (value && typeof value === "object" && (value as { success?: unknown }).success === true) throw new RangeError("Invalid string length")
    return (stringify as (...a: unknown[]) => string)(value, ...rest)
  }) as typeof JSON.stringify
  process.stderr.write = ((chunk: string | Uint8Array) => { stderr += String(chunk); return true }) as typeof process.stderr.write
  const out: string[] = []
  try {
    const ok = await convertFiles([fixture], { format }, text => { out.push(text) })
    return { ok, stderr, stdout: out.join("") }
  } finally {
    JSON.stringify = stringify
    process.stderr.write = write
  }
}

test("--format json: 직렬화가 한계를 넘으면 OK 없이 실패 JSON", async () => {
  const r = await convertWithHugeResult("json")
  assert.equal(r.ok, false)
  assert.ok(!/\bOK\b/.test(r.stderr), `OK 를 찍고 실패했다: ${r.stderr}`)
  const failure = JSON.parse(r.stdout)
  assert.equal(failure.success, false)
  assert.equal(failure.code, "OUTPUT_TOO_LARGE")
})

test("직렬화가 되면 종전처럼 OK", async () => {
  const out: string[] = []
  const write = process.stderr.write
  let stderr = ""
  process.stderr.write = ((chunk: string | Uint8Array) => { stderr += String(chunk); return true }) as typeof process.stderr.write
  try {
    assert.equal(await convertFiles([fixture], { format: "json" }, text => { out.push(text) }), true)
  } finally {
    process.stderr.write = write
  }
  assert.match(stderr, / OK\n/)
  assert.equal(JSON.parse(out.join("")).success, true)
})
