/**
 * 51차 리뷰: 폴더 감시의 확인·읽기 사이 바꿔치기. 종전엔 실경로를 확인하고 크기 안정 대기(300ms) 뒤 경로로 다시 읽어서,
 * 그 사이 하위 폴더를 감시 폴더 밖 링크로 바꾸면 바깥 문서를 변환해 출력했다. 이벤트 시각을 같은 폴더 감시로 잡아
 * 디바운스(1초) 뒤 대기 중에 바꾼다. 부하로 시각이 어긋날 수 있어 네 번까지 해 본다
 */

import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, symlinkSync, existsSync, readFileSync, rmSync, watch } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"

const hml = (text: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><HWPML Version="2.8"><HEAD/><BODY><SECTION Id="0"><P><TEXT><CHAR>${text}</CHAR></TEXT></P></SECTION></BODY></HWPML>`
const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))

test("크기 안정 대기 중 하위 폴더를 바깥 링크로 바꿔도 감시 폴더 밖 문서를 읽지 않는다", { timeout: 240_000, skip: process.platform === "win32" }, async () => {
  const outcomes: string[] = []
  for (let attempt = 0; attempt < 4; attempt++) {
    const root = mkdtempSync(join(tmpdir(), "kordoc-r51-swap-"))
    const inbox = join(root, "inbox"), out = join(root, "out"), secret = join(root, "secret")
    mkdirSync(join(inbox, "sub"), { recursive: true })
    mkdirSync(out)
    mkdirSync(secret)
    writeFileSync(join(secret, "a.hml"), hml("감시폴더밖비밀문서"))
    const child = spawn(process.execPath, ["--import", "tsx", cli, "watch", inbox, "-d", out], {
      stdio: ["ignore", "ignore", "pipe"],
      env: { ...process.env, KORDOC_OFFLINE: "1" },
    })
    let logs = ""
    child.stderr.setEncoding("utf8").on("data", chunk => { logs += chunk })
    const exited = once(child, "exit")
    try {
      const deadline = Date.now() + 15_000
      while (!logs.includes("[kordoc watch]") && Date.now() < deadline) await delay(50)
      await delay(300)
      // 부하가 크면 같은 폴더 감시 이벤트가 늦거나 오지 않아 끝없이 기다렸다(게시 게이트에서 120초 초과): 3초 뒤엔 쓴 시각으로 잡는다
      let watcher: ReturnType<typeof watch> | undefined
      const seen = new Promise<number>(resolve => {
        watcher = watch(inbox, { recursive: true }, () => resolve(performance.now()))
      })
      const wroteAt = performance.now()
      writeFileSync(join(inbox, "sub", "a.hml"), hml("평범한 접수 문서"))
      const at = await Promise.race([seen, delay(3_000).then(() => wroteAt)])
      watcher?.close()
      await delay(Math.max(0, at + 1_000 + 120 - performance.now()))
      renameSync(join(inbox, "sub"), join(inbox, "sub-old"))
      symlinkSync(secret, join(inbox, "sub"))
      const result = join(out, "sub", "a.md")
      const until = Date.now() + 6_000
      while (!existsSync(result) && Date.now() < until) await delay(100)
      await delay(500)
      const text = existsSync(result) ? readFileSync(result, "utf8") : ""
      assert.ok(!text.includes("감시폴더밖비밀문서"), `${attempt + 1}번째 시도에서 감시 폴더 밖 파일을 읽었다: ${JSON.stringify(text.slice(0, 80))}`)
      outcomes.push(text.includes("평범한 접수 문서") ? "원래 문서" : "출력 없음")
    } finally {
      child.kill()
      // 끝내기 신호에 5초 안 끝나면 SIGKILL (자식 종료를 끝없이 기다리지 않게)
      const gone = await Promise.race([exited.then(() => true), delay(5_000).then(() => false)])
      if (!gone) { child.kill("SIGKILL"); await exited }
      rmSync(root, { recursive: true, force: true })
    }
  }
  // 대기 중에 바꿨다면 연 fd 로 원래 문서를 읽는다. 바꾼 뒤에 열었다면 폴더 밖이라 건너뛴다
  assert.ok(outcomes.length === 4, JSON.stringify(outcomes))
})
