import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { cellFixture } from "./fixtures/cell.js"

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))

function run(file: string, ...args: string[]) {
  const path = fileURLToPath(new URL("./fixtures/" + file, import.meta.url))
  const result = spawnSync(process.execPath, ["--import", "tsx", cli, path, ...args], { encoding: "utf8", timeout: 60_000 })
  assert.equal(result.status, 0, result.stderr)
  return result
}

test("Cell8 변환에서 -o로 지정한 다른 .cell 장부를 덮어쓰지 않는다", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-cell-output-"))
  const input = cellFixture("ledger")
  const ledger = cellFixture("partial")
  try {
    for (const ext of [".cell", ".CELL"]) {
      const output = join(dir, "other" + ext)
      copyFileSync(ledger, output)
      const result = spawnSync(process.execPath, ["--import", "tsx", cli, input, "-o", output], { encoding: "utf8", timeout: 60_000 })
      assert.equal(result.status, 1, result.stderr)
      assert.ok(result.stderr.includes(`-o 확장자(${ext})`))
      assert.deepEqual(readFileSync(output), readFileSync(ledger))
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("Cell8 청크는 JSON 배열을 유지하고 부분 파싱 경고만 stderr에 보낸다", () => {
  const args = ["cell/partial-native.cell", "--format", "chunks"] as const
  const chunks = run(...args)
  assert.ok(Array.isArray(JSON.parse(chunks.stdout)))
  assert.match(chunks.stdout, /#N\/A/)
  assert.match(chunks.stderr, /partial-native\.cell: .*\(PARTIAL_PARSE\)/)

  const silent = run(...args, "--silent")
  assert.equal(silent.stderr, "")
  assert.equal(silent.stdout, chunks.stdout)
})

test("Cell8 시트 범위를 벗어나면 빈 청크 배열의 이유를 알리고 JSON은 warnings에만 싣는다", () => {
  const args = ["cell/ledger-native.cell", "--pages", "3", "--format"] as const
  const chunks = run(...args, "chunks")
  assert.deepEqual(JSON.parse(chunks.stdout), [])
  assert.match(chunks.stderr, /겹치지 않습니다 \(PARTIAL_PARSE\)/)

  const json = run(...args, "json")
  assert.doesNotMatch(json.stderr, /PARTIAL_PARSE/)
  assert.ok(JSON.parse(json.stdout).warnings.some((w: { message: string }) => w.message.includes("겹치지 않습니다")))
})

test("기존 형식의 청크는 쪽 범위를 벗어나도 stderr에 경고를 추가하지 않는다", () => {
  const chunks = run("xls/budget.xls", "--pages", "999", "--format", "chunks")
  assert.deepEqual(JSON.parse(chunks.stdout), [])
  assert.doesNotMatch(chunks.stderr, /PARTIAL_PARSE|⚠️/)
})

test("Cell8 병렬 청크 변환도 범위 경고를 표시하되 --silent와 기존 XLS는 그대로 둔다", () => {
  const out = mkdtempSync(join(tmpdir(), "kordoc-cell-batch-"))
  const xls = fileURLToPath(new URL("./fixtures/xls/budget.xls", import.meta.url))
  const args = ["cell/ledger-native.cell", xls, "--jobs", "2", "--format", "chunks", "-d", out, "--pages", "999"] as const
  try {
    const batch = run(...args)
    assert.equal(batch.stdout, "")
    assert.deepEqual(JSON.parse(readFileSync(join(out, "ledger-native.chunks.json"), "utf8")), [])
    assert.match(batch.stderr, /ledger-native\.cell: .*겹치지 않습니다 \(PARTIAL_PARSE\)/)
    assert.doesNotMatch(batch.stderr, /budget\.xls: .*PARTIAL_PARSE/)
    assert.equal(run(...args, "--silent").stderr, "")
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
})

test("Cell8의 빈 --pages는 숨긴 시트를 포함한 전체 데이터를 반환하지 않는다", () => {
  const result = run("cell/ledger-native.cell", "--pages", "", "--format", "json")
  const json = JSON.parse(result.stdout)
  assert.equal(json.pageCount, 2)
  assert.equal(json.markdown, "")
  assert.deepEqual(json.blocks, [])
  assert.ok(json.warnings.some((w: { message: string }) => w.message.includes("겹치지 않습니다")))
})

test("XLS·NXL 병렬 변환에서도 빈 --pages는 빈 결과와 경고를 낸다", t => {
  const out = mkdtempSync(join(tmpdir(), "kordoc-nxl-batch-"))
  t.after(() => rmSync(out, { recursive: true, force: true }))
  const xls = fileURLToPath(new URL("./fixtures/xls/budget.xls", import.meta.url))
  run("cell/mixed-nexcel.nxl", xls, "--jobs", "2", "--format", "json", "-d", out, "--pages", "")
  for (const name of ["budget", "mixed-nexcel"]) {
    const json = JSON.parse(readFileSync(join(out, name + ".json"), "utf8"))
    assert.equal(json.markdown, "")
    assert.deepEqual(json.blocks, [])
    assert.ok(json.warnings.some((w: { message: string }) => w.message.includes("겹치지 않습니다")))
  }
})

test("Cell8 감시 변환에서 빈 마크다운이 나온 이유를 기록한다", () => checkWatchedSelection("3"))
test("감시 변환의 빈 --pages는 Cell8·XLS·NXL 모두 빈 선택으로 적용한다", () => checkWatchedSelection(""))
test("Cell8 감시 변환에서 빈 청크의 이유는 --silent 없이만 기록한다", async () => {
  await checkWatchedSelection("3", "chunks")
  await checkWatchedSelection("3", "chunks", true)
})
test("Cell8 감시 변환에서 JSON 경고는 파일에만 담는다", () => checkWatchedSelection("3", "json"))

async function checkWatchedSelection(pages: string, format: "markdown" | "chunks" | "json" = "markdown", silent = false) {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-cell-watch-"))
  const input = join(dir, "input"), output = join(dir, "output")
  mkdirSync(input)
  const args = ["--import", "tsx", cli, "watch", input, "-d", output, "--pages", pages]
  if (format !== "markdown") args.push("--format", format)
  if (silent) args.push("--silent")
  const child = spawn(process.execPath, args, {
    stdio: ["ignore", "ignore", "pipe"],
    env: { ...process.env, KORDOC_OFFLINE: "1" },
  })
  const closed = once(child, "close")
  let logs = ""
  child.stderr.setEncoding("utf8").on("data", data => { logs += data })
  const wait = async (ready: () => boolean) => {
    const end = Date.now() + 30_000
    while (!ready() && child.exitCode === null && Date.now() < end) await delay(50)
    assert.ok(ready(), logs)
  }
  try {
    await wait(() => existsSync(output))
    await delay(100)
    copyFileSync(cellFixture("ledger"), join(input, "ledger.cell"))
    if (pages === "") {
      copyFileSync(new URL("./fixtures/xls/budget.xls", import.meta.url), join(input, "budget.xls"))
      copyFileSync(new URL("./fixtures/cell/mixed-nexcel.nxl", import.meta.url), join(input, "mixed.nxl"))
      await wait(() => logs.includes("완료: budget.xls") && logs.includes("완료: mixed.nxl"))
      assert.equal(readFileSync(join(output, "budget.md"), "utf8"), "")
      assert.equal(readFileSync(join(output, "mixed.md"), "utf8"), "")
    }
    const path = join(output, format === "markdown" ? "ledger.md" : format === "chunks" ? "ledger.chunks.json" : "ledger.json")
    await wait(() => silent ? existsSync(path) : logs.includes("완료: ledger.cell"))
    const content = readFileSync(path, "utf8")
    if (format === "markdown") assert.equal(content, "")
    if (format === "chunks") assert.deepEqual(JSON.parse(content), [])
    if (format === "json") {
      assert.ok(JSON.parse(content).warnings.some((w: { code: string }) => w.code === "PARTIAL_PARSE"))
      assert.doesNotMatch(logs, /PARTIAL_PARSE/)
    } else if (silent) assert.equal(logs, "")
    else assert.match(logs, /ledger\.cell: .*겹치지 않습니다 \(PARTIAL_PARSE\)/)
  } finally {
    child.kill()
    await closed
    rmSync(dir, { recursive: true, force: true })
  }
}
