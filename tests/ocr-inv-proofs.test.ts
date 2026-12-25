/** 증명(bench/ocr-proofs)이 지금 소스의 것인가 — 옮겨 적은 소스 글자가 바뀌었으면 떨어진다. 증명은 node bench/ocr-proofs/run.mjs 로 따로 확인한다(z3 필요) */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { it } from "node:test"
import { fileURLToPath } from "node:url"

it("OCR 불변조건 증명에 옮겨 적은 소스 글자가 지금 소스에 있다", () => {
  const { status, stdout, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL("../bench/ocr-proofs/run.mjs", import.meta.url)), "--quotes"], { encoding: "utf8" })
  assert.equal(status, 0, stdout + stderr)
})
