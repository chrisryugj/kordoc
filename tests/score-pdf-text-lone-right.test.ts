import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { bodyLineJoins, type WrapLine } from "../src/pdf/line-wrap.js"

const line = (text: string, left: number, right: number, y: number, fontSize = 9): WrapLine => ({ text, left, right, y, fontSize })

describe("bodyLineJoins: 한 줄만 닿은 오른끝", () => {
  it("본문보다 넓은 쪽 머리 줄 하나가 묶음에 끼어도 본문 찬 줄의 어절 가운데 꺾임을 잇는다 (일이 무⏎엇인가를)", () => {
    // 소설 수업 자료 7쪽 실측: 쪽 머리 줄(13pt) 오른끝 510, 본문(9pt) 찬 줄 500, 덜 찬 끝줄 309~313
    const joins = bodyLineJoins([
      line("수업용 소설 해설\t○○○선생", 84, 510, 670, 13),
      line("이 작품의 시점은 전지적 작가 시점으로서 서술자가 직접 개입하여 설명하고 논평하는 특징을 지니고 있다.", 99, 500, 634),
      line("특히 마지막 126장은 서술자의 후일담으로 구성되어 있다.", 95, 309, 623),
      line("이형식은 영채와 선영의 애정의 대상에서 영채와 선영으로 하여금 민족을 구원하기 위해서 해야 할 일이 무", 99, 500, 577),
      line("엇인가를 깨닫게 하는 교사(敎師)의 위치로 옮겨가고 있다.", 95, 313, 566),
    ])
    assert.equal(joins[3], "")
  })

  it("두 줄 문단은 한 줄만 찬 줄이어도 그 줄 끝을 오른끝으로 본다", () => {
    const joins = bodyLineJoins([
      line("사망자 또는 행방불명자의 배우자 또", 72, 530, 700, 10),
      line("는 자녀를 포함한다.", 72, 250, 684, 10),
    ])
    assert.deepEqual(joins, [""])
  })
})
