import assert from "node:assert/strict"
import { cpus, loadavg } from "node:os"

/** 이 프로세스가 지금까지 쓴 CPU 시간(ms). 코어를 기다린 시간은 들어가지 않는다 */
export const cpuMs = (): number => { const { user, system } = process.cpuUsage(); return (user + system) / 1000 }

/**
 * 부른 때부터 걸린 시간(ms)을 내는 함수. 벽시계와 CPU 시간 가운데 작은 쪽이다: 다른 프로그램이 코어를 쓰면 기다린 만큼 벽시계가 길고,
 * 메모리 정리 스레드가 여럿 돌면 CPU 시간이 길다(261쪽 칸: 벽시계 3.8초, CPU 5.9초)
 */
export function stopwatch(): () => number {
  const wall = performance.now(), cpu = cpuMs()
  return () => Math.min(performance.now() - wall, cpuMs() - cpu)
}

/** 글 만들기·Map·정규식·정렬을 섞은 짧은 계산. 이 기계에서 CPU 시간 16ms(Node 26), Node 20 은 25ms */
function sample(): number {
  const seen = new Map<string, number>()
  let text = ""
  for (let i = 0; i < 60_000; i++) { const key = `칸${(i * 7919) % 4093}`; seen.set(key, (seen.get(key) ?? 0) + i); text += key }
  return text.replace(/칸(\d)/g, "$1,").split(",").sort().length + seen.size
}
let slow = 0
/** 이 기계보다 몇 배 느린 컴퓨터인가(빠르면 1). 처음 부를 때 한 번만 재고, 다섯 번 가운데 가장 빠른 값을 쓴다 */
function slowness(): number {
  if (!slow) slow = Math.max(1, Math.min(...Array.from({ length: 5 }, () => { const t = cpuMs(); sample(); return cpuMs() - t })) / 16)
  return slow
}

/**
 * 시간 상한 시험의 상한. CI 러너는 이 기계보다 2~3배 느려 절대 시간 상한이 자주 넘쳤다(review57 생성 2.2초, 패치 1.56초).
 * 로컬 상한은 그대로 두어 고치기 전 코드(대개 상한의 수 배~수십 배)를 그대로 잡고, CI 에서만 3배로 넓힌다.
 * 로컬에서 전체 시험을 돌리면 파일 여럿이 코어를 나눠 써서 한 시험이 그만큼 느리다(혼자 1.1초인 시험이 부하 30 에서 3.2초). 실행을 기다리는 일이
 * 코어 수를 넘는 비율만큼, CI 와 같은 3배까지만 넓힌다. 시험 하나만 돌리면 그대로다. 자식 프로세스 시간 제한(spawnSync timeout)은 정수만 받는다.
 * 느린 컴퓨터에서는 그 비율(slowness)만큼 더 넓힌다: 이 기계에서 0.9초인 시험이 3.1초 걸리는 컴퓨터가 있었고(#542), 고치기 전 코드도 거기서는 같은 비율로 느리다
 */
export function budget(ms: number): number {
  return Math.ceil(ms * (process.env.CI ? Math.max(3, slowness()) : Math.min(3, Math.max(1, loadavg()[0] / cpus().length)) * slowness()))
}

/** CPU 시계가 한 번에 늘어나는 폭(ms). 맥·리눅스는 0.01 보다 작지만 Windows 는 15.6, gVisor 는 10 이라 그보다 짧은 일이 0 으로 나온다 */
const cpuStep = (): number => { const t = cpuMs(); let now = t; while (now === t) now = cpuMs(); return now - t }

/** f 를 실행하는 데 쓴 CPU 시간(ms)을 내는 함수 */
export const elapsed = (f: () => unknown) => async (): Promise<number> => { const t = cpuMs(); await f(); return cpuMs() - t }

/**
 * 작은 입력의 시간 a 와 큰 입력의 시간 b 를 번갈아 얻어, 저마다 가장 빠른 값으로 b < limit(a) 인지 본다. 전체 시험은 파일 여럿이 코어를 나눠 써서
 * 벽시계로 한두 번 재면 선형인 코드도 상한을 넘었다(표 분류 9.0ms → 328ms, 상한 32배). 부하가 이어지면 여러 번 실행해도 긴 쪽만 코어를 기다린다
 * (22.8ms → 39번 가운데 가장 빠른 값이 448ms, 혼자면 150ms). 그래서 CPU 시간(elapsed, cpuMs)으로 견주고, 넘으면 30초까지 더 실행한다:
 * 코드가 느려진 탓이면 몇 번을 실행해도 내려오지 않는다. 작은 쪽에는 시계의 폭(cpuStep)을 더한다: 4MB 해시가 Windows CI 에서 0.0ms 로 나와
 * 상한도 0 이 되고, 30초 동안 반복하며 쓴 파일이 gVisor 의 디스크를 채웠다
 */
export async function assertGrowth(small: () => number | Promise<number>, big: () => number | Promise<number>, limit: (a: number) => number): Promise<void> {
  let a = Infinity, b = Infinity, rounds = 0
  const step = cpuStep(), t0 = performance.now()
  do {
    a = Math.min(a, await small(), await small())
    b = Math.min(b, await big())
    rounds++
  } while (b >= limit(a + step) && performance.now() - t0 < 30_000)
  assert.ok(b < limit(a + step), `작은 쪽 ${a.toFixed(1)}ms(시계 폭 ${step.toFixed(1)}ms), 큰 쪽 ${b.toFixed(1)}ms, 상한 ${limit(a + step).toFixed(1)}ms (${rounds}번 가운데 가장 빠른 값)`)
}
