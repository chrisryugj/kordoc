/** 기본 출력(틀 표를 글로 푼 것)에서 고친 편집을 격자 출력으로 옮기기 (rebaseVisual) */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { rebaseVisual } from "../src/roundtrip/visual-edits.js"

const keep = "머리\n\n| **보도시점** | 배포 즉시 |  |\n| --- | --- | --- |\n| 담당 |  | 가<br>나 |\n\n본문\n\n끝"
const visual = "머리\n\n**보도시점** 배포 즉시\n\n담당\n\n가\n\n나\n\n본문\n\n끝"
const move = (a: string, b: string): string | null => rebaseVisual(visual, visual.replace(a, b), keep)

describe("rebaseVisual", () => {
  it("틀에서 풀려 나온 글의 고침은 그 글이 놓인 칸으로 옮긴다", () => {
    assert.equal(move("즉시", "14:00"), keep.replace("즉시", "14:00"))
    assert.equal(move("보도시점", "배포시점"), keep.replace("보도시점", "배포시점"))
    assert.equal(move("배포 즉시", "내일 오전"), keep.replace("배포 즉시", "내일 오전"), "칸 글을 통째로 바꿈")
    assert.equal(move("나", "나 둘"), keep.replace("나 |", "나 둘 |"))
  })
  it("한 글자씩 띄어 쓴 낱말의 일부를 고치면 낱말을 통째로 바꾼다", () => {
    const row = "| 끝. | 자 양 제 3 동 장 |\n| --- | --- |", flat = "끝. 자양제3동장"
    assert.equal(rebaseVisual(flat, "끝. 자양제3팀장", row), row.replace("자 양 제 3 동 장", "자양제3팀장"))
    assert.equal(rebaseVisual(flat, flat + " 귀하", row), row.replace("동 장", "동 장 귀하"))
  })
  it("줄 마지막 칸의 글 끝에는 덧붙일 수 있다", () => {
    const row = "| 보도시점 | 배포 즉시 |\n| --- | --- |", flat = "보도시점 배포 즉시"
    assert.equal(rebaseVisual(flat, flat + " 14:00", row), row.replace("즉시", "즉시 14:00"))
  })
  it("두 출력에 같이 있는 문단은 고침·추가·삭제를 그대로 옮긴다", () => {
    assert.equal(move("본문", "고친 본문\n\n더한 문단"), keep.replace("본문", "고친 본문\n\n더한 문단"))
    assert.equal(move("본문\n\n", ""), keep.replace("본문\n\n", ""))
    assert.equal(move("나\n\n", "나\n\n더한 문단\n\n"), keep.replace("본문", "더한 문단\n\n본문"))
  })
  it("어느 칸인지 분명하지 않으면 옮기지 않는다", () => {
    assert.equal(move("** 배포", "** 낮 배포"), null, "칸 사이에 넣은 글")
    assert.equal(move("**보도시점** 배포 즉시", "시점 없음"), null, "칸 경계를 넘는 고침")
    assert.equal(move("담당", "담당 홍보과"), null, "옆 칸이 빈 이름표 뒤에 붙인 글")
    assert.equal(move("담당\n\n", ""), null, "틀 안 문단 삭제")
    assert.equal(move("담당\n\n", "담당\n\n더함\n\n"), null, "틀 안 문단 추가")
  })
  it("병합 칸이 있는 HTML 표: 문자 참조를 글자로 보고, 넣는 글에 <>& 가 있으면 옮기지 않는다", () => {
    const html = "<table>\n<tr><td colspan=\"2\">[별지] &lt;개정 2024. 1. 1.&gt;</td></tr>\n<tr><td>팀장</td><td>홍**동</td></tr>\n</table>"
    const flat = "[별지] <개정 2024. 1. 1.>\n\n팀장 홍\\*\\*동"
    assert.equal(rebaseVisual(flat, flat.replace("2024. 1. 1.", "2026. 1. 1."), html), html.replace("2024", "2026"))
    assert.equal(rebaseVisual(flat, flat.replace("팀장", "과장"), html), html.replace("팀장", "과장"))
    assert.equal(rebaseVisual(flat, flat.replace("팀장", "팀&장"), html), null)
  })
  it("구간의 글이 다르면 그 구간의 고침만 막는다", () => {
    const other = keep.replace("담당", "담당자")
    assert.equal(rebaseVisual(visual, visual.replace("즉시", "14:00"), other), null)
    assert.equal(rebaseVisual(visual, visual.replace("본문", "고친 글"), other), other.replace("본문", "고친 글"))
  })
})
