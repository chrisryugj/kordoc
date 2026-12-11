/**
 * 60차 리뷰: 문서 비교의 같은 블록 판정(compare.ts prepareBlock key)이 표를 "행×열 + 칸 글" 로만 봐, 칸 병합(colSpan·rowSpan)만
 * 바뀐 표는 마크다운이 다른데(<td colspan="2"> ↔ 빈 칸 둘) unchanged(유사도 1)로 나왔다. 59차 수정(각주·헤딩 단계·링크·목록 종류)과 같은 꼴
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, parse, compare } from "../src/index.js"

const cases: Array<[string, string, string]> = [
  ["가로 병합", "<table><tr><td colspan=\"2\">가</td></tr><tr><td>나</td><td>다</td></tr></table>", "<table><tr><td>가</td><td></td></tr><tr><td>나</td><td>다</td></tr></table>"],
  ["세로 병합", "<table><tr><td rowspan=\"2\">가</td><td>나</td></tr><tr><td>다</td></tr></table>", "<table><tr><td>가</td><td>나</td></tr><tr><td></td><td>다</td></tr></table>"],
]

for (const [name, ta, tb] of cases) {
  test(`문서 비교: ${name}만 바뀐 표는 modified 다`, async () => {
    const a = await markdownToHwpx(`앞 문단\n\n${ta}\n\n뒤 문단`), b = await markdownToHwpx(`앞 문단\n\n${tb}\n\n뒤 문단`)
    const pa = await parse(a), pb = await parse(b)
    assert.notEqual(pa.markdown, pb.markdown, "마크다운이 다르다(시험 전제)")
    const r = await compare(a, b)
    assert.deepEqual(r.stats, { added: 0, removed: 0, modified: 1, unchanged: 2 })
    const d = r.diffs.find(x => x.type === "modified")!
    assert.equal(d.before?.type, "table")
    assert.ok(d.similarity! < 1)
  })

  test(`문서 비교: 같은 ${name} 표끼리는 unchanged 그대로`, async () => {
    const a = await markdownToHwpx(`앞 문단\n\n${ta}\n\n뒤 문단`)
    const r = await compare(a, await markdownToHwpx(`앞 문단\n\n${ta}\n\n뒤 문단`))
    assert.deepEqual(r.stats, { added: 0, removed: 0, modified: 0, unchanged: 3 })
  })
}
