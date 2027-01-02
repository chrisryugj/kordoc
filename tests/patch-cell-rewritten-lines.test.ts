/**
 * 표 칸의 글을 모두 새로 쓰면서 줄 수를 바꾼 편집 (patch, HWPX·HWP 같은 시험).
 * 옛 줄과 닮은 새 줄이 없으면 옛 줄을 다 빼고 새 줄을 다 더하는 것으로 봤다. 칸에는 문단이 하나는 있어야 해서 마지막 옛 문단이 빈 채로
 * 새 줄 사이에 남았고(자동 번호 칸이면 글 없는 번호가 찍힌다), 새 줄의 모양도 모두 첫 문단을 본떴다
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import JSZip from "jszip"
import { hwpToHwpx } from "../src/index.js"
import { docOf, edit, FORMATS, type Format } from "./fixtures/patch-doc.js"
import { headDoc, N } from "./fixtures/head-doc.js"

const grid = (...lines: string[]) => `| 구분 | 내용 |\n| --- | --- |\n| 부제 | ${lines.join("<br>")} |`
const merged = (...lines: string[]) => `<table><tr><td colspan="2">제목 칸</td></tr><tr><td>부제</td><td>${lines.join("<br>")}</td></tr></table>`
const OLD = ["산책로 정비", "난간 설치", "화단 손질"], NEW = ["조명 교체", "바닥 포장", "의자 놓기"]

/** 마지막 칸의 줄마다 [글, 문단 모양] (HWP 는 한 줄 칸에 더한 줄을 강제 줄바꿈으로 넣는다) */
async function lastCell(format: Format, data: Uint8Array): Promise<Array<[string, number]>> {
  const zip = await JSZip.loadAsync(format === "hwp" ? await hwpToHwpx(data) : data)
  const cell = (await zip.file("Contents/section0.xml")!.async("string")).match(/<hp:tc\b[\s\S]*?<\/hp:tc>/g)!.pop()!
  return cell.match(/<hp:p\b[\s\S]*?<\/hp:p>/g)!.flatMap(p => p.replace(/<hp:lineBreak\/>/g, "\n").replace(/<[^>]+>/g, "").split("\n").map((text): [string, number] => [text, Number(/paraPrIDRef="(\d+)"/.exec(p)![1])]))
}

for (const format of FORMATS) describe(`patch: 줄 수를 바꿔 새로 쓴 칸 (${format})`, () => {
  for (const [shape, make] of [["여러 열 표", grid], ["병합 표", merged]] as const) it(`${shape}: 빈 문단이 남지 않는다`, async () => {
    for (const [was, now] of [[1, 2], [1, 3], [2, 1], [2, 3], [3, 1], [3, 2]]) {
      const r = await edit(format, await docOf(format, make(...OLD.slice(0, was))), md => md.replace(OLD.slice(0, was).join("<br>"), NEW.slice(0, now).join("<br>")))
      assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
      assert.deepEqual((await lastCell(format, r.data)).map(([text]) => text), NEW.slice(0, now), `${was}줄 → ${now}줄`)
    }
  })

  it("새 줄은 같은 차례의 옛 줄 모양을 물려받고, 더한 줄은 마지막 줄을 본뜬다", async () => {
    const shaped = (xml: string) => OLD.slice(0, 2).reduce((x, text, i) => x.replace(new RegExp(`(<hp:p\\b[^>]*paraPrIDRef=")\\d+("(?:(?!<hp:p\\b)[\\s\\S])*?<hp:t>${text})`), `$1${i + 1}$2`), xml)
    const src = await docOf(format, grid(...OLD.slice(0, 2)), shaped)
    const before = (await lastCell(format, src)).map(([, pr]) => pr)
    assert.notEqual(before[0], before[1])
    const r = await edit(format, src, md => md.replace(OLD.slice(0, 2).join("<br>"), NEW.join("<br>")))
    assert.deepEqual(await lastCell(format, r.data), [[NEW[0], before[0]], [NEW[1], before[1]], [NEW[2], before[1]]])
  })

  it("자동 번호 칸에 글 없는 번호가 남지 않는다", async () => {
    const src = await headDoc(format, grid(...OLD.map(s => N + s)))
    const r = await edit(format, src, md => md.replace(/1(\\?\.) 산책로 정비<br>2\\?\. 난간 설치<br>3\\?\. 화단 손질/, `1$1 ${NEW[0]}<br>2$1 ${NEW[1]}`))
    assert.deepEqual([r.applied, r.notes, r.back], [1, [], r.want])
    assert.deepEqual((await lastCell(format, r.data)).map(([text]) => text), NEW.slice(0, 2))
  })
})
