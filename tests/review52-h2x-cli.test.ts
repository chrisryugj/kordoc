/**
 * 52차 리뷰: HWP 를 HWPX 로 바꿔 쓰는 CLI·MCP 가 구역 글이 빠진 변환을 말없이 성공으로 내던 것.
 * to-hwpx 는 경고와 --json partial 로 알리고 종료 코드는 루트 변환(PARTIAL_PARSE 도 성공 0)과 같은 규칙: 실패만 1.
 * 변환을 거쳐 도장을 찍거나 양식을 채우는 명령은 제 경고 줄에 변환 경고도 낸다
 */
import { describe, it, after } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync, existsSync, rmSync, mkdirSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { fileURLToPath } from "node:url"
import { spawnSync } from "node:child_process"
import { registerFormTools } from "../src/mcp/tools-form.js"
import { brokenSecondSectionDoc, packHwp5, para, utf16 } from "./review52-h2x.js"

const dir = mkdtempSync(join(tmpdir(), "kordoc-r52-h2x-"))
const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const run = (args: string[]) => spawnSync(process.execPath, ["--import", "tsx", cli, ...args], { encoding: "utf8", timeout: 60000 })
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64")
after(() => rmSync(dir, { recursive: true, force: true }))

describe("52차 CLI to-hwpx: 빠진 내용", () => {
  it("구역 하나를 읽지 못한 변환본은 경고를 보이고 --json 에 partial, 종료 코드는 루트 변환처럼 0", () => {
    const src = join(dir, "깨진구역.hwp")
    writeFileSync(src, brokenSecondSectionDoc())
    const root = run([src, "-o", join(dir, "root.md")])
    assert.equal(root.status, 0, "전제: 루트 변환은 PARTIAL_PARSE 에도 0")
    const a = run(["to-hwpx", src, "-o", join(dir, "a.hwpx")])
    assert.equal(a.status, 0, a.stderr)
    assert.match(a.stderr, /섹션 2 파싱 실패/)
    assert.ok(existsSync(join(dir, "a.hwpx")), "읽은 구역까지는 쓴다")
    const b = run(["to-hwpx", src, "-o", join(dir, "b.hwpx"), "--json"])
    assert.equal(b.status, 0)
    const j = JSON.parse(b.stdout)
    assert.equal(j.partial, true)
    assert.ok(j.warnings.some((w: string) => w.startsWith("섹션 2 파싱 실패")), b.stdout)
  })

  it("일괄 변환: 내용이 빠진 파일은 partial 로 남고 실패가 있을 때만 1", () => {
    const root = join(dir, "일괄")
    mkdirSync(root)
    writeFileSync(join(root, "가.hwp"), brokenSecondSectionDoc())
    writeFileSync(join(root, "나.hwp"), packHwp5([para(utf16("본문"))]))
    const ok = run(["to-hwpx", root, "--json"])
    assert.equal(ok.status, 0, ok.stderr)
    const files: Array<{ input: string; partial?: boolean }> = JSON.parse(ok.stdout).files
    assert.deepEqual(files.map(f => [f.input.endsWith("가.hwp"), f.partial ?? false]), [[true, true], [false, false]])
    const mixed = join(dir, "섞임")
    mkdirSync(mixed)
    writeFileSync(join(mixed, "가.hwp"), brokenSecondSectionDoc())
    writeFileSync(join(mixed, "다.hwp"), "HWP 아님")
    assert.equal(run(["to-hwpx", mixed, "--json"]).status, 1)
  })
})

describe("52차 HWP 를 바꿔 쓰는 명령: 변환 경고를 제 경고 줄에", () => {
  const src = join(dir, "확인서.hwp")
  const png = join(dir, "도장.png")
  writeFileSync(src, brokenSecondSectionDoc("신청인 (인)"))
  writeFileSync(png, PNG)

  it("CLI seal 은 도장 배치 경고와 함께 변환 경고를 낸다", () => {
    const r = run(["seal", src, "--image", png, "-o", join(dir, "도장.hwpx")])
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /⚠️ 섹션 2 파싱 실패/)
  })

  it("CLI fill(원본 서식 채우기)도 채우기 경고와 함께 변환 경고를 낸다", () => {
    const r = run(["fill", src, "-f", "신청인=홍길동", "-o", join(dir, "채움.hwpx")])
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /⚠️ 섹션 2 파싱 실패/)
  })

  it("MCP place_seal 결과 글에 변환 경고가 든다", async () => {
    const previousRoot = process.env.KORDOC_ROOT
    process.env.KORDOC_ROOT = dir
    try {
      let seal: any
      registerFormTools({ tool(name: string, ...args: any[]) { if (name === "place_seal") seal = args.at(-1) } } as any)
      const r = await seal({ file_path: src, image_path: png, output_path: join(dir, "mcp-도장.hwpx"), anchor: "(인)" })
      assert.ok(!r.isError, r.content[0].text)
      assert.match(r.content[0].text, /⚠️ 섹션 2 파싱 실패/)
    } finally {
      if (previousRoot === undefined) delete process.env.KORDOC_ROOT
      else process.env.KORDOC_ROOT = previousRoot
    }
  })
})
