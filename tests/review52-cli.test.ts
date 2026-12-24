/**
 * 52차 리뷰 재현(CLI):
 * - C1·C2 to-hwpx -o 가 경로 글자 비교만 해서, 대소문자만 다른 이름(-o DOC.HWP, 입력 doc.hwp, 대소문자 무시 파일 시스템)·입력의
 *   하드 링크면 원본 HWP 를 HWPX 로 덮고 exit 0
 * - C5 render -o 가 입력 자신이면 원본 HWPX 를 SVG 로 덮었다. 파일을 쓰는 다른 하위 명령(seal·generate·profile·tables·crop·
 *   render-worker·pack build)도 같은 보호가 없거나 별칭을 못 봤다
 * - C6 받는 쪽이 먼저 닫으면(| head) "write EPIPE" 스택과 exit 1
 * - C7 to-hwpx --json 에서 파일 하나가 실패하면 stdout 이 비고 exit 2
 * - to-hwpx --json 이면 경고가 stderr 에 안 보였다
 */
import { describe, it, before, after } from "node:test"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { markdownToHwpx } from "../src/index.js"
import { paraHeader, paraText, charShape } from "./fixtures/hwp5-records.js"
import { packHwp5 } from "./review48-hwp5.js"

const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url))
const run = (args: string[], input?: string) =>
  spawnSync(process.execPath, ["--import", "tsx", CLI, ...args], { encoding: "utf8", timeout: 120000, ...(input !== undefined ? { input } : {}) })
const smallHwp = (text: string): Buffer => packHwp5([[paraHeader(0), paraText(1, [text]), charShape(1, [[0, 0]])]])
const isZip = (b: Buffer): boolean => b[0] === 0x50 && b[1] === 0x4b
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64")

let root: string
let n = 0
const fresh = (): string => { const d = join(root, String(++n)); mkdirSync(d); return d }
before(() => { root = mkdtempSync(join(tmpdir(), "kordoc-r52-cli-")) })
after(() => rmSync(root, { recursive: true, force: true }))

describe("52차 CLI: to-hwpx 가 원본을 덮지 않는다", () => {
  it("C1 -o 가 대소문자만 다른 입력 자신이면 원본 HWP 를 그대로 두고 exit 2", (t) => {
    const d = fresh()
    const input = join(d, "doc.hwp")
    const bytes = smallHwp("원본 문단")
    writeFileSync(input, bytes)
    if (!existsSync(join(d, "DOC.HWP"))) return t.skip("대소문자를 가리는 파일 시스템")
    const r = run(["to-hwpx", input, "-o", join(d, "DOC.HWP")])
    assert.ok(readFileSync(input).equals(bytes), `원본이 바뀜: exit=${r.status}`)
    assert.equal(r.status, 2, r.stderr)
    assert.match(r.stderr, /출력 경로가 입력 파일과 같습니다/)
  })

  it("C2 -o 가 입력의 하드 링크면 원본을 그대로 둔다", () => {
    const d = fresh()
    const input = join(d, "doc.hwp")
    const bytes = smallHwp("원본 문단")
    writeFileSync(input, bytes)
    linkSync(input, join(d, "alias.hwp"))
    const r = run(["to-hwpx", input, "-o", join(d, "alias.hwp")])
    assert.ok(readFileSync(input).equals(bytes), `원본이 바뀜: exit=${r.status}`)
    assert.equal(r.status, 2, r.stderr)
  })

  it("다른 경로의 -o 는 그대로 변환한다(대조)", () => {
    const d = fresh()
    const input = join(d, "doc.hwp")
    writeFileSync(input, smallHwp("원본 문단"))
    const r = run(["to-hwpx", input, "-o", join(d, "결과.hwpx")])
    assert.equal(r.status, 0, r.stderr)
    assert.ok(isZip(readFileSync(join(d, "결과.hwpx"))))
  })
})

describe("52차 CLI: to-hwpx --json 실패·경고", () => {
  it("C7 파일 하나가 실패해도 stdout 에 실패 JSON(success·code)을 내고 exit 2", () => {
    const d = fresh()
    writeFileSync(join(d, "bad.hwp"), "HWP 문서가 아님")
    const r = run(["to-hwpx", join(d, "bad.hwp"), "--json"])
    assert.equal(r.status, 2, r.stderr)
    const j = JSON.parse(r.stdout)
    assert.equal(j.success, false)
    assert.equal(j.input, join(d, "bad.hwp"))
    assert.ok(j.error.length > 0 && typeof j.code === "string", r.stdout)
  })

  it("C7 없는 경로도 실패 JSON(FILE_NOT_FOUND)", () => {
    const d = fresh()
    const r = run(["to-hwpx", join(d, "없음.hwp"), "--json"])
    assert.equal(r.status, 2, r.stderr)
    const j = JSON.parse(r.stdout)
    assert.equal(j.success, false)
    assert.equal(j.code, "FILE_NOT_FOUND")
  })

  it("C7 -o 가 입력과 같아 거절해도 --json 이면 실패 JSON", () => {
    const d = fresh()
    const input = join(d, "doc.hwp")
    writeFileSync(input, smallHwp("원본 문단"))
    linkSync(input, join(d, "alias.hwp"))
    const r = run(["to-hwpx", input, "-o", join(d, "alias.hwp"), "--json"])
    assert.equal(r.status, 2)
    const j = JSON.parse(r.stdout)
    assert.equal(j.success, false)
    assert.match(j.error, /입력 파일과 같습니다/)
  })

  it("여러 파일이면 실패 항목에 code 도 싣는다", () => {
    const d = fresh()
    writeFileSync(join(d, "a.hwp"), smallHwp("정상"))
    writeFileSync(join(d, "b.hwp"), "HWP 문서가 아님")
    const r = run(["to-hwpx", d, "--json"])
    assert.equal(r.status, 1, r.stderr)
    const sum = JSON.parse(r.stdout)
    assert.deepEqual([sum.converted, sum.failed], [1, 1])
    const bad = sum.files.find((f: { input: string }) => f.input.endsWith("b.hwp"))
    assert.ok(bad.error && typeof bad.code === "string", JSON.stringify(bad))
  })

  it("경고는 --json 이어도 stderr 에 보이고 JSON warnings 에 실린다", async () => {
    const d = fresh()
    // HWPX 를 .hwp 이름으로 주면 "이미 HWPX 문서" 경고와 함께 그대로 둔다
    writeFileSync(join(d, "이미.hwp"), Buffer.from(await markdownToHwpx("# 제목\n\n본문")))
    const r = run(["to-hwpx", join(d, "이미.hwp"), "--json"])
    assert.equal(r.status, 0, r.stderr)
    const j = JSON.parse(r.stdout)
    assert.ok(j.warnings.some((w: string) => /이미 HWPX/.test(w)), r.stdout)
    assert.match(r.stderr, /⚠️ 이미\.hwp: .*이미 HWPX/)
  })
})

describe("52차 CLI: 파일을 쓰는 하위 명령은 입력을 덮지 않는다", () => {
  let bytes: Buffer
  before(async () => {
    bytes = Buffer.from(await markdownToHwpx("# 제목\n\n신청인 홍길동 (인)\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n"))
  })
  /** 시험마다 새 폴더에 새 입력 문서 (앞 시험이 덮은 문서를 이어 쓰지 않게) */
  const mk = (): { d: string; doc: string } => {
    const d = fresh()
    const doc = join(d, "doc.hwpx")
    writeFileSync(doc, bytes)
    return { d, doc }
  }
  const unchanged = (doc: string, r: ReturnType<typeof run>, what: string) => {
    assert.ok(readFileSync(doc).equals(bytes), `${what}: 원본이 바뀜 (exit=${r.status} ${r.stderr.trim().slice(-200)})`)
    assert.notEqual(r.status, 0, `${what}: 거절해야 함`)
    assert.match(r.stderr, /입력 파일과 같습니다/, what)
  }

  it("C5 render -o 입력 (세로 스택 SVG·HTML)", () => {
    const a = mk().doc
    unchanged(a, run(["render", a, "-o", a, "--silent"]), "render svg")
    const b = mk().doc
    unchanged(b, run(["render", b, "--format", "html", "-o", b, "--silent"]), "render html")
  })

  it("C5 render -d 의 쪽 파일이 입력의 하드 링크면 쓰지 않는다", () => {
    const { d, doc } = mk()
    const out = join(d, "pages")
    mkdirSync(out)
    linkSync(doc, join(out, "page_001.svg"))
    unchanged(doc, run(["render", doc, "--pages", "1", "-d", out, "--silent"]), "render -d")
  })

  it("seal -o 입력·도장 그림", () => {
    const { d, doc } = mk()
    const stamp = join(d, "stamp.png")
    writeFileSync(stamp, PNG)
    unchanged(doc, run(["seal", doc, "--image", stamp, "-o", doc, "--silent"]), "seal -o 입력")
    const r = run(["seal", doc, "--image", stamp, "-o", stamp, "--silent"])
    assert.ok(readFileSync(stamp).equals(PNG), `seal -o 도장 그림: 그림이 바뀜 (exit=${r.status})`)
    assert.notEqual(r.status, 0)
  })

  it("profile -o 입력", () => {
    const { doc } = mk()
    unchanged(doc, run(["profile", doc, "-o", doc, "--silent"]), "profile")
  })

  it("tables -o 입력", () => {
    const { doc } = mk()
    unchanged(doc, run(["tables", doc, "-o", doc, "--silent"]), "tables")
  })

  it("crop -d 의 regions.json 이 입력의 하드 링크면 쓰지 않는다", () => {
    const { d, doc } = mk()
    const out = join(d, "crops")
    mkdirSync(out)
    linkSync(doc, join(out, "regions.json"))
    unchanged(doc, run(["crop", doc, "-d", out, "--target", "paragraph", "--silent"]), "crop")
  })

  it("render-worker 요청의 out 이 file 과 같으면 거절 응답", async () => {
    const { doc } = mk()
    const lines = await new Promise<string[]>((resolve, reject) => {
      const child = spawn(process.execPath, ["--import", "tsx", CLI, "render-worker"], { stdio: ["pipe", "pipe", "ignore"] })
      let buf = ""
      child.stdout.on("data", (c: Buffer) => { buf += c.toString("utf8") })
      child.on("error", reject)
      child.on("close", () => resolve(buf.trim().split("\n")))
      child.stdin.end(JSON.stringify({ id: 1, file: doc, out: doc, reflow: true }) + "\n" + JSON.stringify({ cmd: "quit" }) + "\n")
    })
    const res = JSON.parse(lines.find(l => l.includes('"id":1'))!)
    assert.ok(readFileSync(doc).equals(bytes), `render-worker: 원본이 바뀜 ${JSON.stringify(res)}`)
    assert.equal(res.ok, false)
    assert.match(res.error, /입력 파일과 같습니다/)
  })

  it("generate -o 원고(대소문자만 다른 이름 포함)·--template 경로", () => {
    const { d, doc } = mk()
    const md = join(d, "원고.md")
    const text = "# 제목\n\n본문 문장입니다.\n"
    writeFileSync(md, text)
    for (const args of [["-o", md], ...(existsSync(join(d, "원고.MD")) ? [["-o", join(d, "원고.MD")]] : []), ["--template", doc, "-o", md]]) {
      const r = run(["generate", md, ...args, "--silent"])
      assert.equal(readFileSync(md, "utf8"), text, `generate ${args.join(" ")}: 원고가 바뀜 (exit=${r.status})`)
      assert.notEqual(r.status, 0)
      assert.match(r.stderr, /입력 파일과 같습니다/)
    }
  })

  it("generate -o 서식 프로필 JSON", () => {
    const { d, doc } = mk()
    const md = join(d, "원고.md")
    writeFileSync(md, "# 제목\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n")
    const profile = join(d, "서식.json")
    assert.equal(run(["profile", doc, "-o", profile, "--silent"]).status, 0)
    const before = readFileSync(profile)
    const r = run(["generate", md, "--profile", profile, "-o", profile, "--silent"])
    assert.ok(readFileSync(profile).equals(before), `프로필이 바뀜 (exit=${r.status})`)
    assert.notEqual(r.status, 0)
  })

  it("pack build -o 가 견본의 하드 링크면 견본을 덮지 않는다", () => {
    const { d, doc } = mk()
    linkSync(doc, join(d, "팩.kpack"))
    const r = run(["pack", "build", doc, "--name", "시험", "-o", join(d, "팩.kpack")])
    assert.ok(readFileSync(doc).equals(bytes), `견본이 바뀜 (exit=${r.status})`)
    assert.notEqual(r.status, 0)
  })
})

describe("52차 CLI: 받는 쪽이 먼저 닫아도 EPIPE 로 죽지 않는다", () => {
  let big: string
  before(async () => {
    big = join(fresh(), "big.hwpx")
    writeFileSync(big, Buffer.from(await markdownToHwpx(Array.from({ length: 20000 }, (_, i) => `${i + 1}번째 문단 본문 글 가나다라마바사.`).join("\n\n"))))
  })
  /** 첫 조각만 받고 읽는 쪽을 닫는다 (| head -c 와 같음) */
  const headClose = (args: string[]) => new Promise<{ code: number | null; signal: string | null; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", CLI, ...args], { stdio: ["ignore", "pipe", "pipe"] })
    let stderr = ""
    child.stderr.on("data", (c: Buffer) => { stderr += c.toString("utf8") })
    child.stdout.once("data", () => child.stdout.destroy())
    child.on("error", reject)
    child.on("close", (code, signal) => resolve({ code, signal, stderr }))
  })

  it("C6 루트 변환: 스택 없이 끝나고 종료 코드 0", async () => {
    const r = await headClose([big, "--silent"])
    assert.doesNotMatch(r.stderr, /EPIPE|at convertFiles/, r.stderr.slice(0, 400))
    assert.equal(r.code, 0, r.stderr.slice(0, 400))
  })

  it("C6 맥이 같은 일을 ENOTCONN 으로 알려도 스택 없이 종료 코드 0", () => {
    // 때에 따라 갈리는 코드라(EPIPE 가 더 흔하다) CLI 가 처리기를 건 뒤에 그 오류를 직접 낸다
    const emit = `process.stdout.on("newListener", (e) => { if (e === "error") setImmediate(() => process.stdout.emit("error", Object.assign(new Error("write ENOTCONN"), { code: "ENOTCONN" }))) })`
    const r = spawnSync(process.execPath, ["--import", "tsx", "--import", `data:text/javascript,${encodeURIComponent(emit)}`, CLI, big, "--silent"], { encoding: "utf8", timeout: 120000 })
    assert.equal(r.stderr, "")
    assert.equal(r.status, 0)
  })

  it("C6 하위 명령(fill 의 마크다운 출력)도 같다", async () => {
    const r = await headClose(["fill", big, "--format", "markdown", "-f", "성명=홍길동", "--silent"])
    assert.doesNotMatch(r.stderr, /EPIPE|Unhandled/, r.stderr.slice(0, 400))
    assert.equal(r.signal, null)
  })
})
