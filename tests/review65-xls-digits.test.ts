/**
 * 65차 리뷰: XLS 의 0 채움 서식(주민등록번호 000000-0000000·전화번호 000-0000-0000·우편번호 00000) 칸이 원시 숫자로 나와 앞 0 과
 * 줄표가 빠지고 가리기가 놓쳤다. XLSX 는 4.25.64 에서 같은 까닭으로 고쳤다(xlsx-digit-format.test.ts)
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { parse, redactMarkdown } from "../src/index.js"
import { formats, label, makeXls, number, rec } from "./review51-xls.js"

test("XLS: 0 채움 서식 칸을 서식대로 읽고 가리기에 걸린다", async () => {
  // RK(0x027E)·MULRK(0x00BD)·FORMULA(0x0006) 로 담긴 숫자도 같은 길을 탄다
  const rk = Buffer.alloc(10); rk.writeUInt16LE(2, 0); rk.writeUInt16LE(3, 2); rk.writeUInt16LE(3, 4); rk.writeInt32LE((4991 << 2) | 2, 6)
  const formula = Buffer.alloc(22); formula.writeUInt16LE(2, 0); formula.writeUInt16LE(2, 2); formula.writeUInt16LE(2, 4); formula.writeDoubleLE(1087654321, 6)
  const r = await parse(makeXls([{ name: "명단", records: [
    label(0, 0, "신청인"), label(0, 1, "주민등록번호"), label(0, 2, "휴대전화"), label(0, 3, "우편번호"), label(0, 4, "금액"),
    label(1, 0, "가"), number(1, 1, 101013234567, 1), number(1, 2, 1023456789, 2), number(1, 3, 4991, 3), number(1, 4, 1023456789),
    label(2, 0, "나"), number(2, 1, 8001011234567, 1), rec(0x0006, formula), rec(0x027e, rk), number(2, 4, 12.5, 3),
  ] }], formats(["000000\\-0000000", "000-0000-0000", "00000"])))
  assert.ok(r.success)
  const rows = r.blocks.find(b => b.type === "table")!.table!.cells.map(row => row.map(c => c.text))
  assert.deepEqual(rows[1], ["가", "010101-3234567", "010-2345-6789", "04991", "1023456789"])
  assert.deepEqual(rows[2], ["나", "800101-1234567", "010-8765-4321", "04991", "12.5"])
  const masked = redactMarkdown(r.markdown)
  for (const id of ["3234567", "1234567", "2345-6789", "8765-4321"]) assert.ok(!masked.text.includes(id), `${id} 가 남았다: ${masked.text}`)
})
