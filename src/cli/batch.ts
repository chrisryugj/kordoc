/** Bounded, persistent process pool: CPU-heavy parsers get separate JS runtimes. */
import { fork, type ChildProcess } from "node:child_process"
import { basename } from "node:path"
import type { Command, OptionValues } from "commander"
import { KordocError } from "../utils.js"
import { convertFiles } from "./convert.js"
import { createOutputGuard } from "./output-path.js"

interface Job { file: string; opts: OptionValues; inputs?: string[] }
interface Done { ok: boolean; output: string[]; diagnostics: string }

export function registerBatchWorker(program: Command): void {
  program.command("__convert-worker", { hidden: true }).action(() => {
    if (!process.send) program.error("Internal command requires an IPC channel")
    // Do not leave native parser handles alive if the parent disappears.
    process.on("disconnect", () => process.exit(0))
    let assertSafeOutputs: ReturnType<typeof createOutputGuard> | undefined
    process.on("message", async ({ file, opts, inputs }: Job) => {
      const output: string[] = []
      const diagnostics: string[] = []
      assertSafeOutputs ??= createOutputGuard(inputs ?? [file])
      const ok = await convertFiles([file], opts, text => { output.push(text) }, assertSafeOutputs, text => { diagnostics.push(text) })
      process.send!({ ok, output, diagnostics: diagnostics.join("") } satisfies Done)
    })
  })
}

/**
 * Both converted documents and image directories are named after the input stem. Reject ambiguous
 * destinations before anything is written, including case variants — sequential `-d` runs used to
 * overwrite `a.md` and mix `images/a/` silently when two inputs shared a stem.
 */
export function assertDistinctStems(files: string[]): void {
  const stems = new Set<string>()
  for (const file of files) {
    const stem = basename(file).replace(/\.[^.]+$/, "").normalize("NFC").toLowerCase()
    if (stems.has(stem)) throw new KordocError(`결과 이름이 겹칩니다: ${basename(file)}. 확장자나 폴더만 다른 같은 이름의 문서는 -d 한 폴더에 함께 쓸 수 없으니 이름을 바꾸거나 나눠서 실행하세요 (변환한 파일 없음)`)
    stems.add(stem)
  }
}

export async function convertParallel(files: string[], opts: OptionValues, jobs: number): Promise<boolean> {
  assertDistinctStems(files)

  const workers = new Set<ChildProcess>()
  let next = 0
  let failed = false
  let stopping = false
  const stop = () => { stopping = true; for (const worker of workers) worker.kill() }
  const onSigint = () => { stop(); process.exit(130) }
  const onSigterm = () => { stop(); process.exit(143) }
  process.once("SIGINT", onSigint)
  process.once("SIGTERM", onSigterm)
  try {
    await Promise.all(Array.from({ length: Math.min(jobs, files.length) }, () => new Promise<void>((resolve, reject) => {
      // 작업 프로세스가 죽으면(메모리 상한·네이티브 오류) 그 파일만 실패로 적고 남은 파일은 새 작업 프로세스로 계속 변환한다.
      // 종전엔 하나가 죽으면 일괄 전체가 멈춰(exit 1) 아직 남은 파일이 하나도 변환되지 않았다
      const startWorker = (): void => {
        // Fork the same entry point: works in the bundled CLI and under tsx in tests.
        // Options travel over IPC so passwords never appear in child command lines.
        const worker = fork(process.argv[1], ["__convert-worker"], { stdio: ["ignore", "ignore", "inherit", "ipc"] })
        workers.add(worker)
        let current: string | undefined
        let firstJob = true
        worker.on("error", reject)
        // exit 가 아니라 close 를 본다: close 는 IPC 로 온 결과를 다 받은 뒤에 와서, 결과를 보낸 파일을 죽은 것으로 세지 않는다
        worker.on("close", (code, signal) => {
          workers.delete(worker)
          if (current === undefined || stopping) return
          const name = basename(current)
          current = undefined
          failed = true
          const error = `변환 작업 프로세스가 비정상 종료했습니다(${signal ?? code}). 메모리 부족일 수 있습니다`
          // 다른 실패와 같은 실패 JSON(#69)을 부모가 낸다
          process.stdout.write(JSON.stringify({ success: false, fileType: "unknown", file: name, error, code: "PARSE_ERROR" }, null, 2) + "\n")
          process.stderr.write(`[kordoc] ERROR: ${name}: ${error}\n`)
          if (!opts.silent) process.stderr.write(`[kordoc] ${name} FAIL\n`)
          if (next === files.length) resolve()
          else startWorker()
        })
        const dispatch = () => {
          if (next === files.length) {
            worker.disconnect()
            resolve()
            return
          }
          current = files[next++]
          if (!opts.silent) process.stderr.write(`[kordoc] [${next}/${files.length}] ${basename(current)} ...\n`)
          // Each worker writes a separate output tree; successful document data stays
          // in the worker, avoiding large IPC copies and buffering the entire batch.
          // 새로 띄운 작업 프로세스도 첫 작업에 입력 목록 전체를 받아 다른 문서의 입력을 덮지 않게 지킨다
          worker.send({ file: current, opts: { ...opts, output: undefined }, ...(firstJob ? { inputs: files } : {}) } satisfies Job, err => {
            // 보내기 실패는 작업 프로세스가 이미 죽은 것: close 에서 그 파일을 실패로 적고 다음 파일로 넘어간다
            if (err) worker.kill()
          })
          firstJob = false
        }
        worker.on("message", ({ ok, output, diagnostics }: Done) => {
          if (!ok) failed = true
          // Only the parent writes stdout, preserving each failure JSON as one unit.
          for (const text of output) process.stdout.write(text)
          const status = opts.silent ? "" : `[kordoc] ${basename(current!)} ${ok ? "OK" : "FAIL"}\n`
          if (status || diagnostics) process.stderr.write(status + diagnostics)
          current = undefined
          dispatch()
        })
        dispatch()
      }
      startWorker()
    })))
    return !failed
  } finally {
    stop()
    process.removeListener("SIGINT", onSigint)
    process.removeListener("SIGTERM", onSigterm)
  }
}
