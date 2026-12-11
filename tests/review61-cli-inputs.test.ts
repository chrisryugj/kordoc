/**
 * 61차 리뷰: 덜 본 CLI 하위 명령의 입력 검증.
 *  가. crop·render --max-width 가 숫자가 아니거나 0·음수면 검사 없이 래스터에 넘겨 "문서 처리 중 오류가 발생했습니다"(exit 1) 로만 끝났다.
 *  나. crop·tables --padding 음수(-5000)는 검사 없이 받아 1×1 화소 조각을 쓰고 exit 0 이었다.
 *  다. profile 은 HWPX 가 아닌 ZIP(XLSX)을 받아 표 0개 프로필 JSON 을 쓰고 exit 0 이었다(MCP extract_profile 도 같은 라이브러리 함수).
 *  라. render·crop --reflow-mode 가 keep|charAll 이 아닌 값(오타 "charall" 포함)을 말없이 keep 으로 돌았다.
 *  마. patch -o 가 원본과 다른 확장자(HWPX 결과를 .hwp)여도 그대로 써 exit 0 이었다(MCP patch_document 는 4.25.77 부터 거절).
 *  바. redact --mask-char 가 규칙에 맞지 않으면 옵션 이름 없이 "문서 처리 중 오류가 발생했습니다" 로만 끝났다.
 */
import { describe, it, before, after } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, writeFileSync, existsSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { markdownToHwpx, hwpxToProfile } from "../src/index.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const run = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], { encoding: "utf8", timeout: 120_000 })

describe("61차: CLI 입력 검증", () => {
  let dir: string, hwpx: string, xlsx: string
  before(async () => {
    dir = mkdtempSync(join(tmpdir(), "r61-cli-"))
    hwpx = join(dir, "doc.hwpx")
    writeFileSync(hwpx, new Uint8Array(await markdownToHwpx("제목 문단\n\n| 가 | 나 |\n|---|---|\n| 1 | 2 |\n\n끝 문단")))
    const z = new JSZip()
    z.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`)
    z.file("xl/workbook.xml", `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>`)
    xlsx = join(dir, "book.xlsx")
    writeFileSync(xlsx, await z.generateAsync({ type: "uint8array" }))
  })
  after(() => rmSync(dir, { recursive: true, force: true }))

  it("가. --max-width abc·0·-100 은 옵션 이름을 적어 거절한다", () => {
    for (const mw of ["abc", "0", "-100"]) {
      const r = run("crop", hwpx, "-d", join(dir, `crop-${mw}`), `--max-width=${mw}`)
      assert.notEqual(r.status, 0)
      assert.match(r.stderr, /--max-width/, `--max-width ${mw}: ${r.stderr.trim()}`)
    }
    const r = run("render", hwpx, "--format", "png", "-o", join(dir, "mw.png"), "--max-width=abc")
    assert.match(r.stderr, /--max-width/, r.stderr.trim())
    assert.equal(existsSync(join(dir, "mw.png")), false)
  })

  it("나. --padding 음수는 거절한다(1×1 조각을 쓰지 않는다)", () => {
    const out = join(dir, "crop-pad")
    const r = run("crop", hwpx, "-d", out, "--padding=-5000")
    const manifest = existsSync(join(out, "regions.json")) ? JSON.parse(readFileSync(join(out, "regions.json"), "utf8")) : []
    assert.notEqual(r.status, 0, `exit ${r.status}, 조각 ${JSON.stringify(manifest.map((m: { widthPx: number; heightPx: number }) => [m.widthPx, m.heightPx]))}`)
    assert.match(r.stderr, /--padding/)
    const t = run("tables", hwpx, "--padding=-1")
    assert.notEqual(t.status, 0)
    assert.match(t.stderr, /--padding/)
  })

  it("다. profile 은 HWPX 가 아닌 입력을 거절한다(MCP extract_profile 도 같은 함수)", async () => {
    const out = join(dir, "book.profile.json")
    const r = run("profile", xlsx, "-o", out)
    assert.notEqual(r.status, 0, `exit ${r.status}: ${r.stderr.trim()}`)
    assert.match(r.stderr, /HWPX/)
    assert.equal(existsSync(out), false, "빈 프로필을 쓰지 않는다")
    await assert.rejects(hwpxToProfile(readFileSync(xlsx)), /xlsx/)
    // HWPX 는 그대로
    assert.equal((await hwpxToProfile(readFileSync(hwpx))).tables.length, 1)
  })

  it("라. --reflow-mode 는 keep|charAll 만 받는다", () => {
    const r = run("render", hwpx, "-o", join(dir, "rm.svg"), "--reflow-mode", "charall")
    assert.notEqual(r.status, 0, `exit ${r.status}: ${r.stderr.trim()}`)
    assert.match(r.stderr, /--reflow-mode/)
    assert.equal(existsSync(join(dir, "rm.svg")), false)
    const ok = run("render", hwpx, "-o", join(dir, "ok.svg"), "--reflow-mode", "charAll", "--silent")
    assert.equal(ok.status, 0, ok.stderr)
  })

  it("마. patch -o 확장자가 원본 형식과 다르면(HWPX 결과를 .hwp 로) 쓰지 않는다", () => {
    const md = join(dir, "edited.md")
    writeFileSync(md, "제목 문단\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n\n끝 문단 고침\n")
    const out = join(dir, "wrong.hwp")
    const r = run("patch", hwpx, md, "-o", out)
    assert.notEqual(r.status, 0, `exit ${r.status}`)
    assert.match(r.stderr, /\.hwpx/)
    assert.equal(existsSync(out), false)
    const good = run("patch", hwpx, md, "-o", join(dir, "good.hwpx"), "--silent")
    assert.equal(good.status, 0, good.stderr)
  })

  it("바. redact --mask-char 가 규칙에 맞지 않으면 옵션 이름을 적어 거절한다", () => {
    for (const ch of ["ab", "a"]) {
      const r = run("redact", hwpx, "--dry-run", "--mask-char", ch)
      assert.notEqual(r.status, 0)
      assert.match(r.stderr, /--mask-char/, r.stderr.trim())
    }
  })
})
