import { cpus, loadavg } from "node:os"

/**
 * 시간 상한 시험의 상한. CI 러너는 이 기계보다 2~3배 느려 절대 시간 상한이 자주 넘쳤다(review57 생성 2.2초, 패치 1.56초).
 * 로컬 상한은 그대로 두어 고치기 전 코드(대개 상한의 수 배~수십 배)를 그대로 잡고, CI 에서만 3배로 넓힌다.
 * 로컬에서 전체 시험을 돌리면 파일 여럿이 코어를 나눠 써서 한 시험이 그만큼 느리다(혼자 1.1초인 시험이 부하 30 에서 3.2초). 실행을 기다리는 일이
 * 코어 수를 넘는 비율만큼, CI 와 같은 3배까지만 넓힌다. 시험 하나만 돌리면 그대로다. 자식 프로세스 시간 제한(spawnSync timeout)은 정수만 받는다
 */
export function budget(ms: number): number {
  return Math.ceil(ms * (process.env.CI ? 3 : Math.min(3, Math.max(1, loadavg()[0] / cpus().length))))
}
