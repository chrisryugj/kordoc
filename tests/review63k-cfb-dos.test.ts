/**
 * 63차 리뷰(악성 CFB): HWP 컨테이너 읽기(readCfb)가 머리 아닌 곳에서 시작한 스트림 사슬의 순환을 끊지 않아(3KB 에 1.2초 1.5GB, 끝없이 늚)
 * 사슬 머리마다 이미 다른 사슬에 든 섹터를 다시 걸었고(내림차 사슬 6.7MB 에 1,002MB), 디렉터리 4,000단에서 경로 만들기·찾기가
 * 제곱이었다(1.67GB, 6,000단 힙 초과). 차트 OLE 개체(cfb read)·패치(cfb parse)는 라이브러리로 같은 입력을 그대로 열었다.
 * 이제 사슬 머리는 본 섹터 표시로 한 번씩, 스트림 사슬은 순환에서 끊고, 걷는 섹터 수·디렉터리 깊이·경로 글자에 상한을 두고,
 * 찾기는 경로 사전을 한 번 만든다. 라이브러리를 부르는 경로는 먼저 assertCfbLibraryInput 으로 거른다.
 * 무거운 꼴은 힙 384MB 자식 프로세스에서 20초 안에 끝나야 한다(고치기 전: 힙 초과·시간 초과).
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { createRequire } from "node:module"
import { readCfb, findCfb, assertCfbLibraryInput } from "../src/hwp5/cfb-read.js"
import { oleChartXml } from "../src/hwp5/ole-chart.js"
import { parse, patchHwp } from "../src/index.js"
import { budget } from "./time-budget.js"

const require = createRequire(import.meta.url)
const CFB = require("cfb")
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

/** 저장소 n 단이 자식으로 겹친 디렉터리 + 루트 아래 FileHeader(FAT 스트림) */
function deepCfb(n: number): Buffer {
  const fh = Buffer.alloc(4096)
  fh.write("HWP Document File", 0, "latin1")
  fh.writeUInt32LE(0x05000300, 32)
  const data = Array.from({ length: 8 }, (_, s) => fh.subarray(s * 512, s * 512 + 512))
  const chains = (b: number) => Array.from({ length: 8 }, (_, s): [number, number] => [b + s, s === 7 ? -2 : b + s + 1])
  const mk = (b: number) => [
    dirEntry("Root Entry", 5, -1, -1, 1, -2, 0), dirEntry("FileHeader", 2, -1, 2, -1, b, 4096),
    ...Array.from({ length: n }, (_, i) => dirEntry("A".repeat(31), 1, -1, -1, i === n - 1 ? -1 : i + 3, 0, 0)),
  ]
  return build(mk(build(mk(0), data, chains).base), data, chains).buf
}

/** 내림차 사슬: 채움 섹터 n 개가 FAT[x] = x-1(첫 채움 섹터가 끝). 라이브러리는 머리마다 앞 섹터를 모두 다시 건다 */
function descCfb(n: number): Buffer {
  const data = Array.from({ length: n }, () => Buffer.alloc(512))
  return build([dirEntry("Root Entry", 5, -1, -1, -1, -2, 0)], data, b => Array.from({ length: n }, (_, s): [number, number] => [b + s, s === 0 ? -2 : b + s - 1])).buf
}

const KINDS: Record<string, () => Buffer> = { cycle: cycleCfb, deep4000: () => deepCfb(4000), deep6000: () => deepCfb(6000), desc13000: () => descCfb(13000) }
const ab = (b: Buffer) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer

if (process.env.REVIEW63K_CFB_CHILD) {
  void (async () => {
    const buf = KINDS[process.env.REVIEW63K_CFB_CHILD!]()
    const r = await parse(ab(buf))
    const p = await patchHwp(buf, "x")
    const head = Buffer.alloc(4)
    head.writeUInt32LE(buf.length)
    const ole = oleChartXml(Buffer.concat([head, buf]))
    process.stdout.write(JSON.stringify({ parsed: typeof r.success === "boolean", patchOk: p.success, patchErr: p.error, ole }) + "\n")
    process.exit(0)
  })()
} else {
  for (const kind of Object.keys(KINDS)) {
    test(`악성 CFB ${kind}: 파싱·패치·OLE 개체 읽기가 힙 384MB·20초 안에 끝나고 패치는 라이브러리 전에 거절`, () => {
      const res = spawnSync(process.execPath, ["--max-old-space-size=384", "--import", "tsx", fileURLToPath(import.meta.url)], {
        env: { ...process.env, REVIEW63K_CFB_CHILD: kind }, encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL",
      })
      assert.equal(res.signal, null, `시간 상한 20초 넘김(signal=${res.signal})`)
      assert.equal(res.status, 0, `자식 종료 status=${res.status} (힙 초과면 비정상 종료)`)
      const out = JSON.parse(res.stdout.trim().split("\n").pop()!) as { parsed: boolean; patchOk: boolean; patchErr: string; ole: unknown }
      assert.equal(out.parsed, true)
      assert.equal(out.patchOk, false)
      assert.match(out.patchErr, /CFB 컨테이너 파싱 실패: CFB (섹터 사슬|디렉터리)/)
      assert.equal(out.ole, null)
    })
  }

  test("순환 사슬: readCfb 는 순환에서 끊어 읽고, 라이브러리 검사는 거절한다", () => {
    const buf = cycleCfb()
    const c = readCfb(buf)
    const e = findCfb(c, "/FileHeader")!
    assert.equal(e.content!.length, 1024, "b, c 두 섹터에서 끊는다")
    assert.equal(e.content![0], 2)
    assert.throws(() => assertCfbLibraryInput(buf), /순환/)
  })

  test("깊은 디렉터리·내림차 사슬: 깊이 상한에서 던지고, 내림차 사슬은 선형으로 읽되 라이브러리 검사는 거절한다", () => {
    assert.throws(() => readCfb(deepCfb(40)), /너무 깊습니다/)
    const deep20 = deepCfb(20)
    assertCfbLibraryInput(deep20)
    assert.deepEqual(readCfb(deep20).FullPaths, CFB.parse(deep20).FullPaths)
    assert.throws(() => assertCfbLibraryInput(deepCfb(40)), /너무 깊습니다/)
    const desc = descCfb(13000)
    const t0 = performance.now()
    assert.equal(readCfb(desc).FileIndex.length, 4)
    assert.ok(performance.now() - t0 < budget(2000))
    assert.throws(() => assertCfbLibraryInput(desc), /섹터 수의 몇 배/)
    // 작은 내림차 사슬은 라이브러리도 감당한다: 같은 결과
    const small = descCfb(50)
    assertCfbLibraryInput(small)
    assert.deepEqual(readCfb(small).FullPaths, CFB.parse(small).FullPaths)
  })

  test("형제 트리 순환(1.L=2, 2.L=1): 라이브러리 대기열은 끝없이 는다. readCfb 는 대기열 상한에서 던진다", () => {
    const buf = build([dirEntry("Root Entry", 5, -1, -1, 1, -2, 0), dirEntry("A", 2, 2, -1, -1, -2, 0), dirEntry("B", 2, 1, -1, -1, -2, 0)], [], () => []).buf
    assert.throws(() => readCfb(buf), /형제 트리가 순환/)
    assert.throws(() => assertCfbLibraryInput(buf), /형제 트리가 순환/)
  })

  test("findCfb: 라이브러리 찾기와 같은 항목(전체 경로·이름·대소문자·제어 글자·없는 경로)", () => {
    const cfb = CFB.utils.cfb_new()
    CFB.utils.cfb_add(cfb, "/BodyText/Section0", Buffer.alloc(9000, 1))
    CFB.utils.cfb_add(cfb, "/ViewText/Section0", Buffer.alloc(100, 2))
    CFB.utils.cfb_add(cfb, "/FileHeader", Buffer.from("small"))
    CFB.utils.cfb_add(cfb, "/\x05HwpSummaryInformation", Buffer.from("sum"))
    const buf = Buffer.from(CFB.write(cfb, { type: "buffer" }))
    assertCfbLibraryInput(buf)
    const lib = CFB.parse(buf), ours = readCfb(buf)
    for (const p of ["/FileHeader", "/fileheader", "FileHeader", "Section0", "/ViewText/Section0", "ViewText/Section0", "/BodyText/Section0",
      "/\x05HwpSummaryInformation", "/!HwpSummaryInformation", "!hwpsummaryinformation", "/Nope", "Root Entry/FileHeader", "/BodyText/"]) {
      const a = CFB.find(lib, p), b = findCfb(ours, p)
      assert.equal(b ? ours.FileIndex.indexOf(b) : -1, a ? lib.FileIndex.indexOf(a) : -1, JSON.stringify(p))
    }
  })
}
