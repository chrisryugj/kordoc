// 62차: 미리 만든 0755 데이터 폴더에서 jobs.sqlite 와 WAL 이 umask 대로 0644 였고, WAL 에 Idempotency-Key 원문이 들었다.
import assert from "node:assert/strict"
import { chmod, mkdtemp, readdir, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { start, testOptions, upload } from "./review62-serve-helpers.ts"

const posix = { ...testOptions, skip: testOptions.skip || (process.platform === "win32" && "POSIX file modes") }

async function modes(dir: string) {
  const names = (await readdir(dir)).filter(name => name.startsWith("jobs.sqlite"))
  return Object.fromEntries(await Promise.all(names.map(async name => [name, (await stat(join(dir, name))).mode & 0o777])))
}

test("the job database and its WAL are private to the service account", posix, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kordoc-r62-"))
  await chmod(dir, 0o755)
  let server = await start(dir)
  try {
    assert.match(server.stderr(), /Warning: other users can open the service data directory/)
    const added = await upload(server.url + "/v1/jobs", "z", { headers: { "idempotency-key": "minwon-2026-1234" } })
    assert.equal(added.status, 202)
    await added.body?.cancel()
    const first = await modes(dir)
    assert.ok(first["jobs.sqlite-wal"] !== undefined, JSON.stringify(first))
    for (const [name, mode] of Object.entries(first)) assert.equal(mode, 0o600, `${name} ${mode.toString(8)}`)
    await server.stop()

    // 예전 판이 0644 로 만든 파일도 시작할 때 0600 으로 좁힌다
    await chmod(join(dir, "jobs.sqlite"), 0o644)
    await chmod(dir, 0o700)
    server = await start(dir)
    assert.doesNotMatch(server.stderr(), /Warning/)
    for (const [name, mode] of Object.entries(await modes(dir))) assert.equal(mode, 0o600, `${name} ${mode.toString(8)}`)
  } finally {
    await server.stop()
    await rm(dir, { recursive: true, force: true })
  }
})
