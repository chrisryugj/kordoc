/**
 * 한 번의 호출만 보면 맞지만 앞 호출이 어떻게 끝났는지에 따라 달라지는 상태 둘 (#338 이 찾은 시험 빈틈).
 * 편집 대기열: 세 편집을 기다리지 않고 잇달아 넣는 모든 차례에서, 던진 편집이 뒤 편집을 막지 않는다.
 * HTTP 작업: 정상 종료는 재시도 횟수를 쓰지 않고 장애만 쓴다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import { HwpxSession, markdownToHwpx } from "../src/index.js"
import type { BlockEdit } from "../src/index.js"

type Kind = "edit" | "throw" | "skip"
const KINDS: Kind[] = ["edit", "throw", "skip"]

describe("편집 대기열", () => {
  for (const a of KINDS) for (const b of KINDS) for (const c of KINDS) {
    it(`${a} → ${b} → ${c}`, async () => {
      const s = await HwpxSession.open(new Uint8Array(await markdownToHwpx("첫 문단입니다.\n\n둘째 문단입니다.\n\n셋째 문단입니다.")))
      const at = ["첫", "둘째", "셋째"].map(w => s.blocks.findIndex(x => x.text === `${w} 문단입니다.`))
      assert.ok(at.every(i => i >= 0))
      const submit = (k: Kind, n: number) => s.patchBlocks([
        k === "edit" ? { blockIndex: at[n]!, newText: `고친 글 ${n + 1}` }
          : k === "skip" ? { blockIndex: 999, newText: "없는 블록" }
          : Object.defineProperty({ blockIndex: at[n]! } as BlockEdit, "newText", { get() { throw new Error("읽다 실패") } }),
      ])
      const order = [a, b, c]
      const done = await Promise.allSettled(order.map(submit))
      order.forEach((k, n) => {
        const r = done[n]!
        assert.equal(r.status, k === "throw" ? "rejected" : "fulfilled", `${n + 1}번째 ${k}`)
        if (r.status === "fulfilled") assert.equal(r.value.applied, k === "edit" ? 1 : 0)
      })
      const texts = s.blocks.map(x => x.text)
      order.forEach((k, n) => assert.equal(texts.includes(`고친 글 ${n + 1}`), k === "edit", `${n + 1}번째 ${k}`))
    })
  }
})

const sqlite = await import("node:sqlite").then(() => true, () => false)
describe("HTTP 작업의 시도 횟수", { skip: sqlite ? false : "node:sqlite 가 없는 Node" }, () => {
  /** 작업 하나를 넣고 사건을 차례로 겪게 한 뒤 마지막 상태와 잡힌 시도 횟수들 */
  async function history(events: Array<"stop" | "crash">) {
    const { JobStore } = await import("../src/serve/store.js")
    const dir = mkdtempSync(join(tmpdir(), "kordoc-history-"))
    try {
      const id = randomUUID(), attempts: number[] = []
      let store = new JobStore(dir)
      store.insert(id, { ocr: "false" } as Parameters<typeof store.insert>[1], 1, undefined, "d")
      for (const e of events) {
        const job = store.claim(true)
        if (!job) break
        attempts.push(job.attempts)
        // 정상 종료는 돌던 작업을 돌려놓고 닫는다. 장애는 그대로 끊기고 다음 실행의 recover 가 정리한다
        if (e === "stop") store.releaseRunning()
        store.close()
        store = new JobStore(dir)
        store.recover()
      }
      const status = store.get(id)?.status
      store.close()
      return { status, attempts }
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
  it("정상 종료를 여러 번 거쳐도 첫 시도다", async () => {
    assert.deepEqual(await history(["stop", "stop", "stop"]), { status: "queued", attempts: [1, 1, 1] })
  })
  it("정상 종료 뒤 첫 장애는 재시도 기회를 남긴다", async () => {
    assert.deepEqual(await history(["stop", "crash"]), { status: "queued", attempts: [1, 1] })
  })
  it("장애 두 번이면 사이에 정상 종료가 있어도 실패로 끝난다", async () => {
    assert.deepEqual(await history(["crash", "stop", "crash"]), { status: "failed", attempts: [1, 2, 2] })
  })
})
