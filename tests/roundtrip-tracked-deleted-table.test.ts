/**
 * patch(HWPX) 변경 추적 삭제 표 (#287): 삭제 표시된 표는 파서가 내지 않으므로 소스맵 표 서수에서도 빼고,
 * 글 찾기 경로가 고치지 못한 중첩표 칸 편집은 skipped 로 남긴다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { markdownToHwpx, parse, patchHwpx } from "../src/index.js"
import { hiddenCellEdits } from "../src/roundtrip/patcher.js"
import { splitMarkdownUnits } from "../src/roundtrip/markdown-units.js"

const SRC = `# 신청서

<table>
<tr><th>1. 일반 칸 제목</th></tr>
<tr><td>일반 칸의 안내문</td></tr>
<tr><th>2. 중첩 표가 든 칸 제목</th></tr>
<tr><td>표 밖 글줄<br><table>
<tr><th>이름</th><th>수량</th></tr>
<tr><td>가나다</td><td>100</td></tr>
</table></td></tr>
</table>
`

/** 바깥 표 문단 앞에 삭제 표시된 표 하나를 끼운다 (한/글 저장본의 deleteBegin·deleteEnd 꼴) */
async function trackedHwpx(): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(await markdownToHwpx(SRC))
  const x = await zip.file("Contents/section0.xml")!.async("string")
  const starts = [...x.matchAll(/<hp:tbl\b/g)].map(m => m.index!)
  const inner = x.slice(starts[1], x.indexOf("</hp:tbl>") + "</hp:tbl>".length)
  const dead = inner.replace("이름", "삭제된 머리").replace("가나다", "삭제된 값").replace(/<hp:tbl id="\d+"/, '<hp:tbl id="9001"')
  const p = x.lastIndexOf("<hp:p ", starts[0])
  const ptag = x.slice(p, x.indexOf(">", p) + 1)
  const run = /<hp:run\b[^>]*>/.exec(x.slice(p, starts[0]))![0]
  const para = `${ptag}${run}<hp:t><hp:deleteBegin Id="1" TcId="1"/></hp:t>${dead}<hp:t><hp:deleteEnd Id="1" TcId="1" paraend="1"/></hp:t></hp:run></hp:p>`
  zip.file("Contents/section0.xml", x.slice(0, p) + para + x.slice(p))
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }))
}

describe("patch 변경 추적 삭제 표 (#287)", () => {
  it("삭제 표시된 표가 앞에 있어도 일반 칸·중첩표 칸·둘을 함께 고친 편집이 모두 반영", async () => {
    const hwpx = await trackedHwpx()
    const md = (await parse(hwpx, { layoutTables: "keep" })).markdown
    assert.ok(!md.includes("삭제된 값"), "파서는 삭제 표를 내지 않는다")
    const cases: Array<[string, Array<[string, string]>]> = [
      ["A", [["일반 칸의 안내문", "일반 칸 수정A"]]],
      ["B", [["가나다", "수정B"]]],
      ["C", [["표 밖 글줄", "표 밖 수정C"]]],
      ["D", [["일반 칸의 안내문", "일반 칸 수정A"], ["가나다", "수정B"]]],
    ]
    for (const [name, edits] of cases) {
      const edited = edits.reduce((s, [a, b]) => s.replace(a, b), md)
      const r = await patchHwpx(hwpx, edited)
      assert.ok(r.success, r.error)
      assert.deepEqual(r.skipped, [], `${name}: ${JSON.stringify(r.skipped)}`)
      assert.equal(r.applied, edits.length, name)
      const again = (await parse(r.data!, { layoutTables: "keep" })).markdown
      for (const [, b] of edits) assert.ok(again.includes(b), `${name}: ${b}`)
      // 삭제 표 자체는 원본 그대로 남는다
      const sec = await (await JSZip.loadAsync(r.data!)).file("Contents/section0.xml")!.async("string")
      assert.ok(sec.includes("삭제된 값"), name)
    }
  })

  it("중첩표 안만 바뀐 칸은 글 찾기 경로가 놓치지 않게 따로 보고한다", () => {
    const [orig] = splitMarkdownUnits(SRC.split("\n").slice(2).join("\n"))
    const [edited] = splitMarkdownUnits(SRC.replace("가나다", "수정B").split("\n").slice(2).join("\n"))
    const hidden = hiddenCellEdits(orig, edited)
    assert.equal(hidden.length, 1)
    assert.match(hidden[0].after, /수정B/)
    // 보이는 칸 글이 바뀐 칸은 보고하지 않는다(글 찾기 경로 몫)
    const [visible] = splitMarkdownUnits(SRC.replace("표 밖 글줄", "표 밖 수정").split("\n").slice(2).join("\n"))
    assert.deepEqual(hiddenCellEdits(orig, visible), [])
  })
})
