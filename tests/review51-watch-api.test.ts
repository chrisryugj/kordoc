/** 51차 리뷰: 폴더 감시 부품. 감시 폴더 안 파일 열기(fd 읽기), 웹훅 재시도, 변환 칸을 먼저 비우는 대기 큐 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { mkdtempSync, mkdirSync, writeFileSync, renameSync, symlinkSync, linkSync, readFileSync, closeSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { openWatchedFile, postWebhookWithRetry, createTaskQueue } from "../src/watch.js"

const LOCAL = { address: "127.0.0.1", family: 4 }

describe("openWatchedFile", { skip: process.platform === "win32" }, () => {
  const setup = () => {
    const root = mkdtempSync(join(tmpdir(), "kordoc-r51-open-"))
    const inbox = join(root, "inbox"), secret = join(root, "secret")
    mkdirSync(join(inbox, "sub"), { recursive: true })
    mkdirSync(secret)
    writeFileSync(join(inbox, "sub", "a.hml"), "안쪽 문서")
    writeFileSync(join(secret, "a.hml"), "바깥 비밀")
    return { root, inbox, secret, done: () => rmSync(root, { recursive: true, force: true }) }
  }

  it("연 뒤 하위 폴더를 바깥 링크로 바꿔도 fd 로 읽은 글은 처음 연 파일", () => {
    const t = setup()
    try {
      const opened = openWatchedFile(t.inbox, "sub/a.hml")
      assert.equal(typeof opened, "object")
      const { fd } = opened as { fd: number }
      renameSync(join(t.inbox, "sub"), join(t.inbox, "sub-old"))
      symlinkSync(t.secret, join(t.inbox, "sub"))
      assert.equal(readFileSync(fd, "utf8"), "안쪽 문서")
      closeSync(fd)
    } finally {
      t.done()
    }
  })

  it("하위 폴더가 이미 바깥 링크면 열지 않고 이유를 돌려준다", () => {
    const t = setup()
    try {
      symlinkSync(t.secret, join(t.inbox, "link"))
      assert.equal(openWatchedFile(t.inbox, "link/a.hml"), "감시 폴더 밖 파일")
    } finally {
      t.done()
    }
  })

  it("마지막 이름이 링크인 파일은 열지 않는다 (O_NOFOLLOW)", () => {
    const t = setup()
    try {
      symlinkSync(join(t.secret, "a.hml"), join(t.inbox, "b.hml"))
      assert.equal(openWatchedFile(t.inbox, "b.hml"), "심볼릭 링크 파일")
    } finally {
      t.done()
    }
  })

  it("하드링크 파일(nlink > 1)은 열지 않는다", () => {
    const t = setup()
    try {
      linkSync(join(t.secret, "a.hml"), join(t.inbox, "c.hml"))
      assert.match(String(openWatchedFile(t.inbox, "c.hml")), /하드링크/)
    } finally {
      t.done()
    }
  })

  it("없는 파일은 조용히 undefined", () => {
    const t = setup()
    try {
      assert.equal(openWatchedFile(t.inbox, "none.hml"), undefined)
    } finally {
      t.done()
    }
  })
})

describe("postWebhookWithRetry", () => {
  const serve = async (statuses: number[]) => {
    let hits = 0
    const server = createServer((req, res) => { req.resume(); req.on("end", () => { res.statusCode = statuses[Math.min(hits++, statuses.length - 1)]; res.end() }) })
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve))
    return { url: new URL(`http://hook.example.test:${(server.address() as AddressInfo).port}/`), hits: () => hits, close: () => server.close() }
  }

  it("5xx 는 간격을 두고 다시 보내 2xx 에서 끝난다", async () => {
    const s = await serve([503, 502, 200])
    try {
      await postWebhookWithRetry(s.url, LOCAL, "{}", [20, 20])
      assert.equal(s.hits(), 3)
    } finally {
      s.close()
    }
  })

  it("4xx 는 다시 보내지 않고 상태 코드와 보낸 횟수를 알린다", async () => {
    const s = await serve([404])
    try {
      await assert.rejects(postWebhookWithRetry(s.url, LOCAL, "{}", [20, 20]), /HTTP 404.*1번 보냄/)
      assert.equal(s.hits(), 1)
    } finally {
      s.close()
    }
  })

  it("5xx 가 이어지면 정한 횟수까지만 보낸다", async () => {
    const s = await serve([500])
    try {
      await assert.rejects(postWebhookWithRetry(s.url, LOCAL, "{}", [20, 20]), /HTTP 500.*3번 보냄/)
      assert.equal(s.hits(), 3)
    } finally {
      s.close()
    }
  })

  it("연결 거부도 다시 보낸다", async () => {
    const s = await serve([200])
    const url = s.url
    await new Promise<void>(resolve => s.close().once("close", () => resolve()))
    await assert.rejects(postWebhookWithRetry(url, LOCAL, "{}", [20, 20]), /ECONNREFUSED.*3번 보냄/)
  })
})

describe("createTaskQueue 변환 칸", () => {
  it("releaseSlot 을 부르면 다음 키가 시작하고, 그 키는 끝날 때까지 다시 들어와도 겹치지 않는다", async () => {
    const started: string[] = []
    const finish = new Map<string, () => void>()
    const enqueue = createTaskQueue(1, async (key, releaseSlot) => {
      started.push(key)
      releaseSlot()
      await new Promise<void>(resolve => finish.set(key, resolve))
    })
    enqueue("a")
    enqueue("b")
    await delay(10)
    assert.deepEqual(started, ["a", "b"]) // a 가 칸을 비워 b 가 시작
    enqueue("a") // a 는 아직 끝나지 않음 → 겹쳐 돌지 않고 끝난 뒤 한 번 더
    await delay(10)
    assert.deepEqual(started, ["a", "b"])
    finish.get("a")!()
    await delay(10)
    assert.deepEqual(started, ["a", "b", "a"])
  })
})
