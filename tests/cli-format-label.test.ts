/** CLI 진행 줄의 형식 표시 — ZIP 문서는 내부 구조로 세분화해 적는다
 *  (종전엔 동기 detectFormat 그대로라 DOCX·PPTX 도 "(hwpx)" 로 찍혔다) */

import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const DUMMY = fileURLToPath(new URL("./fixtures/dummy.hwpx", import.meta.url))

function runCli(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], { encoding: "utf-8", timeout: 60000 })
}

async function writeZip(path: string, files: Record<string, string>): Promise<string> {
  const zip = new JSZip()
  for (const [name, text] of Object.entries(files)) zip.file(name, text)
  writeFileSync(path, await zip.generateAsync({ type: "nodebuffer" }))
  return path
}

test("진행 줄은 DOCX·PPTX 를 (docx)·(pptx) 로, HWPX 는 그대로 (hwpx) 로 적는다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-label-"))
  try {
    const docx = await writeZip(join(dir, "a.docx"), {
      "word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>본문</w:t></w:r></w:p></w:body></w:document>`,
    })
    const pptx = await writeZip(join(dir, "b.pptx"), {
      "ppt/presentation.xml": `<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>`,
    })
    for (const [file, label] of [[docx, "(docx)"], [pptx, "(pptx)"], [DUMMY, "(hwpx)"]] as const) {
      const r = runCli([file])
      assert.ok(r.stderr.includes(` ${label} ...`), `${file}: ${r.stderr}`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
