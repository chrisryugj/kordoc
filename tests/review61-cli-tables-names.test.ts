/**
 * 61차 리뷰: CLI `tables --visual … -d` 조각 이름이 표 id + 쪽뿐이라, 같은 hp:tbl id 를 여러 표가 쓰는 HWPX(id 모두 "0")에서
 * 같은 쪽 표들이 "0_page_001.png" 하나에 차례로 덮어써졌고 tables.json 의 여러 표가 그 파일을 가리켰다(남의 조각).
 * MCP extract_tables 는 4.25.72 에 _2·_3 을 붙이게 고쳤는데 CLI 는 그대로였다. 같은 규칙으로 이름을 짓는다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))

test("같은 id 표의 조각은 서로 다른 파일에 쓴다(_2·_3)", { timeout: 180_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "r61-tables-"))
  try {
    // 같은 쪽 표 셋, hp:tbl id 를 모두 "0" 으로
    const z = await JSZip.loadAsync(await markdownToHwpx("| 가 | 나 |\n|---|---|\n| 1 | 2 |\n\n| 다 | 라 |\n|---|---|\n| 3 | 4 |\n\n| 마 | 바 |\n|---|---|\n| 5 | 6 |"))
    const sec = await z.file("Contents/section0.xml")!.async("string")
    const same = sec.replace(/(<hp:tbl\b[^>]*?\sid=")[^"]*"/g, '$1' + '0"')
    assert.equal((same.match(/<hp:tbl\b[^>]*?\sid="0"/g) ?? []).length, 3, "전제: 표 셋의 id 가 모두 0")
    z.file("Contents/section0.xml", same)
    const doc = join(dir, "same-id.hwpx")
    writeFileSync(doc, await z.generateAsync({ type: "uint8array" }))
    const out = join(dir, "crops")
    const r = spawnSync(process.execPath, ["--import", "tsx", CLI, "tables", doc, "--visual", "all", "-d", out, "--silent"], { encoding: "utf8", timeout: 170_000 })
    assert.equal(r.status, 0, r.stderr)
    const report = JSON.parse(readFileSync(join(out, "tables.json"), "utf8")) as Array<{ crops: Array<{ file: string }> }>
    const files = report.flatMap(t => t.crops.map(c => c.file))
    assert.ok(files.length >= 3, `조각 ${files.length}건`)
    assert.equal(new Set(files).size, files.length, `조각 ${files.length}건이 파일 ${new Set(files).size}개: ${files.join(", ")}`)
    for (const f of files) assert.ok(existsSync(join(out, f)), f)
    assert.ok(files.includes("0_page_001.png") && files.includes("0_2_page_001.png"), files.join(", "))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
