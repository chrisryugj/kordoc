#!/usr/bin/env node
/**
 * SDK 장애 주입용 가짜 parse-worker — 실제 파싱 대신 정해진 방식으로 잘못 동작한다(SDK 테스트 전용, 배포물 아님).
 * SDK 가 `node <이 파일> parse-worker --protocol 2 …` 로 띄운다. 동작은 환경변수 KORDOC_FAULT 로 고른다.
 *
 *   ok             정상 handshake, parse 마다 {"success":true,"markdown":"ok:<file>"} (기본)
 *   no-ready       ready 를 쓰지 않고 멈춘다
 *   bad-protocol   ready 에 protocol 1 을 쓴다
 *   no-capability  ready 의 capabilities 가 비어 있다
 *   hang           parse 요청을 받고 응답하지 않는다
 *   hang-first     KORDOC_FAULT_STATE 파일이 없으면 만들고 멈추고, 있으면 ok 처럼 답한다 (교체 뒤 다음 요청 성공)
 *   exit-on-parse  parse 요청을 받으면 응답 없이 종료 코드 3 으로 끝난다
 *   partial-json   parse 요청에 JSON 절반을 쓰고 종료한다
 *   wrong-id       다른 id 로 답한다
 *   stderr-flood   parse 마다 stderr 에 8MiB 를 쓴 뒤 답한다
 *   slow           parse 마다 KORDOC_FAULT_DELAY_MS(기본 300) 뒤에 답한다
 *   by-file        요청 파일 이름으로 고른다 — "hang" 이 들어 있으면 응답하지 않고, "crash" 면 종료 코드 3 으로 끝나고
 *                  (KORDOC_FAULT_STATE 를 주면 그 파일이 있을 때만), "slow" 면 KORDOC_FAULT_DELAY_MS 뒤에 답하고, 나머지는 ok
 *   no-quit        quit 요청과 stdin 닫힘을 무시하고 계속 산다 (kill 로만 끝난다). parse 는 ok 처럼 답한다
 *   exit-hold-stderr
 *                  parse 요청을 받으면 stderr 를 물려받은 손자 프로세스를 KORDOC_FAULT_DELAY_MS(기본 3000) 동안 남기고
 *                  종료 코드 3 으로 끝난다 (워커가 끝나도 stderr 파이프가 닫히지 않는다)
 *   big-string     parse 마다 markdown 이 KORDOC_FAULT_SIZE(기본 21000000) 글자인 결과로 답한다 (Jackson 기본 문자열 상한 2천만 자 넘김)
 *   hang-child     parse 요청을 받으면 60초 사는 자식 프로세스를 띄워 그 pid 를 KORDOC_FAULT_STATE 파일에 쓰고 응답하지 않는다
 *                  (node 를 감싼 샌드박스 래퍼처럼 실제 일을 자식이 하는 워커)
 *   child-ok       parse 요청을 받으면 60초 사는 자식을 띄워 그 pid 를 KORDOC_FAULT_STATE 파일에 쓰고 ok 처럼 답한다
 *                  (quit 로 워커는 끝나도 자식이 남는 워커)
 *   assets-outside 요청과 관계없이 응답 assetsDir 를 /etc 로, 이미지 dataRef.path 를 "hosts" 로 답한다 (믿으면 호스트 파일을 읽는다)
 *   assets-refs    요청 assetsDir 아래 kordoc-<id>-t 폴더에 ok.png 와 폴더 밖(/etc/hosts)을 가리키는 링크 link.png 를 만들고,
 *                  이미지 dataRef.path 를 "ok.png"·"/etc/shells"·"../x"·"link.png" 로 답한다
 *   string-error   parse 요청에 error 를 객체가 아닌 문자열로 답한다
 *   crash-child    parse 요청을 받으면 60초 사는 자식을 띄워 그 pid 를 KORDOC_FAULT_STATE 파일에 쓰고 종료 코드 3 으로 끝난다
 *                  (스스로 죽으며 자식을 남기는 워커)
 *   busy           parse 요청을 받으면 KORDOC_FAULT_DELAY_MS(기본 10000) 동안 동기로 돈 뒤 답한다
 *                  (실제 엔진처럼 파싱하는 동안 stdin 을 보지 않는다)
 *
 * 모든 모드 공통:
 *   KORDOC_FAULT_READY_DELAY_MS  ready 를 이만큼 늦게 쓴다. KORDOC_FAULT_READY_STATE 를 함께 주면 그 파일이 없을 때는
 *                                만들고 바로 ready 를 쓰고, 있을 때만 늦춘다 (처음 워커는 바로, 교체 워커만 늦게)
 */

import { spawn } from "node:child_process"
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"

const mode = process.env.KORDOC_FAULT ?? "ok"
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n")
const ok = (id, file) => out({ id, rss: process.memoryUsage.rss(), result: { success: true, fileType: "docx", markdown: `ok:${file}`, blocks: [], pid: process.pid } })

const readyDelay = Number(process.env.KORDOC_FAULT_READY_DELAY_MS ?? 0)
const readyState = process.env.KORDOC_FAULT_READY_STATE
if (readyState && !existsSync(readyState)) writeFileSync(readyState, String(process.pid))
else if (readyDelay) await new Promise((r) => setTimeout(r, readyDelay))

if (mode === "no-ready") setInterval(() => {}, 1 << 30)
else {
  out({ ready: true, version: "0.0.0-fault", protocol: mode === "bad-protocol" ? 1 : 2,
    capabilities: mode === "no-capability" ? [] : ["parse", "options", "transport.images.inline", "transport.images.files"] })
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
  rl.on("line", async (line) => {
    if (!line.trim()) return
    const req = JSON.parse(line)
    if (req.cmd === "quit") { if (mode !== "no-quit") process.stdout.write("", () => process.exit(0)); return }
    switch (mode) {
      case "hang": return
      case "hang-first": {
        const state = process.env.KORDOC_FAULT_STATE
        if (state && !existsSync(state)) { writeFileSync(state, String(process.pid)); return }
        return ok(req.id, req.file)
      }
      case "exit-on-parse": return process.exit(3)
      case "exit-hold-stderr": {
        const hold = Number(process.env.KORDOC_FAULT_DELAY_MS ?? 3000)
        spawn(process.execPath, ["-e", `setTimeout(() => {}, ${hold})`], { stdio: ["ignore", "ignore", "inherit"], detached: true }).unref()
        return process.exit(3)
      }
      case "partial-json": return process.stdout.write('{"id":' + req.id + ',"rss":1,"result":{"succ', () => process.exit(0))
      case "wrong-id": return ok(req.id + 1000, req.file)
      case "stderr-flood": {
        const chunk = "x".repeat(64 * 1024) + "\n"
        for (let i = 0; i < 128; i++) if (!process.stderr.write(chunk)) await new Promise((r) => process.stderr.once("drain", r))
        return ok(req.id, req.file)
      }
      case "slow": return setTimeout(() => ok(req.id, req.file), Number(process.env.KORDOC_FAULT_DELAY_MS ?? 300))
      case "big-string": {
        const markdown = "x".repeat(Number(process.env.KORDOC_FAULT_SIZE ?? 21_000_000))
        return out({ id: req.id, rss: process.memoryUsage.rss(), result: { success: true, fileType: "docx", markdown, blocks: [], pid: process.pid } })
      }
      case "hang-child": {
        const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" })
        writeFileSync(process.env.KORDOC_FAULT_STATE, String(child.pid))
        return
      }
      case "assets-outside": return out({ id: req.id, rss: 1, assetsDir: "/etc",
        result: { success: true, fileType: "docx", markdown: "x", blocks: [], images: [{ filename: "a.png", mimeType: "image/png", dataRef: { path: "hosts", byteLength: 1 } }] } })
      case "assets-refs": {
        const dir = join(realpathSync(req.transport.assetsDir), `kordoc-${req.id}-t`)
        mkdirSync(dir)
        writeFileSync(join(dir, "ok.png"), "PNG")
        symlinkSync("/etc/hosts", join(dir, "link.png"))
        const ref = (path) => ({ filename: path, mimeType: "image/png", dataRef: { path, byteLength: 3 } })
        return out({ id: req.id, rss: 1, assetsDir: dir,
          result: { success: true, fileType: "docx", markdown: "x", blocks: [], images: ["ok.png", "/etc/shells", "../x", "link.png"].map(ref) } })
      }
      case "string-error": return out({ id: req.id, error: "잘못된 요청" })
      case "child-ok": {
        const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" })
        writeFileSync(process.env.KORDOC_FAULT_STATE, String(child.pid))
        return ok(req.id, req.file)
      }
      case "crash-child": {
        const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" })
        writeFileSync(process.env.KORDOC_FAULT_STATE, String(child.pid))
        return process.exit(3)
      }
      case "busy": {
        const until = Date.now() + Number(process.env.KORDOC_FAULT_DELAY_MS ?? 10000)
        while (Date.now() < until) { /* 동기 파싱 흉내 */ }
        return ok(req.id, req.file)
      }
      case "by-file": {
        const name = String(req.file).split(/[\\/]/).pop()
        if (name.includes("hang")) return
        if (name.includes("crash") && (!process.env.KORDOC_FAULT_STATE || existsSync(process.env.KORDOC_FAULT_STATE))) return process.exit(3)
        if (name.includes("slow")) return setTimeout(() => ok(req.id, req.file), Number(process.env.KORDOC_FAULT_DELAY_MS ?? 300))
        return ok(req.id, req.file)
      }
      default: return ok(req.id, req.file)
    }
  })
  rl.on("close", () => mode === "no-quit" ? setInterval(() => {}, 1 << 30) : process.stdout.write("", () => process.exit(0)))
}
