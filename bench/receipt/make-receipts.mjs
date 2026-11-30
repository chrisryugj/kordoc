/**
 * 영수증 사진 벤치용 합성 영수증 (가짜 가게·검증 숫자가 일부러 틀린 사업자번호만. 실제 영수증 금지).
 *
 *   node bench/receipt/make-receipts.mjs
 *
 * 줄 목록(정답)을 먼저 만들고 그 줄로 HTML 을 그려 헤드리스 크롬으로 찍는다. 정답은 파서 출력이 아니라 이 줄 목록이다.
 * 결과: bench/receipt/clean/*.png + bench/receipt/gt.json ({ 파일: { lines, fields } })
 */
import { createRequire } from "node:module"
import { mkdirSync, writeFileSync, existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const require = createRequire(join(here, "..", "..", "package.json"))
const puppeteer = require("puppeteer-core")
const CHROME = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
if (!existsSync(CHROME)) throw new Error("CHROME_PATH 를 주세요")

function mulberry32(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
/** 사업자등록번호 검증 숫자(국세청 공개 규칙). 일부러 틀린 숫자를 붙여 실제 사업자와 겹치지 않게 한다 */
function fakeBrn(d9) {
  const w = [1, 3, 7, 1, 3, 7, 1, 3, 5]
  let s = 0
  for (let i = 0; i < 9; i++) s += Number(d9[i]) * w[i]
  s += Math.floor((Number(d9[8]) * 5) / 10)
  const d = `${d9}${((10 - (s % 10)) % 10 + 1) % 10}`
  return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`
}
const won = n => n.toLocaleString("en-US")
const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;")

const FONTS = ["Nanum Gothic", "AppleGothic", "KoPubDotum", "Apple SD Gothic Neo", "KoPubWorldDotum_Pro"]
const SHOPS = [
  ["가온마트 한빛점", "마트"], ["한빛식당", "식당"], ["가온문구", "문구"], ["다온편의점 새봄점", "편의점"], ["누리커피 별빛점", "카페"],
  ["모아한우 가온본점", "식당"], ["바른약국", "약국"], ["새봄분식", "식당"], ["하늘주유소", "주유"], ["별빛서점", "서점"],
  ["온누리철물", "철물"], ["가람횟집", "식당"],
]
const GOODS = {
  마트: [["우유 1L", 2650], ["식빵", 3500], ["사과(봉)", 9900], ["생수 2L x6", 5100], ["계란 30구", 8900], ["두부", 1800], ["라면 5입", 4480]],
  식당: [["김치찌개", 9000], ["제육볶음", 11000], ["공기밥", 1000], ["된장찌개", 9000], ["한우불고기", 18000], ["냉면", 10000], ["소주", 5000]],
  문구: [["A4 복사지 500매", 6900], ["볼펜 12입", 4800], ["파일철", 1500], ["포스트잇", 2300], ["가위", 3500]],
  편의점: [["삼각김밥", 1500], ["바나나우유", 1700], ["컵라면", 1350], ["생수 500ml", 950], ["껌", 1000]],
  카페: [["아메리카노", 4500], ["카페라떼", 5000], ["바닐라라떼", 5500], ["치즈케이크", 6500], ["녹차", 4800]],
  약국: [["종합감기약", 4500], ["소화제", 3000], ["밴드", 2000], ["파스", 5500]],
  주유: [["휘발유", 1689], ["경유", 1559]],
  서점: [["행정법 개론", 32000], ["공문서 작성 실무", 18000], ["볼펜", 1500]],
  철물: [["전선 10m", 12000], ["멀티탭", 15800], ["나사못", 3000], ["절연테이프", 1500]],
}

function receipt(i) {
  const rnd = mulberry32(1000 + i)
  const pick = a => a[Math.floor(rnd() * a.length)]
  const [shop, kind] = SHOPS[i % SHOPS.length]
  const brn = fakeBrn(String(100000000 + Math.floor(rnd() * 800000000)))
  const day = 1 + Math.floor(rnd() * 28), mon = 9 + Math.floor(rnd() * 3)
  const hh = 9 + Math.floor(rnd() * 12), mm = Math.floor(rnd() * 60), ss = Math.floor(rnd() * 60)
  const p2 = n => String(n).padStart(2, "0")
  const dateStyle = i % 3
  const date = dateStyle === 0 ? `2026-${p2(mon)}-${p2(day)}` : dateStyle === 1 ? `2026/${p2(mon)}/${p2(day)}` : `2026.${p2(mon)}.${p2(day)}`
  const time = `${p2(hh)}:${p2(mm)}:${p2(ss)}`
  const pool = [...GOODS[kind]]
  const n = Math.min(pool.length, 2 + Math.floor(rnd() * 5))
  const items = []
  for (let k = 0; k < n; k++) {
    const [name, unit] = pool.splice(Math.floor(rnd() * pool.length), 1)[0]
    const qty = kind === "주유" ? 30 + Math.floor(rnd() * 20) : 1 + Math.floor(rnd() * 3)
    items.push([name, qty, unit])
  }
  const total = items.reduce((s, [, q, u]) => s + q * u, 0)
  const vat = total - Math.round(total / 1.1)
  const approval = String(10000000 + Math.floor(rnd() * 89999999))
  const card = `${4000 + Math.floor(rnd() * 5000)}-${10 + Math.floor(rnd() * 89)}**-****-${1000 + Math.floor(rnd() * 8999)}`
  const tel = `0${2 + Math.floor(rnd() * 60)}-${100 + Math.floor(rnd() * 899)}-${1000 + Math.floor(rnd() * 8999)}`
  const owner = pick(["박가온", "이한빛", "김누리", "최다온", "정새봄", "한별"])
  // 줄 = [왼쪽, 오른쪽?, 꾸밈]. 정답은 이 줄들을 공백으로 이은 글
  const L = []
  L.push([shop, null, "title"])
  L.push([`사업자번호: ${brn}`]); L.push([`대표자: ${owner}`]); L.push([`TEL ${tel}`])
  L.push([`[거래일시] ${date} ${time}`]); L.push(["-", null, "hr"])
  L.push(["품명 수량 금액", null, "head"])
  for (const [name, q, u] of items) L.push([`${name} ${q}`, won(q * u)])
  L.push(["-", null, "hr"])
  L.push(["공급가액", won(total - vat)]); L.push(["부가세", won(vat)]); L.push(["합계", won(total), "big"])
  L.push(["-", null, "hr"])
  L.push(["신용카드", won(total)]); L.push([`카드번호: ${card}`]); L.push([`승인번호: ${approval}`]); L.push(["감사합니다", null, "center"])
  const font = FONTS[i % FONTS.length]
  const ink = ["#111", "#222", "#333", "#3a3a3a"][i % 4]
  const html = `<!doctype html><meta charset="utf-8"><style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{background:#fff;color:${ink};font-family:'${font}',sans-serif;font-size:${14 + (i % 3)}px;line-height:1.5}
    .r{width:${300 + (i % 4) * 20}px;padding:16px 14px 24px}
    .row{display:flex;justify-content:space-between;gap:8px}
    .title{text-align:center;font-weight:700;font-size:19px;margin-bottom:4px}
    .big{font-weight:700;font-size:18px}.center{text-align:center;margin-top:6px}
    .hr{border-top:1px dashed ${ink};margin:5px 0;height:0}
  </style><div class="r">${L.map(([a, b, cls]) =>
    cls === "hr" ? `<div class="hr"></div>` : b != null ? `<div class="row ${cls ?? ""}"><span>${esc(a)}</span><span>${esc(b)}</span></div>` : `<div class="${cls ?? ""}">${esc(a)}</div>`).join("")}</div>`
  const lines = L.filter(([, , cls]) => cls !== "hr").map(([a, b]) => (b != null ? `${a} ${b}` : a))
  return {
    file: `r${String(i + 1).padStart(2, "0")}.png`, html,
    gt: { lines, fields: { date, total: won(total), brn, approval, vat: won(vat) }, font },
  }
}

const N = 12
const out = join(here, "clean")
mkdirSync(out, { recursive: true })
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true })
const page = await browser.newPage()
await page.setViewport({ width: 420, height: 900, deviceScaleFactor: 3 })
const gt = {}
for (let i = 0; i < N; i++) {
  const r = receipt(i)
  await page.setContent(r.html, { waitUntil: "load" })
  await page.evaluate(() => document.fonts.ready)
  const el = await page.$(".r")
  await el.screenshot({ path: join(out, r.file) })
  gt[r.file] = r.gt
}
await browser.close()
writeFileSync(join(here, "gt.json"), JSON.stringify(gt, null, 2) + "\n")
console.log(`${N}장 → ${out}`)
