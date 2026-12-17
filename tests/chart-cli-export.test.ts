import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { test } from "node:test"
import { fileURLToPath, pathToFileURL } from "node:url"
import JSZip from "jszip"
import { markdownToHwpx } from "../src/hwpx/generator.js"
import { budget } from "./time-budget.js"

const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const chartMarkdown = [
  "```chart", "type: column", "cat: 1분기, 2분기", "예산: 100, 120", "```", "",
].join("\n")

function run(args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", cli, ...args, "--chart-images"], {
    encoding: "utf8",
    timeout: budget(30_000),
  })
}

function chartDestination(markdown: string): string {
  const match = markdown.match(/!\[image\]\(([^\r\n)]*)\)/)
  assert.ok(match, markdown)
  return match[1]
}

test("inline HWP charts carry the same PNG in JSON, page Markdown and chunks", () => {
  const file = fileURLToPath(new URL("./fixtures/chart-hwp5/legacy-show.hwp", import.meta.url))
  const result = run([file, "--format", "json", "--inline-images", "--silent"])
  assert.equal(result.status, 0, result.stderr)
  const json = JSON.parse(result.stdout)
  const chart = json.images[0]
  assert.equal(typeof chart.data, "string")
  assert.equal(Buffer.from(chart.data, "base64").toString("hex", 0, 8), "89504e470d0a1a0a")
  const chunks = run([file, "--format", "chunks", "--inline-images", "--silent"])
  assert.equal(chunks.status, 0, chunks.stderr)
  const text = JSON.parse(chunks.stdout).map((chunk: { text: string }) => chunk.text).join("\n")
  for (const markdown of [json.markdown, json.pages[0].markdown, text]) {
    assert.equal(chartDestination(markdown), `data:image/png;base64,${chart.data}`)
  }
})

test("chart chunks stay on their source pages even with matching breadcrumbs", () => {
  const file = fileURLToPath(new URL("./fixtures/hwpx-chart-render/sections-control.hwpx", import.meta.url))
  const result = run([file, "--format", "chunks", "--silent"])
  assert.equal(result.status, 0, result.stderr)
  const chunks = JSON.parse(result.stdout)
  assert.equal(chunks.length, 2)
  for (const [index, chunk] of chunks.entries()) {
    assert.equal(chunk.page, index + 1)
    assert.equal(chartDestination(chunk.text), `image_chart_${index + 1}_1.png`)
  }
})

test("parallel batch reports skipped chart images next to the owning file's status", async t => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-chart-warning-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const healthy = join(dir, "healthy.hwpx")
  const damaged = join(dir, "damaged.hwpx")
  writeFileSync(healthy, Buffer.from(await markdownToHwpx(chartMarkdown)))
  const zip = await JSZip.loadAsync(await markdownToHwpx(`${chartMarkdown}\n${chartMarkdown}`))
  zip.file("Chart/chart1.xml", '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart><c:plotArea><c:barChart/></c:plotArea></c:chart></c:chartSpace>')
  writeFileSync(damaged, await zip.generateAsync({ type: "nodebuffer" }))

  const serial = run([damaged, healthy, "-d", join(dir, "serial")])
  assert.equal(serial.status, 0, serial.stderr)
  const warnings = serial.stderr.split("\n").filter(line => line.includes("Chart/chart1.xml"))
  assert.equal(warnings.length, 1, serial.stderr)

  const parallel = run([damaged, healthy, "-d", join(dir, "parallel"), "--jobs", "2"])
  assert.equal(parallel.status, 0, parallel.stderr)
  assert.equal(parallel.stdout, "")
  assert.deepEqual(parallel.stderr.split("\n").filter(line => line.includes("Chart/chart1.xml")), warnings)
  assert.ok(parallel.stderr.includes(`[kordoc] damaged.hwpx OK\n${warnings[0]}\n`), parallel.stderr)
  for (const stem of ["healthy", "damaged"]) {
    const markdown = readFileSync(join(dir, "parallel", `${stem}.md`), "utf8")
    assert.equal(chartDestination(markdown), `images/${stem}/image_chart_1_1.png`)
  }

  const silent = run([damaged, healthy, "-d", join(dir, "silent"), "--jobs", "2", "--silent"])
  assert.equal(silent.status, 0, silent.stderr)
  assert.equal(silent.stderr, "")
})

test("chart sidecar links resolve in Markdown and JSON document and page Markdown", async t => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-chart-links-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const source = Buffer.from(await markdownToHwpx(chartMarkdown))
  const stems = ["Report #2", "literal%20", "unmatched)", "보고서 #2 %20 (", "literal$&"]
  const inputs = stems.map(stem => join(dir, `${stem}.hwpx`))
  for (const input of inputs) writeFileSync(input, source)
  const mdOut = join(dir, "markdown")
  const jsonOut = join(dir, "json")
  for (const [out, args] of [[mdOut, []], [jsonOut, ["--format", "json", "--image-refs"]]] satisfies [string, string[]][]) {
    const result = run([...inputs, "-d", out, "--jobs", "2", "--silent", ...args])
    assert.equal(result.status, 0, result.stderr)
  }
  for (const stem of stems) {
    const mdPath = join(mdOut, `${stem}.md`)
    const jsonPath = join(jsonOut, `${stem}.json`)
    const json = JSON.parse(readFileSync(jsonPath, "utf8"))
    assert.equal(json.success, true)
    assert.equal(json.pages.length, 1)
    const image = json.images[0]
    assert.equal(image.path, `images/${stem}/image_chart_1_1.png`)
    assert.equal(image.data, undefined)
    const bytes = readFileSync(join(dirname(jsonPath), image.path))
    assert.equal(bytes.toString("hex", 0, 8), "89504e470d0a1a0a")
    for (const [path, markdown] of [[mdPath, readFileSync(mdPath, "utf8")], [jsonPath, json.markdown], [jsonPath, json.pages[0].markdown]]) {
      const destination = chartDestination(markdown)
      const target = fileURLToPath(new URL(destination, pathToFileURL(path)))
      assert.equal(target, join(dirname(path), image.path))
      assert.deepEqual(readFileSync(target), bytes)
    }
  }
})
