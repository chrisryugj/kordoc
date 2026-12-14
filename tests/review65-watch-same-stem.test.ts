// 65차: watch -d 가 이름이 같고 확장자만 다른 두 문서(보고서.hwpx·보고서.pdf)의 결과를 같은 보고서.md 에 써서 먼저 끝난 쪽이 조용히 사라졌다
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { setTimeout as delay } from "node:timers/promises"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { createOutputNamer } from "../src/watch.js"
import { makeDocx, p } from "./review46-ooxml.js"

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))

for (const format of ["markdown", "json"]) {
  test(`watch -d: 이름이 같은 두 문서의 ${format} 결과가 모두 남는다`, { timeout: 30000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "kordoc-watch-stem-"))
    const input = join(root, "in"), output = join(root, "out")
    mkdirSync(input)
    const child = spawn(process.execPath, ["--import", "tsx", cli, "watch", input, "-d", output, "--format", format], {
      stdio: ["ignore", "ignore", "pipe"], env: { ...process.env, KORDOC_OFFLINE: "1" },
    })
    const exited = once(child, "exit")
    let logs = ""
    child.stderr.setEncoding("utf8").on("data", chunk => { logs += chunk })
    const waitFor = async (done: () => boolean) => {
      for (const end = Date.now() + 15000; !done() && child.exitCode === null && Date.now() < end;) await delay(50)
      assert.ok(done(), logs)
    }
    const ext = format === "json" ? ".json" : ".md"
    try {
      await waitFor(() => logs.includes("감시 시작"))
      await delay(300)
      writeFileSync(join(input, "보고서.hwpx"), Buffer.from(await markdownToHwpx("한글 원본 본문")))
      await waitFor(() => logs.split("→").length === 2)
      writeFileSync(join(input, "보고서.docx"), await makeDocx(p("워드 붙임 본문")))
      await waitFor(() => logs.split("→").length === 3)
      assert.deepEqual(readdirSync(output).map(f => f.normalize("NFC")).sort(), [`보고서.docx${ext}`, `보고서${ext}`].sort(), logs)
      assert.match(readFileSync(join(output, `보고서${ext}`), "utf8"), /한글 원본 본문/)
      assert.match(readFileSync(join(output, `보고서.docx${ext}`), "utf8"), /워드 붙임 본문/)
      assert.match(logs.normalize("NFC"), /보고서\.docx → 보고서\.docx\.(md|json) \(이름이 같은 다른 문서/)
    } finally {
      child.kill()
      await exited
      rmSync(root, { recursive: true, force: true })
    }
  })
}

test("createOutputNamer: 같은 입력은 늘 같은 이름, 대소문자·NFD 만 다른 이름과 겹친 새 이름도 갈라 쓴다", () => {
  const root = mkdtempSync(join(tmpdir(), "kordoc-watch-namer-"))
  try {
    const input = join(root, "in"), output = join(root, "out")
    mkdirSync(join(input, "하위"), { recursive: true })
    const name = createOutputNamer(input, output, ".md")
    const out = (f: string) => name(f).slice(output.length + 1)
    assert.equal(out("보고서.hwpx"), "보고서.md")
    assert.equal(out("보고서.pdf"), "보고서.pdf.md")
    assert.equal(out("보고서.hwpx"), "보고서.md")
    assert.equal(out("보고서.pdf.hwpx"), "보고서.pdf.hwpx.md") // 보고서.pdf.md 는 이미 다른 문서의 결과다
    assert.equal(out("보고서.docx".normalize("NFD")), "보고서.docx.md".normalize("NFD"))
    assert.equal(out("Report.hwpx"), "Report.md")
    assert.equal(out("report.pdf"), "report.pdf.md")
    assert.equal(out("REPORT.pdf"), "REPORT.pdf_2.md")
    assert.equal(out(join("하위", "보고서.pdf")), join("하위", "보고서.md"))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("createOutputNamer: 감시를 다시 시작해도 다른 문서의 결과를 덮지 않고, 앞서 쓰던 이름을 그대로 쓴다", () => {
  const root = mkdtempSync(join(tmpdir(), "kordoc-watch-restart-"))
  try {
    const input = join(root, "in"), output = join(root, "out")
    mkdirSync(input); mkdirSync(output)
    for (const f of ["보고서.hwpx", "보고서.pdf", "혼자.hwpx"]) writeFileSync(join(input, f), "x")
    for (const f of ["보고서.md", "혼자.md"]) writeFileSync(join(output, f), "앞 실행의 결과")
    // 보고서.md 가 어느 문서의 결과인지 모르면 확장자를 넣은 이름으로
    assert.equal(createOutputNamer(input, output, ".md")("보고서.pdf"), join(output, "보고서.pdf.md"))
    assert.equal(createOutputNamer(input, output, ".md")("혼자.hwpx"), join(output, "혼자.md"))
    writeFileSync(join(output, "보고서.pdf.md"), "앞 실행의 결과")
    assert.equal(createOutputNamer(input, output, ".md")("보고서.pdf"), join(output, "보고서.pdf.md"))
    assert.equal(createOutputNamer(input, output, ".md")("보고서.hwpx"), join(output, "보고서.md"))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("createOutputNamer: 정규화(NFD·NFC)나 대소문자만 바꿔 다시 저장한 같은 문서는 제 결과를 갱신한다", () => {
  const root = mkdtempSync(join(tmpdir(), "kordoc-watch-renorm-"))
  try {
    const input = join(root, "in"), output = join(root, "out")
    mkdirSync(input)
    const name = createOutputNamer(input, output, ".md")
    for (const [before, after] of [["보고서.hwpx".normalize("NFD"), "보고서.hwpx"], ["Report.hwpx", "report.hwpx"]]) {
      writeFileSync(join(input, before), "첫 판")
      const first = name(before)
      rmSync(join(input, before))
      writeFileSync(join(input, after), "고친 판")
      // 두 이름을 가르는 파일 시스템(Linux)에서는 다른 문서다: 앞 문서의 결과를 덮지 않는다
      assert.equal(name(after), existsSync(join(input, before)) ? first : join(output, after + ".md"))
    }
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test("createOutputNamer: 변환하는 사이 감시 폴더의 하위 폴더가 치워져도 결과 이름을 낸다", () => {
  const root = mkdtempSync(join(tmpdir(), "kordoc-watch-moved-"))
  try {
    const input = join(root, "in"), output = join(root, "out")
    mkdirSync(input); mkdirSync(join(output, "하위"), { recursive: true })
    writeFileSync(join(output, "하위", "보고서.md"), "앞 실행의 결과")
    assert.equal(createOutputNamer(input, output, ".md")(join("하위", "보고서.hwpx")), join(output, "하위", "보고서.hwpx.md"))
  } finally { rmSync(root, { recursive: true, force: true }) }
})
