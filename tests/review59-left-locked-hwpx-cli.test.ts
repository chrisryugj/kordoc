/**
 * 59차 리뷰(남은 결함): 암호 HWPX 를 먼저 거절하는 검사가 MCP 쓰기 도구에만 들어가, CLI memo·seal 은 "header.xml 에 refList 가 없어"·
 * "XML 파싱 실패" 같은 엉뚱한 오류를 냈고 fill(원본 서식 채우기)은 아무것도 채우지 않은 파일을 성공처럼 썼다.
 * CLI 도 같은 검사(assertNotLockedHwpx)로 파서와 같은 암호 안내를 내고 파일을 만들지 않는다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const LOCKED = fileURLToPath(new URL("./fixtures/password/HWP5-password-123456.hwpx", import.meta.url))
const LOCKED_HWP3 = fileURLToPath(new URL("./fixtures/password/HWP3-password-123456.hwp", import.meta.url))

test("CLI memo·seal·fill: 암호 HWPX 는 암호 안내로 실패하고 파일을 만들지 않는다", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r59-locked-hwpx-"))
  try {
    const src = join(dir, "a.hwpx"), png = join(dir, "s.png")
    copyFileSync(LOCKED, src)
    writeFileSync(png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"))
    const cases: Array<[string[], string]> = [
      [["memo", src, "--anchor", "가", "--text", "메모", "-o", join(dir, "m.hwpx")], join(dir, "m.hwpx")],
      [["seal", src, "--image", png, "-o", join(dir, "s.hwpx")], join(dir, "s.hwpx")],
      [["fill", src, "-f", "성명=홍길동", "-o", join(dir, "f.hwpx")], join(dir, "f.hwpx")],
      [["fill", src, "-f", "성명=홍길동", "-o", join(dir, "f.hwp")], join(dir, "f.hwp")],
    ]
    for (const [args, out] of cases) {
      const r = spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], { encoding: "utf-8", timeout: 60000 })
      // 고치기 전: memo "refList 가 없어", seal "XML 파싱 실패", fill 은 0개 채운 파일을 쓰고 성공(종료 코드 0)
      assert.notEqual(r.status, 0, `${args[0]}: ${r.stderr}`)
      assert.match(r.stderr, /암호로 보호된 HWPX 파일입니다/, `${args.join(" ")}: ${r.stderr}`)
      assert.equal(existsSync(out), false, `${args[0]}: ${out}`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("CLI levels·profile·generate --levels-from: 암호 HWPX 견본은 암호 안내로 실패한다. fill --rows 는 지원하지 않는 서식의 포맷을 알린다", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-locked-sample-"))
  try {
    const src = join(dir, "a.hwpx"), old = join(dir, "b.hwp"), md = join(dir, "c.md"), csv = join(dir, "d.csv"), out = join(dir, "out.hwpx"), people = join(dir, "people")
    copyFileSync(LOCKED, src)
    copyFileSync(LOCKED_HWP3, old)
    writeFileSync(md, "# 제목\n\n본문\n")
    writeFileSync(csv, "성명\n홍길동\n")
    const cases: Array<[string[], RegExp]> = [
      // 고치기 전: 셋 다 "XML 파싱 실패: 루트 요소가 없음"
      [["levels", src], /암호로 보호된 HWPX 파일입니다/],
      [["profile", src], /암호로 보호된 HWPX 파일입니다/],
      [["generate", md, "--levels-from", src, "-o", out], /암호로 보호된 HWPX 파일입니다/],
      // 고치기 전: "문서 처리 중 오류가 발생했습니다"
      [["fill", old, "--rows", csv, "--out-dir", people], /--rows 는 HWPX·HWP 5\.x 서식만 지원합니다 \(감지된 포맷: hwp3\)/],
    ]
    for (const [args, says] of cases) {
      const r = spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], { encoding: "utf-8", timeout: 60000 })
      assert.notEqual(r.status, 0, `${args[0]}: ${r.stderr}`)
      assert.match(r.stderr, says, `${args.join(" ")}: ${r.stderr}`)
    }
    assert.equal(existsSync(out), false)
    assert.equal(existsSync(people), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
