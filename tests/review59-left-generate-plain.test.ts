/**
 * 59차 리뷰(남은 결함): CLI generate --plain 에 공문서 서식 옵션(--org·--toc·--pt·--press-head 등)을 주면 말없이 버리고
 * 범용으로 성공했다. MCP generate_document 가 preset 없이 받은 같은 옵션을 거절하는 것처럼 오류로 알린다
 * (준 옵션 이름과 preset 을 주거나 옵션을 빼라는 안내). 옵션 목록은 gongmun-surface 한 곳에서 두 표면이 같이 쓴다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { GONGMUN_ONLY_KEYS } from "../src/hwpx/gongmun-surface.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const run = (args: string[]) => spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], { encoding: "utf-8", timeout: 60000 })

test("CLI generate --plain: 공문서 옵션을 주면 파일을 만들지 않고 준 옵션 이름과 할 일을 알린다", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r59-plain-"))
  try {
    const md = join(dir, "a.md")
    writeFileSync(md, "# 제목\n\n본문\n")
    const cases: Array<[string[], string[]]> = [
      [["--org", "가온시"], ["--org"]],
      [["--toc"], ["--toc"]],
      [["--no-cover"], ["--no-cover"]],
      [["--pt", "13", "--font", "gothic"], ["--pt", "--font"]],
      [["--press-head", "release=즉시", "--approval", "담당,팀장"], ["--press-head", "--approval"]],
      [["--total-row", "bottom", "--preset", "보고서"], ["--total-row", "--preset"]],
    ]
    for (const [i, [extra, names]] of cases.entries()) {
      const out = join(dir, `o${i}.hwpx`)
      const r = run(["generate", md, "--plain", "-o", out, ...extra])
      // 고치기 전: "HWPX 생성 (범용)" 으로 성공하고 옵션은 버려졌다
      assert.equal(r.status, 1, `${extra.join(" ")}: ${r.stderr}`)
      for (const n of names) assert.ok(r.stderr.includes(n), `${n}: ${r.stderr}`)
      assert.match(r.stderr, /--preset 을 주거나.*이 옵션을 빼고 범용으로 생성하세요/, r.stderr)
      assert.equal(existsSync(out), false, extra.join(" "))
    }
    // 루트에 준 --plain 도 같다
    const root = run(["--plain", "generate", md, "-o", join(dir, "r.hwpx"), "--org", "가온시"])
    assert.equal(root.status, 1, root.stderr)
    assert.match(root.stderr, /--org/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("CLI generate --plain: 범용 옵션만이면 그대로 만든다", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r59-plain-"))
  try {
    const md = join(dir, "a.md"), out = join(dir, "a.hwpx")
    writeFileSync(md, "# 제목\n\n본문\n")
    // --no-body-title-box 처럼 기본값이 있는 플래그를 주지 않은 상태도 옵션을 준 것으로 세지 않는다
    const r = run(["generate", md, "--plain", "-o", out, "--paper", "A4", "--inline-math"])
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /범용/)
    assert.ok(existsSync(out))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("공문서 옵션 목록: MCP generate_document 와 CLI 가 같은 목록(gongmun-surface)을 쓴다", () => {
  // MCP 59차 목록 33개가 그대로 들어 있다 (MCP 이름은 snake_case)
  const mcp = ["font", "body_pt", "line_spacing", "org", "date", "toc", "cover", "approval", "page_numbers", "end_mark", "body_title_box",
    "chapter_fit", "h2_marker", "band_color", "band_text_color", "summary", "summary_fill", "doc_info", "checklist", "dept", "cover_label",
    "fonts", "sizes", "levels", "bullet2", "agency", "suppress_single", "total_row", "doc_head", "doc_foot", "report_info", "notice_head", "press"]
  const snake = GONGMUN_ONLY_KEYS.map((k) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`))
  assert.deepEqual([...snake].sort(), [...mcp].sort())
})
