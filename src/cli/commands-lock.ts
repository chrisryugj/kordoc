/** kordoc CLI 명령: 열기 암호 걸기·풀기 (lock, unlock) */

import { existsSync, mkdirSync } from "fs"
import { basename, dirname, resolve } from "path"
import { Command } from "commander"
import { KordocError } from "../utils.js"
import { readInputFile } from "../shared/input-file.js"
import { writeResult } from "../shared/write-result.js"
import { commandError } from "./command-error.js"
import { assertOutputExt, createOutputGuard } from "./output-path.js"

/** HWP 5.x·3.x 는 HWPX 로 바꿔 다룬다: 암호를 거는 형식은 HWPX 하나다 */
async function toHwpx(data: Uint8Array, password?: string): Promise<{ data: Uint8Array; warnings: string[] }> {
  const { convertToHwpx, detectFormat } = await import("../index.js")
  const format = detectFormat(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer)
  if (format === "hwpx") return { data, warnings: [] }
  if (format !== "hwp" && format !== "hwp3") throw new KordocError(`HWPX·HWP 문서만 됩니다 (감지된 포맷: ${format})`)
  const result = await convertToHwpx(data, { password })
  return { data: result.data, warnings: ["HWP 를 HWPX 로 바꿔 저장합니다", ...result.warnings] }
}

export function registerLockCommands(program: Command): void {
  const add = (name: "lock" | "unlock", description: string, passwordHelp: string) => program
    .command(`${name} <file>`)
    .description(description)
    .option("--password <pw>", `${passwordHelp}. 명령 기록에 남기지 않으려면 환경 변수 KORDOC_PASSWORD 로`)
    .option("-o, --output <path>", `출력 경로 (기본: <입력>.${name}ed.hwpx)`)
    .option("--silent", "진행 메시지 숨기기")
    .action(async (file: string, opts) => {
      try {
        // 루트의 같은 이름 옵션이 하위 명령의 옵션을 가로채는 commander 동작 보완 (to-hwpx 와 같다)
        const rootOpts = program.opts()
        const output: string | undefined = opts.output ?? rootOpts.output
        const password: string | undefined = opts.password ?? rootOpts.password
        if (!password) throw new KordocError("--password 옵션(또는 환경 변수 KORDOC_PASSWORD)에 암호를 넣으세요")
        assertOutputExt(output, [".hwpx"], "결과는 HWPX 이니 .hwpx 로 저장하세요", [file])
        const out = resolve(output ?? `${file.replace(/\.hwpx?$/i, "")}.${name}ed.hwpx`)
        createOutputGuard([file])([out])
        if (!output && existsSync(out)) throw new KordocError(`${basename(out)} 이(가) 이미 있습니다. 덮어쓰려면 -o 로 경로를 직접 지정하세요`)
        const { lockHwpx, unlockHwpx } = await import("../index.js")
        const input = new Uint8Array(await readInputFile(resolve(file)))
        const doc = await toHwpx(input, name === "unlock" ? password : undefined)
        // HWP 는 암호를 풀며 바꾼 사본이 곧 결과다
        const result = name === "lock" ? await lockHwpx(doc.data, password) : doc.data === input ? await unlockHwpx(input, password) : doc.data
        mkdirSync(dirname(out), { recursive: true })
        writeResult(out, Buffer.from(result))
        if (opts.silent ?? rootOpts.silent) return
        for (const w of doc.warnings) process.stderr.write(`[kordoc] ⚠️ ${w}\n`)
        if (name === "lock") process.stderr.write("[kordoc] ⚠️ 암호를 잊으면 열 수 없습니다. 문서 정보의 제목·작성자는 암호 없이도 보입니다\n")
        process.stderr.write(`[kordoc] → ${out}\n`)
      } catch (err) {
        process.stderr.write(`[kordoc] 오류: ${commandError(err)}\n`)
        process.exit(1)
      }
    })
  add("lock", "HWPX 에 열기 암호를 건 사본 만들기 (kordoc lock 보고서.hwpx -o 보고서_암호.hwpx)", "새 열기 암호: 영문·숫자·기호 5~44자")
  add("unlock", "열기 암호를 푼 사본 만들기. 암호를 알아야 한다 (kordoc unlock 보고서_암호.hwpx -o 보고서.hwpx)", "지금 걸린 열기 암호")
}
