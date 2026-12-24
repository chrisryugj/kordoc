/**
 * 101차 리뷰: 한국어 윈도우의 글 파일. 엑셀 CSV·메모장 ANSI 는 CP949, PowerShell 5.1 의 > 와 메모장 "유니코드" 는 UTF-16 인데 모두 UTF-8 로 읽었다.
 * 명단 CSV 는 열 이름이 깨져 한 칸도 채우지 못하고, generate·patch 는 깨진 글로 문서를 만들고 성공(exit 0)으로, lint 는 "위반 0건" 으로 통과했다.
 * 사람마다 파일을 만들 때 대소문자만 다른 이름("Kim"·"KIM")은 맥·윈도우에서 뒤 파일이 앞 파일을 덮었다.
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parse } from "../src/index.js"
import { readRoster, rosterFileNames } from "../src/form/batch.js"
import { decodeText } from "../src/shared/input-file.js"

/** "성명,전화\n홍길동,010-1\n" 을 CP949 로 (한국어 엑셀의 CSV 저장) */
const CP949_CSV = Buffer.from("bcbab8ed2cc0fcc8ad0ac8abb1e6b5bf2c3031302d310a", "hex")
/** "# 제목\n\n회의 2026.1.5. 개최\n" 을 CP949 로 */
const CP949_MD = Buffer.from("2320c1a6b8f10a0ac8b8c0c720323032362e312e352e20b0b3c3d60a", "hex")
const MD = "# 제목\n\n회의 2026.1.5. 개최\n"
const utf16 = (s: string) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, "utf16le")])

test("decodeText: UTF-8(BOM 포함)·UTF-16·CP949, 일부가 깨진 글은 더 온전하게 읽히는 쪽", () => {
  assert.equal(decodeText(Buffer.from(MD)), MD)
  assert.equal(decodeText(Buffer.from("\ufeff" + MD)), MD)
  assert.equal(decodeText(utf16(MD)), MD)
  assert.equal(decodeText(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(MD, "utf16le").swap16()])), MD)
  assert.equal(decodeText(CP949_MD), MD)
  assert.equal(decodeText(Buffer.from("가\ufffd")), "가\ufffd", "글에 든 U+FFFD 는 깨진 바이트가 아니다")
  assert.equal(decodeText(Buffer.concat([Buffer.from("가나"), Buffer.from([0xff])])), "가나\ufffd")
  assert.equal(decodeText(Buffer.concat([CP949_MD, Buffer.from([0xff])])), MD + "\ufffd")
  assert.equal(decodeText(Buffer.from("\ufeff담당자").subarray(0, 10)), "담당\ufffd", "BOM 이 있으면 끝이 잘려도 UTF-8")
  assert.equal(decodeText(new Uint8Array()), "")
})

test("명단 CSV: 한국어 엑셀이 저장한 CP949 도 열 이름·값을 바르게 읽는다", async () => {
  const buf = CP949_CSV.buffer.slice(CP949_CSV.byteOffset, CP949_CSV.byteOffset + CP949_CSV.length) as ArrayBuffer
  assert.deepEqual(await readRoster(buf, ".csv"), { columns: ["성명", "전화"], rows: [["홍길동", "010-1"]] })
})

test("명단 파일 이름: 대소문자·자모 표기만 다른 이름도 겹친 것으로 보고 번호를 붙인다", () => {
  const names = (list: string[]) => rosterFileNames({ columns: ["성명"], rows: list.map(n => [n]) })
  assert.deepEqual(names(["Kim", "KIM", "kim"]), ["Kim", "KIM_2", "kim_3"])
  assert.deepEqual(names(["홍길동", "홍길동".normalize("NFD")]).map(n => n.normalize("NFC")), ["홍길동", "홍길동_2"])
  assert.deepEqual(names(["김하늘", "김하늘_2", "김하늘"]), ["김하늘", "김하늘_2", "김하늘_3"])
})

test("CLI: CP949·UTF-16 원고로 만들기·검수·패치", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-r101-enc-"))
  const run = (...args: string[]) => spawnSync(process.execPath, ["--import", "tsx", "src/cli.ts", ...args], { encoding: "utf8", timeout: 60_000 })
  const read = async (f: string) => { const r = await parse(readFileSync(join(dir, f))); assert.ok(r.success); return r.markdown }
  try {
    for (const [name, bytes] of [["ansi.md", CP949_MD], ["u16.md", utf16(MD)]] as const) {
      writeFileSync(join(dir, name), bytes)
      const gen = run("generate", join(dir, name), "--plain", "-o", join(dir, `${name}.hwpx`), "--silent")
      assert.equal(gen.status, 0, gen.stderr)
      assert.match(await read(`${name}.hwpx`), /^# 제목\n\n회의 2026\.1\.5\. 개최/, name)
      const lint = run("lint", join(dir, name), "--json")
      assert.equal(lint.status, 1, `${name}: 날짜 표기 위반을 놓치지 않는다`)
      assert.equal(JSON.parse(lint.stdout).findings[0].rule, "DATE_NO_SPACE")
    }
    writeFileSync(join(dir, "edit.md"), utf16("# 제목\n\n회의 2026. 1. 5. 개최\n"))
    const patch = run("patch", join(dir, "u16.md.hwpx"), join(dir, "edit.md"), "-o", join(dir, "p.hwpx"), "--json", "--silent")
    assert.equal(patch.status, 0, patch.stderr)
    assert.equal(JSON.parse(patch.stdout).applied, 1)
    assert.match(await read("p.hwpx"), /회의 2026\. 1\. 5\. 개최/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
