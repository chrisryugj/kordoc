/**
 * OCR 불변조건 증명 확인 — 폴더의 *.smt2 를 z3 로 돌려 줄 끝에 적은 답(sat·unsat)과 견주고, 모형으로 옮긴 소스 글자(@src)가
 * 지금 소스에 그대로 있는지 본다. 소스가 바뀌었으면 그 증명은 낡은 것이다.
 *   node bench/ocr-proofs/run.mjs [영역…]     하나라도 어긋나면 1. z3 가 없으면 소스 글자만 대조하고 3(증명은 재지 못함)
 */
import { spawnSync } from "node:child_process"
import { readFileSync, readdirSync } from "node:fs"
import { basename, join } from "node:path"

const here = import.meta.dirname, root = join(here, "../.."), only = process.argv.slice(2)
const areas = readdirSync(here).filter(f => f.endsWith(".smt2") && (!only.length || only.includes(basename(f, ".smt2"))))
const z3 = !spawnSync("z3", ["--version"]).error
if (!areas.length) { console.error("확인할 증명이 없습니다"); process.exit(3) }

const sources = new Map(), source = f => { if (!sources.has(f)) sources.set(f, readFileSync(join(root, f), "utf8").replace(/\s+/g, " ")); return sources.get(f) }
let bad = 0, proved = 0
for (const file of areas) {
  const text = readFileSync(join(here, file), "utf8"), blocks = text.split(/^(?=; @id )/m).filter(b => b.startsWith("; @id ")), want = [], owner = []
  for (const b of blocks) {
    const id = /^; @id (\S+)/.exec(b)[1], quotes = [...b.matchAll(/^; @src (\S+) \| (.+)$/gm)], answers = [...b.matchAll(/^\(check-sat\)\s*;\s*(sat|unsat)/gm)].map(m => m[1])
    const lost = quotes.filter(([, f, code]) => !source(f).includes(code.replace(/\s+/g, " ").trim()))
    const fault = !quotes.length ? "@src 가 없다" : lost.length ? `소스에 없다: ${lost[0][1]} | ${lost[0][2]}` : (b.match(/^\(check-sat\)/gm) ?? []).length !== answers.length ? "답을 적지 않은 check-sat 이 있다" : !answers.includes("sat") || answers.at(-1) !== "unsat" ? "전제 확인(sat)과 결론(unsat)이 모두 있어야 한다" : ""
    if (fault) { bad++; console.log(`✗ ${id}: ${fault}`) }
    for (const a of answers) { want.push(a); owner.push(id) }
  }
  // 블록 밖의 check-sat 은 답을 견줄 자리가 없다
  if (!blocks.length || (text.match(/^\s*\(check-sat\)/gm) ?? []).length !== want.length) { bad++; console.log(`✗ ${file}: 블록이 없거나 블록에 들지 않은 check-sat 이 있다`) }
  if (!z3) continue
  const run = spawnSync("z3", ["-T:600", "-t:20000", "-in"], { input: text, encoding: "utf8" }), got = run.stdout.split("\n").filter(l => /^(sat|unsat|unknown|timeout)$/.test(l)), errors = run.stdout.split("\n").filter(l => l.startsWith("(error"))
  const wrong = new Set(want.flatMap((w, i) => got[i] === w ? [] : [`${owner[i]}(${got[i] ?? "답 없음"})`]))
  for (const w of wrong) console.log(`✗ ${w}`)
  for (const e of errors.slice(0, 5)) console.log(`✗ ${file}: ${e}`)
  bad += wrong.size + errors.length
  proved += blocks.length - wrong.size
  console.log(`${file}: 블록 ${blocks.length}개, 답 ${got.length}/${want.length}`)
}
console.log(bad ? `어긋남 ${bad}` : z3 ? `모두 증명됨: 블록 ${proved}개` : "소스 글자는 맞다. z3 가 없어 증명은 확인하지 못했습니다 (brew install z3)")
process.exit(bad ? 1 : z3 ? 0 : 3)
