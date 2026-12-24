// 102차: watch --format md 는 마크다운으로 돌다가 5회차부터 exit 1 이었고, 변환은 md 를, watch 는 chunks 를 받지 않아 두 명령의 --format 이 달랐다
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { markdownToHwpx } from "../src/index.js"
import { encodePng } from "../src/image/transcode.js"

const CLI = ["--import", "tsx", "src/cli.ts"]

test("변환과 watch 의 --format 은 같은 값을 받고 같은 결과를 저장한다", { timeout: 60_000 }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r102-watch-")), p = (...names: string[]) => join(dir, ...names)
  const doc = Buffer.from(await markdownToHwpx("# 제목\n\n본문\n\n![도장](s.png)\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |", { images: { "s.png": encodePng(1, 1, new Uint8Array([9, 0, 0, 255])) } }))
  writeFileSync(p("글 (1).hwpx"), doc)
  try {
    for (const [format, name] of [["markdown", "글 (1).md"], ["md", "글 (1).md"], ["chunks", "글 (1).chunks.json"]]) {
      const once = p(`변환 ${format}`), watched = p(`감시 ${format}`), inbox = p(`수신 ${format}`)
      const r = spawnSync(process.execPath, [...CLI, p("글 (1).hwpx"), "-d", once, "--format", format, "--silent"], { encoding: "utf8", timeout: 30_000 })
      assert.equal(r.status, 0, r.stderr)
      const saved = readFileSync(join(once, name), "utf8")
      assert.match(saved, /!\[image\]\(images\/글%20%281%29\/image_001\.png\)/)
      mkdirSync(inbox)
      const child = spawn(process.execPath, [...CLI, "watch", inbox, "-d", watched, "--format", format], { stdio: ["ignore", "ignore", "pipe"] })
      let log = ""
      child.stderr.setEncoding("utf8").on("data", (d: string) => { log += d })
      const waitFor = async (re: RegExp) => { for (let i = 0; i < 300 && !re.test(log); i++) await new Promise(r => setTimeout(r, 100)); assert.match(log, re) }
      try {
        await waitFor(/감시 시작/)
        await new Promise(r => setTimeout(r, 500)) // fs.watch 가 걸릴 시간
        writeFileSync(join(inbox, "글 (1).hwpx"), doc)
        await waitFor(/완료: 글 \(1\)\.hwpx/)
      } finally {
        child.kill()
      }
      assert.equal(readFileSync(join(watched, name), "utf8"), saved, format)
      assert.ok(existsSync(join(watched, "images", "글 (1)", "image_001.png")))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
