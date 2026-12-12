/**
 * DOCX 문단 안 쪽 표지(w:lastRenderedPageBreak)로 문단을 가르는 것은 쪽 범위를 요청했을 때만이다.
 * 쪽 범위 없이 읽으면 문단은 한 줄로 남는다. 4.25.81 에서 늘 갈라 "국외 문헌(알" / "파벳 순)" 처럼 낱말이 끊겼고,
 * 이 DOCX 를 정답으로 쓰는 PDF 글 벤치(lo-pairs)의 순서·어절 점수가 내려갔다.
 */
import assert from "node:assert/strict"
import { test } from "node:test"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { parse } from "../src/index.js"
import { makeDocx } from "./review46-ooxml.js"

const bytes = (b: Buffer) => Uint8Array.from(b).buffer
const LO = fileURLToPath(new URL("../bench/corpus/lo-pairs/", import.meta.url))
const W006 = LO + "web006_한국전지학회_논문투고양식_최종.docx"
const W056 = LO + "web056_Full-Template.docx"

test("코퍼스: 쪽을 걸친 DOCX 문단은 쪽 범위 없이 읽으면 한 줄이다", { skip: !existsSync(W006) || !existsSync(W056) }, async () => {
  const lines = async (file: string) => {
    const r = await parse(bytes(readFileSync(file)), { filename: "a.docx" })
    assert.ok(r.success)
    return r.markdown.split("\n")
  }
  const w006 = await lines(W006)
  assert.equal(w006.filter(l => l === Array(12).fill("서론을 입력하세요").join(" ")).length, 1)
  const w056 = await lines(W056)
  assert.equal(w056.filter(l => l.includes("국외 문헌(알파벳 순)") && l.endsWith("형식에 맞춰 기재되어야 합니다.")).length, 1)
  assert.equal(w056.filter(l => l.includes("A Managerial and Social Networks Perspective")).length, 1)
})

test("DOCX 문단 안 쪽 표지는 쪽 범위가 없으면 문단을 가르지 않는다", async () => {
  const doc = bytes(await makeDocx("<w:p><w:r><w:t>첫쪽 </w:t><w:lastRenderedPageBreak/><w:t>둘째쪽</w:t></w:r></w:p>", {
    files: { "docProps/app.xml": '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Pages>2</Pages></Properties>' },
  }))
  const r = await parse(doc)
  assert.ok(r.success)
  assert.equal(r.markdown.trim(), "첫쪽 둘째쪽")
})
