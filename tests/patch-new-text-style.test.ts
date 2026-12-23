/**
 * patch 가 새로 넣는 글의 서식 (HWPX·HWP 같은 시험).
 * - 글로 찾아 고치는 경로(강제 줄바꿈 섞인 칸·머리말)가 새 글의 굵게·첨자를 말없이 버리거나, 위첨자 뒤에 쓴 글을 위첨자로 넣던 것
 * - 굵은 머리·위첨자로 시작하는 칸·문단을 본뜬 새 줄·새 행·새 문단이 통째로 굵은 글·위첨자가 되던 것
 * - 그 경로의 표에서 띄어쓰기나 강조만 바꾼 칸이 다른 칸 편집에 섞이면 말없이 빠지던 것
 */

import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { patchHwpx } from "../src/index.js"
import { docOf, edit, EMPHASIS, FORMATS, markdownOf, runsOf, STYLE_ONLY, table } from "./fixtures/patch-doc.js"
import { fallbackCellEdit, fallbackTableEdits, fallbackTextEdit, fallbackStyle, keptRestyled, sameCellText, scanTableParagraphs, styledText } from "../src/roundtrip/text-fallback.js"
import { EMPH_BOLD, EMPH_SUP } from "../src/roundtrip/inline-edit.js"
import { applySplices, scanSectionXml, type SpliceEdit } from "../src/roundtrip/source-map.js"
import { cellEmphasisMissed } from "../src/roundtrip/table-patch.js"
import { newTextRuns } from "../src/roundtrip/hwp5-cell-lines.js"

/** 둘째 칸의 첫 문단에 강제 줄바꿈이 들어 줄 셋이 문단 둘에 걸린 칸 */
const mixedCell = (last: string) => table(`첫째 글 둘째 글<br>${last}`, "일정 표")
const breakLine = (x: string) => { const out = x.replace("첫째 글 둘째 글", "첫째 글<hp:lineBreak/>둘째 글"); assert.notEqual(out, x); return out }

for (const format of FORMATS) {
  describe(`새 글 서식: 줄과 문단이 1:1 이 아닌 칸 (${format})`, () => {
    it("새로 쓴 굵은 낱말은 굵은 글자 모양으로 들어간다", async () => {
      const r = await edit(format, await docOf(format, mixedCell("셋째 글"), breakLine), md => md.replace("셋째 글", "셋째 **새로운** 글"))
      assert.equal(r.applied, 1)
      assert.deepEqual(r.notes, [])
      assert.equal(r.back, r.want)
    })

    it("위첨자 뒤에 쓴 글은 위첨자가 되지 않는다", async () => {
      const r = await edit(format, await docOf(format, mixedCell("면적 m<sup>2</sup>"), breakLine), md => md.replace("<sup>2</sup>", "<sup>2</sup> 기준"))
      assert.equal(r.applied, 1)
      assert.deepEqual(r.notes, [])
      assert.equal(r.back, r.want)
    })

    it("줄을 모두 새로 써도 줄마다 제자리에 들어가고 빈 문단이 남지 않는다", async () => {
      const r = await edit(format, await docOf(format, mixedCell("셋째 글"), breakLine), md => md.replace("첫째 글<br>둘째 글<br>셋째 글", "하나 말<br>**두울** 말<br>세엣 말"))
      assert.equal(r.applied, 1)
      assert.deepEqual(r.notes, [])
      const text = r.runs.join("").replace(/\s/g, "")
      assert.ok(text.endsWith("세엣말"), r.runs.join("|"))
      assert.ok(!/첫째|둘째|셋째/.test(text), text)
    })

    it("같은 표에서 띄어쓰기만 바꾼 칸도 함께 들어간다", async () => {
      const r = await edit(format, await docOf(format, mixedCell("셋째 글"), breakLine), md => md.replace("일정 표", "일정표").replace("셋째 글", "셋째 고친 글"))
      assert.equal(r.applied, 2, JSON.stringify(r.notes))
      assert.equal(r.back, r.want)
    })

    it("빈칸으로 시작하는 칸에서도 새 글 서식과 앞 빈칸이 남는다", async () => {
      const src = await docOf(format, table("앞 글 자리 글이다", "제1조"), x => x.replace("<hp:t>앞 글 자리 글이다</hp:t>", "<hp:t>  자리 글이다</hp:t>"))
      const r = await edit(format, src, md => md.replace("자리 글이다", "자리 **신설 조항** 글이다"))
      assert.deepEqual([r.applied, r.notes], [1, []])
      assert.deepEqual(r.runs.slice(-3), ["  자리 ", "신설 조항[굵게]", " 글이다"], r.runs.join("|"))
    })

    it("강조만 바꾼 칸은 못 바꿨다고 알린다", async () => {
      const r = await edit(format, await docOf(format, mixedCell("셋째 글"), breakLine), md => md.replace("일정 표", "**일정 표**").replace("셋째 글", "셋째 고친 글"))
      assert.equal(r.applied, 1)
      assert.equal(r.notes.length, 1)
      assert.match(r.notes[0], STYLE_ONLY)
      assert.equal(r.back, r.want.replaceAll("**", ""))
    })

    it("남은 글의 강조까지 바꿨으면 글만 넣고 알린다", async () => {
      const r = await edit(format, await docOf(format, mixedCell("셋째 글이 있다"), breakLine), md => md.replace("셋째 글이 있다", "**셋째** 글이 새로 있다"))
      assert.equal(r.applied, 1)
      assert.equal(r.notes.length, 1)
      assert.match(r.notes[0], EMPHASIS)
      assert.ok(r.back.includes("셋째 글이 새로 있다"), r.back)
    })
  })

  describe(`새 글 서식: 본뜬 줄·행·문단 (${format})`, () => {
    /** tail 은 파일 끝 글(빈칸 없이). 서식이 든 run 이 있으면 "[굵게]" 등이 끼어 다르게 나온다 */
    const same = async (md: string, change: (md: string) => string, tail?: string): Promise<void> => {
      const r = await edit(format, await docOf(format, md), change)
      assert.deepEqual(r.notes, [])
      assert.equal(r.applied, 1)
      assert.equal(r.back, r.want)
      if (tail) assert.ok(r.runs.join("").replace(/\s/g, "").endsWith(tail), r.runs.join("|"))
    }
    const addLine = (line: string) => (md: string) => md.replace(/ \|$/, `<br>${line} |`)
    const addRow = (cell: string) => (md: string) => `${md}\n| 다라 | ${cell} |`

    it("굵은 머리 뒤에 더한 평문 줄은 굵지 않다", () => same(table("**제목** 설명 글"), addLine("새로운 줄"), "설명글새로운줄"))
    it("더한 줄에 쓴 굵은 낱말만 굵다", () => same(table("**제목** 설명 글"), addLine("새로운 **낱말** 줄")))
    it("위첨자로 시작하는 줄 뒤에 더한 줄은 위첨자가 아니다", () => same(table("<sup>1</sup> 설명 글"), addLine("새로운 줄"), "설명글새로운줄"))
    it("두 줄 칸 가운데 더한 줄도 같다", () => same(table("**제목** 하나<br>둘째 글"), md => md.replace("<br>둘째", "<br>새로운 **낱말** 줄<br>둘째")))
    it("빈 칸에 여러 줄을 채워도 굵은 낱말이 남는다", () => same(table(""), md => md.replace("| 가나 |  |", "| 가나 | 첫째 글<br>둘째 **낱말** 글 |")))
    it("굵은 머리 칸을 본뜬 새 행의 평문은 굵지 않다", () => same(table("**제목** 설명 글"), addRow("새로운 내용"), "다라새로운내용"))
    it("새 행에 쓴 굵은 낱말만 굵다", () => same(table("**제목** 설명 글"), addRow("새로운 **내용** 글")))
    it("위첨자로 시작하는 칸을 본뜬 새 행은 위첨자가 아니다", () => same(table("<sup>1</sup> 설명 글"), addRow("새로운 내용"), "다라새로운내용"))
    it("굵은 칸이 있는 표에서도 행을 뺀다", () => same(`${table("**제목** 설명 글")}\n| 다라 | 지울 글 |`, md => md.replace("\n| 다라 | 지울 글 |", "")))
    it("위첨자로 시작하는 문단 뒤 새 문단은 위첨자가 아니다", () =>
      same("첫 문단이다\n\n<sup>1</sup> 설명 글이다\n\n끝 문단이다", md => md.replace("설명 글이다", "설명 글이다\n\n새로 쓴 문단이다"), "새로쓴문단이다끝문단이다"))
    it("굵은 머리 문단뿐인 문서의 새 문단도 굵지 않다", () =>
      same("**머리** 첫 글이다\n\n**제목** 설명 글이다", md => `${md}\n\n새로 쓴 문단이다`, "새로쓴문단이다"))

    it("파란 굵은 머리를 본뜬 새 줄·새 행은 색까지 평문을 따르고, 굵은 낱말은 그 파란 굵은 모양을 쓴다", async () => {
      const src = await docOf(format, table("**제목** 설명 글"), undefined, h => h.replace(/<hh:charPr\b(?:(?!<\/hh:charPr>)[\s\S])*<hh:bold(?:(?!<\/hh:charPr>)[\s\S])*<\/hh:charPr>/g, c => c.replace(/textColor="[^"]*"/, 'textColor="#0000FF"')))
      for (const [change, from] of [[addLine("새로운 **낱말** 줄"), "설명글"], [addRow("새로운 **낱말** 줄"), "다라"]] as const) {
        const r = await edit(format, src, change)
        assert.equal(r.back, r.want)
        const runs = r.runs.map(t => t.replace(/\s/g, ""))
        assert.ok(runs.includes("제목[굵게][파랑]"), runs.join("|"))
        assert.deepEqual(runs.slice(runs.indexOf(from) + 1), ["새로운", "낱말[굵게][파랑]", "줄"])
      }
    })

    it("앞 글자만 굵은 제목을 본뜬 새 제목은 그 첫 모양을 물려받는다", async () => {
      const src = await docOf(format, "# 문서 제목\n\n앞 문단이다\n\n## 둘째 제목\n\n끝 문단이다", x => {
        const out = x.replace(/<hp:run charPrIDRef="(\d+)"([^>]*)><hp:t>둘째 제목<\/hp:t><\/hp:run>/, '<hp:run charPrIDRef="$1"$2><hp:t>둘째</hp:t></hp:run><hp:run charPrIDRef="0"$2><hp:t> 제목</hp:t></hp:run>')
        assert.notEqual(out, x)
        return out
      })
      const r = await edit(format, src, md => `${md}\n\n## 새로 쓴 단락`)
      assert.deepEqual([r.applied, r.notes, r.back.replace(/\n{3,}/g, "\n\n")], [1, [], r.want.replace(/\n{3,}/g, "\n\n")])
      assert.equal(r.runs.at(-1), "새로 쓴 단락[굵게]")
    })
  })

  describe(`새 글 서식: 못 옮긴 서식은 알린다 (${format})`, () => {
    it("줄을 더하면서 남은 줄에 강조를 단 편집", async () => {
      const merged = "<table><tr><td colspan=\"2\">구분 칸</td></tr><tr><td>가나</td><td>첫째 줄 글<br>둘째 줄 글</td></tr><tr><td>다라</td><td>마바</td></tr></table>"
      for (const doc of [table("첫째 줄 글<br>둘째 줄 글"), merged]) {
        const r = await edit(format, await docOf(format, doc), md => md.replace("첫째 줄 글<br>둘째 줄 글", "**첫째 줄 글**<br>둘째 줄 글<br>새로 쓴 줄"))
        assert.deepEqual([r.applied, r.notes.length, r.back], [1, 1, r.want.replaceAll("**", "")])
        assert.match(r.notes[0], EMPHASIS)
      }
    })

    it("글자 모양 목록에 없는 모양을 쓰는 칸에 더한 굵은 낱말", async () => {
      const src = await docOf(format, table("첫째 줄 글"), x => x.replace(/charPrIDRef="\d+"([^>]*><hp:t>첫째 줄 글)/, 'charPrIDRef="999"$1'))
      const r = await edit(format, src, md => md.replace("첫째 줄 글", "첫째 줄 글<br>새로 **쓴** 줄"))
      assert.deepEqual([r.applied, r.notes.length, r.back], [1, 1, r.want.replaceAll("**", "")])
      assert.match(r.notes[0], EMPHASIS)
    })
  })

  describe(`새 글 서식: 머리말 (${format})`, () => {
    /** 본문 첫 문단에 머리말을 띄운다. 위첨자 글자 모양은 본문의 "m²" 것을 빌린다 */
    const withHeader = (text: string, sup = "") => docOf(format, "본문 m<sup>7</sup>\n\n본문 **굵은 글** 끝이다", x => {
      const supId = /charPrIDRef="(\d+)"[^>]*><hp:t>7</.exec(x)![1]
      const p = `<hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run>${sup && `<hp:run charPrIDRef="${supId}"><hp:t>${sup}</hp:t></hp:run>`}</hp:p>`
      const at = x.indexOf("</hp:run>")
      return `${x.slice(0, at)}<hp:ctrl><hp:header id="1" applyPageType="BOTH"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP">${p}</hp:subList></hp:header></hp:ctrl>${x.slice(at)}`
    })

    it("새로 쓴 굵은 낱말이 파일에 굵게 들어간다", async () => {
      const r = await edit(format, await withHeader("보도자료 배포"), md => md.replace("보도자료 배포", "보도자료 **긴급** 배포"))
      assert.equal(r.applied, 1)
      assert.deepEqual(r.notes, [])
      assert.ok(r.runs.map(t => t.trim()).includes("긴급[굵게]"), r.runs.join("|"))
    })

    it("남은 글에 강조를 더하면 글만 넣고 알린다", async () => {
      const r = await edit(format, await withHeader("보도자료 배포"), md => md.replace("보도자료 배포", "보도자료 **배포** 새 일정"))
      assert.equal(r.applied, 1)
      assert.equal(r.notes.length, 1)
      assert.match(r.notes[0], EMPHASIS)
      assert.ok(r.runs.includes("보도자료 배포 새 일정") || r.runs.join("").includes("배포 새 일정"), r.runs.join("|"))
    })

    it("위첨자가 든 머리말도 찾아 고치고, 뒤에 쓴 글은 위첨자가 아니다", async () => {
      const r = await edit(format, await withHeader("부지 면적 m", "2"), md => md.replace("m<sup>2</sup>", "m<sup>2</sup> 기준"))
      assert.equal(r.applied, 1, JSON.stringify(r.notes))
      assert.deepEqual(r.notes, [])
      assert.equal(r.back, r.want)
    })
  })
}

describe("새 글 서식: 문단을 더하지 않는 편집 (HWPX, structure 끔)", () => {
  it("빈 칸에 여러 줄을 쓰면 한 문단으로 넣고, 강조를 썼으면 그것도 알린다", async () => {
    const src = await docOf("hwpx", table("")), md = await markdownOf(src)
    const fill = async (text: string) => {
      const r = await patchHwpx(src, md.replace("| 가나 |  |", `| 가나 | ${text} |`), { structure: false })
      return [r.applied, r.skipped.map(s => (EMPHASIS.test(s.reason) ? "강조" : /한 문단으로 병합/.test(s.reason) ? "병합" : s.reason)), (await runsOf("hwpx", r.data!)).at(-1)]
    }
    assert.deepEqual(await fill("첫째 글<br>둘째 글"), [1, ["병합"], "첫째 글 둘째 글"])
    assert.deepEqual(await fill("첫째 글<br>**둘째** 글"), [1, ["병합", "강조"], "첫째 글 둘째 글"])
  })
})

describe("글로 찾아 고치기의 서식 판정", () => {
  const flags = (md: string) => styledText(md).flags
  const kept = (a: string, b: string) => keptRestyled(styledText(a).plain, styledText(b).plain, flags(a), flags(b))

  it("고치지 않은 글의 강조가 바뀌었을 때만 참이다", () => {
    assert.equal(kept("가나 다라", "**가나** 다라 마바"), true)
    assert.equal(kept("**가나** 다라", "가나 다라 마바"), true)
    assert.equal(kept("가나 다라", "가나 다라 **마바**"), false)
    assert.equal(kept("가나 다라", "가나 **마바** 다라"), false)
    assert.equal(kept("**가나** 다라", "**가나** 마바"), false)
    assert.equal(kept("가나 다라 마바", "가나 고침 **마바**"), true)
    assert.equal(kept("**가** **나**", "**가 나**"), false) // 띄어쓰기의 굵기는 보이지 않는다
  })

  it("빈 칸을 채운 줄은 강조를 썼는데 서식을 못 맞췄을 때만 알린다", () => {
    const line = (md: string) => { const st = styledText(md); return { plain: st.plain, segs: [st.plain], flags: [st.flags[0] ?? 0] } }
    const missed = (md: string, style: { missed?: number } | undefined, applied: boolean) => cellEmphasisMissed(undefined, line(md), style, applied)
    assert.deepEqual([missed("**값**", {}, true), missed("**값**", { missed: 1 }, true), missed("**값**", undefined, true), missed("**값**", {}, false), missed("값", undefined, false)], [false, true, true, true, false])
  })

  it("띄어쓰기 수만 다르면 같은 글, 띄어쓰기를 넣고 빼거나 줄이 다르면 다른 글이다", () => {
    assert.equal(sameCellText("가나  다라 ", "가나 다라"), true)
    assert.equal(sameCellText("가나 다라", "가나다라"), false)
    assert.equal(sameCellText("가나\n다라", "가나 다라"), false)
  })

  const p = (t: string) => `<hp:p><hp:run charPrIDRef="0"><hp:t>${t}</hp:t></hp:run></hp:p>`
  const ctxOf = (xml: string) => ({ scans: [scanSectionXml(xml, 0)], sectionSplices: [[]] as SpliceEdit[][] })
  const book = { flagsOf: (id: string) => ({ 0: 0, 1: EMPH_BOLD, 2: EMPH_SUP } as Record<string, number>)[id], variant: (_: string, f: number) => ({ 0: "0", [EMPH_BOLD]: "1", [EMPH_SUP]: "2" } as Record<number, string>)[f] }

  it("맞는 글자 모양이 없으면 글만 넣고 못 옮긴 수를 센다", () => {
    const xml = `<hs:sec xmlns:hs="x" xmlns:hp="y">${p("가나 다라")}</hs:sec>`, ctx = ctxOf(xml)
    const o = styledText("가나 다라"), e = styledText("가나 *새로* 다라")
    const style = fallbackStyle(o, e, book as never)
    assert.equal(fallbackTextEdit(ctx, o.plain, e.plain, 0, 1, undefined, style), true)
    assert.ok(style.missed)
    assert.ok(applySplices(xml, ctx.sectionSplices[0]).includes("가나 새로 다라"))
  })

  it("표지 없이 위첨자이던 글 사이에 쓴 글은 위첨자가 아니다", () => {
    const xml = `<hs:sec xmlns:hs="x" xmlns:hp="y">${p("가나 라마").replace('"0"', '"2"')}</hs:sec>`, ctx = ctxOf(xml)
    const o = styledText("가나 라마"), e = styledText("가나 새말 라마"), style = fallbackStyle(o, e, book as never)
    assert.equal(fallbackTextEdit(ctx, o.plain, e.plain, 0, 1, undefined, style), true)
    assert.match(applySplices(xml, ctx.sectionSplices[0]), /charPrIDRef="0"><hp:t> ?새말 ?</)
  })

  const lined = (first: string, second: string) => `<hs:sec xmlns:hs="x" xmlns:hp="y"><hp:tbl rowCnt="1" colCnt="1"><hp:tr><hp:tc><hp:subList>${p(first)}${p(second)}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl></hs:sec>`
  const cellEdit = (xml: string, before: string, after: string) => {
    const ctx = { ...ctxOf(xml), charBook: book as never }
    const r = fallbackCellEdit(ctx, ctx.scans[0].tables[0].rows[0][0], styledText(before), styledText(after))
    return { r, out: applySplices(xml, ctx.sectionSplices[0]) }
  }
  const B = "<hp:lineBreak/>"

  it("줄 수가 같은 칸은 줄끼리 맞댄다", () => {
    const xml = lined(`가나${B}다라`, "마바")
    assert.equal(cellEdit(xml, "가나\n다라\n마바", "다라\n마바\n가나").out, lined(`다라${B}마바`, "가나"))
    assert.equal(cellEdit(xml, "가나\n다라\n마바", "하나\n두울\n세엣").out, lined(`하나${B}두울`, "세엣"))
    assert.equal(cellEdit(xml, "가나\n다라\n마바", "가나 끝\n다라\n앞 마바").out, lined(`가나 끝${B}다라`, "앞 마바"))
  })

  it("줄 수가 다른 칸과 빈 칸은 받지 않는다", () => {
    const xml = lined(`가나${B}다라`, "마바")
    assert.equal(cellEdit(xml, "가나\n다라\n마바", "가나\n마바").r, null)
    assert.equal(cellEdit(xml, "", "").r, null)
    assert.equal(cellEdit(xml, "가나\n다라\n다른 글", "가나\n다라\n고침").r, null)
  })

  it("줄바꿈이 든 새 글도 줄바꿈 요소와 서식을 함께 쓴다", () => {
    const xml = `<hs:sec xmlns:hs="x" xmlns:hp="y"><hp:tbl rowCnt="1" colCnt="1"><hp:tr><hp:tc><hp:subList>${p("가나 다라")}</hp:subList><hp:cellAddr colAddr="0" rowAddr="0"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc></hp:tr></hp:tbl></hs:sec>`
    const ctx = { ...ctxOf(xml), charBook: book as never }
    const r = fallbackTableEdits(ctx, ctx.scans[0].tables[0], [[styledText("가나 다라")]], [[styledText("가나 다라\n새 **줄**\n끝")]])
    assert.deepEqual([r.applied, r.unstyled], [1, []])
    const out = applySplices(xml, ctx.sectionSplices[0])
    assert.ok(out.includes(`<hp:run charPrIDRef="0"><hp:t>가나 다라${B}새 </hp:t></hp:run><hp:run charPrIDRef="1"><hp:t>줄</hp:t></hp:run><hp:run charPrIDRef="0"><hp:t>${B}끝</hp:t></hp:run>`), out)
  })

  it("칸을 못 짚어 글로 찾아 고친 칸에도 서식이 들어간다", () => {
    const xml = lined("가나 다라", "마바"), ctx = { ...ctxOf(xml), charBook: book as never }
    const r = fallbackTableEdits(ctx, undefined, [[styledText("가나 다라")]], [[styledText("가나 **새로** 다라")]], scanTableParagraphs(ctx.scans[0].tables[0]))
    assert.deepEqual([r.applied, r.failed, r.unstyled], [1, [], []])
    assert.match(applySplices(xml, ctx.sectionSplices[0]), /charPrIDRef="1"><hp:t>새로 ?</)
  })

  it("빈 칸에 굵게 채운 글은 못 옮긴 서식으로, 서식만 바꾼 칸은 따로 돌려준다", () => {
    const cell = (r: number, c: number, body: string) => `<hp:tc><hp:subList>${body}</hp:subList><hp:cellAddr colAddr="${c}" rowAddr="${r}"/><hp:cellSpan colSpan="1" rowSpan="1"/></hp:tc>`
    const xml = `<hs:sec xmlns:hs="x" xmlns:hp="y"><hp:tbl rowCnt="1" colCnt="3"><hp:tr>${cell(0, 0, p("성명"))}${cell(0, 1, '<hp:p><hp:run charPrIDRef="0"/></hp:p>')}${cell(0, 2, p("비고"))}</hp:tr></hp:tbl></hs:sec>`
    const ctx = ctxOf(xml), rows = (r: string[]) => [r.map(styledText)]
    const r = fallbackTableEdits(ctx, ctx.scans[0].tables[0], rows(["성명", "", "비고"]), rows(["성명", "**홍길동**", "**비고**"]))
    assert.equal(r.applied, 1)
    assert.deepEqual(r.failed, [])
    assert.deepEqual(r.unstyled, [{ before: "", after: "홍길동" }])
    assert.deepEqual(r.styleOnly, [{ before: "비고", after: "비고" }])
  })
})

describe("HWP 새 문단의 글자 모양 (newTextRuns)", () => {
  const TEXT = 6 // 견본 문단 글자 수(문단 끝 표시 빼고)
  /** shapes: [시작 자리, 글자 모양 id] 구간을 가진 문단 하나짜리 구역 */
  const scanOf = (shapes: Array<[number, number]>, len = TEXT) => {
    const header = Buffer.alloc(24)
    header.writeUInt32LE((0x80000000 | (len + 1)) >>> 0, 0)
    const cs = Buffer.alloc(shapes.length * 8)
    shapes.forEach(([at, id], k) => { cs.writeUInt32LE(at, k * 8); cs.writeUInt32LE(id, k * 8 + 4) })
    return [{ records: [{ data: header }, { data: cs }] }, { headerIdx: 0, charShapeIdx: 1 }] as unknown as Parameters<typeof newTextRuns> extends [infer S, infer T, ...unknown[]] ? [S, T] : never
  }
  // 글자 모양 id → 서식 비트. 7 은 읽지 못한 모양, 9 부터는 variant 가 새로 만든 것
  const FLAGS: Record<number, number | undefined> = { 0: 0, 1: EMPH_BOLD, 2: EMPH_SUP, 3: 0 }
  const book = { flagsOf: (id: number) => FLAGS[id], variant: (id: number, f: number) => (f === 32 ? undefined : 100 + id * 10 + f), added: () => [] }
  const run = (shapes: Array<[number, number]>, flags: number[], shown?: number, len?: number) => newTextRuns(...scanOf(shapes, len), flags, book, shown)

  it("바탕은 표지로 보이는 서식이 없는 첫 모양이고, 서식 글자는 견본의 그 모양을 쓴다", () => {
    assert.deepEqual(run([[0, 1], [2, 3]], [0, 0, EMPH_BOLD]), { runs: [[0, 3], [2, 1]], missed: false })
    assert.deepEqual(run([[0, 2], [1, 0]], [0, 0]), { runs: [[0, 0]], missed: false })
  })

  it("통째 굵은 문단은 굵게 두고, 통째 위첨자면 위첨자를 뺀 모양을 만든다", () => {
    assert.deepEqual(run([[0, 1]], [0, 0]), { runs: [[0, 1]], missed: false })
    assert.deepEqual(run([[0, 2]], [0, 0]), { runs: [[0, 120]], missed: false })
  })

  it("문단 끝 표시만 덮는 구간은 견본 글로 치지 않는다", () => {
    assert.deepEqual(run([[0, 1], [TEXT, 0]], [0, 0]), { runs: [[0, 1]], missed: false })
    assert.deepEqual(run([[0, 1]], [0, 0], undefined, 0), { runs: [[0, 1]], missed: false }) // 빈 문단은 첫 모양
  })

  it("제목은 굵기가 갈려도 견본 첫 모양을 물려받는다", () => {
    assert.deepEqual(run([[0, 1], [2, 0]], [0], EMPH_SUP | 32), { runs: [[0, 1]], missed: false })
  })

  it("만들 수 없는 서식이나 읽지 못한 모양은 missed 로 알린다", () => {
    assert.deepEqual(run([[0, 0]], [0, 32]), { runs: [[0, 0]], missed: true })
    assert.deepEqual(run([[0, 7]], [EMPH_BOLD]), { missed: true })
    assert.deepEqual(run([[0, 7]], [0]), { missed: false })
  })
})

describe("새 글 서식: 이어진 빈칸이 든 새 글은 글로 찾아 고친다", () => {
  for (const format of FORMATS) it(`새 낱말은 서식대로 들어가고, 강조만 바꾼 이웃 칸은 알린다 (${format})`, async () => {
    const src = await docOf(format, `${table("가을 행사 일정", "일정 표")}\n| 장소 | 구청 광장 |`)
    const bold = await edit(format, src, md => md.replace("가을 행사", "가을  **문화** 행사"))
    assert.deepEqual([bold.applied, bold.notes], [1, []])
    assert.ok(bold.runs.includes("문화[굵게]"), bold.runs.join("|"))
    const both = await edit(format, src, md => md.replace("| 일정 표 |", "| **일정 표** |").replace("가을 행사", "가을  고친 행사"))
    assert.deepEqual([both.applied, both.notes.length], [1, 1])
    assert.match(both.notes[0], STYLE_ONLY)
  })
})

describe("새 글 서식: 글상자나 그림이 든 칸 (HWPX)", () => {
  const rect = `<hp:rect id="9" zOrder="3" numberingType="PICTURE" textWrap="TOP_AND_BOTTOM" textFlow="BOTH_SIDES" lock="0" dropcapstyle="None" href="" groupLevel="0" instid="9" ratio="0"><hp:sz width="20000" widthRelTo="ABSOLUTE" height="8000" heightRelTo="ABSOLUTE" protect="0"/><hp:pos treatAsChar="0" affectLSpacing="0" flowWithText="1" allowOverlap="0" holdAnchorAndSO="0" vertRelTo="PARA" horzRelTo="PARA" vertAlign="TOP" horzAlign="LEFT" vertOffset="0" horzOffset="0"/><hp:drawText lastWidth="20000" name="" editable="0"><hp:subList id="" textDirection="HORIZONTAL" lineWrap="BREAK" vertAlign="TOP"><hp:p paraPrIDRef="0" styleIDRef="0"><hp:run charPrIDRef="0"><hp:t>상자 안 글</hp:t></hp:run></hp:p></hp:subList></hp:drawText></hp:rect>`
  const withBox = () => docOf("hwpx", `${table("가을 행사", "일정 표")}\n| 장소 | 구청 **광장** |`, x => x.replace("<hp:t>가을 행사</hp:t>", `<hp:t>가을 행사</hp:t>${rect}`))

  it("새로 쓴 굵은 낱말이 들어간다", async () => {
    const r = await edit("hwpx", await withBox(), md => md.replace("가을 행사", "가을 **문화** 행사"))
    assert.deepEqual([r.applied, r.notes], [1, []])
    assert.ok(r.runs.includes("문화[굵게]"), r.runs.join("|"))
  })

  it("남은 글의 강조를 바꾸면 알리고, 강조만 바꾼 칸도 알린다", async () => {
    const kept = await edit("hwpx", await withBox(), md => md.replace("가을 행사", "**가을** 새 행사"))
    assert.equal(kept.applied, 1)
    assert.equal(kept.notes.length, 1)
    assert.match(kept.notes[0], EMPHASIS)
    const only = await edit("hwpx", await withBox(), md => md.replace("| 일정 표 |", "| **일정 표** |").replace("가을 행사", "가을 고친 행사"))
    assert.equal(only.applied, 1)
    assert.equal(only.notes.length, 1)
    assert.match(only.notes[0], STYLE_ONLY)
  })
})
