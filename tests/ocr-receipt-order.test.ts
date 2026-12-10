/**
 * OCR 영수증 읽는 순서: 표 마지막 행 아래 긴 줄("카드번호: …")이 첫 열 칸의 둘째 줄로 붙지 않는다(cluster-detector longerThanWrappedLine),
 * 가린 카드번호의 붙임표를 밑줄로 읽은 것을 되돌린다(postprocess maskedNumberDashes)
 */
import { describe, it } from "node:test"
import assert from "node:assert/strict"
import { detectClusterTables, type ClusterItem } from "../src/pdf/cluster-detector.js"
import { maskedNumberDashes } from "../src/ocr/postprocess.js"

const box = (text: string, x: number, y: number, w: number, fontName = "ocr"): ClusterItem => ({ text, x, y, w, h: 9, fontSize: 10, fontName })

/** 품목·금액 두 열 영수증 꼴: 행 간격 15pt, 마지막 행 바로 아래 왼쪽 정렬 긴 줄 */
function receipt(fontName: string, tail: string, tailW: number): ClusterItem[] {
  const rows: Array<[string, number, string]> = [["우유 1L 3", 52, "7,950"], ["두부 2", 30, "3,600"], ["식빵 3", 30, "10,500"], ["공급가액", 40, "20,045"],
    ["부가세", 30, "2,005"], ["합계", 20, "22,050"], ["신용카드", 40, "22,050"]]
  const items = rows.flatMap(([label, w, amount], i) => [box(label, 20, 700 - i * 15, w, fontName), box(amount, 200, 700 - i * 15, 30, fontName)])
  items.push(box(tail, 20, 700 - rows.length * 15, tailW, fontName))
  return items
}

const cellOf = (items: ClusterItem[], label: string) => {
  const t = detectClusterTables(items, 1).find(r => r.table.cells.some(row => row.some(c => c.text.includes(label))))
  return t?.table.cells.flat().find(c => c.text.includes(label))?.text
}

describe("OCR 표 마지막 행 아래 긴 줄 (영수증)", () => {
  it("위 행 첫 열 글보다 두 자 넘게 긴 OCR 줄은 그 칸에서 꺾인 줄이 아니다", () => {
    assert.equal(cellOf(receipt("ocr", "카드번호: 6784-13**-****-3068", 150), "신용카드"), "신용카드")
  })

  it("위 행 글 폭 안의 짧은 이어진 줄은 종전대로 칸에 붙는다", () => {
    assert.equal(cellOf(receipt("ocr", "(체크)", 30), "신용카드"), "신용카드 (체크)")
  })

  it("같은 열에 더 긴 글이 있으면(예산서 항목 줄) 칸 안 줄로 둔다", () => {
    const items = receipt("ocr", "○사회적경제육성위원회 등 회의참석수당", 150)
    // 둘째 행 첫 열이 긴 항목 줄
    items[2] = box("○사회적경제 활성화를 위한 홍보물품 구입", 20, items[2].y, 170)
    assert.equal(cellOf(items, "신용카드"), "신용카드 ○사회적경제육성위원회 등 회의참석수당")
  })

  it("텍스트층 글은 종전 그대로", () => {
    const items = receipt("F1", "카드번호: 6784-13**-****-3068", 150)
    assert.equal(cellOf(items, "신용카드"), "신용카드 카드번호: 6784-13**-****-3068")
  })
})

describe("가린 번호의 밑줄 붙임표", () => {
  it("별표가 든 숫자 무리 사이 밑줄은 붙임표로", () => {
    assert.equal(maskedNumberDashes("카드번호:6810-50**_****_8037"), "카드번호:6810-50**-****-8037")
    assert.equal(maskedNumberDashes("카드번호:5579-41**_****-2823"), "카드번호:5579-41**-****-2823")
  })

  it("별표 없는 무리·낱말 속 밑줄은 그대로", () => {
    for (const s of ["file_2026_11_24", "12_34_56", "a**_**_**b", "사업자 123_45_67890"]) assert.equal(maskedNumberDashes(s), s)
  })
})
