/**
 * 57차 리뷰 L1: validateHwpx 가 선언 압축 해제 크기보다 큰 항목에서 ZipBombError 를 그대로 던졌다(CLI validate 는 결과 JSON 없이 "오류").
 * 검증기는 던지지 않고 그 항목을 문제로 알린다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { markdownToHwpx, validateHwpx } from "../src/index.js"

/** 중앙 디렉터리·로컬 머리의 선언 해제 크기를 100바이트로 속인다 */
function shrinkDeclared(buf: Buffer, entry: string): Buffer {
  const name = Buffer.from(entry)
  for (let i = 0; i + 46 < buf.length; i++) {
    if (buf.readUInt32LE(i) === 0x02014b50 && buf.subarray(i + 46, i + 46 + buf.readUInt16LE(i + 28)).equals(name)) buf.writeUInt32LE(100, i + 24)
    if (buf.readUInt32LE(i) === 0x04034b50 && buf.subarray(i + 30, i + 30 + buf.readUInt16LE(i + 26)).equals(name)) buf.writeUInt32LE(100, i + 22)
  }
  return buf
}

test("validateHwpx: 선언 크기보다 큰 섹션 항목은 던지지 않고 ok:false 와 그 항목 문제로 알린다", async () => {
  const buf = shrinkDeclared(Buffer.from(await markdownToHwpx("가나다 ".repeat(5000))), "Contents/section0.xml")
  // 고치기 전: ZipBombError 를 던진다
  const v = await validateHwpx(buf)
  assert.equal(v.ok, false)
  assert.ok(v.issues.some((i) => i.path === "Contents/section0.xml" && /압축 해제 크기 초과/.test(i.message)), JSON.stringify(v.issues))
})

test("validateHwpx: header.xml 이 크기 초과여도 나머지 검사는 이어 간다", async () => {
  const buf = shrinkDeclared(Buffer.from(await markdownToHwpx("가")), "Contents/header.xml")
  const v = await validateHwpx(buf)
  assert.equal(v.ok, false)
  assert.ok(v.issues.some((i) => i.path === "Contents/header.xml"))
  assert.ok(v.entryCount > 0)
})

test("validateHwpx: 정상 생성물은 그대로 ok", async () => {
  const v = await validateHwpx(await markdownToHwpx("# 제목\n\n본문 **굵게**\n\n| a | b |\n|---|---|\n| 1 | 2 |"))
  assert.deepEqual(v.issues, [])
  assert.equal(v.ok, true)
})
