// kordoc Python SDK 부모 감시. SDK 가 워커를 띄울 때 NODE_OPTIONS 의 --require 로 먼저 읽힌다.
// 워커는 제 세션으로 떠서 터미널의 그룹 신호(SIGHUP·Ctrl-C)가 닿지 않고, 파싱하는 동안 주 스레드가 stdin 을 읽지 않아
// SDK 프로세스가 끝난 것을 모른다. 그래서 따로 스레드에서 0.5초마다 SDK 프로세스(KORDOC_SDK_PARENT_PID)를 보고,
// 끝났으면 이 워커와 그 프로세스 그룹을 끝낸다.
"use strict"
const { Worker } = require("node:worker_threads")

const parent = Number(process.env.KORDOC_SDK_PARENT_PID)
delete process.env.KORDOC_SDK_PARENT_PID // 엔진이 띄우는 node 자식은 감시하지 않는다
if (Number.isSafeInteger(parent) && parent > 0) {
  // direct: SDK 가 바로 띄운 워커(그룹 대표). 아니면 node 를 감싼 실행기 아래라 그룹은 실행기 것이다
  const watcher = new Worker(
    "const { workerData: d } = require('node:worker_threads')\n" +
    "const gone = () => {\n" +
    "  if (d.direct && process.ppid !== d.parent) return true\n" +
    "  try { process.kill(d.parent, 0); return false } catch (e) { return e.code === 'ESRCH' }\n" +
    "}\n" +
    "setInterval(() => {\n" +
    "  if (!gone()) return\n" +
    "  if (d.direct && process.platform !== 'win32') { try { process.kill(-process.pid, 'SIGKILL') } catch {} }\n" +
    "  process.kill(process.pid, 'SIGKILL')\n" +
    "}, 500)\n",
    { eval: true, workerData: { parent, direct: process.ppid === parent } })
  watcher.on("error", () => {}) // 감시를 못 해도 엔진은 그대로 돈다
  watcher.unref() // 감시 스레드가 워커 종료를 막지 않는다
}
