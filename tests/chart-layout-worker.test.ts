/**
 * chartImages 의 rhwp 문서 조판은 worker 스레드에서 돈다(src/render/chart-layout.ts). 동기 wasm 이라 같은 스레드에서는 큰 문서를
 * 조판하는 동안 이벤트 루프가 멈추고 시간 상한도 걸 수 없었다. 시간·메모리 상한을 넘으면 차트 그림만 접고(SKIPPED_IMAGE) 본문은 그대로 낸다
 */
import assert from "node:assert/strict"
import { getEventListeners, once } from "node:events"
import { readFileSync } from "node:fs"
import { afterEach, test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import type { Worker } from "node:worker_threads"
import JSZip from "jszip"
import { parse } from "../src/index.js"
import { loadRhwp } from "../src/hwpx/rhwp.js"
import { loadSharp } from "../src/image/webp.js"
import { ChartLayoutBatch } from "../src/render/chart-batch.js"
import { ChartLayoutStopped, chartLayoutTesting, openChartLayout } from "../src/render/chart-layout.js"
import { budget } from "./time-budget.js"

const dependencies = { skip: !(await loadRhwp()) || !(await loadSharp()) }
const legacy = readFileSync(new URL("./fixtures/chart-hwp5/legacy-show.hwp", import.meta.url))
const oleControl = readFileSync(new URL("./fixtures/hwpx-chart-render/ole-control.hwpx", import.meta.url))
const fake = (name: string) => ({ url: pathToFileURL(new URL(`./fixtures/chart-layout/${name}.mjs`, import.meta.url).pathname).href })
const chartPngs = (r: Awaited<ReturnType<typeof parse>>) =>
  r.success ? (r.images ?? []).filter(image => image.filename.startsWith("image_chart_")).map(image => Buffer.from(image.data)) : []
const skipped = (r: Awaited<ReturnType<typeof parse>>) => (r.warnings ?? []).filter(w => w.code === "SKIPPED_IMAGE").map(w => w.message)

afterEach(() => {
  chartLayoutTesting.assets = undefined
  chartLayoutTesting.timeoutMs = undefined
  chartLayoutTesting.noWorker = undefined
})

/** 차트 OLE 하나 + 줄 캐시 없는 긴 본문: rhwp 가 문서 전체를 조판해야 한다 */
async function longOleDocument(paragraphs: number): Promise<Buffer> {
  const zip = await JSZip.loadAsync(oleControl)
  const section = await zip.file("Contents/section0.xml")!.async("text")
  const para = '<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>긴 본문 문단입니다. 차트 조판 시간을 재려고 여러 줄로 흘러가도록 충분히 길게 씁니다. 가나다라마바사아자차카타파하.</hp:t></hp:run></hp:p>'
  zip.file("Contents/section0.xml", section
    .replace(/<hp:switch>[\s\S]*?<hp:default>([\s\S]*?)<\/hp:default><\/hp:switch>/, "$1")
    .replace("</hs:sec>", para.repeat(paragraphs) + "</hs:sec>"))
  zip.remove("Chart/chart1.xml")
  return zip.generateAsync({ type: "nodebuffer" })
}

/** parse 하는 동안 타이머가 돌지 못한 가장 긴 시간(ms)과 결과 */
async function maxStall(input: Buffer): Promise<{ gap: number; result: Awaited<ReturnType<typeof parse>> }> {
  let gap = 0, last = performance.now()
  const tick = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now }, 5)
  // 줄 캐시 없는 문서를 다시 짜는 쪽 세기(reflowPages 기본)도 이 스레드에서 렌더러를 돌린다: 차트 조판만 재려고 끈다
  const result = await parse(input, { chartImages: true, reflowPages: false })
  clearInterval(tick)
  return { gap, result }
}

test("chart layout does not stall the event loop while rhwp lays out a long document", dependencies, async () => {
  const input = await longOleDocument(6000)
  // 같은 스레드 조판과 견준다. 본문 파싱도 이 스레드에서 돌아 절대 ms 상한은 부하에 따라 흔들린다(게시 시험 343ms)
  chartLayoutTesting.noWorker = true
  const same = await maxStall(input)
  chartLayoutTesting.noWorker = undefined
  const worker = await maxStall(input)
  assert.equal(chartPngs(same.result).length, 1)
  assert.equal(chartPngs(worker.result).length, 1)
  // 고치기 전(같은 스레드): 문서 조판 한 번에 1초 넘게 타이머가 돌지 못했다. worker 는 조판 시간이 빠진다
  assert.ok(worker.gap < same.gap / 2, `이벤트 루프 최대 지연 worker ${Math.round(worker.gap)}ms, 같은 스레드 ${Math.round(same.gap)}ms`)
})

test("an endless layout stops at the time limit and the body is still parsed", dependencies, async () => {
  const plain = await parse(legacy)
  assert.ok(plain.success)
  chartLayoutTesting.assets = fake("endless-rhwp")
  chartLayoutTesting.timeoutMs = 300
  const t0 = performance.now()
  const result = await parse(legacy, { chartImages: true })
  const elapsed = performance.now() - t0
  assert.ok(result.success)
  assert.equal(result.markdown, plain.markdown)
  assert.equal(chartPngs(result).length, 0)
  assert.ok(skipped(result).some(m => /시간 상한\(1초\)을 넘어 남은 차트 그림을 생략/.test(m)), JSON.stringify(skipped(result)))
  assert.ok(elapsed < budget(5000), `${Math.round(elapsed)}ms`)
})

test("a layout past the wasm memory limit stops with a warning", dependencies, async () => {
  chartLayoutTesting.assets = fake("huge-memory-rhwp")
  const result = await parse(legacy, { chartImages: true })
  assert.ok(result.success)
  assert.equal(chartPngs(result).length, 0)
  assert.ok(skipped(result).some(m => /메모리 상한\(1536MB\)을 넘어/.test(m)), JSON.stringify(skipped(result)))
})

test("a cancelled parse ends the layout thread instead of waiting for it", dependencies, async () => {
  chartLayoutTesting.assets = fake("endless-rhwp")
  const ac = new AbortController()
  setTimeout(() => ac.abort(new Error("멈춤")), 200)
  const t0 = performance.now()
  await assert.rejects(parse(legacy, { chartImages: true, signal: ac.signal }), /멈춤/)
  assert.ok(performance.now() - t0 < budget(5000))
})

test("without worker threads the same charts are drawn on the calling thread", dependencies, async () => {
  const viaWorker = chartPngs(await parse(legacy, { chartImages: true }))
  chartLayoutTesting.noWorker = true
  const opened = chartLayoutTesting.opened
  const sameThread = chartPngs(await parse(legacy, { chartImages: true }))
  assert.ok(chartLayoutTesting.opened > opened)
  assert.ok(viaWorker.length > 0)
  assert.deepEqual(sameThread, viaWorker)
})

test("serial CLI batches reuse one worker and preserve standalone HWP and HWPX results", dependencies, async t => {
  const { convertFiles } = await import("../src/cli/convert.js")
  const hwp = fileURLToPath(new URL("./fixtures/chart-hwp5/legacy-show.hwp", import.meta.url))
  const hwpx = fileURLToPath(new URL("./fixtures/hwpx-chart-render/ole-control.hwpx", import.meta.url))
  const workers: Worker[] = []
  const track = (worker: Worker) => { workers.push(worker) }
  process.on("worker", track)
  t.after(() => {
    process.off("worker", track)
    for (const worker of workers) if (worker.threadId !== -1) void worker.terminate()
  })

  const convert = async (files: string[], chartImages = true) => {
    const output: string[] = []
    assert.ok(await convertFiles(files, { chartImages, silent: true, format: "json" }, text => { output.push(text) }))
    return output
  }
  await convert([hwp, hwpx], false)
  assert.equal(workers.length, 0)
  const batch = await convert([hwp, hwpx, hwp])
  assert.equal(workers.length, 1)
  if (workers[0].threadId !== -1) await once(workers[0], "exit", { signal: AbortSignal.timeout(budget(5000)) })
  for (const text of batch) assert.match(text, /image_chart_1_1.png/)
  const [first] = await convert([hwp])
  const [second] = await convert([hwpx])
  assert.equal(workers.length, 3)
  assert.deepEqual(batch, [first, second, first])
})

test("each reused worker gets a new deadline and abort listener, and a stopped worker is replaced", async t => {
  chartLayoutTesting.assets = fake("batch-rhwp")
  const batch = new ChartLayoutBatch()
  t.after(() => batch.close())
  const first = new AbortController()
  const engine = (await openChartLayout(1, first.signal, batch))!
  const doc = await engine.open(Buffer.from("ok"))
  const id = await doc.pageCount()
  await doc.free()
  engine.close()
  assert.equal(getEventListeners(first.signal, "abort").length, 0)

  const second = new AbortController()
  const next = (await openChartLayout(1, second.signal, batch))!
  first.abort()
  await assert.rejects(doc.pageCount(), ChartLayoutStopped)
  const reused = await next.open(Buffer.from("ok"))
  assert.equal(await reused.pageCount(), id)
  second.abort()
  await assert.rejects(reused.pageCount(), /취소/)
  next.close()

  const fresh = (await openChartLayout(1, undefined, batch))!
  const healthy = await fresh.open(Buffer.from("ok"))
  const freshId = await healthy.pageCount()
  assert.notEqual(freshId, id)
  await healthy.free()
  fresh.close()
  chartLayoutTesting.timeoutMs = 300
  const limited = (await openChartLayout(1, undefined, batch))!
  const hanging = await limited.open(Buffer.from("hang"))
  await assert.rejects(hanging.pageCount(), /시간 상한/)
  limited.close()

  chartLayoutTesting.timeoutMs = undefined
  const recovered = (await openChartLayout(1, undefined, batch))!
  const last = await recovered.open(Buffer.from("ok"))
  assert.notEqual(await last.pageCount(), freshId)
  await last.free()
  recovered.close()
})

test("a batch discards the worker after a failed call, failed free or missing free", async t => {
  chartLayoutTesting.assets = fake("batch-rhwp")
  const batch = new ChartLayoutBatch()
  t.after(() => batch.close())
  const run = async (action: string) => {
    const engine = (await openChartLayout(1, undefined, batch))!
    try {
      const doc = await engine.open(Buffer.from(action))
      try {
        return await doc.pageCount()
      } finally {
        if (action !== "unclosed") await doc.free()
      }
    } finally {
      engine.close()
    }
  }
  const initial = await run("ok")
  await assert.rejects(run("error"), /layout failed/)
  const leaked = await run("leak")
  const unclosed = await run("unclosed")
  const last = await run("ok")
  assert.equal(new Set([initial, leaked, unclosed, last]).size, 4)
})
