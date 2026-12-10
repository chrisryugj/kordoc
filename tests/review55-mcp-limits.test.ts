/**
 * 55차 리뷰: MCP 도구가 취소·시간 상한·동시 실행 상한을 쓰지 않았다. 0.3초 만에 취소한 2,000쪽 PDF parse_document 가 CPU 9.6초를
 * 더 썼고(응답은 버려진다), 수식 OCR parse 4개를 함께 부르면 수식 모델이 4벌 올라갔다.
 * parse() 는 signal 옵션으로 쪽 사이에서 멈추고, MCP 무거운 도구는 차례(동시 2개)·시간 상한·취소 아래에서 돈다.
 */
import { test, after } from "node:test"
import assert from "node:assert/strict"
import { writeFile, link, truncate } from "node:fs/promises"
import { join } from "node:path"
import { parse, markdownToHwpx } from "../src/index.js"
import { heavyTool, runningTools, TOOL_CONCURRENCY, assertToolActive } from "../src/mcp/limits.js"
import { call, withRoot } from "./review46-mcp.js"
import { textPdf } from "./fixtures/sdk-docs.js"
import { budget } from "./time-budget.js"

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
// heavyTool 의 시간 상한(AbortSignal.timeout)은 루프를 붙잡지 않는다. 서버에선 표준 입력이 붙잡지만
// 시험에선 상한만 기다리는 동안 루프가 비어 Node 22 가 파일째 취소했다(CI test(22)). 시험 동안만 붙잡는다.
const keepAlive = setInterval(() => {}, 1_000)
after(() => clearInterval(keepAlive))
const ok =(text: string) => ({ content: [{ type: "text" as const, text }] })

/** 쪽마다 글줄이 많은 PDF(쪽마다 내용 스트림 따로): 파싱에 몇 초 걸린다 */
function longPdf(pages: number, lines = 40): Buffer {
  const body = (p: number) => Array.from({ length: lines }, (_, i) => `BT /F1 10 Tf 40 ${800 - i * 18} Td (Page ${p} line ${i + 1} alpha beta gamma delta ${i * 7} epsilon zeta) Tj ET`).join("\n")
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ...Array.from({ length: pages }, (_, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`,
      `<< /Length ${body(i + 1).length} >>\nstream\n${body(i + 1)}\nendstream`,
    ]).flat(),
  ]
  let out = "%PDF-1.4\n"
  const offsets: number[] = []
  objs.forEach((o, i) => { offsets.push(Buffer.byteLength(out, "latin1")); out += `${i + 1} 0 obj\n${o}\nendobj\n` })
  const xrefPos = Buffer.byteLength(out, "latin1")
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offsets.map(o => String(o).padStart(10, "0") + " 00000 n \n").join("")
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  return Buffer.from(out, "latin1")
}

/** 칸을 차지하고 기다리는 가짜 무거운 일 n 개: 돌려준 함수로 끝낸다 */
function holdSlots(n: number): () => Promise<void> {
  let open!: () => void
  const gate = new Promise<void>(r => { open = r })
  const jobs = Array.from({ length: n }, () => heavyTool(undefined, async () => { await gate; return ok("끝") }))
  return async () => { open(); await Promise.all(jobs) }
}

test("parse(): signal 을 쪽 사이에서 보고 취소되면 reason 으로 거부한다", async () => {
  const ac = new AbortController()
  let seen = 0
  const run = parse(textPdf(Array.from({ length: 400 }, () => [595, 842] as [number, number])), {
    signal: ac.signal,
    onProgress: () => { if (++seen === 3) ac.abort(new Error("그만")) },
  })
  await assert.rejects(run, /그만/)
  assert.equal(seen, 3, "취소 뒤에도 쪽을 더 읽었다")
})

test("parse(): 이미 취소된 signal 이면 파일을 읽기 전에 거부한다", async () => {
  await assert.rejects(parse("/없는/경로.hwpx", { signal: AbortSignal.abort(new Error("미리 취소")) }), /미리 취소/)
})

test("heavyTool: 동시에 도는 일은 TOOL_CONCURRENCY 개까지, 나머지는 차례를 기다린다", async () => {
  let now = 0, max = 0
  let open!: () => void
  const gate = new Promise<void>(r => { open = r })
  const jobs = Array.from({ length: TOOL_CONCURRENCY + 3 }, (_, i) => heavyTool(undefined, async () => {
    max = Math.max(max, ++now)
    await gate
    now--
    return ok(String(i))
  }))
  await sleep(20)
  assert.equal(runningTools(), TOOL_CONCURRENCY)
  open()
  const done = await Promise.all(jobs)
  assert.equal(max, TOOL_CONCURRENCY)
  assert.deepEqual(done.map(r => (r.content[0] as { text: string }).text), Array.from({ length: TOOL_CONCURRENCY + 3 }, (_, i) => String(i)))
  assert.equal(runningTools(), 0)
})

test("heavyTool: 차례를 기다리던 호출을 취소하면 돌리지 않고 바로 오류로 답한다", async () => {
  const release = holdSlots(TOOL_CONCURRENCY)
  const ac = new AbortController()
  let ran = false
  const queued = heavyTool({ signal: ac.signal }, async () => { ran = true; return ok("돌았다") })
  await sleep(20)
  ac.abort()
  const r = await queued
  assert.ok(r.isError && /취소/.test((r.content[0] as { text: string }).text))
  await release()
  assert.equal(ran, false)
  assert.equal(runningTools(), 0)
})

test("heavyTool: 시간 상한을 넘으면 오류로 답하고, 신호를 보지 않는 일은 끝날 때까지 칸을 차지하며 파일을 쓰지 않는다", async () => {
  let open!: () => void
  const gate = new Promise<void>(r => { open = r })
  let wrote: unknown = "안 감"
  const r = await heavyTool(undefined, async () => {
    await gate
    try { assertToolActive(); wrote = "썼다" } catch (e) { wrote = e }
    return ok("늦은 답")
  }, 50)
  assert.ok(r.isError && /시간 상한/.test((r.content[0] as { text: string }).text))
  assert.equal(runningTools(), 1)
  open()
  await sleep(20)
  assert.equal(runningTools(), 0)
  assert.ok(wrote instanceof Error && /파일을 쓰지 않습니다/.test(wrote.message), String(wrote))
})

test("parse_document: 취소하면 다음 쪽 사이에서 파싱을 멈추고 칸을 비운다", async () => {
  await withRoot(async root => {
    const pdf = join(root, "긴.pdf")
    await writeFile(pdf, longPdf(1500))
    const ac = new AbortController()
    const pending = call("parse_document", { file_path: pdf }, { signal: ac.signal })
    await sleep(300)
    const at = Date.now()
    ac.abort()
    const r = await pending
    assert.ok(r.isError && /취소/.test(r.text), r.text.slice(0, 120))
    while (runningTools() > 0 && Date.now() - at < 30_000) await sleep(10)
    const ms = Date.now() - at
    assert.ok(ms < budget(2000), `취소 뒤 ${ms}ms 동안 파싱이 계속 돌았다`)
  })
})

const PACK_SAMPLE = "# 견본 사업 추진계획\n\n일자리정책과장 : 김견본 ☎1111-1000 담당 : 이견본 ☎2222\n\n> 견본 사업을 체계적으로 추진하기 위한 계획을 수립하고자 함\n\n## 추진배경\n\n□ 견본 현황\n\nㅇ 견본 제도 시행에 따른 후속 조치 필요\n\n- 견본 지침 개정\n"

test("build_agency_pack: 같은 견본(같은 경로·하드 링크)은 한 번만 읽는다", async () => {
  await withRoot(async root => {
    const src = join(root, "견본.hwpx")
    await writeFile(src, Buffer.from(await markdownToHwpx(PACK_SAMPLE, { gongmun: { preset: "서울방침" } })))
    await link(src, join(root, "견본-링크.hwpx"))
    const r = await call("build_agency_pack", { sample_paths: [...Array(10).fill(src), join(root, "견본-링크.hwpx")], name: "시험시", output_path: join(root, "팩.kpack") })
    assert.ok(!r.isError, r.text.slice(0, 200))
    assert.match(r.text, /견본 1건 중 1번째/)
    assert.match(r.text, /같은 견본 파일 10건은 한 번만/)
  })
})

test("build_agency_pack: 견본 크기 합이 상한을 넘으면 읽기 전에 거절한다", async () => {
  await withRoot(async root => {
    const paths = [join(root, "큰1.hwpx"), join(root, "큰2.hwpx")]
    // 빈 자리만 있는(sparse) 파일: 디스크를 쓰지 않고 크기만 150MB
    for (const p of paths) { await writeFile(p, ""); await truncate(p, 150 * 1024 * 1024) }
    const rss = process.memoryUsage().rss
    const r = await call("build_agency_pack", { sample_paths: paths, name: "시험시", output_path: join(root, "팩.kpack") })
    assert.ok(r.isError && /크기 합/.test(r.text), r.text.slice(0, 200))
    assert.ok(process.memoryUsage().rss - rss < 100 * 1024 * 1024, "견본을 읽었다")
  })
})

test("무거운 도구는 차례를 지키고 가벼운 detect_format 은 기다리지 않는다", async () => {
  await withRoot(async root => {
    const src = join(root, "a.hwpx")
    await writeFile(src, Buffer.from(await markdownToHwpx("# 제목\n\n본문 문장입니다.\n")))
    const release = holdSlots(TOOL_CONCURRENCY)
    const light = await call("detect_format", { file_path: src })
    assert.ok(!light.isError, light.text)
    let done = false
    const heavy = call("parse_document", { file_path: src }).then(r => { done = true; return r })
    await sleep(150)
    assert.equal(done, false, "칸이 다 찼는데 parse_document 가 돌았다")
    await release()
    const r = await heavy
    assert.ok(!r.isError && /제목/.test(r.text), r.text.slice(0, 120))
  })
})
