/**
 * 63차 리뷰(악성 CFB) 가리기 경로: 섹터 사슬이 순환하는 HWP·OLE 개체를 가리기(scrubHwp5 의 cfb parse, 재검사 checkEmbeddedOle 의 cfb parse)가
 * 라이브러리에 그대로 넘기면 끝없이 돌았다. 라이브러리를 부르기 전에 assertCfbLibraryInput 으로 거른다:
 * HWP 는 까닭을 알리는 오류로 끝나고, 삽입 OLE 개체는 원시 글 조각만 훑는다. 힙 384MB 자식에서 20초 안에 끝나야 한다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { redactDocument } from "../src/redact-doc.js"
import { scrubHwp5 } from "../src/redact-hwp5.js"
import { checkEmbeddedOle } from "../src/redact-scrub.js"

const SSZ = 512

function dirEntry(name: string, type: number, L: number, R: number, C: number, start: number, size: number): Buffer {
  const b = Buffer.alloc(128)
  b.write(name, 0, "utf16le")
  b.writeUInt16LE((name.length + 1) * 2, 64)
  b[66] = type
  b[67] = 1
  b.writeInt32LE(L, 68); b.writeInt32LE(R, 72); b.writeInt32LE(C, 76)
  b.writeInt32LE(start, 116); b.writeInt32LE(size, 120)
  return b
}

/** 디렉터리 항목·데이터 섹터·FAT 사슬(데이터 첫 섹터 번호를 받아 [섹터, 다음] 쌍)로 CFB 를 짓는다 */
function build(entries: Buffer[], data: Buffer[], chains: (base: number) => Array<[number, number]>): { buf: Buffer; base: number } {
  const D = Math.ceil(entries.length / 4)
  let F = 1
  while (F * 128 < F + D + data.length) F++
  const fat = new Int32Array(F * 128).fill(-1)
  for (let i = 0; i < F; i++) fat[i] = -3
  for (let i = 0; i < D; i++) fat[F + i] = i === D - 1 ? -2 : F + i + 1
  const base = F + D
  for (const [a, b] of chains(base)) fat[a] = b
  const header = Buffer.alloc(512)
  Buffer.from("d0cf11e0a1b11ae1", "hex").copy(header, 0)
  header.writeUInt16LE(0x3e, 24); header.writeUInt16LE(3, 26); header.writeUInt16LE(0xfffe, 28)
  header.writeUInt16LE(9, 30); header.writeUInt16LE(6, 32)
  header.writeInt32LE(F, 44); header.writeInt32LE(F, 48); header.writeInt32LE(0x1000, 56)
  header.writeInt32LE(-2, 60); header.writeInt32LE(-2, 68)
  for (let j = 0; j < 109; j++) header.writeInt32LE(j < F ? j : -1, 76 + j * 4)
  const dir = Buffer.alloc(D * SSZ)
  entries.forEach((e, i) => e.copy(dir, i * 128))
  for (let i = entries.length; i < D * 4; i++) dirEntry("", 0, -1, -1, -1, -2, 0).copy(dir, i * 128)
  return { buf: Buffer.concat([header, Buffer.from(fat.buffer), dir, ...data]), base }
}

/** 순환: 데이터 a→b→c→b, FileHeader 는 b(사슬 머리 아님)에서 시작 */
function cycleCfb(): Buffer {
  const data = [Buffer.alloc(512, 1), Buffer.alloc(512, 2), Buffer.alloc(512, 3)]
  const chains = (b: number): Array<[number, number]> => [[b, b + 1], [b + 1, b + 2], [b + 2, b + 1]]
  const mk = (b: number) => [dirEntry("Root Entry", 5, -1, -1, 1, -2, 0), dirEntry("FileHeader", 2, -1, -1, -1, b + 1, 8192)]
  return build(mk(build(mk(0), data, chains).base), data, chains).buf
}

if (process.env.REDACT_CFB_CHILD) {
  void (async () => {
    const buf = cycleCfb()
    const ctx = { rules: ["rrn", "phone"] as const, maskChar: "●", literals: [] }
    const doc = await redactDocument(buf, { rules: ["rrn", "phone"] }).then(() => "ok", (e: Error) => `err ${e.message}`)
    const scrub = await scrubHwp5(buf, ctx, "mask").then(() => "ok", (e: Error) => `err ${e.message}`)
    // 삽입 OLE 개체(.ole 은 4바이트 크기 + 복합 파일) 재검사
    const head = Buffer.alloc(4)
    head.writeUInt32LE(buf.length)
    let found = 0
    await checkEmbeddedOle(Buffer.concat([head, buf]), ctx, () => { found++ })
    process.stdout.write(JSON.stringify({ doc, scrub, ole: found }) + "\n")
    process.exit(0)
  })()
} else {
  test("순환 사슬 HWP·OLE 개체: 가리기·재검사가 끝없이 돌지 않고 끝난다(힙 384MB·20초)", () => {
    const res = spawnSync(process.execPath, ["--max-old-space-size=384", "--import", "tsx", fileURLToPath(import.meta.url)], {
      env: { ...process.env, REDACT_CFB_CHILD: "1" }, encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL",
    })
    assert.equal(res.signal, null, `시간 상한 20초 넘김(signal=${res.signal})`)
    assert.equal(res.status, 0, `자식 종료 status=${res.status}: ${res.stderr.slice(-300)}`)
    const out = JSON.parse(res.stdout.trim().split("\n").pop()!) as { doc: string; scrub: string; ole: number }
    assert.match(out.doc, /^err /)
    assert.match(out.scrub, /^err HWP 컨테이너를 읽을 수 없습니다: CFB 섹터 사슬이 순환합니다/)
    assert.equal(out.ole, 0)
  })
}
