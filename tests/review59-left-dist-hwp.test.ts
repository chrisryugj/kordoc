/**
 * 59차 리뷰(남은 결함): 배포용 HWP 는 파서가 읽어(ViewText 복호) 가리기의 파일 수술(scrubHwp5)까지 가는데, 그 거절이 일반 Error 라
 * MCP redact_document·CLI redact 가 "문서 처리 중 오류" 로 끝났다(실코퍼스 8건). KordocError 로 까닭을 그대로 보인다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { scrubHwp5 } from "../src/redact-hwp5.js"
import { DEFAULT_REDACT_RULES } from "../src/redact.js"
import { KordocError } from "../src/utils.js"
import { buildPiiHwp5 } from "./fixtures/redact-fixtures.js"

const require = createRequire(import.meta.url)
const CFB = require("cfb")
const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const CORPUS_DIST = fileURLToPath(new URL("../bench/corpus/korea-kr-pairs2/156776047_2026년 7월 산업활동동향 보도자료.hwp", import.meta.url))

/** FileHeader 속성에 배포용 비트(2)를 켠 HWP5 */
function distributionHwp5(): Uint8Array {
  const cfb = CFB.read(Buffer.from(buildPiiHwp5()), { type: "buffer" })
  const fh = CFB.find(cfb, "/FileHeader")
  const content = Buffer.from(fh.content)
  content.writeUInt32LE(content.readUInt32LE(36) | 4, 36)
  fh.content = content
  return new Uint8Array(CFB.write(cfb, { type: "buffer" }) as Buffer)
}

test("scrubHwp5: 배포용 HWP 거절은 KordocError", async () => {
  await assert.rejects(scrubHwp5(distributionHwp5(), { rules: DEFAULT_REDACT_RULES, maskChar: "●", literals: [] }, "mask"), (err: unknown) => {
    // 고치기 전: 일반 Error 라 MCP·CLI 가 "문서 처리 중 오류" 로 뭉갰다
    assert.ok(err instanceof KordocError, String(err))
    assert.match((err as Error).message, /배포용·암호·DRM 문서는 본문이 암호화돼 있어 마스킹할 수 없습니다/)
    return true
  })
})

test("CLI redact: 실코퍼스 배포용 HWP 는 까닭을 보인다", { skip: !existsSync(CORPUS_DIST) && "코퍼스 없음" }, () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r59-dist-"))
  try {
    const src = join(dir, "a.hwp")
    copyFileSync(CORPUS_DIST, src)
    const r = spawnSync(process.execPath, ["--import", "tsx", CLI, "redact", "--dry-run", src], { encoding: "utf-8", timeout: 120000 })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /배포용·암호·DRM 문서는 본문이 암호화돼 있어 마스킹할 수 없습니다/, r.stderr)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
