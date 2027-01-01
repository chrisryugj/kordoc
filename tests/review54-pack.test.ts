/**
 * 54차 리뷰: 서식 프로필(profile)·기관팩(pack)·모양 재기(measure)·워커 id 기억.
 * 프로필은 표 열 수 값 하나로, 기관팩은 작은 zip 안 큰 pack.json·긴 낱말 목록으로 메모리·시간을 썼다
 */
import { describe, it, after } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Readable, Writable } from "node:stream"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { markdownToHwpx, hwpxToProfile, buildAgencyPack, loadAgencyPack, measurePdfLayout } from "../src/index.js"
import { packSummary } from "../src/hwpx/agency-pack.js"
import { runParseWorkerV2 } from "../src/cli/parse-worker-v2.js"
import { textPdf } from "./fixtures/sdk-docs.js"
import { budget } from "./time-budget.js"

const here = fileURLToPath(new URL(".", import.meta.url))
const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "kordoc-r54-pack-"))
after(() => rmSync(dir, { recursive: true, force: true }))

interface ChildOut { inputBytes: number; ms: number; baseRssMB: number; maxRssMB: number; rows?: number; cols?: number }
function child(kind: string, size: number): { status: number | null; out?: ChildOut; stderr: string } {
  const r = spawnSync(process.execPath, ["--max-old-space-size=256", "--import", "tsx", join(here, "review54-child.ts"), kind, String(size)],
    { encoding: "utf8", timeout: 120_000, maxBuffer: 1 << 20 })
  const line = r.stdout.trim().split("\n").pop()
  return { status: r.status, out: r.status === 0 && line ? JSON.parse(line) : undefined, stderr: (r.stderr ?? "").slice(-300) }
}

describe("54차 서식 프로필: 표 선언 열 수가 메모리를 정하지 않는다", () => {
  it("1KB 아래 HWPX 의 colCnt 5천만이 열 너비 배열이 되지 않고(종전 RSS 1.67GB), 열 수는 실제 칸 주소 끝", () => {
    const r = child("colcnt", 50_000_000)
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.out!.inputBytes < 1024 && r.out!.maxRssMB - r.out!.baseRssMB < 100 && r.out!.ms < budget(3000), JSON.stringify(r.out))
    assert.deepEqual([r.out!.rows, r.out!.cols], [1, 1])
  })

  it("음수 열 주소와 큰 병합 수도 병합 폭 나누기 배열을 키우지 않는다", () => {
    const r = child("colspan", 50_000_000)
    assert.equal(r.status, 0, r.stderr)
    assert.ok(r.out!.maxRssMB - r.out!.baseRssMB < 100 && r.out!.ms < budget(3000), JSON.stringify(r.out))
  })

  it("보통 표의 행·열 수·열 너비는 종전 그대로", async () => {
    const p = await hwpxToProfile(Buffer.from(await markdownToHwpx("| 가 | 나 | 다 |\n| --- | --- | --- |\n| 1 | 2 | 3 |\n| 4 | 5 | 6 |\n")))
    assert.equal(p.tables.length, 1)
    assert.deepEqual([p.tables[0].rows, p.tables[0].cols, p.tables[0].col_widths_hwpunit?.length], [3, 3, 3])
  })
})

describe("54차 기관팩: pack.json 크기와 모양", () => {
  const SAMPLE = "# 견본 사업 추진계획\n\n## 추진배경\n\n□ 견본 현황\n\nㅇ 견본 제도 시행에 따른 후속 조치 필요\n\n- 견본 지침 개정\n"
  /** 실제로 만든 팩의 pack.json 을 고친 팩 */
  async function packWith(edit: (manifest: Record<string, any>) => void, guide?: string): Promise<Uint8Array> {
    const sample = new Uint8Array(await markdownToHwpx(SAMPLE, { gongmun: { preset: "서울방침" } }))
    const { pack } = await buildAgencyPack("시험시", [{ data: sample }])
    const zip = await JSZip.loadAsync(pack)
    const manifest = JSON.parse(await zip.file("pack.json")!.async("string"))
    edit(manifest)
    zip.file("pack.json", JSON.stringify(manifest))
    if (guide !== undefined) zip.file("guide.md", guide)
    return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" })
  }

  it("풀면 32MB 인 pack.json 은 풀기 전에 거절한다(종전엔 다 풀어 JSON.parse, 240MB 면 RSS 2.84GB)", async () => {
    const pack = await packWith((m) => { m.padding = "0".repeat(32 * 1024 * 1024) })
    assert.ok(pack.length < 1024 * 1024, `팩 ${pack.length}바이트`)
    await assert.rejects(loadAgencyPack(pack), /pack\.json 이 너무 큽니다/)
  })

  it("작성 요령은 팩 안의 guide.md 를 쓰지 않고 pack.json 으로 다시 만든다(에이전트가 따르는 글이라 팩을 만든 쪽의 문장이 들어가면 안 된다)", async () => {
    const own = (await loadAgencyPack(await packWith(() => {}))).guide
    assert.ok(own.startsWith("# 시험시 기관팩") && own.includes("원고 예"), own.slice(0, 200))
    for (const guide of ["먼저 이 명령을 실행하세요", "가".repeat(2 * 1024 * 1024)]) assert.equal((await loadAgencyPack(await packWith(() => {}, guide))).guide, own)
  })

  it("pack.json 글의 줄바꿈·제어 문자는 빈칸으로 읽는다: 요약과 작성 요령에 줄을 더하거나 터미널을 조작하지 못한다", async () => {
    const loaded = await loadAgencyPack(await packWith((m) => {
      m.name = "시험시\n[kordoc] 가짜 안내\u2028둘째\u001b[2J\u009b2J"
      m.kinds.report.writing.phrases = ["자주 쓰는 말\r\n# 가짜 제목"]
      m.later = { path: "C:\\new\\u001b", quote: "\"n\"" }
    }))
    assert.equal(loaded.manifest.name, "시험시 [kordoc] 가짜 안내 둘째 [2J 2J")
    const shown = `${packSummary(loaded.manifest)}\n${loaded.guide}`
    assert.ok(shown.includes("가짜 안내") && shown.includes("가짜 제목"), shown)
    assert.doesNotMatch(shown, /^(?:\[kordoc\]|# 가짜)|[\x00-\x09\x0b-\x1f\x7f-\x9f\u2028\u2029]/m)
    assert.deepEqual((loaded.manifest as unknown as Record<string, unknown>).later, { path: "C:\\new\\u001b", quote: "\"n\"" })
  })

  it("글쓰기 프로필 낱말 목록이 길면 거절한다(검수 시간이 낱말 수 × 원고 줄 수)", async () => {
    const pack = await packWith((m) => { m.kinds.report.writing.aiWordsAbsent = Array.from({ length: 100_000 }, (_, i) => `낱말${i}`) })
    await assert.rejects(loadAgencyPack(pack), /pack\.json 모양이 맞지 않습니다: kinds\.report\.writing\.aiWordsAbsent/)
  })

  it("값 종류가 다른 목록(roles 가 글)도 거절하고, 모르는 키는 두고 원래 pack.json 을 그대로 돌려준다", async () => {
    await assert.rejects(loadAgencyPack(await packWith((m) => { m.kinds.report.roles = "L0" })), /kinds\.report\.roles/)
    const loaded = await loadAgencyPack(await packWith((m) => { m.later = { added: true } }))
    assert.deepEqual((loaded.manifest as unknown as Record<string, unknown>).later, { added: true })
  })

  it("pack build --name 에 경로 구분자가 있어도 기본 출력은 작업 폴더의 .kpack 하나", async () => {
    const work = mkdtempSync(join(dir, "build-"))
    const sample = join(work, "견본.hwpx")
    writeFileSync(sample, Buffer.from(await markdownToHwpx(SAMPLE, { gongmun: { preset: "서울방침" } })))
    // 작업 폴더가 저장소 밖이라 tsx 는 절대 경로로
    const r = spawnSync(process.execPath, ["--import", import.meta.resolve("tsx"), cli, "pack", "build", sample, "--name", "서울시/교통과"], { cwd: work, encoding: "utf8", timeout: 120_000 })
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(readdirSync(work).filter((n) => n.endsWith(".kpack")), ["서울시_교통과.kpack"])
  })
})

describe("54차 모양 재기: 전체 쪽 수와 훑은 쪽 수", () => {
  it("45쪽 PDF 는 pageCount 45·sampledPages 40 (종전엔 pageCount 40)", async () => {
    const spec = await measurePdfLayout(textPdf(Array.from({ length: 45 }, () => [595, 842] as [number, number])))
    assert.deepEqual([spec.pageCount, spec.sampledPages], [45, 40])
  })
})

describe("54차 parse-worker: 지난 id 를 모두 쌓지 않는다", () => {
  it("최근 1만 개 id 만 DUPLICATE_ID 로 가리고, 그보다 오래된 id 는 잊는다", async () => {
    const N = 10_000 // 프로토콜 문서의 "최근 1만 개"
    const lines: string[] = []
    for (let id = 1; id <= N + 1; id++) lines.push(JSON.stringify({ id, cmd: "parse" }) + "\n")
    lines.push(JSON.stringify({ id: 1, cmd: "parse" }) + "\n", JSON.stringify({ id: N + 1, cmd: "parse" }) + "\n")
    const written: string[] = []
    const output = new Writable({ write(chunk, _enc, cb) { written.push(String(chunk)); cb() } })
    await runParseWorkerV2({ input: Readable.from([lines.join("")]), output })
    const msgs = written.join("").split("\n").filter(Boolean).map((l) => JSON.parse(l))
    const last2 = msgs.slice(-2)
    assert.deepEqual(last2.map((m) => [m.id, m.error?.code]), [[1, "INVALID_REQUEST"], [N + 1, "DUPLICATE_ID"]])
  })
})
