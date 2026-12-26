/**
 * patch 편집본의 <br> (HWPX·HWP 같은 시험).
 * - 문단에 쓴 <br> 가 HWPX 에서만 글자 "<br>" 로 들어가던 것
 * - 줄을 넘는 강조("**가<br>나**")의 별표가 표 칸·1×1 표·1열 표에 글자로 찍히던 것
 * - 1×1·1열 표 글에 쓴 <br> 가 글자로 들어가던 것, 빈 칸에 채운 글의 강조·첨자가 빠지던 것
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { hwpToHwpx, patchHwp, patchHwpx } from "../src/index.js"
import { docOf, edit, EMPHASIS, FORMATS, markdownOf, STYLE_ONLY, table, type Format } from "./fixtures/patch-doc.js"

/** 본문 글: 문단은 ¶, 강제 줄바꿈은 ⏎, 서식은 [굵게:글] */
async function shown(format: Format, data: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(format === "hwp" ? await hwpToHwpx(data) : data)
  const xml = await zip.file("Contents/section0.xml")!.async("string"), head = await zip.file("Contents/header.xml")!.async("string")
  const shape = new Map([...head.matchAll(/<hh:charPr\b[^>]*\bid="(\d+)"[^>]*>([\s\S]*?)<\/hh:charPr>/g)].map(m => [m[1],
    [m[2].includes("<hh:bold") && "굵게", /<hh:underline[^>]*type="BOTTOM"/.test(m[2]) && "밑줄", m[2].includes("<hh:supscript") && "위"].filter(Boolean).join("·")]))
  let style = "", out = ""
  for (const m of xml.matchAll(/<hp:p\b|<hp:run\b[^>]*\bcharPrIDRef="(\d+)"[^>]*>|<hp:t>([\s\S]*?)<\/hp:t>/g)) {
    if (m[0] === "<hp:p") out += "¶"
    else if (m[1]) style = shape.get(m[1]) ?? ""
    else if (m[2]) out += style ? `[${style}:${m[2]}]` : m[2]
  }
  return out.replace(/<hp:lineBreak\/>/g, "⏎").replace(/¶+/g, "¶").replace(/^¶/, "")
}

const TWO = "앞 문장 글\n\n둘째 문단 글"
const GFM = `${table("앞 문장 글", "일정 표")}\n| 담당 | 총무과 |`
const MERGED = (cell: string) => `<table>\n<tr><td colspan="2">구분 칸</td></tr>\n<tr><td>일정 표</td><td>${cell}</td></tr>\n<tr><td>담당 부서</td><td>총무과 직원</td></tr>\n</table>`
const BOX = "| 상자 안의 글 |\n| --- |\n\n둘째 문단 글"
const COLUMN = "<table><tr><td>첫 칸의 글</td></tr><tr><td>둘째 칸의 글</td></tr></table>\n\n둘째 문단 글"

for (const format of FORMATS) {
  const patched = async (md: string, from: string, to: string) => edit(format, await docOf(format, md), m => m.replace(from, to))
  /** md 문서에서 from 을 to 로 바꿔 patch 한 뒤 파일 글과 알림 */
  const file = async (md: string, from: string, to: string): Promise<{ text: string; notes: string[] }> => {
    const src = await docOf(format, md), before = await markdownOf(src)
    assert.ok(before.includes(from), before)
    const r = await (format === "hwp" ? patchHwp : patchHwpx)(src, before.replace(from, to))
    assert.ok(r.success && r.data, JSON.stringify(r))
    return { text: await shown(format, r.data), notes: r.skipped.map(s => s.reason) }
  }

  describe(`patch: 문단의 <br> 는 강제 줄바꿈 (${format})`, () => {
    it("글자가 아니라 줄바꿈으로 들어가고, 이어진 <br> 는 한 번만 넘긴다", async () => {
      assert.deepEqual(await file(TWO, "앞 문장 글", "앞 문장 글 <br> 새로 더한 문장"), { text: "앞 문장 글⏎새로 더한 문장¶둘째 문단 글", notes: [] })
      assert.deepEqual(await file(TWO, "앞 문장 글", "앞 문장 글<br><br/>새로 더한 문장"), { text: "앞 문장 글⏎새로 더한 문장¶둘째 문단 글", notes: [] })
    })
    it("새 글의 강조는 줄바꿈을 넘어도 남는다", async () => {
      assert.deepEqual(await file(TWO, "앞 문장 글", "앞 문장 글 **새로 더한<br>굵은 문장**"), { text: "앞 문장 글 [굵게:새로 더한⏎굵은 문장]¶둘째 문단 글", notes: [] })
    })
    it("글자로 적은 \\<br> 는 글자로 들어간다", async () => {
      const r = await file(TWO, "앞 문장 글", "앞 문장 글\\<br>새로 더한 문장")
      assert.equal(r.text, "앞 문장 글&lt;br&gt;새로 더한 문장¶둘째 문단 글")
    })
    it("새 문단에 쓴 <br> 도 같다", async () => {
      assert.deepEqual(await file(TWO, "앞 문장 글", "앞 문장 글\n\n새로 쓴 문단<br>이어진 **굵은** 줄"), { text: "앞 문장 글¶새로 쓴 문단⏎이어진 [굵게:굵은] 줄¶둘째 문단 글", notes: [] })
    })
    it("강제 줄바꿈이 든 문단의 새 글도 강조대로 들어가고, 줄 표기만 바꾼 편집은 편집이 아니다", async () => {
      const src = await docOf(format, "앞 문장 글<br>이어진 글\n\n둘째 문단 글")
      const r = await edit(format, src, md => md.replace("이어진 글", "이어진 **굵은** 글"))
      assert.deepEqual([r.applied, r.notes], [1, []])
      assert.ok(r.runs.map(t => t.trim()).includes("굵은[굵게]"), r.runs.join("|"))
      const same = await edit(format, src, md => md.replace("앞 문장 글\n이어진", "앞 문장 글<br>이어진"))
      assert.deepEqual([same.applied, same.notes], [0, []])
    })
  })

  describe(`patch: 줄을 넘는 강조 (${format})`, () => {
    it("표 칸·병합 칸·1×1 표·1열 표에서 줄마다 그 서식으로 들어간다", async () => {
      assert.deepEqual(await file(GFM, "앞 문장 글", "앞 문장 글<br>**새로 더한<br>굵은 문장**"), { text: "구분¶내용¶일정 표¶앞 문장 글¶[굵게:새로 더한]¶[굵게:굵은 문장]¶담당¶총무과", notes: [] })
      assert.deepEqual(await file(MERGED("앞 문장 글"), "앞 문장 글", "앞 문장 글<br><u>새로 더한<br>밑줄 문장</u>"), { text: "구분 칸¶일정 표¶앞 문장 글¶[밑줄:새로 더한]¶[밑줄:밑줄 문장]¶담당 부서¶총무과 직원", notes: [] })
      assert.deepEqual(await file(BOX, "상자 안의 글", "상자 안의 글<br>**새로 더한<br>굵은 문장**"), { text: "상자 안의 글¶[굵게:새로 더한]¶[굵게:굵은 문장]¶둘째 문단 글", notes: [] })
      assert.deepEqual(await file(COLUMN, "첫 칸의 글", "첫 칸의 글<br>**새로 더한<br>굵은 문장**"), { text: "첫 칸의 글¶[굵게:새로 더한]¶[굵게:굵은 문장]¶둘째 칸의 글¶둘째 문단 글", notes: [] })
    })
    it("원본 칸에 글자로 있던 ** 는 짝이 맞아도 표지로 보지 않는다", async () => {
      const r = await file(MERGED("홍**길<br>김**수"), "총무과 직원", "총무과 새 직원")
      assert.ok(r.text.includes("홍**길¶김**수¶담당 부서¶총무과 새 직원"), r.text)
      const both = await file(MERGED("홍**길<br>김**수"), "김**수", "김**수 외")
      assert.ok(both.text.includes("홍**길¶김**수 외¶담당 부서"), both.text)
    })
  })

  describe(`patch: 1×1·1열 표 글의 <br> (${format})`, () => {
    it("그 칸의 새 줄이 된다", async () => {
      const box = await patched(BOX, "상자 안의 글", "상자 안의 글<br>새로 더한 문장")
      assert.deepEqual([box.applied, box.notes, box.back], [1, [], "상자 안의 글\n새로 더한 문장\n\n둘째 문단 글"])
      const column = await patched(COLUMN, "첫 칸의 글", "첫 칸의 글<br>새로 더한 문장")
      assert.deepEqual([column.applied, column.notes, column.back], [1, [], "첫 칸의 글\n새로 더한 문장\n둘째 칸의 글\n\n둘째 문단 글"])
    })
    it("띄어 쓴 줄도 새 줄로 넣고, 넣지 못하는 줄이면 알리고 앞줄 끝에 이어 붙이지 않는다", async () => {
      assert.deepEqual(await file(BOX, "상자 안의 글", "상자 안의 글<br>경 찰 청"), { text: "상자 안의 글¶경 찰 청¶둘째 문단 글", notes: [] })
      const r = await file(BOX, "상자 안의 글", "상자 안의 글<br>사각형입니다.")
      if (format === "hwp") assert.deepEqual([r.text, r.notes.length], ["상자 안의 글¶둘째 문단 글", 1])
    })
    it("상자를 비우면 빈 상자가 되고, 행이 남는다는 알림은 없다", async () => {
      const r = await patched("| **굵은** 상자 글 |\n| --- |\n\n둘째 문단 글", "**굵은** 상자 글", "<br>")
      assert.deepEqual([r.applied, r.notes, r.back], [1, [], "둘째 문단 글"])
    })
  })

  describe(`patch: 빈 칸에 채운 글의 서식 (${format})`, () => {
    const blank = `${table("", "일정 표")}\n| 담당 | 총무과 |`
    const fill = async (md: string, from: string, to: string) => {
      const r = await file(md, from, to)
      return { text: r.text.replace(/^.*?일정 표¶/, "").replace(/¶담당.*$/, ""), notes: r.notes }
    }
    it("굵게·밑줄·첨자가 들어간다", async () => {
      for (const [cell, text] of [["**굵은 새 글**", "[굵게:굵은 새 글]"], ["일반 글과 **굵은 새 글** 이다", "일반 글과 [굵게:굵은 새 글] 이다"], ["<u>밑줄 새 글</u>", "[밑줄:밑줄 새 글]"], ["넓이 25 m<sup>2</sup> 이다", "넓이 25 m[위:2] 이다"]]) {
        assert.deepEqual(await fill(blank, "| 일정 표 |  |", `| 일정 표 | ${cell} |`), { text, notes: [] })
        assert.deepEqual(await fill(MERGED(""), "<td>일정 표</td><td></td>", `<td>일정 표</td><td>${cell}</td>`), { text, notes: [] })
      }
    })
    it("여러 줄을 채우면 첫 줄 서식도 들어간다", async () => {
      assert.deepEqual(await fill(blank, "| 일정 표 |  |", "| 일정 표 | **새로 더한**<br>일반 문장 |"), { text: "[굵게:새로 더한]¶일반 문장", notes: [] })
      assert.deepEqual(await fill(blank, "| 일정 표 |  |", "| 일정 표 | **새로 더한<br>굵은 문장** |"), { text: "[굵게:새로 더한]¶[굵게:굵은 문장]", notes: [] })
      const merged = await fill(MERGED(""), "<td>일정 표</td><td></td>", "<td>일정 표</td><td>**새로 더한**<br>일반 문장</td>")
      assert.equal(merged.text, format === "hwp" ? "[굵게:새로 더한]⏎일반 문장" : "[굵게:새로 더한]¶일반 문장")
      assert.ok(!merged.notes.some(n => EMPHASIS.test(n) || STYLE_ONLY.test(n)), merged.notes.join())
    })
  })
}

describe("patch: 새 제목", () => {
  it("본뜰 제목 문단이 없으면 본문 모양으로 넣었다고 알린다 (HWPX)", async () => {
    const r = await edit("hwpx", await docOf("hwpx", TWO), md => md.replace("앞 문장 글", "앞 문장 글\n\n# 새로운 제목"))
    assert.equal(r.applied, 1)
    assert.equal(r.notes.length, 1)
    assert.match(r.notes[0], /본뜰 제목 문단이 없어 새 제목을 본문 모양으로 넣음/)
  })
  it("본뜰 제목이 있으면 알림 없이 제목으로 들어간다 (HWPX)", async () => {
    const r = await edit("hwpx", await docOf("hwpx", "# 큰 제목 글\n\n앞 문장 글\n\n# 다음 제목 글\n\n둘째 문단 글"), md => md.replace("앞 문장 글", "앞 문장 글\n\n# 새로운 제목 글"))
    const lines = (md: string) => md.split("\n").filter(Boolean)
    assert.deepEqual([r.applied, r.notes, lines(r.back)], [1, [], lines(r.want)])
  })
})
