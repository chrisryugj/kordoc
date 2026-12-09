/**
 * 48차 리뷰 재현: HWP5 압축 폭탄. 자식 프로세스 최대 RSS 로 잰다.
 * - BinData 항목을 모두 미리 풀어 쥐었다(12개 × 95MB, 누적 상한 없음, RSS 1.4GB)
 * - 배포용 ViewText 구역을 다 푼 뒤에야 누적 검사를 했다(10개 × 95MB, RSS 1.4GB)
 * - 배포용 구역 하나가 해제 상한(100MB)을 넘으면 복호문(압축된 바이트)을 그대로 레코드로 읽었다
 */
import { describe, it, after } from "node:test"
import assert from "node:assert/strict"
import { writeFileSync, mkdtempSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { tmpdir } from "node:os"
import { execFileSync } from "node:child_process"
import { deflateRawSync } from "node:zlib"
import { createCipheriv } from "node:crypto"
import { _decryptDistributePayload, _extractAesKey } from "../src/hwp5/crypto.js"
import { paraHeader, paraText, charShape, binDataItem } from "./fixtures/hwp5-records.js"
import { packHwp5 } from "./review48-hwp5.js"

const MB = 1024 * 1024
const dir = mkdtempSync(join(tmpdir(), "kordoc-r48-"))
after(() => rmSync(dir, { recursive: true, force: true }))
const child = join(dirname(fileURLToPath(import.meta.url)), "review48-hwp5-child.ts")

interface ChildOut { ok: boolean; maxRssMB: number; baseRssMB: number; error?: string; images?: number; warnings?: string[] }
function runChild(name: string, buf: Buffer): ChildOut {
  const file = join(dir, name)
  writeFileSync(file, buf)
  const out = execFileSync(process.execPath, ["--import", "tsx", child, file], { encoding: "utf8", maxBuffer: 1 << 20 })
  return JSON.parse(out.trim().split("\n").pop()!)
}
const body = [paraHeader(0), paraText(1, ["본문"]), charShape(1, [[0, 0]])]
const bin = (i: number) => `/BinData/BIN${i.toString(16).toUpperCase().padStart(4, "0")}.png`

/** 배포용 ViewText 구역: DISTRIBUTE_DOC_DATA 머리 + AES-128 ECB 로 감싼 압축 본문 */
function viewText(compressedBody: Buffer): Buffer {
  const payload = Buffer.alloc(256)
  for (let i = 0; i < 256; i++) payload[i] = (i * 37 + 11) & 0xff
  const key = _extractAesKey(_decryptDistributePayload(payload))
  const padded = Buffer.concat([compressedBody, Buffer.alloc((16 - (compressedBody.length % 16)) % 16)])
  const aes = createCipheriv("aes-128-ecb", key, null).setAutoPadding(false)
  const head = Buffer.alloc(4)
  head.writeUInt32LE((0x1c | (256 << 20)) >>> 0)
  return Buffer.concat([head, payload, aes.update(padded), aes.final()])
}

describe("HWP5 BinData 압축 폭탄", () => {
  it("본문이 참조하지 않는 BinData 12개(각 95MB)를 풀어 쥐지 않는다", () => {
    const bomb = deflateRawSync(Buffer.alloc(95 * MB))
    const extra: Record<string, Buffer> = {}
    for (let i = 1; i <= 12; i++) extra[bin(i)] = bomb
    const r = runChild("bindata-bomb.hwp", packHwp5([body], { compressed: true, docInfo: Array.from({ length: 12 }, (_, i) => binDataItem(i + 1, "png")), extra }))
    assert.ok(r.ok, r.error)
    assert.ok(r.maxRssMB - r.baseRssMB < 300, `최대 RSS ${r.maxRssMB}MB (시작 ${r.baseRssMB}MB)`)
  })

  it("그림으로 풀리는 BinData 도 누적 256MB 에서 멈추고 경고", () => {
    // PNG 머리 + 0 90MB: 앞부분은 그림이라 다 푼다. 셋째가 누적 상한을 넘는다
    const png = deflateRawSync(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(90 * MB)]))
    const extra: Record<string, Buffer> = {}
    for (let i = 1; i <= 3; i++) extra[bin(i)] = png
    const r = runChild("bindata-png.hwp", packHwp5([body], { compressed: true, docInfo: Array.from({ length: 3 }, (_, i) => binDataItem(i + 1, "png")), extra }))
    assert.ok(r.ok, r.error)
    assert.equal(r.images, 2)
    assert.ok(r.warnings?.some(w => w.startsWith("SKIPPED_IMAGE") && w.includes("누적 상한")), JSON.stringify(r.warnings))
  })
})

describe("HWP5 배포용 ViewText 압축 폭탄", () => {
  it("구역 10개(각 95MB)를 다 풀기 전에 누적 상한에서 실패한다", () => {
    const vt = viewText(deflateRawSync(Buffer.alloc(95 * MB)))
    const extra: Record<string, Buffer> = {}
    for (let i = 0; i < 10; i++) extra[`/ViewText/Section${i}`] = vt
    const r = runChild("viewtext-bomb.hwp", packHwp5([body], { compressed: true, flags: 4, extra }))
    assert.equal(r.ok, false)
    assert.match(r.error ?? "", /압축 해제 크기 초과/)
    assert.ok(r.maxRssMB - r.baseRssMB < 300, `최대 RSS ${r.maxRssMB}MB (시작 ${r.baseRssMB}MB)`)
  })

  it("구역 하나가 해제 상한(100MB)을 넘으면 압축된 복호문을 레코드로 읽지 않고 실패한다", () => {
    const vt = viewText(deflateRawSync(Buffer.alloc(101 * MB)))
    const r = runChild("viewtext-over.hwp", packHwp5([body], { compressed: true, flags: 4, extra: { "/ViewText/Section0": vt } }))
    assert.equal(r.ok, false, `성공으로 나왔다: ${JSON.stringify(r)}`)
    assert.match(r.error ?? "", /압축 해제 크기 초과/)
  })
})
