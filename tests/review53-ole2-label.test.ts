/**
 * 53차 리뷰 재현 L4 나머지: HWP 스트림이 없는 OLE2(Word .doc 등)를 MCP detect_format 과 CLI 진행 줄이 "hwp" 로 보였다.
 * PowerPoint 97-2003(.ppt)은 이제 읽으므로 "ppt" 로 보인다.
 * 공개 detectOle2Format 값은 그대로("unknown") 두고, 보이는 두 자리에서만 스트림을 보아 "지원하지 않는 형식(워드 .doc)" 처럼 알린다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import CFB from "cfb"
import { detectOle2Format } from "../src/index.js"
import { call, withRoot } from "./review46-mcp.js"
import { runGuarded } from "./review53-input.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))

function ole2(streams: Record<string, string>): Uint8Array {
  const doc = CFB.utils.cfb_new()
  for (const [name, data] of Object.entries(streams)) CFB.utils.cfb_add(doc, `/${name}`, Buffer.from(data))
  return new Uint8Array(CFB.write(doc, { type: "buffer" }) as Buffer)
}
const cases = [
  ["워드", { WordDocument: "w".repeat(600) }, "지원하지 않는 형식(워드 .doc)"],
  ["그 밖 OLE2", { Foo: "f".repeat(600) }, "지원하지 않는 형식(HWP·XLS·PPT 아닌 OLE2)"],
] as const

describe("HWP 아닌 OLE2 를 hwp 로 보이지 않는다", () => {
  for (const [name, streams, label] of cases) {
    it(`MCP detect_format: ${name}`, async () => {
      await withRoot(async root => {
        const file = join(root, "doc.hwp") // 확장자는 hwp 여도 속은 다른 OLE2
        writeFileSync(file, ole2(streams))
        const r = await call("detect_format", { file_path: file })
        assert.equal(r.text, `${file}: ${label}`)
        assert.equal(detectOle2Format(new Uint8Array(ole2(streams)).buffer as ArrayBuffer), "unknown", "공개 판별 값은 그대로")
      })
    })

    it(`CLI 진행 줄: ${name}`, async () => {
      const dir = mkdtempSync(join(tmpdir(), "kordoc-r53-ole2-"))
      try {
        const file = join(dir, "doc.hwp")
        writeFileSync(file, ole2(streams))
        const g = await runGuarded(CLI, [file], { maxRssMB: 1024, timeoutMs: 60_000 })
        assert.ok(g.stderr.includes(`doc.hwp (${label})`), g.stderr)
        assert.ok(!g.stderr.includes("doc.hwp (hwp)"), g.stderr)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }

  it("HWP·XLS·PPT 는 hwp·xls·ppt 로 보인다", async () => {
    await withRoot(async root => {
      const file = join(root, "real.hwp")
      writeFileSync(file, ole2({ FileHeader: "HWP Document File".padEnd(256, "\0"), DocInfo: "d" }))
      assert.equal((await call("detect_format", { file_path: file })).text, `${file}: hwp`)
      const xls = join(root, "book.xls")
      writeFileSync(xls, ole2({ Workbook: "w".repeat(600) }))
      assert.equal((await call("detect_format", { file_path: xls })).text, `${xls}: xls`)
      const ppt = join(root, "deck.ppt")
      writeFileSync(ppt, ole2({ "PowerPoint Document": "p".repeat(600), "Current User": "u" }))
      assert.equal((await call("detect_format", { file_path: ppt })).text, `${ppt}: ppt`)
    })
  })
})
