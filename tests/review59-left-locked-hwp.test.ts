/**
 * 59차 리뷰(남은 결함): 암호 HWP 를 가리기(redactDocument·MCP redact_document·CLI redact)에 주면 redact-doc 이 일반 Error 를
 * 던져 "문서 처리 중 오류" 로 끝났다(암호 HWPX 는 59차에 암호 안내로 거절). 패치(patch_document·CLI patch)는 암호 HWP 를
 * "암호화/배포용/DRM 문서는 패치를 지원하지 않습니다" 로 거절해 암호를 풀면 된다는 안내가 없었다.
 * 둘 다 파서와 같은 암호 안내(KordocError, ENCRYPTED 분류)로 거절한다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { redactDocument } from "../src/redact-doc.js"
import { patchHwp } from "../src/index.js"
import { KordocError, classifyError } from "../src/utils.js"
import { buildPiiHwp5 } from "./fixtures/redact-fixtures.js"
import { call, withRoot } from "./review46-mcp.js"

const require = createRequire(import.meta.url)
const CFB = require("cfb")
const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const HWP3 = fileURLToPath(new URL("./fixtures/password/HWP3-password-123456.hwp", import.meta.url))

/** 열기 암호 플래그(FileHeader 속성 비트 1)를 켠 HWP5: 파서는 암호를 받지 않으면 본문을 읽기 전에 거절한다 */
function lockedHwp5(): Buffer {
  const cfb = CFB.read(Buffer.from(buildPiiHwp5()), { type: "buffer" })
  const fh = CFB.find(cfb, "/FileHeader")
  const content = Buffer.from(fh.content)
  content.writeUInt32LE(content.readUInt32LE(36) | 2, 36)
  fh.content = content
  return CFB.write(cfb, { type: "buffer" }) as Buffer
}

const LOCKED = /암호로 보호된 HWP3? 문서입니다/

test("redactDocument: 암호 HWP5·HWP3 은 암호 안내 KordocError(ENCRYPTED)", async () => {
  for (const [name, bytes] of [["hwp5", lockedHwp5()], ["hwp3", readFileSync(HWP3)]] as const) {
    await assert.rejects(redactDocument(new Uint8Array(bytes)), (err: unknown) => {
      // 고치기 전: 일반 Error 라 MCP·CLI 가 "문서 처리 중 오류" 로 뭉갰다
      assert.ok(err instanceof KordocError, `${name}: ${String(err)}`)
      assert.match((err as Error).message, LOCKED, name)
      assert.equal(classifyError(err), "ENCRYPTED", name)
      return true
    })
  }
})

test("patchHwp: 암호 HWP5 는 파서와 같은 암호 안내로 실패", async () => {
  const r = await patchHwp(new Uint8Array(lockedHwp5()), "본문")
  assert.equal(r.success, false)
  // 고치기 전: "암호화/배포용/DRM 문서는 패치를 지원하지 않습니다"
  assert.match(r.error ?? "", /암호로 보호된 HWP 문서입니다\. password 옵션에 열기 암호를 지정하세요/)
})

test("MCP redact_document·patch_document: 암호 HWP 는 그 도구에 맞는 암호 안내", async () => {
  await withRoot(async root => {
    const h5 = join(root, "a.hwp"), h3 = join(root, "b.hwp")
    writeFileSync(h5, lockedHwp5())
    copyFileSync(HWP3, h3)
    for (const [tool, args] of [
      ["redact_document", { file_path: h5, dry_run: true }],
      ["redact_document", { file_path: h5, output_path: join(root, "r.hwp") }],
      ["redact_document", { file_path: h3, dry_run: true }],
      ["patch_document", { file_path: h5, edited_markdown: "본문", output_path: join(root, "p.hwp") }],
    ] as const) {
      const r = await call(tool, args)
      assert.equal(r.isError, true, `${tool}: ${r.text}`)
      // 고치기 전: "문서 처리 중 오류가 발생했습니다 (ENCRYPTED)"·"암호화/배포용/DRM 문서는 패치를 지원하지 않습니다"
      assert.match(r.text, LOCKED, `${tool}: ${r.text}`)
      assert.match(r.text, new RegExp(`${tool} 은\\(는\\) 열기 암호를 받지 않습니다`), `${tool}: ${r.text}`)
    }
    assert.equal(existsSync(join(root, "r.hwp")), false)
    assert.equal(existsSync(join(root, "p.hwp")), false)
  })
})

test("CLI redact·patch: 암호 HWP 는 암호 안내로 실패", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r59-locked-"))
  try {
    const h5 = join(dir, "a.hwp"), h3 = join(dir, "b.hwp"), md = join(dir, "e.md")
    writeFileSync(h5, lockedHwp5())
    copyFileSync(HWP3, h3)
    writeFileSync(md, "본문\n")
    for (const args of [["redact", "--dry-run", h5], ["redact", h3], ["patch", h5, md, "-o", join(dir, "p.hwp")]]) {
      const r = spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], { encoding: "utf-8", timeout: 60000 })
      assert.notEqual(r.status, 0, `${args[0]}: ${r.stderr}`)
      // 고치기 전: "문서 처리 중 오류가 발생했습니다"
      assert.match(r.stderr, LOCKED, `${args.join(" ")}: ${r.stderr}`)
    }
    assert.equal(existsSync(join(dir, "p.hwp")), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
