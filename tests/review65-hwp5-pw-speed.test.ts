/**
 * 65차 리뷰: 열기 암호 HWP 복호가 비트마다 Cipher.update 를 불러 1MB 에 2.8초였고 동기라 서비스가 그동안 멈췄다. Node 내장 aes-128-cfb1 로
 * 같은 바이트를 낸다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { decryptAesCfb1ByBlocks, decryptPasswordStream, derivePasswordKey } from "../src/hwp5/pw-crypto.js"

/** 되풀이되는 시험 바이트 */
const bytes = (n: number): Buffer => Buffer.concat(Array.from({ length: Math.ceil(n / 64) }, (_, i) => createHash("sha512").update(String(i)).digest())).subarray(0, n)

test("내장 암호와 블록 구현이 같은 바이트(16바이트 배수가 아닌 길이도)", () => {
  const key = derivePasswordKey(Buffer.from("열기 암호", "utf8"))
  for (const n of [1, 15, 16, 17, 1000, 4099]) {
    const d = bytes(n), padded = Buffer.concat([d, Buffer.alloc(16)]).subarray(0, Math.ceil(n / 16) * 16)
    assert.ok(decryptPasswordStream(d, "열기 암호").equals(decryptAesCfb1ByBlocks(padded, key).subarray(0, n)), `${n}바이트`)
  }
  assert.equal(decryptPasswordStream(Buffer.alloc(0), "x").length, 0)
})

test("1MB 복호가 블록 구현의 256KB 보다 빠르다(고치기 전에는 같은 구현이라 네 배 느리다)", () => {
  const took = (f: () => unknown): number => { const t = performance.now(); f(); return performance.now() - t }
  const fast = took(() => decryptPasswordStream(bytes(1 << 20), "123456"))
  const slow = took(() => decryptAesCfb1ByBlocks(bytes(1 << 18), derivePasswordKey(Buffer.from("123456"))))
  assert.ok(fast < slow, `${Math.round(fast)}ms / ${Math.round(slow)}ms`)
})
