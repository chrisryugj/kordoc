/**
 * 화면 비교 게이트: 쪽 SVG 를 크롬에 띄워, 지난 배포판보다 한컴 PDF 에서 멀어진 쪽이 있는지 화소로 견준다.
 *
 * 다른 렌더 게이트는 SVG 에 적힌 좌표만 본다. 브라우저가 빈칸을 합치는 것, 글꼴 이름을 찾지 못해 다른 글꼴로 그리는 것은
 * 좌표가 맞아도 화면에서 틀리다. 여기서는 브라우저가 그린 결과를 본다.
 *
 * 재료: bench/corpus 의 korea-kr-pairs·rhwp 에서 한컴이 인쇄한 PDF 가 짝으로 있는 HWPX·HWP(MAX_PAGES 쪽까지).
 * 지난 배포판: npm 에서 받아 node_modules/.cache/ 에 둔다. 두 판을 같은 크롬과 같은 글꼴로 그리므로 기기마다 기준값을 적어 둘 필요가 없다.
 *
 * 검사 (두 판의 SVG 가 다른 쪽만 그린다):
 *   ① 브라우저가 자리를 잡은 글자 수가 <text> 에 적힌 글자 수와 같다.
 *   ② 한컴 PDF 와의 차이가 지난 배포판보다 PAGE_SLACK 넘게 커진 쪽이 없고, 바뀐 쪽을 모두 더한 값도 커지지 않는다.
 *   ③ 지난 배포판에서 한컴 PDF 와 같던 쪽수가 그대로다.
 * 크롬을 띄우지 못하거나 지난 배포판을 받지 못하면 경고만 남기고 넘어간다(기기 사정으로 배포를 막지 않는다).
 *
 * 사용: node bench/verify-screen.mjs [--gate] [--all] [--only=문서,문서] [--shots=폴더] [--base=폴더] [--dist=폴더] [--jobs=수]
 *   --gate: 위반이 있으면 exit 1 · --all: 바뀌지 않은 쪽도 그려 한컴 PDF 와 가장 다른 쪽부터 보여 준다(다음에 고칠 곳 찾기)
 *   --shots: 쪽마다 지난 배포판·지금·한컴 PDF 를 나란히 놓은 PNG 를 남긴다(--only 와 함께)
 *   --base: 지난 배포판 대신 견줄 빌드 폴더 · --dist: dist/ 대신 잴 빌드 폴더
 * 전제: npm run build (dist/ 최신), 크롬 또는 엣지
 */
import { readFileSync, readdirSync, existsSync, mkdirSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { execFileSync, execSync, fork } from "node:child_process"
import { availableParallelism } from "node:os"
import sharp from "sharp"

const CORPUS = "bench/corpus", SETS = ["korea-kr-pairs", "rhwp"], MAX_PAGES = 20
/** 한 쪽의 차이가 지난 배포판보다 이만큼(%) 넘게 커지면 실패. 바뀐 쪽을 모두 더한 값은 SUM_SLACK 까지 봐준다 */
const PAGE_SLACK = 0.08, SUM_SLACK = 0.5
/** 기준으로 쓸 수 없는 PDF(/ 로 끝나면 그 폴더 전체)와 까닭 */
const NOT_TRUTH = {
  "rhwp/task-001": "한 장에 두 쪽을 모아 찍었다",
  "rhwp/issue5821/condensed_ratio_title_box": "긴 문서에서 잘라 낸 쪽이라 저장된 줄 자리가 첫 줄부터 103px 아래인데, PDF 는 맨 위부터 새로 놓고 찍었다",
  "rhwp/issue5447/": "다른 편집기가 차트 자료만 고쳤다. 렌더가 쓰는 개체 그림은 고치기 전 것이고, PDF 는 고친 자료로 새로 그린 것이다",
  "rhwp/issue5652/": "issue5447 과 같은 문서",
}
const notTruth = stem => Object.keys(NOT_TRUTH).some(k => k.endsWith("/") ? stem.startsWith(k) : stem === k)
const args = process.argv.slice(2), has = name => args.includes(`--${name}`)
const opt = (name, fallback) => args.find(a => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const mean = list => list.reduce((a, b) => a + b, 0) / list.length

// ── 일꾼: 문서 하나를 두 판으로 그려 SVG 가 다른 쪽을 한컴 PDF 와 견준다 ──

async function work() {
  const { tsImport } = await import("tsx/esm/api"), load = dir => import(pathToFileURL(resolve(dir, "index.js")).href)
  const [before, after, { findChromiumPath, chromiumSandboxArgs }, puppeteer, { PDFiumLibrary }] = await Promise.all([
    load(opt("base")), load(opt("dist", "dist")), tsImport("../src/print/renderer.ts", import.meta.url), import("puppeteer-core"), import("@hyzyla/pdfium"),
  ])
  const pdfium = await PDFiumLibrary.init(), executablePath = process.env.PUPPETEER_EXECUTABLE_PATH ?? findChromiumPath()
  // GPU 를 끄면 화면을 읽어 오는 시간이 수십 배 짧고 결과가 기기의 그래픽 드라이버에 따라 달라지지 않는다
  const browser = executablePath && await puppeteer.default.launch({ executablePath, headless: true, args: [...chromiumSandboxArgs(), "--disable-gpu", "--hide-scrollbars"] }).catch(() => null)
  if (!browser) { process.send({ stop: "크롬이나 엣지를 띄우지 못했습니다" }); return }
  const page = await browser.newPage()
  await page.setRequestInterception(true)
  page.on("request", q => void (/^(data|about):/i.test(q.url()) ? q.continue() : q.abort()))

  const gray = async (input, raw) => {
    const { data, info } = await sharp(input, raw && { raw }).removeAlpha().greyscale().blur(0.6).raw().toBuffer({ resolveWithObject: true })
    return { data, w: info.width, h: info.height }
  }
  /** 회색조 평균 밝기 차이(%). 둘레 한 화소 안에 같은 밝기가 있으면 같은 것으로 본다(반 화소 밀린 글은 눈에 같다) */
  const differ = (a, b) => {
    const w = Math.min(a.w, b.w), h = Math.min(a.h, b.h)
    const near = (p, q, x, y) => {
      const v = p.data[y * p.w + x]
      let best = 255
      for (let j = y - 1; j <= y + 1; j++) for (let i = x - 1; i <= x + 1; i++) best = Math.min(best, Math.abs(v - q.data[j * q.w + i]))
      return best
    }
    let sum = 0
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) if (Math.abs(a.data[y * a.w + x] - b.data[y * b.w + x]) > 4) sum += Math.max(near(a, b, x, y), near(b, a, x, y))
    return sum / (w * h * 255) * 100
  }
  const draw = async svg => {
    const [width, height] = ["width", "height"].map(k => Math.round(Number(new RegExp(`\\b${k}="([\\d.]+)pt`).exec(svg)[1]) * 4 / 3))
    await page.setViewport({ width, height })
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:#fff}svg{display:block}</style>${svg}`)
    const lost = await page.evaluate(() => [...document.querySelectorAll("text")].filter(t => t.getNumberOfChars() !== t.textContent.length).length)
    return { width, height, lost, png: Buffer.from(await page.screenshot({ captureBeyondViewport: false })) }
  }

  async function measure({ id, file, pdfFile }) {
    const pdf = await pdfium.loadDocument(new Uint8Array(readFileSync(join(CORPUS, pdfFile))))
    try { return pdf.getPageCount() > MAX_PAGES ? {} : await compare(id, file, pdf) } finally { pdf.destroy() }
  }
  async function compare(id, file, pdf) {
    const total = pdf.getPageCount(), pages = []
    const svgs = async kordoc => (await kordoc.renderDocument(join(CORPUS, file), { format: "svg" })).assets.map(a => Buffer.from(a.data).toString("utf8"))
    // 지난 배포판도 그리지 못하는 문서(HWP 3.0 등)는 넘어간다
    const was = await svgs(before).catch(() => null), now = await svgs(after).catch(e => { if (was) throw e })
    if (!now) return {}
    for (const [i, svg] of now.entries()) {
      const same = svg === was?.[i]
      if (same && !has("all")) continue
      const mine = await draw(svg), one = { n: i + 1, same, lost: mine.lost }
      pages.push(one)
      if (now.length !== total || was?.length !== total) continue
      const sheet = await pdf.getPage(i).render({ scale: 96 / 72, render: async ({ data }) => data }), raw = { width: sheet.width, height: sheet.height, channels: 4 }, paper = await gray(sheet.data, raw)
      const old = same ? mine : await draw(was[i])
      one.now = differ(await gray(mine.png), paper)
      one.was = same ? one.now : differ(await gray(old.png), paper)
      const dir = opt("shots"), gap = 20
      if (dir) await sharp({ create: { width: old.width + mine.width + raw.width + gap * 2, height: Math.max(old.height, mine.height, raw.height), channels: 3, background: "#d02020" } })
        .composite([{ input: old.png, left: 0, top: 0 }, { input: mine.png, left: old.width + gap, top: 0 }, { input: Buffer.from(sheet.data), raw, left: old.width + mine.width + gap * 2, top: 0 }])
        .png().toFile(join(dir, `${id.replace(/[\\/]/g, "_")}_p${i + 1}.png`))
    }
    return { pages, count: [was?.length, now.length, total] }
  }

  process.on("message", async doc => {
    if (doc === null) { await browser.close(); process.exit(0) }
    try { process.send({ id: doc.id, ...await measure(doc) }) } catch (e) { process.send({ id: doc.id, error: String(e?.message ?? e) }) }
  })
  process.send({})
}

// ── 본체: 문서를 일꾼에게 나눠 주고 결과를 모은다 ──

/** 모음 하나에서 한컴이 인쇄한 PDF 가 짝으로 있는 문서(rhwp 에는 다른 렌더러가 그린 PDF 도 있다). 보도자료는 제목 대신 파일 이름 앞 번호로 부르고,
 *  한 번호의 첨부가 여럿이면 둘째부터 -2, -3 을 더한다 */
function listDocs(set) {
  if (!existsSync(join(CORPUS, set))) return []
  const files = readdirSync(join(CORPUS, set), { recursive: true }).map(f => `${set}/${f.replaceAll("\\", "/")}`).sort(), names = new Set(files), nth = new Map()
  return files.filter(f => /\.pdf$/i.test(f) && !notTruth(f.slice(0, -4)) && readFileSync(join(CORPUS, f)).includes("Hancom PDF")).flatMap(pdfFile => {
    const stem = pdfFile.slice(0, -4), no = /^korea-kr-pairs\/(\d+)_/.exec(stem)?.[1]
    if (no) nth.set(no, (nth.get(no) ?? 0) + 1)
    const name = !no ? stem : nth.get(no) > 1 ? `${no}-${nth.get(no)}` : no
    return ["hwpx", "hwp"].filter(ext => names.has(`${stem}.${ext}`)).map(ext => ({ id: `${name}.${ext}`, file: `${stem}.${ext}`, pdfFile }))
  })
}

/** 지난 배포판의 dist 폴더. 저장소의 node_modules 아래에 풀어 의존 패키지를 함께 쓴다 */
function lastRelease() {
  const npm = (line, cwd) => execSync(`npm ${line}`, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()
  try {
    const version = npm("view kordoc version --fetch-retries=0"), dir = resolve("node_modules/.cache", `kordoc-${version}`), dist = join(dir, "package/dist")
    if (!/^\d+\.\d+\.\d+$/.test(version)) return null
    if (!existsSync(join(dist, "index.js"))) {
      mkdirSync(dir, { recursive: true })
      npm(`pack kordoc@${version}`, dir)
      execFileSync("tar", ["-xzf", `kordoc-${version}.tgz`], { cwd: dir })
    }
    return { dist, name: version }
  } catch {
    return null
  }
}

async function main() {
  const only = opt("only")?.split(","), docs = SETS.flatMap(listDocs).filter(d => !only || only.includes(d.id))
  if (docs.length === 0) {
    console.log(`⚠️  화면 비교: 문서 짝(${CORPUS})이 없어 건너뜀`)
    return 0
  }
  const base = opt("base") ? { dist: opt("base"), name: opt("base") } : lastRelease(), started = Date.now()
  let stop = base ? "" : "지난 배포판을 npm 에서 받지 못했습니다. --base=<빌드 폴더> 로 견줄 판을 정할 수 있습니다"
  if (opt("shots")) mkdirSync(opt("shots"), { recursive: true })
  const queue = [...docs], results = []
  let answered = 0
  if (!stop) await Promise.all(Array.from({ length: Math.min(Number(opt("jobs", Math.max(1, Math.min(8, availableParallelism() >> 1)))), docs.length) }, () => new Promise(done => {
    const child = fork(fileURLToPath(import.meta.url), ["--worker", ...args.filter(a => !a.startsWith("--base=")), `--base=${base.dist}`])
    child.on("message", m => {
      if (m.stop) { stop = m.stop; child.kill(); return }
      if (m.id) answered++
      if (m.pages || m.error) results.push(m)
      child.send(queue.shift() ?? null)
    })
    child.on("exit", done)
  })))
  if (stop && !answered) { console.log(`⚠️  화면 비교: ${stop}. 건너뜀`); return 0 }

  const fail = answered < docs.length ? [`${docs.length - answered}건을 재지 못하고 멈춤`] : [], drawn = []
  for (const { id, error, pages, count: [was, now, total] = [] } of results.sort((a, b) => a.id < b.id ? -1 : 1)) {
    if (error) { fail.push(`${id}: 그리지 못함 · ${error}`); continue }
    if (was === total && now !== total) fail.push(`${id}: 쪽수 ${was} → ${now}, 한컴 PDF ${total}`)
    for (const p of pages) {
      if (p.lost) fail.push(`${id} ${p.n}쪽: 브라우저가 글자를 버린 글 ${p.lost}개`)
      if (p.now !== undefined) drawn.push({ ...p, at: `${id} ${p.n}쪽`, more: p.now - p.was })
    }
  }
  const changed = drawn.filter(p => !p.same), sum = changed.reduce((s, p) => s + p.more, 0), num = v => v.toFixed(3), show = p => `${p.at}: ${num(p.was)} → ${num(p.now)}`
  console.log(`화면 비교: 문서 ${results.length}건을 지난 판(${base.name})과 견줌 (${Math.round((Date.now() - started) / 1000)}초)`)
  if (changed.length) console.log(`   바뀐 ${changed.length}쪽의 한컴 PDF 와의 평균 차이 ${num(mean(changed.map(p => p.was)))}% → ${num(mean(changed.map(p => p.now)))}%, 가까워짐 ${changed.filter(p => p.more < -0.001).length}·멀어짐 ${changed.filter(p => p.more > 0.001).length}`)
  for (const p of changed.filter(p => p.more > 0.02).sort((a, b) => b.more - a.more).slice(0, 10)) console.log(`   멀어짐 ${show(p)}`)
  if (has("all")) for (const p of drawn.sort((a, b) => b.now - a.now).slice(0, 20)) console.log(`   한컴 PDF 와 다름 ${p.at}: ${num(p.now)}%`)
  fail.push(...changed.filter(p => p.more > PAGE_SLACK).map(show))
  if (sum > SUM_SLACK) fail.push(`바뀐 쪽의 차이를 모두 더한 값이 ${num(sum)} 커짐`)
  for (const f of fail.slice(0, 40)) console.log(`❌ ${f}`)
  if (fail.length > 40) console.log(`   … 외 ${fail.length - 40}건`)
  console.log(fail.length ? "쪽을 나란히 보려면: node bench/verify-screen.mjs --only=<문서> --shots=<폴더>" : "✅ 화면 비교 통과")
  return has("gate") && fail.length ? 1 : 0
}

if (has("worker")) await work()
else process.exit(await main())
