/**
 * 101차 리뷰: watch.
 *  가. 시작하지 못하면(없는 폴더·막힌 웹훅 주소·결과 폴더 자리에 파일) 처리되지 않은 거절이 되어 소스 줄과 스택이 찍혔고, 파일을 감시 대상으로 주면
 *      아무것도 변환하지 않은 채 계속 돌았으며, --format yaml 은 말없이 마크다운이 됐다.
 *  나. -d 가 마크다운만 쓰고 그림은 저장하지 않아 결과의 ![image](image_001.png) 링크가 모두 깨졌다. kordoc -d 처럼 images/<결과 이름>/ 에 저장한다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { markdownToHwpx } from "../src/index.js"

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64")

test("가. 시작하지 못하면 이유 한 줄과 exit 1", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r101-watch-"))
  const p = (name: string) => join(dir, name)
  writeFileSync(p("f.txt"), "파일")
  mkdirSync(p("in"))
  const cases: [string[], RegExp][] = [
    [[p("없음")], /디렉토리를 찾을 수 없습니다/],
    [[p("f.txt")], /감시할 폴더를 주세요/],
    [[p("in"), "--webhook", "http://127.0.0.1:9/x"], /내부 네트워크 대상 webhook/],
    [[p("in"), "-d", p("f.txt")], /폴더를 만들 수 없습니다: f\.txt/],
    [[p("in"), "--format", "yaml"], /--format 은 markdown·md·json·chunks/],
  ]
  try {
    for (const [args, message] of cases) {
      const r = spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", "watch", ...args], { encoding: "utf8", timeout: 20_000 })
      assert.equal(r.status, 1, `${args.slice(1).join(" ")}: ${r.stderr}`)
      assert.match(r.stderr, message)
      assert.doesNotMatch(r.stderr, /\n\s+at |Node\.js v/, "스택을 찍지 않는다")
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("나. -d: 그림을 images/<결과 이름>/ 에 저장하고 마크다운이 그 파일을 가리킨다", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r101-watch-"))
  const inbox = join(dir, "in"), out = join(dir, "out")
  mkdirSync(inbox)
  const doc = Buffer.from(await markdownToHwpx("# 제목\n\n![도장](s.png)", { images: { "s.png": new Uint8Array(PNG) } }))
  const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "watch", inbox, "-d", out], { stdio: ["ignore", "ignore", "pipe"] })
  try {
    let log = ""
    const waitFor = async (re: RegExp) => { for (let i = 0; i < 300 && !re.test(log); i++) await new Promise(r => setTimeout(r, 100)); assert.match(log, re) }
    child.stderr.setEncoding("utf8").on("data", (d: string) => { log += d })
    await waitFor(/감시 시작/)
    await new Promise(r => setTimeout(r, 500)) // fs.watch 가 걸릴 시간
    writeFileSync(join(inbox, "그림 (1).hwpx"), doc)
    await waitFor(/완료: 그림 \(1\)\.hwpx/)
    const md = readFileSync(join(out, "그림 (1).md"), "utf8")
    const link = /!\[image\]\(([^)]+)\)/.exec(md)?.[1]
    assert.equal(link, "images/그림%20%281%29/image_001.png", md)
    assert.deepEqual(readFileSync(join(out, decodeURIComponent(link))), PNG)
    assert.ok(existsSync(join(out, "images", "그림 (1)", "manifest.json")))
  } finally {
    child.kill()
    rmSync(dir, { recursive: true, force: true })
  }
})
