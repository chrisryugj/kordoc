/** 증명(bench/ocr-proofs)이 지금 소스의 것인가 — 옮겨 적은 소스 글자가 바뀌었으면 떨어진다. z3 가 있으면 증명도 다시 확인한다 */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { it } from "node:test"
import { fileURLToPath } from "node:url"

it("OCR 불변조건 증명은 모두 지금 소스에서 선다", t => {
  const { status, stdout } = spawnSync(process.execPath, [fileURLToPath(new URL("../bench/ocr-proofs/run.mjs", import.meta.url))], { encoding: "utf8" })
  assert.ok(status === 0 || status === 3, stdout)
  if (status === 3) t.skip("z3 가 없어 소스 글자만 대조했다")
})
