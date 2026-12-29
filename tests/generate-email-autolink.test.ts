/** 마크다운 → HWPX: 이메일 자동 링크 <a@b.kr> 는 꺾쇠 없이 mailto 링크로 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse } from "../src/index.js"
import { budget } from "./time-budget.js"

async function build(md: string): Promise<{ text: string; paths: string[]; hwpx: ArrayBuffer }> {
  const hwpx = await markdownToHwpx(md)
  const xml = await (await JSZip.loadAsync(hwpx)).file("Contents/section0.xml")!.async("string")
  return {
    text: [...xml.matchAll(/<hp:t>([^<]*)<\/hp:t>/g)].map(m => m[1]).join(""),
    paths: [...xml.matchAll(/name="Path">([^<]*)</g)].map(m => m[1]),
    hwpx,
  }
}

describe("이메일 자동 링크", () => {
  it("글에는 주소만 남고 mailto 링크가 된다", async () => {
    const r = await build("담당자 <hong.gd@korea.kr> 문의")
    assert.equal(r.text, "담당자 hong.gd@korea.kr 문의")
    assert.deepEqual(r.paths, ["mailto:hong.gd@korea.kr"])
  })

  it("밑줄이 든 주소·mailto: 를 적은 주소·표 칸·목록", async () => {
    assert.deepEqual((await build("<a_b_c@a.kr>")).paths, ["mailto:a_b_c@a.kr"])
    assert.deepEqual((await build("<a\\_b@a.kr>")).paths, ["mailto:a_b@a.kr"])
    assert.deepEqual((await build("<mailto:a@b.kr>")).paths, ["mailto:a@b.kr"])
    assert.deepEqual((await build("| 이름 | 메일 |\n|---|---|\n| 가 | <a@b.kr> |\n\n- **<c@d.kr>**")).paths, ["mailto:a@b.kr", "mailto:c@d.kr"])
  })

  it("코드·이스케이프·주소가 아닌 꺾쇠 글은 글자다", async () => {
    for (const [md, text] of [
      ["`<a@b.kr>`", "&lt;a@b.kr&gt;"],
      ["\\<a@b.kr>", "&lt;a@b.kr&gt;"],
      ["<담당@과>", "&lt;담당@과&gt;"],
      ["<a @b.kr>", "&lt;a @b.kr&gt;"],
      ["<개정 2026.12.29>", "&lt;개정 2026.12.29&gt;"],
    ]) {
      const r = await build(md)
      assert.equal(r.text, text)
      assert.deepEqual(r.paths, [])
    }
  })

  it("문서 글 \"<a@b.kr>\" 는 읽어서 다시 만들어도 글자 그대로다", async () => {
    const first = await build("\\<a@b.kr>")
    const r = await parse(first.hwpx)
    assert.ok(r.success)
    const again = await build(r.markdown)
    assert.equal(again.text, first.text)
    assert.deepEqual(again.paths, [])
  })

  it("닫지 않은 꺾쇠가 많아도 글 길이에 비례한다", async () => {
    const t = performance.now()
    await markdownToHwpx("<a".repeat(50_000))
    await markdownToHwpx("<" + "a".repeat(100_000))
    await markdownToHwpx("<a@" + "b-".repeat(50_000))
    await markdownToHwpx("<a@" + "b.".repeat(50_000))
    const ms = performance.now() - t
    assert.ok(ms < budget(4_000), `${ms.toFixed(0)}ms`)
  })
})
