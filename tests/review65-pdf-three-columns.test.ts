/** 65차 pdf-3col-1: 세 단 본문 쪽이 줄마다 가로로 섞이거나 가짜 3열 표가 되던 것 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { parse } from "../src/index.js"
import { grid, line, makePdf, text, width } from "./review65-pdf-helpers.js"

const S = ["구청은 지난달부터 골목길 조명을 밝은 등으로 바꾸고 있으며 올해 안에 주택가 전 구간을 마칠 예정이다.", "주민이 직접 고른 화단 꽃은 봄과 가을에 한 번씩 심고 물 주기는 마을 봉사단이 맡아 돌본다.",
  "작은 도서관은 저녁 아홉 시까지 문을 열어 퇴근한 주민도 책을 빌리고 돌려줄 수 있게 되었다.", "어르신을 위한 휴대 전화 교육은 매주 화요일과 목요일에 열리며 신청은 동 주민 센터에서 받는다.", "장마에 대비하여 빗물받이를 모두 청소하였고 막힘이 잦은 곳에는 거름망을 새로 달아 두었다."]
const XS = [45, 218, 391], W = 158
const wrap = (t: string): string[] => { const out: string[] = []; while (t) { let c = ""; while (t && width(c + t[0], 9) <= W) { c += t[0]; t = t.slice(1) } out.push(c.trim()) } return out }
const columnLines = (rows: number, from: number) => { const out: string[] = []; for (let k = from; out.length < rows; k++) out.push(...wrap(S[k % S.length]!)); return out.slice(0, rows) }
const squash = (s: string) => s.replace(/[\s|\\*#-]+/g, "")

describe("세 단 소식지 쪽", () => {
  const cols = [columnLines(40, 0), columnLines(36, 2), columnLines(40, 4)]
  const body = text(200, 790, "우리 동네 소식 12월호", 18) + cols.map((ls, c) => ls.map((l, i) => text(XS[c]!, 750 - i * 14.5, l, 9)).join("")).join("")
  const table = grid(45, 130, [250, 254], [[{ t: ["문의"] }, { t: ["총무과"] }], [{ t: ["전화"] }, { t: ["내선 100"] }]])[0]
  for (const [name, extra] of [["글만", ""], ["쪽 위아래 가로 괘선", line(45, 775, 549, 775) + line(45, 60, 549, 60)], ["머리 상자와 아래 표", grid(45, 830, [504], [[{ t: ["제12호"], al: "c" }]])[0] + table + text(290, 20, "- 3 -")]]) {
    for (const opts of [{}, { tables: false }]) it(`${name} ${JSON.stringify(opts)}`, async () => {
      const r = await parse(makePdf([{ content: body + extra }]), { ocr: false, ...opts })
      assert.ok(r.success)
      const md = squash(r.markdown), starts = cols.map(ls => md.indexOf(squash(ls.join(""))))
      assert.ok(starts.every(v => v >= 0), `단마다 이어진 글이 아니다: ${starts}\n${r.markdown.slice(0, 400)}`)
      assert.deepEqual([...starts].sort((a, b) => a - b), starts)
      assert.ok(md.indexOf(squash("우리 동네 소식 12월호")) < starts[0])
      assert.ok(!r.blocks.some(b => b.table && b.table.cols === 3))
    })
  }

  it("머리 상자 옆의 짧은 부제목도 세 단보다 먼저 읽는다", async () => {
    const box = grid(45, 792, [120], [[{ t: ["제12호"], al: "c" }]], { pad: 8 })[0]
    const lower = [columnLines(38, 0), columnLines(34, 2), columnLines(38, 4)].map((ls, c) => ls.map((l, i) => text(XS[c]!, 720 - i * 14.5, l, 9)).join("")).join("")
    const r = await parse(makePdf([{ content: text(45, 812, "우리 동네 소식 십이월 이야기", 16) + box + text(240, 768, "마을 봉사단 특집", 11) + lower }]), { ocr: false })
    assert.ok(r.success)
    assert.deepEqual(r.blocks.slice(0, 3).map(b => b.text), ["우리 동네 소식 십이월 이야기", "제12호", "마을 봉사단 특집"])
  })

  it("행마다 벌어지는 괘선 없는 3열 글 표는 단으로 가르지 않는다", async () => {
    let content = "", y = 760
    for (let k = 0; k < 8; k++) {
      const cells = [0, 1, 2].map(c => wrap(S[(k + c) % S.length]!))
      cells.forEach((ls, c) => ls.forEach((l, j) => { content += text(XS[c]!, y - j * 13, l, 9) }))
      y -= Math.max(...cells.map(ls => ls.length)) * 13 + 10
    }
    const r = await parse(makePdf([{ content }]), { ocr: false })
    assert.ok(r.success)
    const md = squash(r.markdown)
    // 첫 행 세 칸이 둘째 행보다 먼저 나온다
    assert.ok(md.indexOf(squash(wrap(S[2]!)[0])) < md.indexOf(squash(wrap(S[3]!)[0])))
    assert.ok(md.indexOf(squash(wrap(S[2]!)[0])) < 200, r.markdown.slice(0, 300))
  })
})
