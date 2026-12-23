/**
 * 그림·중첩 표가 든 표 칸의 글 고치기 (patch, HWPX·HWP 같은 시험).
 * 줄 번호로 맞대던 때는 그림 문단이 한 줄로 끼어 글이 옆 문단에 들어가거나 칸 편집을 통째 거절했고, 그림 자리를 옮긴 편집은 말없이 무시했다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { hwpToHwpx, openHwpxDocument, patchHwp, patchHwpx, patchHwpxBlocks } from "../src/index.js"
import { noteObjectMove, PICTURE, planCellEdit, type CellPara } from "../src/roundtrip/cell-plan.js"
import { docOf, edit, FORMATS, markdownOf, table, type Format } from "./fixtures/patch-doc.js"

const PIC = "![그림](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==)"
const NEST = "<table><tr><td>안쪽 하나</td><td>안쪽 둘</td></tr></table>"
const MOVED = /칸 안 그림·표의 자리 변경은 미지원/
const merged = (cell: string) => `<table>\n<tr><td colspan="2">구분 칸</td></tr>\n<tr><td>일정 표</td><td>${cell}</td></tr>\n</table>`
/** 칸 마크다운에서 그림은 [그림], 중첩 표는 [표] */
const short = (md: string) => md.replace(/<table>\n?<tr><t[dh]>안쪽[\s\S]*?<\/table>/g, "[표]").replace(/<img [^>]*>|!\[image\]\([^)]*\)/g, "[그림]")
const cellOf = (md: string): string => {
  const s = short(md)
  return (/<td>일정 표<\/td><td>([\s\S]*?)<\/td>/.exec(s) ?? /\| 일정 표 \| (.*?) \|/.exec(s))?.[1] ?? s
}
async function pictures(format: Format, data: Uint8Array): Promise<number> {
  const zip = await JSZip.loadAsync(format === "hwp" ? await hwpToHwpx(data) : data)
  return ((await zip.file("Contents/section0.xml")!.async("string")).match(/<hp:pic\b/g) ?? []).length
}

for (const format of FORMATS) for (const [shape, doc] of [["GFM 칸", (c: string) => table(c, "일정 표")], ["병합 칸", merged]] as const) {
  describe(`patch: 그림이 든 ${shape} (${format})`, () => {
    /** cell 칸을 change 로 고쳐 [되읽은 칸, 알림] */
    const run = async (cell: string, change: (md: string) => string): Promise<{ cell: string; notes: string[]; applied: number }> => {
      const src = await docOf(format, doc(cell))
      const md = await markdownOf(src), want = change(md)
      assert.notEqual(want, md, md)
      const r = await (format === "hwp" ? patchHwp : patchHwpx)(src, want)
      assert.ok(r.success)
      const data = r.data ?? src
      assert.equal(await pictures(format, data), await pictures(format, src), "그림 수")
      return { cell: cellOf(await markdownOf(data)), notes: r.skipped.map(s => s.reason), applied: r.applied }
    }
    /** 칸에서 그림 표기 */
    const token = shape === "GFM 칸" ? /!\[image\]\([^)]*\)/ : /<img [^>]*>/

    it("그림 앞뒤 글을 고치면 그 글만 바뀐다", async () => {
      assert.deepEqual(await run(`첫째 줄의 글<br>${PIC}<br>셋째 줄의 글`, md => md.replace("셋째 줄의", "셋째 줄의 새")), { cell: "첫째 줄의 글<br>[그림]<br>셋째 줄의 새 글", notes: [], applied: 1 })
      assert.deepEqual(await run(`첫째 줄의 글<br>${PIC}<br>셋째 줄의 글`, md => md.replace("첫째 줄의", "첫째 줄의 새")), { cell: "첫째 줄의 새 글<br>[그림]<br>셋째 줄의 글", notes: [], applied: 1 })
    })
    it("그림 앞이나 뒤에 줄을 더하고 뺀다", async () => {
      const src = `첫째 줄의 글<br>${PIC}<br>셋째 줄의 글`
      assert.deepEqual(await run(src, md => md.replace("첫째 줄의 글", "첫째 줄의 글<br>새로 더한 문장")), { cell: "첫째 줄의 글<br>새로 더한 문장<br>[그림]<br>셋째 줄의 글", notes: [], applied: 1 })
      assert.deepEqual(await run(src, md => md.replace("셋째 줄의 글", "새로 더한 문장<br>셋째 줄의 글")), { cell: "첫째 줄의 글<br>[그림]<br>새로 더한 문장<br>셋째 줄의 글", notes: [], applied: 1 })
      assert.deepEqual(await run(src, md => md.replace("<br>셋째 줄의 글", "")), { cell: "첫째 줄의 글<br>[그림]", notes: [], applied: 1 })
    })
    it("한 문단에 글과 그림이 같이 있어도 글만 고치고, 사이에 줄을 더한다", async () => {
      const src = `담당 부서의 글 ${PIC}`
      assert.deepEqual(await run(src, md => md.replace("담당 부서의 글", "담당 부서의 새 글")), { cell: "담당 부서의 새 글<br>[그림]", notes: [], applied: 1 })
      const r = await run(src, md => md.replace("담당 부서의 글", "담당 부서의 글<br>새로 더한 문장"))
      assert.deepEqual([r.cell, r.notes], ["담당 부서의 글<br>새로 더한 문장<br>[그림]", []])
    })
    it("그림뿐인 칸에 앞이나 뒤 글을 쓴다", async () => {
      for (const [change, want] of [[(t: string) => `새로 더한 문장<br>${t}`, "새로 더한 문장<br>[그림]"], [(t: string) => `${t}<br>새로 더한 문장`, "[그림]<br>새로 더한 문장"]] as const) {
        const r = await run(PIC, md => md.replace(token, change))
        assert.deepEqual([r.cell, r.notes], [want, []])
      }
    })
    it("강제 줄바꿈이 든 문단 옆 그림도 그대로 두고 그 줄만 고친다", async () => {
      const src = await docOf(format, doc(`첫째 줄의 글 둘째 줄의 글<br>${PIC}`), x => x.replace("첫째 줄의 글 둘째 줄의 글", "첫째 줄의 글<hp:lineBreak/>둘째 줄의 글"))
      const r = await edit(format, src, md => md.replace("둘째 줄의 글", "둘째 줄의 **새로운** 글"))
      assert.deepEqual([r.applied, r.notes, cellOf(r.back).replace(/\*/g, "")], [1, [], "첫째 줄의 글<br>둘째 줄의 새로운 글<br>[그림]"])
      assert.ok(r.runs.map(t => t.trim()).includes("새로운[굵게]"), r.runs.join("|"))
    })
    it("새로 쓴 굵은 낱말은 굵게 들어간다", async () => {
      const src = await docOf(format, doc(`첫째 줄의 글<br>${PIC}`))
      const r = await edit(format, src, md => md.replace("첫째 줄의 글", "첫째 줄의 글<br>새로 **더한** 문장"))
      assert.deepEqual([r.applied, r.notes], [1, []])
      assert.ok(r.runs.map(t => t.trim()).includes("더한[굵게]"), r.runs.join("|"))
    })
    it("그림 앞뒤 글의 차례를 바꾸면 글 문단을 옮겨 그 차례로 만든다", async () => {
      const r = await run(`첫째 줄의 글<br>${PIC}<br>셋째 줄의 글`, md => { const t = token.exec(md)![0]; return md.replace(`<br>${t}<br>셋째 줄의 글`, `<br>셋째 줄의 새 글<br>${t}`) })
      assert.deepEqual([r.cell, r.notes], ["첫째 줄의 글<br>셋째 줄의 새 글<br>[그림]", []])
    })
    it("글과 한 문단에 있는 그림 뒤로 글을 옮겨도 그 차례로 만든다", async () => {
      const r = await run(`담당 부서의 글 ${PIC}`, md => { const t = token.exec(md)![0]; return md.replace(`담당 부서의 글<br>${t}`, `${t}<br>담당 부서의 새 글`) })
      assert.deepEqual([r.cell, r.notes], ["[그림]<br>담당 부서의 새 글", []])
    })
    it("한 문단에 있는 두 그림 사이에는 줄을 못 넣어, 글만 넣고 알린다", async () => {
      const r = await run(`담당 부서의 글 ${PIC}${PIC}`, md => { const [t, u] = md.match(new RegExp(token.source, "g"))!; return md.replace(`${t}<br>${u}`, `${t}<br>새로 더한 문장<br>${u}`) })
      assert.ok(r.cell.includes("새로 더한 문장"), r.cell)
      assert.ok(r.notes.length === 1 && MOVED.test(r.notes[0]), r.notes.join())
    })
    it("두 그림 사이로 글만 옮긴 편집은 칸을 그대로 두고 알린다", async () => {
      const r = await run(`담당 부서의 글 ${PIC}${PIC}<br>둘째 줄의 글`, md => { const u = md.match(new RegExp(token.source, "g"))![1]; return md.replace(`${u}<br>둘째 줄의 글`, `둘째 줄의 글<br>${u}`) })
      assert.deepEqual([r.cell, r.applied, r.notes.length], ["담당 부서의 글<br>[그림]<br>[그림]<br>둘째 줄의 글", 0, 1])
      assert.match(r.notes[0], MOVED)
    })
    it("그림을 더하거나 빼는 편집은 받지 않는다고 알린다", async () => {
      for (const change of [(md: string) => md.replace("셋째 줄의 글", shape === "GFM 칸" ? "셋째 줄의 글<br>![image](image_009.png)" : '셋째 줄의 글<br><img src="image_009.png" alt="image">'), (md: string) => md.replace(new RegExp(token.source + "<br>"), "")]) {
        const r = await run(`첫째 줄의 글<br>${PIC}<br>셋째 줄의 글`, change)
        assert.equal(r.cell, "첫째 줄의 글<br>[그림]<br>셋째 줄의 글")
        assert.ok(r.notes.length > 0 && /이미지|그림/.test(r.notes[0]), r.notes.join())
      }
    })
  })
}

for (const format of FORMATS) {
  const run = async (md: string, change: (md: string) => string) => {
    const src = await docOf(format, md), r = await edit(format, src, change)
    return { ...r, back: short(r.back), want: short(r.want) }
  }

  describe(`patch: 중첩 표가 든 칸 (${format})`, () => {
    it("표 앞뒤 글을 고치고 줄을 더한다", async () => {
      for (const change of [
        (m: string) => m.replace("담당 부서의 글", "담당 부서의 새 글"),
        (m: string) => m.replace("둘째 줄의 글", "둘째 줄의 새 글"),
        (m: string) => m.replace("담당 부서의 글", "담당 부서의 글<br>새로 더한 문장"),
        (m: string) => m.replace("둘째 줄의 글", "둘째 줄의 글<br>새로 더한 문장"),
      ]) {
        const r = await run(merged(`담당 부서의 글${NEST}둘째 줄의 글`), change)
        assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
      }
    })
    it("그림과 안쪽 표의 차례를 바꾼 편집은 칸을 그대로 두고 알린다", async () => {
      const cell = `담당 부서의 글<br>${PIC}<br>${NEST}<br>둘째 줄의 글`
      const r = await run(merged(cell), m => m.replace(/(<img [^>]*>)<br>(<table>[\s\S]*?<\/table>)/, "$2<br>$1"))
      assert.deepEqual([r.applied, r.notes.length, cellOf(r.back)], [0, 1, "담당 부서의 글<br>[그림]<br>[표]<br>둘째 줄의 글"])
      assert.match(r.notes[0], MOVED)
    })
    it("안쪽 표에 든 그림은 바깥 칸의 그림으로 치지 않는다", async () => {
      const src = `<img src="${PIC.slice(PIC.indexOf("(") + 1, -1)}" alt="그림">`
      const cell = `앞 문장의 글<br><table><tr><td>안쪽 칸</td><td>${src}</td></tr></table><br>뒤 문장의 글`
      for (const line of ["앞 문장의 글", "뒤 문장의 글"]) {
        const r = await run(merged(cell), m => m.replace(line, `${line}<br>새로 더한 문장`))
        assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
      }
    })
    it("강제 줄바꿈이 든 칸에서 그림과 안쪽 표의 차례와 글을 함께 바꾸면 알리고, 글은 넣을 수 있을 때 넣는다", async () => {
      const src = await docOf(format, merged(`첫 줄의 글 둘째 줄의 글<br>${PIC}<br>${NEST}`), x => x.replace("첫 줄의 글 둘째 줄의 글", "첫 줄의 글<hp:lineBreak/>둘째 줄의 글"))
      const r = await edit(format, src, m => m.replace(/(<img [^>]*>)<br>(<table>[\s\S]*?<\/table>)/, "$2<br>$1").replace("첫 줄의 글", "첫 줄의 새 글"))
      const done = format === "hwpx" // HWP 는 이런 칸을 받지 않는다고 알린다
      assert.deepEqual([r.applied, r.notes.length, cellOf(short(r.back))], [done ? 1 : 0, 1, `첫 줄의 ${done ? "새 " : ""}글<br>둘째 줄의 글<br>[그림]<br>[표]`])
      if (done) assert.match(r.notes[0], MOVED)
    })
    it("표뿐인 칸에도 앞뒤로 글을 쓴다", async () => {
      for (const change of [(m: string) => m.replace(/<td>(<table>)/, "<td>새로 더한 문장<br>$1"), (m: string) => m.replace(/(<\/table>)\n?<\/td>/, "$1<br>새로 더한 문장</td>")]) {
        const r = await run(merged(NEST), change)
        assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
      }
    })
  })

  describe(`patch: 1×1·1열 표의 그림 (${format})`, () => {
    it("상자 안 그림 줄을 지나 글을 고치고 줄을 더하고 뺀다", async () => {
      const box = `| 상자 안의 글<br>${PIC}<br>마지막 문장의 글 |\n| --- |\n\n둘째 문단 글`
      for (const change of [
        (m: string) => m.replace("마지막 문장의 글", "마지막 문장의 새 글"),
        (m: string) => m.replace("상자 안의 글", "상자 안의 글\n새로 더한 문장"),
        (m: string) => m.replace("마지막 문장의 글", "마지막 문장의 글\n새로 더한 문장"),
        (m: string) => m.replace("상자 안의 글\n", ""),
      ]) {
        const r = await run(box, change)
        assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
      }
    })
    it("1열 표에서 행 글을 다 지우면 행이 남는다고 알린다", async () => {
      const r = await run("<table><tr><td>첫 칸의 글</td></tr><tr><td>둘째 칸의 글</td></tr></table>\n\n둘째 문단 글", m => m.replace("첫 칸의 글\n", ""))
      assert.ok(r.notes.some(n => /1열 표의 행 삭제는 미지원/.test(n)), r.notes.join())
      assert.ok(!r.back.includes("첫 칸의 글") && r.back.includes("둘째 칸의 글"), r.back)
    })
  })
}

describe("칸의 줄 계획 (planCellEdit)", () => {
  const P = "![image](a.png)", blank: CellPara = { lines: [""], objects: [] }, picture: CellPara = { lines: [""], objects: [PICTURE] }
  /** 글을 쓸 줄 번호, 새로 더하는 문단 수, 한 줄 채우기인지 */
  const plan = (paras: CellPara[], after: string) => {
    const p = planCellEdit(paras, P, after)!
    assert.ok(p.changed, after)
    return [p.steps.flatMap(s => (s.kind === "text" ? [s.line] : [])), p.steps.filter(s => s.kind === "add").length, p.fill]
  }
  it("그림뿐인 칸은 있는 빈 문단과 그림 문단의 글 자리를 먼저 쓰고, 모자랄 때만 줄을 더한다", () => {
    assert.deepEqual(plan([picture], `새 글<br>${P}`), [[0], 0, true])
    assert.deepEqual(plan([blank, picture], `새 글<br>${P}`), [[0], 0, true])
    assert.deepEqual(plan([picture, blank], `${P}<br>새 글`), [[1], 0, false])
    assert.deepEqual(plan([picture], `새 글<br>둘째 글<br>${P}`), [[0], 1, false])
  })
  it("글과 그림이 한 문단이면 강조가 없을 때만 그 사이에 줄을 넣고, 아니면 그 문단의 그림이 다 나온 뒤에 둔다", () => {
    const both: CellPara = { lines: ["담당 부서의 글"], objects: [PICTURE, PICTURE] }
    /** 단계의 차례(글·그림·더한 줄)와 마크다운과 같은 자리인지 */
    const steps = (first: string, added: string) => {
      const p = planCellEdit([both], `${first}<br>${P}<br>${P}`, `${first}<br>${added}<br>${P}<br>${P}`)!
      return [p.steps.map(s => (s.kind === "text" ? "글" : s.kind === "hold" ? "그림" : s.owner === undefined ? "새 문단" : "새 줄")).join(" "), p.exact]
    }
    assert.deepEqual(steps("담당 부서의 글", "새 줄 하나"), ["글 새 줄 그림 그림", true])
    assert.deepEqual(steps("담당 부서의 글", "**새 줄** 하나"), ["글 그림 그림 새 문단", false])
    assert.deepEqual(steps("**담당** 부서의 글", "새 줄 하나"), ["글 그림 그림 새 문단", false])
  })
  it("이미 다른 이유로 알린 칸에는 자리 변경을 더 알리지 않는다", () => {
    const notes = (applied: number, before: number) => {
      const skipped = Array.from({ length: 1 }, () => ({ reason: "셀 콘텐츠 구조 복잡" }))
      noteObjectMove(skipped, applied, before, `담당 부서의 글<br>${P}`, `${P}<br>담당 부서의 글`)
      return skipped.length
    }
    assert.deepEqual([notes(0, 0), notes(0, 1), notes(1, 0)], [1, 2, 2])
  })
})

describe("편집 세션: 그림이 든 칸 (HWPX)", () => {
  it("그림만 옮긴 칸 글은 못 옮겼다고 알리고, 글을 고치면 들어간다", async () => {
    const src = await docOf("hwpx", table(`담당 부서의 글<br>${PIC}<br>둘째 줄의 글`, "일정 표"))
    const s = await openHwpxDocument(src), blockIndex = s.blocks.findIndex(b => b.type === "table"), text = s.blocks[blockIndex].table!.cells[1][1].text
    const image = /!\[image\]\([^)]*\)/.exec(text)![0]
    const set = async (t: string) => patchHwpxBlocks(src, [{ blockIndex, cells: [{ row: 1, col: 1, text: t }] }])
    const moved = await set(`${image}\n담당 부서의 글\n둘째 줄의 글`)
    assert.equal(moved.skipped.length, 1)
    assert.match(moved.skipped[0].reason, MOVED)
    assert.deepEqual((await set(text)).skipped, [])
    const fixed = await set(text.replace("둘째 줄의 글", "둘째 줄의 새 글"))
    assert.deepEqual([fixed.applied, fixed.skipped], [1, []])
    assert.equal(cellOf(await markdownOf(fixed.data!)), "담당 부서의 글<br>[그림]<br>둘째 줄의 새 글")
  })
})
