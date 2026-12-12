/**
 * 가리기 남길 글(keep): 걸린 글이 남길 글과 같거나 그 안에 낱말째 들어 있으면 처음부터 가리지 않는다.
 * 문서 가리기(redactDocument·CLI redact --keep·MCP keep)는 "다 가린 뒤 패치로 남길 글을 되살린 것"과 본문이 같다
 * (예전 kordoc-ai 가 그렇게 했다: 가린 사본을 다시 읽고 패치하느라 1만 5천 줄 명부에서 CLI 를 세 번 더 띄웠다)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { markdownToHwpx, parse, patchHwpx, redactKeepMatcher, redactMarkdown, redactText } from "../src/index.js"
import { redactDocument } from "../src/redact-doc.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const roster = (n: number) => ["# 참석자 명부", "", "| 번호 | 성명 | 연락처 | 주소 |", "| --- | --- | --- | --- |",
  ...Array.from({ length: n }, (_, i) => `| ${i + 1} | 김가온${i} | 010-1234-${String(1000 + i)} | 서울특별시 광진구 자양로 ${i + 1} |`),
  "", "담당: 주무관 김민수 02-450-1234 (가온시청 031-123-4567)"].join("\n")
const RULES = ["phone", "name", "address"] as const
const ab = (b: Uint8Array) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

describe("redactKeepMatcher", () => {
  const keep = redactKeepMatcher(["02-450-1234", "가온시청 031-123-4567", "김민수", "시청로 123"])!
  it("구분 글자를 빼고 같으면 남긴다", () => {
    assert.equal(keep("02 450 1234", "02 450 1234", 0), true)
    assert.equal(keep("02-450-1235", "02-450-1235", 0), false)
  })
  it("남길 글 안에 낱말째 든 글은 남기고, 글자 일부만 겹치면 가린다", () => {
    assert.equal(keep("031-123-4567", "031-123-4567", 0), true)
    assert.equal(keep("김민", "김민", 0), false)
  })
  it("원문에서 남길 글이 걸린 곳을 덮으면 남긴다", () => {
    const text = "주소: 시청로 123"
    assert.equal(keep("시청로 1", text, 4), true)
    assert.equal(keep("시청로 1", "주소: 시청로 1", 4), false)
  })
  it("탐지기와 같이 전각 숫자·여러 줄표를 같은 글로 본다", () => {
    assert.equal(keep("０２－４５０－１２３４", "０２－４５０－１２３４", 0), true)
  })
  it("전자우편·IP 는 구분 글자를 지우지 않는다 (다른 주소를 남기지 않게)", () => {
    const mail = redactKeepMatcher(["a.b@x.com", "1.10.0.1"])!
    assert.equal(mail("a.b@x.com", "a.b@x.com", 0), true)
    assert.equal(mail("ab@x.com", "ab@x.com", 0), false)
    assert.equal(mail("a-b@x.com", "a-b@x.com", 0), false)
    assert.equal(mail("11.0.0.1", "11.0.0.1", 0), false)
  })
  it("두 글자 미만 남길 글만 있으면 없다", () => {
    assert.equal(redactKeepMatcher(["1", " "]), undefined)
  })
})

describe("redactText·redactMarkdown keep", () => {
  it("남길 글은 그대로 두고 남긴 곳 수를 낸다", () => {
    const r = redactText("문의 02-450-1234, 담당 010-2345-6789", { rules: ["phone"], keep: ["02-450-1234"] })
    assert.equal(r.text, "문의 02-450-1234, 담당 010-●●●●-6789")
    assert.equal(r.kept, 1)
    assert.equal(r.hits.length, 1)
    const m = redactMarkdown("| 연락처 |\n| --- |\n| 02-450-1234 |\n| 010-2345-6789 |", { rules: ["phone"], keep: ["02-450-1234"] })
    assert.equal(m.kept, 1)
    assert.match(m.text, /\| 02-450-1234 \|/)
    assert.doesNotMatch(m.text, /2345/)
  })
  it("굵게 표지·폭 없는 글자가 낀 걸린 글도 남길 글로 본다 (파일 글에는 표지가 없다)", () => {
    const m = redactMarkdown("담당 02-450-**1234** 과 010-2345-6789", { rules: ["phone"], keep: ["02-450-1234"] })
    assert.equal(m.kept, 1)
    assert.match(m.text, /02-450-\*\*1234\*\*/)
    const t = redactText("담당 02-450-" + String.fromCharCode(0x200b) + "1234", { rules: ["phone"], keep: ["02-450-1234"] })
    assert.equal(t.kept, 1)
    assert.equal(t.hits.length, 0)
  })
  it("keep 을 주지 않으면 결과에 kept 가 없다", () => {
    assert.equal(redactText("02-450-1234", { rules: ["phone"] }).kept, undefined)
  })
})

describe("redactDocument keep", () => {
  it("HWPX: 남길 글은 본문·미리보기에 그대로, 나머지는 가리고 잔존 0. 가린 뒤 패치로 되살린 본문과 같다", async () => {
    const src = new Uint8Array(await markdownToHwpx(roster(30)))
    const keepList = ["02-450-1234", "가온시청 031-123-4567", "김민수"]
    const kept = await redactDocument(src, { rules: RULES, keep: keepList })
    assert.deepEqual(kept.residual, [])
    assert.deepEqual(kept.unscanned, [])
    assert.ok(kept.kept && kept.kept >= 3, String(kept.kept))
    assert.ok(!kept.fileHits.some((h) => /450-1234|123-4567/.test(h.masked)))
    const body = await parse(ab(kept.data!))
    assert.ok(body.success)
    assert.match(body.markdown, /02-450-1234/)
    assert.match(body.markdown, /가온시청 031-123-4567/)
    assert.match(body.markdown, /김민수/)
    assert.doesNotMatch(body.markdown, /010-1234-1000|자양로 1 /)

    // 예전 길: 다 가린 뒤 본문에서 남길 글의 가린 모양을 원문 자리에서만 되살려 패치
    const all = await redactDocument(src, { rules: RULES })
    const orig = await parse(ab(src), { layoutTables: "keep" })
    const masked = await parse(ab(all.data!), { layoutTables: "keep" })
    assert.ok(orig.success && masked.success)
    assert.equal(orig.markdown.length, masked.markdown.length)
    const restore = redactKeepMatcher(keepList)!
    const chars = masked.markdown.split("")
    for (const h of redactMarkdown(orig.markdown, { rules: RULES }).hits) {
      const value = orig.markdown.slice(h.index, h.index + h.length)
      if (restore(value, orig.markdown, h.index)) for (let k = 0; k < h.length; k++) chars[h.index + k] = value[k]
    }
    const patched = await patchHwpx(all.data!, chars.join(""))
    assert.ok(patched.success, patched.error)
    for (const opts of [{}, { layoutTables: "keep" as const }]) {
      const a = await parse(ab(patched.data!), opts), b = await parse(ab(kept.data!), opts)
      assert.ok(a.success && b.success)
      assert.equal(b.markdown, a.markdown)
    }
  })
})

describe("CLI redact --keep", () => {
  it("여러 번 받은 남길 글을 넘기고 JSON 에 남긴 곳 수를 싣는다", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kordoc-keep-"))
    const src = join(dir, "명부.hwpx"), out = join(dir, "명부.가림.hwpx")
    writeFileSync(src, Buffer.from(await markdownToHwpx(roster(5))))
    const r = spawnSync(process.execPath, ["--import", "tsx", CLI, "redact", src, "--rules=phone,name,address", "--keep", "02-450-1234", "--keep=김민수", "-o", out, "--json"], { encoding: "utf-8", timeout: 120000 })
    assert.equal(r.status, 0, r.stderr)
    const report = JSON.parse(r.stdout)
    assert.ok(report.kept >= 2, String(report.kept))
    assert.deepEqual(report.residual, [])
    const back = await parse(ab(readFileSync(out)))
    assert.ok(back.success)
    assert.match(back.markdown, /02-450-1234/)
    assert.match(back.markdown, /김민수/)
    assert.doesNotMatch(back.markdown, /010-1234-1000/)
  })
})
