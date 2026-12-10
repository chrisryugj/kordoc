/**
 * 시간 상한 시험의 상한. CI 러너는 이 기계보다 2~3배 느려 절대 시간 상한이 자주 넘쳤다(review57 생성 2.2초, 패치 1.56초).
 * 로컬 상한은 그대로 두어 고치기 전 코드(대개 상한의 수 배~수십 배)를 그대로 잡고, CI 에서만 3배로 넓힌다.
 */
export function budget(ms: number): number {
  return process.env.CI ? ms * 3 : ms
}
