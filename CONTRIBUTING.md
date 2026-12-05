# kordoc 기여 안내

포크에서 PR 로 기여하는 외부 기여자와 코딩 에이전트가 함께 읽는 절차 문서다.

[AGENTS.md](AGENTS.md) 의 **작업 규칙**과 **배포** 절차는 메인테이너 기준이다. 포크에서 PR 로 기여할 때는 이 문서를 따른다.
단, [AGENTS.md](AGENTS.md) 의 **0번 규칙(독자 구현)**과 **아키텍처·구현 주의**(아웃바운드 제한 등)는 외부 기여에도 그대로 적용된다.

## 1. 작업 전 확인

- 관련 이슈의 최신 댓글과 `upstream/main` 최신 커밋을 먼저 확인한다 (`git fetch upstream`).
- 이미 고쳐졌거나 반영되었다면 새 버전으로 재현 문서를 검증한 뒤 중복 구현을 멈춘다.
- 작업이 길어졌다면 PR 을 올리기 전에 최신 `upstream/main` 과 다시 맞춘다.

## 2. 개발과 테스트

- 포크의 기능 브랜치에서 작업한다 (`git checkout -b <브랜치> upstream/main`). `main` 에 직접 커밋·푸시하지 않는다.
- 버그 수정이나 기능 추가는 실패하는 테스트부터 작성하고 구현한다.
- 테스트용 문서는 가급적 테스트 코드 안에서 `kordoc` 으로 합성 생성한다(기존 `tests/` 관례).
- `npm test` 는 CI 에서 네트워크가 차단된 읽기 전용 컨테이너(gVisor)에서도 실행된다. 테스트는 네트워크에 의존하지 않고, 임시 파일이 필요하면 시스템 임시 디렉터리(`os.tmpdir()`)에 만든 뒤 정리한다.
- 별도 ESLint·Prettier 설정은 없다. 주변 코드의 스타일과 주석 밀도를 따른다.
- 지원 런타임은 Node.js 20 이상(`package.json` 의 `engines.node`)이다.

## 3. 외부 PR 에서 건드리지 않는 파일

아래 항목은 배포할 때 메인테이너가 직접 갱신하므로 외부 PR 에서 수정하지 않는다.

- `CHANGELOG.md`
- `package.json` 의 `version`
- `server.json`
- `README.md` 의 최근 배포 표

참고: `docs/gongmunseo-engine-spec.md` 나 `docs/gongmun-logic.md` 를 고친 경우에는 `npm run sync-meta` 로 스킬 사본(`.claude/skills/gongmunseo/references/`)을 맞춘다.

## 4. 파서 판정·휴리스틱 변경과 말뭉치

- `bench/corpus/` 는 비공개 코퍼스이므로 외부 기여자 환경에는 없으며, `npm run bench:gate` 를 직접 돌릴 수 없다.
- 파서 판정·휴리스틱을 바꾸는 PR 도 받는다. 다만 병합 전 메인테이너가 병합 worktree 에서 말뭉치 벤치를 실행하고, **문서별 하락이 하나라도 있으면 병합하지 않는다**.
- 판정·휴리스틱을 바꿀 때는 PR 본문에 아래 두 가지를 함께 적는다.
  - 공개 가능한 재현 사례(합성 문서 또는 공개 문서)와 기대 출력
  - 고친 판정이 다른 문서에서 무엇을 바꿀 수 있는지(오탐 위험)
- 말뭉치 없이 영향 판단이 어렵다면 PR 대신 이슈로 사례를 먼저 보고한다.

## 5. 독자 구현·보안·비공개 문서 주의

- **독자 구현 ([AGENTS.md](AGENTS.md) 0번 규칙)**: 경쟁 제품 저장소의 코드·패치·시험·문구·빌드 결과를 옮기지 않는다(라이선스가 허락해도 금지). 커밋 메시지·문서·PR·화면 문구에 경쟁 제품 이름을 적지 않는다. 구현 근거는 공개 명세(한컴 공식 도움말·HWP 공개 문서), `rhwp` 원본(MIT), `kordoc` 뿐이다.
- **아웃바운드 제한**: 네트워크 요청은 기존 2곳(`src/pdf/formula/models.ts` 모델 다운로드, `src/watch.ts` webhook — 둘 다 `assertNetworkAllowed()` 뒤) 외에 새로 만들지 않는다.
- **비공개 문서 보호**: 기여의 계기가 된 실제 문서의 기관명·인명·내부 내용이나 원본 파일을 커밋·이슈·PR 본문에 올리지 않는다. 재현은 합성 문서로 한다.

## 6. PR 전 검증과 PR 작성

PR 을 올리기 전에 `npm run preflight` 를 실행한다.

```bash
git fetch upstream
npm run preflight
```

`npm run preflight` 가 수행하는 항목:

1. `npm audit --audit-level=low`
2. `npm run typecheck`
3. `npm test`
4. `npm run build`
5. `bench/corpus/` 가 모수 하한(`bench/gate-if-corpus.mjs` 와 같은 기준)을 채우면 `npm run bench:gate` 를 실행하고, 없거나 부족하면 건너뛰었음을 알린다.
6. 로컬 git ref 기준으로 현재 브랜치가 `upstream/main` 보다 뒤처져 있으면 경고한다(네트워크 조회 없음).
7. 결과를 [.github/PULL_REQUEST_TEMPLATE.md](.github/PULL_REQUEST_TEMPLATE.md) 의 `Test Plan` 에 바로 옮길 수 있는 체크 목록으로 출력한다.

PR 본문은 [.github/PULL_REQUEST_TEMPLATE.md](.github/PULL_REQUEST_TEMPLATE.md) 형식을 따른다.

- `Test Plan` 에는 **실제로 실행한 검사만** `[x]` 로 표시하고, 실행하지 않은 항목은 `[ ]` 로 둔 채 이유를 적는다.
- `sdk/python` 또는 `sdk/java` 를 바꿨다면 해당 SDK 테스트도 실행해 `Test Plan` 에 함께 기록한다.

## 7. 코딩 에이전트 자율 범위

외부 기여를 돕는 코딩 에이전트는 로컬 작업과 저장소 밖으로 나가는 행위를 구분한다.

- **자율 수행 (로컬)**: 이슈·`upstream/main` 확인, 기능 브랜치 생성, 구현, 테스트 작성, `npm run preflight` 실행, 로컬 커밋.
- **사람 확인 필수 (외부 행위)**: 원격 푸시(`git push`), PR 생성·수정, 이슈·댓글 등록.

로컬 작업을 마치면 변경 요약과 검증 결과를 사람에게 보고하고 확인을 받은 뒤 외부 행위를 진행한다.
