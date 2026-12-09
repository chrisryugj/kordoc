/**
 * 52차 리뷰 재현(CLI --jobs): 작업 프로세스 하나가 죽으면(큰 HWPX 2 + 작은 4, 작업 프로세스 힙 128MB → SIGABRT) 일괄 전체가
 * exit 1 로 멈춰 .md 가 하나도 안 나왔다. 그 파일만 실패 JSON 으로 적고 새 작업 프로세스로 남은 파일을 계속 변환한다.
 */
import { it, after } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/index.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const dir = mkdtempSync(join(tmpdir(), "kordoc-r52-jobs-"))
after(() => rmSync(dir, { recursive: true, force: true }))

/** 문단 40만 개짜리 HWPX: 구역 XML 만 수십 MB 라 힙 128MB 작업 프로세스가 메모리 부족으로 죽는다 */
async function bigHwpx(): Promise<Buffer> {
  const NS = `xmlns:hs="http://www.hancom.co.kr/hwpml/2011/section" xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"`
  const zip = new JSZip()
  zip.file("mimetype", "application/hwp+zip", { compression: "STORE" })
  zip.file("Contents/section0.xml", `<?xml version="1.0" encoding="UTF-8"?><hs:sec ${NS}>` + Array.from({ length: 400000 }, (_, i) =>
    `<hp:p id="0" paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${i}번째 문단 본문 가나다라마바사 ABCDEFGHIJ</hp:t></hp:run></hp:p>`).join("") + "</hs:sec>")
  return zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE" })
}

it("C4 --jobs: 작업 프로세스가 죽은 파일만 실패로 적고 남은 파일은 새 작업 프로세스로 변환한다", async () => {
  const out = join(dir, "out")
  mkdirSync(out)
  const big = await bigHwpx()
  const files = ["a-big1.hwpx", "b-big2.hwpx"].map(n => { writeFileSync(join(dir, n), big); return join(dir, n) })
  for (let i = 1; i <= 4; i++) {
    const f = join(dir, `c-small${i}.hwpx`)
    writeFileSync(f, Buffer.from(await markdownToHwpx(`# 작은 문서 ${i}\n\n본문`)))
    files.push(f)
  }
  const r = spawnSync(process.execPath, ["--import", "tsx", CLI, ...files, "--jobs", "2", "-d", out], {
    encoding: "utf8", timeout: 240000, env: { ...process.env, NODE_OPTIONS: "--max-old-space-size=128" },
  })
  const made = readdirSync(out).filter(n => n.endsWith(".md")).sort()
  assert.deepEqual(made, ["c-small1.md", "c-small2.md", "c-small3.md", "c-small4.md"], `exit=${r.status} ${r.stderr.split("\n").filter(l => /ERROR|exited/.test(l)).join(" ")}`)
  assert.equal(r.status, 1, "죽은 파일이 있으면 종료 코드는 실패")
  // 죽은 파일마다 실패 계약(#69) JSON 한 덩이: success:false·file·code
  const failures = r.stdout.split(/\n(?=\{)/).filter(Boolean).map(t => JSON.parse(t))
  assert.deepEqual(failures.map(f => f.file).sort(), ["a-big1.hwpx", "b-big2.hwpx"])
  for (const f of failures) {
    assert.equal(f.success, false)
    assert.equal(typeof f.code, "string")
  }
  assert.match(r.stderr, /a-big1\.hwpx: 변환 작업 프로세스가 비정상 종료했습니다/)
})
