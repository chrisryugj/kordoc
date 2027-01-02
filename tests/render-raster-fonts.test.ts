/**
 * PNG·JPEG 래스터 글꼴 환경과 글꼴별 글 폭 맞춤. 맥 한컴오피스의 번들 글꼴(HY헤드라인M·HY견고딕·함초롬돋움)은 앱 안에만 있어
 * 래스터가 대체 글꼴로 그렸고, 글 폭 맞춤 자리를 함초롬 폭으로만 나눠 HY견고딕 가운뎃점(1em)을 다음 글자가 덮었다
 */
import { test } from "node:test"
import assert from "node:assert/strict"
import { spawn } from "child_process"
import { chmodSync, mkdtempSync, readFileSync, readdirSync, statSync } from "fs"
import { tmpdir } from "os"
import { basename, dirname, join, relative, sep } from "path"
import { fontConfigXml, prepareRasterFonts, resetRasterFontsForTest } from "../src/render/raster-fonts.js"
import { fitTextLength } from "../src/render/rasterize.js"

/** 글꼴 설정 파일을 쓰는 경로는 윈도우에서 타지 않는다(설치 글꼴을 GDI 로 찾는다): 권한 비트·읽기 전용 폴더·HOME 이 없다 */
const UNIX_ONLY = process.platform === "win32" && "윈도우는 글꼴 설정 파일을 쓰지 않음"

test("fontconfig 설정은 시스템 폴더 뒤에 더할 폴더를 넣고 일반 이름을 한컴 기본 글꼴로 먼저 찾는다", () => {
  const xml = fontConfigXml(["/System/Library/Fonts"], ["/fonts/A&B"], "/tmp/c", undefined)
  assert.match(xml, /<dir>\/System\/Library\/Fonts<\/dir><dir>\/fonts\/A&amp;B<\/dir><cachedir>\/tmp\/c<\/cachedir>/)
  assert.match(xml, /<alias><family>sans-serif<\/family><prefer><family>HCR Dotum<\/family>/)
  assert.ok(!xml.includes("<include"))
  assert.match(fontConfigXml([], ["/f"], "/c", "/etc/fonts/fonts.conf"), /<include ignore_missing="yes">\/etc\/fonts\/fonts\.conf<\/include><dir>\/f<\/dir>/)
})

test("더할 글꼴 폴더가 있으면 설정 파일을 쓰고 환경 변수를 정한다(리눅스는 백엔드를 건드리지 않는다)", { skip: UNIX_ONLY }, () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-fonts-"))
  const cache = mkdtempSync(join(tmpdir(), "kordoc-fonts-cache-"))
  resetRasterFontsForTest()
  const env: NodeJS.ProcessEnv = { KORDOC_FONT_DIRS: dir }
  assert.equal(prepareRasterFonts(env, "linux", cache), true)
  assert.ok(env.FONTCONFIG_FILE && readFileSync(env.FONTCONFIG_FILE, "utf8").includes(`<dir>${dir}</dir>`))
  assert.equal(env.PANGOCAIRO_BACKEND, undefined)
  // 설정은 모두가 쓰는 임시 폴더의 고정 이름이 아니라 사용자 캐시 폴더(남은 못 읽고 못 쓰는)에 둔다
  assert.ok(env.FONTCONFIG_FILE.startsWith(join(cache, "kordoc", "raster-fonts") + sep), env.FONTCONFIG_FILE)
  assert.equal(statSync(dirname(env.FONTCONFIG_FILE)).mode & 0o077, 0)
  assert.equal(statSync(env.FONTCONFIG_FILE).mode & 0o077, 0)
  // 한 번만 정한다
  assert.equal(prepareRasterFonts({ KORDOC_FONT_DIRS: dir }, "linux"), false)
})

test("사용자 캐시 폴더에 못 쓰면(읽기 전용 홈) 이 프로세스만 쓰는 새 임시 폴더에 설정을 둔다", { skip: UNIX_ONLY || process.getuid?.() === 0 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-fonts-"))
  const cache = mkdtempSync(join(tmpdir(), "kordoc-fonts-ro-"))
  chmodSync(cache, 0o500)
  try {
    resetRasterFontsForTest()
    const env: NodeJS.ProcessEnv = { KORDOC_FONT_DIRS: dir }
    assert.equal(prepareRasterFonts(env, "linux", cache), true)
    assert.ok(env.FONTCONFIG_FILE && readFileSync(env.FONTCONFIG_FILE, "utf8").includes(`<dir>${dir}</dir>`))
    assert.ok(!env.FONTCONFIG_FILE.startsWith(cache + sep), env.FONTCONFIG_FILE)
    assert.ok(env.FONTCONFIG_FILE.startsWith(join(tmpdir(), "kordoc-raster-fonts-")), env.FONTCONFIG_FILE)
    assert.equal(statSync(dirname(env.FONTCONFIG_FILE)).mode & 0o077, 0)
    assert.equal(statSync(env.FONTCONFIG_FILE).mode & 0o077, 0)
    assert.deepEqual(readdirSync(cache), [])
  } finally {
    chmodSync(cache, 0o700)
  }
})

test("XDG_CACHE_HOME 가 상대 경로면 쓰지 않고 홈의 .cache 를 쓴다(XDG 규약)", { skip: UNIX_ONLY }, () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-fonts-"))
  const home = mkdtempSync(join(tmpdir(), "kordoc-fonts-home-"))
  const elsewhere = mkdtempSync(join(tmpdir(), "kordoc-fonts-xdg-"))
  const before = process.env.HOME
  process.env.HOME = home
  try {
    resetRasterFontsForTest()
    const env: NodeJS.ProcessEnv = { KORDOC_FONT_DIRS: dir, XDG_CACHE_HOME: relative(process.cwd(), elsewhere) }
    assert.equal(prepareRasterFonts(env, "linux"), true)
    assert.ok(env.FONTCONFIG_FILE!.startsWith(join(home, ".cache", "kordoc", "raster-fonts") + sep), env.FONTCONFIG_FILE)
    assert.deepEqual(readdirSync(elsewhere), [])
  } finally {
    process.env.HOME = before
  }
})

test("여러 프로세스가 같은 캐시 폴더에 한꺼번에 써도 모두 같은 온전한 설정을 받고 쓰다 만 파일을 남기지 않는다", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-fonts-"))
  const cache = mkdtempSync(join(tmpdir(), "kordoc-fonts-cache-"))
  const mod = new URL("../src/render/raster-fonts.ts", import.meta.url).href
  const code = `const m = await import(${JSON.stringify(mod)}); const env = { KORDOC_FONT_DIRS: ${JSON.stringify(dir)} };` +
    ` if (!m.prepareRasterFonts(env, "linux", ${JSON.stringify(cache)})) process.exit(3); process.stdout.write(env.FONTCONFIG_FILE)`
  const run = () => new Promise<string>((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code], { stdio: ["ignore", "pipe", "inherit"] })
    let out = ""
    child.stdout.on("data", d => { out += d })
    child.once("error", reject)
    child.once("close", status => status === 0 ? resolve(out) : reject(new Error(`exit ${status}`)))
  })
  const files = await Promise.all(Array.from({ length: 6 }, run))
  assert.equal(new Set(files).size, 1, files.join("\n"))
  const folder = join(cache, "kordoc", "raster-fonts")
  assert.equal(readFileSync(files[0]!, "utf8"), fontConfigXml([], [dir], join(folder, "cache"), "/etc/fonts/fonts.conf"))
  assert.deepEqual(readdirSync(folder), [basename(files[0]!)])
})

test("사용자가 정한 글꼴 환경·윈도우·system 지정·없는 폴더는 건드리지 않는다", () => {
  const dir = mkdtempSync(join(tmpdir(), "kordoc-fonts-"))
  for (const [env, platform] of [
    [{ KORDOC_FONT_DIRS: dir, PANGOCAIRO_BACKEND: "coretext" }, "darwin"],
    [{ KORDOC_FONT_DIRS: dir, FONTCONFIG_FILE: "/x/fonts.conf" }, "linux"],
    [{ KORDOC_FONT_DIRS: dir, KORDOC_RASTER_FONTS: "system" }, "linux"],
    [{ KORDOC_FONT_DIRS: dir }, "win32"],
    [{ KORDOC_FONT_DIRS: join(dir, "없음") }, "linux"],
  ] as Array<[NodeJS.ProcessEnv, NodeJS.Platform]>) {
    resetRasterFontsForTest()
    const before = { ...env }
    assert.equal(prepareRasterFonts(env, platform), false, JSON.stringify(before))
    assert.deepEqual(env, before)
  }
})

test("글 폭 맞춤 자리는 그 글 글꼴의 폭표로 나눈다: HY견고딕 가운뎃점은 한 글자 몫", () => {
  const xs = (family: string): number[] => {
    const out = fitTextLength(`<text x="0" y="20" font-size="10" font-family="${family}" textLength="50" lengthAdjust="spacing">감경·가중</text>`)
    return [...out.matchAll(/<tspan x="([\d.]+)">/g)].map(m => Number(m[1]))
  }
  const gothic = xs("'HY견고딕','Malgun Gothic',sans-serif")
  // 다섯 글자가 모두 1em 이라 자리가 고르다
  const steps = gothic.slice(1).map((x, i) => x - gothic[i])
  assert.ok(steps.every(s => Math.abs(s - 10) < 0.01), `${gothic}`)
  // 함초롬돋움(영문 이름)은 가운뎃점이 좁다
  const hcr = xs("'HCR Dotum','함초롬돋움',sans-serif")
  assert.ok(hcr[3] - hcr[2] < (hcr[2] - hcr[1]) / 2, `${hcr}`)
})

test("쪽 번호 스타일이 없는 생성 보고서의 쪽 번호는 한컴 기본(함초롬돋움 10pt 보통 굵기)으로, 빈칸 0.5em 폭에 맞춰 그린다", async () => {
  const { markdownToHwpx, renderDocument } = await import("../src/index.js")
  const buf = await markdownToHwpx("# 과태료 부과기준 검토\n\n> 위반행위별 과태료를 정리함\n\n## 검토 개요\n\n- 근거 법령 확인\n", { gongmun: { preset: "report" } as never })
  const r = await renderDocument(Buffer.from(buf), { format: "svg" } as never) as unknown as { assets: { data: string | Uint8Array }[] }
  const svg = r.assets.map(a => typeof a.data === "string" ? a.data : Buffer.from(a.data).toString("utf8")).join("")
  const m = svg.match(/<text [^>]*>- 1 -<\/text>/)
  assert.ok(m, "쪽 번호 글")
  assert.match(m[0], /font-size="10"/)
  assert.match(m[0], /font-family="'HCR Dotum'/)
  assert.ok(!m[0].includes("font-weight"), m[0])
  // 함초롬돋움 "-"(0.466em)·"1"(0.55em) + 빈칸 둘(0.5em) = 2.482em
  assert.match(m[0], /textLength="24\.8\d*" lengthAdjust="spacing"/)
})

test("굵은 글꼴 파일이 없는 한컴 글꼴의 진하게는 한컴처럼 같은 색 테두리(크기 2.5%)로 그린다", async () => {
  const { strokeSyntheticBold } = await import("../src/render/rasterize.js")
  const t = (family: string, extra = "") => `<text x="0" y="20" font-size="20" font-family="${family}" font-weight="bold"${extra}>제목</text>`
  assert.equal(strokeSyntheticBold(t("'HY헤드라인M','Malgun Gothic'")), `<text x="0" y="20" font-size="20" font-family="'HY헤드라인M','Malgun Gothic'" stroke="#000000" stroke-width="0.5">제목</text>`)
  assert.match(strokeSyntheticBold(t("'Haansoft Dotum','한컴돋움'", ` fill="#1F4E79"`)), /fill="#1F4E79" stroke="#1F4E79" stroke-width="0.5">/)
  // 굵은 글꼴 파일이 있는 함초롬·맑은 고딕은 그대로(font-weight)
  for (const f of ["'HCR Dotum','함초롬돋움'", "'Malgun Gothic'"]) assert.equal(strokeSyntheticBold(t(f)), t(f))
  // 바탕·돋움·굴림·궁서도 굵은 파일이 없다(보도자료 표지의 진하게 돋움체 "보도시점"이 PDF 보다 두꺼웠다)
  for (const f of ["'Batang','바탕'", "'DotumChe','돋움체'", "'Gulim','굴림'", "GungsuhChe,'Haansoft Batang'", "'New Gulim','새굴림'"]) assert.match(strokeSyntheticBold(t(f)), / stroke="#000000" stroke-width="0.5">/, f)
})

test("HFT 글꼴의 진하게는 획을 크기 2% 만큼 두껍게 한다. HCI 글꼴은 쪽 SVG 가 이미 테두리로 적는다", async () => {
  const { strokeSyntheticBold } = await import("../src/render/rasterize.js")
  const t = (family: string) => `<text x="0" y="20" font-size="20" font-family="${family}" font-weight="bold">제목</text>`
  for (const f of ["한양신명조", "한양중고딕", "신명 태고딕", "#태고딕", "명조", "견고딕"]) assert.match(strokeSyntheticBold(t(`'${f}','Haansoft Batang'`)), / stroke-width="0.4">/, f)
  for (const f of ["HCI Poppy", "HCI Hollyhock", "나눔명조"]) assert.equal(strokeSyntheticBold(t(`'${f}',serif`)), t(`'${f}',serif`))
})
