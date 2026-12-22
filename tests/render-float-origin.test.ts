import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { createXmlParser } from "../src/hwpx/parser-shared.js"
import { anchorObject } from "../src/render/object-anchor.js"
import { buildPara } from "../src/render/para-model.js"
const ctx = { page: 0, geom: { PW: 60000, PH: 80000, ML: 5000, MT: 5000, BODY_W: 50000, BODY_H: 70000 }, extentMemo: { cell: new WeakMap(), table: new WeakMap() } }
function pos(rel = "PARA", wrap = "SQUARE", paragraphTop: number | null = 0, anchor = 1000) {
  const p = createXmlParser().parseFromString(`<hp:p xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:run><hp:pic textWrap="${wrap}"><hp:sz width="5000" height="2000"/><hp:pos treatAsChar="0" vertRelTo="${rel}" horzRelTo="COLUMN" vertOffset="3000"/><hp:outMargin top="100"/></hp:pic></hp:run></hp:p>`, "text/xml").documentElement as unknown as Element
  return anchorObject(buildPara(p).objs[0], 0, 0, 1000, 10000, ctx, anchor, false, paragraphTop ?? undefined).y
}
describe("어울림 그림 그리기의 문단 원점", () => {
  it("문단 첫 줄 앞의 위 간격을 개체 오프셋에 더하지 않는다", () => assert.equal(pos(), 3100))
  // 첫 줄 뒤 줄 앵커는 그 줄 위 + 오프셋(같은 판 한컴 PDF: 여섯째 줄 24640 에 앵커한 vertOffset 2080 사진이 24640 + 2080, 다음 문단 줄이 그 자리를 피한다)
  it("둘째 줄 앵커는 그 줄 위에서 오프셋을 잰다", () => assert.equal(pos("PARA", "SQUARE", 0, 2600), 5700))
  it("나중 줄 앵커도 그 줄 위 + 오프셋", () => assert.equal(pos("PARA", "SQUARE", 0, 5000), 8100))
  it("문단 원점을 모르면 기존 첫 줄 좌표를 쓴다", () => assert.equal(pos("PARA", "SQUARE", null), 4100))
  it("단 기준 좌표는 문단 원점으로 바꾸지 않는다", () => assert.equal(pos("COLUMN"), 4100))
  it("쪽 기준은 본문 위에서 오프셋과 위 여백만큼 아래다", () => assert.equal(pos("PAGE"), 8100))
  it("글 뒤의 개체 배치는 유지한다", () => assert.equal(pos("PARA", "BEHIND_TEXT"), 4100))
})

/** 바깥 여백 왼쪽 300·오른쪽 100·위 400·아래 200, 오프셋 가로 10·세로 20 인 5000×2000 개체의 자리. 글 영역은 x 0 부터 폭 10000 */
function aligned(rel: string, align: string): number[] {
  const p = createXmlParser().parseFromString(`<hp:p xmlns:hp="http://www.hancom.co.kr/hwpml/2011/paragraph"><hp:run><hp:pic textWrap="IN_FRONT_OF_TEXT"><hp:sz width="5000" height="2000"/><hp:pos treatAsChar="0" vertRelTo="${rel}" horzRelTo="${rel}" vertAlign="${align.split(" ")[0]}" horzAlign="${align.split(" ")[1]}" vertOffset="20" horzOffset="10"/><hp:outMargin left="300" right="100" top="400" bottom="200"/></hp:pic></hp:run></hp:p>`, "text/xml").documentElement as unknown as Element
  const { x, y } = anchorObject(buildPara(p).objs[0], 0, 0, 1000, 10000, ctx)
  return [x, y]
}
describe("맞춤 개체의 바깥 여백", () => {
  // 한컴 PDF: 쪽 기준 위 맞춤 표와 글상자 13문서가 모두 위 여백만큼 아래(rhwp issue6101 36501883 여백 138, issue8168 글상자 283),
  // 아래 맞춤은 아래 여백만큼 위(exam_science 4쪽 바탕쪽 표 141), 가운데 맞춤은 앞뒤 여백 차의 절반만큼 옆(Hyper(hwp2010) 왼쪽·위 283, 오른쪽·아래 0)
  it("쪽 기준은 여백까지 합친 상자를 본문 영역에 맞춘다", () => {
    assert.deepEqual(aligned("PAGE", "TOP LEFT"), [5310, 5420])
    assert.deepEqual(aligned("PAGE", "CENTER CENTER"), [27610, 39120])
    assert.deepEqual(aligned("PAGE", "BOTTOM RIGHT"), [49890, 72780])
  })
  it("용지 기준은 여백까지 합친 상자를 용지에 맞춘다", () => {
    assert.deepEqual(aligned("PAPER", "TOP LEFT"), [310, 420])
    assert.deepEqual(aligned("PAPER", "CENTER CENTER"), [27610, 39120])
    assert.deepEqual(aligned("PAPER", "BOTTOM RIGHT"), [54890, 77780])
  })
  it("문단 기준 가운데 맞춤도 좌우 여백 차의 절반만큼 옮긴다", () => {
    assert.equal(aligned("PARA", "TOP LEFT")[0], 310)
    assert.equal(aligned("PARA", "TOP CENTER")[0], 2610)
    assert.equal(aligned("PARA", "TOP RIGHT")[0], 4890)
  })
})
