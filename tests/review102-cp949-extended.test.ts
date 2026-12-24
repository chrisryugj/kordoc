/**
 * CP949 로 저장한 명단·원고의 확장 완성형 글자. Node 의 TextDecoder("euc-kr") 는 KS X 1001 의 2,350자만 풀어, 이름 「설믜」·상호 「펲시」·흔한 오타
 * 「됬」이 "�c" 꼴로 깨진 채 서식에 채워지고 성공(exit 0)으로 끝났다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { readRoster } from "../src/form/batch.js"
import { decodeText } from "../src/render/wmf-svg.js"
import { decodeCp949 } from "../src/shared/cp949.js"

test("명단 CSV: 완성형 2,350자 밖의 이름도 CP949 에서 바르게 읽는다", async () => {
  const csv = Uint8Array.from(Buffer.from("bcbab8ed2cbaf1b0ed0abcb392de2c22bc84bdc32089e7b4d92c2094ee220a", "hex"))
  assert.deepEqual(await readRoster(csv.buffer, ".csv"), { columns: ["성명", "비고"], rows: [["설믜", "펲시 됬다, 뷁"]] })
})

test("decodeCp949: 확장 영역 8,822자는 갂(8141)부터 힣(C652)까지 유니코드 차례이고, 못 읽는 바이트는 fatal 일 때만 던진다", () => {
  const codes: number[] = []
  for (let lead = 0x81; lead <= 0xc6; lead++) {
    for (let trail = 0x41; trail <= (lead <= 0xa0 ? 0xfe : lead < 0xc6 ? 0xa0 : 0x52); trail++) {
      if (trail <= 0x5a || (trail >= 0x61 && trail <= 0x7a) || trail >= 0x81) codes.push(lead, trail)
    }
  }
  const text = decodeCp949(Uint8Array.from(codes), true)
  assert.equal(text.length, 8822)
  assert.equal(text[0] + text.at(-1), "갂힣")
  assert.ok([...text].every((ch, i) => i === 0 || ch > text[i - 1]))

  const cut = Uint8Array.from([0xb0, 0xa1, 0x92, 0xde, 0x41, 0xb0]) // "가믜A" 뒤에서 잘린 글
  assert.equal(decodeCp949(cut), "가믜A\ufffd")
  assert.throws(() => decodeCp949(cut, true), TypeError)
})

test("WMF·EMF 도표의 한글 글꼴 글도 확장 완성형까지 읽는다", () => {
  for (const charset of [1, 129]) assert.equal(decodeText(Uint8Array.from([0xbc, 0x84, 0xbd, 0xc3]), charset), "펲시")
  assert.equal(decodeText(Uint8Array.from([0x93, 0xfa]), 128), "日", "다른 문자 집합은 그대로")
})
