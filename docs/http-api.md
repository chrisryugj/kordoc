# kordoc HTTP API

Node.js 24.15 이상에서 `kordoc serve`를 실행하세요. 서버는 기본으로 `127.0.0.1:8787`에서 요청을 받습니다. 작업과 파일은 기본으로 현재 디렉터리 아래 `.kordoc-serve`에 저장합니다. `--data-dir`로 위치를 바꿀 수 있습니다. 같은 데이터 디렉터리는 한 번에 서버 하나가 사용합니다. 작업 기록 DB에는 `Idempotency-Key` 원문이 들어가므로 서버는 DB 파일을 소유자만 읽도록(0600) 만듭니다. 미리 만든 데이터 디렉터리를 다른 사용자가 열 수 있으면 시작할 때 경고하니 `chmod 700`으로 막으세요.

```bash
kordoc serve --data-dir ./kordoc-data
```

소스에서 실행할 때는 `npm run build`로 빌드한 뒤 `node dist/cli.js serve`를 실행하세요.

파일 한 건을 보내고 파싱 결과를 받으려면 `POST /v1/parse`를 호출하세요.

```bash
curl --fail-with-body \
  -H 'Content-Type: application/octet-stream' \
  --data-binary @document.hwpx \
  'http://127.0.0.1:8787/v1/parse'
```

성공하면 HTTP 200과 JSON을 받습니다. JSON에는 `fileType`, `markdown`, `warnings`가 들어갑니다. 서버가 동기 요청의 대기 시간을 넘겨 HTTP 504 `WAIT_TIMEOUT`을 반환하면 `Location`으로 이미 접수된 작업을 조회할 수 있습니다. 같은 `--data-dir`로 서버를 재시작하면 보관 기간 안에 이 경로로 다시 조회할 수 있습니다. HTTP 504 `WORKER_TIMEOUT`은 파싱 시도 시간이 초과되어 작업이 실패한 경우로, `Location`이 없습니다. 조회 주소를 발급하기 전에 연결이 끊긴 동기 작업은 대기 중이면 바로 취소하고 원본과 작업 기록을 지웁니다. 이미 처리 중이면 처리를 마친 뒤 결과와 작업 기록을 정리합니다. 서버가 다시 시작할 때 남아 있는 그런 동기 작업도 처리하지 않고 지웁니다.

## 여러 문서 처리

파일마다 `POST /v1/jobs`를 호출하세요. 서버는 원본과 작업 기록을 저장한 뒤 HTTP 202와 작업 ID를 반환합니다. `Location` 헤더의 주소로 작업을 조회하세요.

```bash
curl --fail-with-body -i \
  -H 'Content-Type: application/octet-stream' \
  -H 'Idempotency-Key: document-42' \
  --data-binary @document.hwpx \
  'http://127.0.0.1:8787/v1/jobs'

curl --fail-with-body 'http://127.0.0.1:8787/v1/jobs/<jobId>'
```

상태는 `queued`, `running`, `succeeded`, `failed` 중 하나입니다. 조회할 수 있는 작업은 HTTP 200으로 응답합니다. 완료된 작업에는 `result`가, 실패한 작업에는 `error`가 들어갑니다. 없는 작업이나 보관 기간이 지난 작업은 HTTP 404를 반환합니다. 호출이 끊긴 뒤에도 접수된 작업은 계속 처리됩니다. 작업이 보관 중이면 같은 파일과 옵션을 같은 `Idempotency-Key`로 다시 보내 기존 작업 ID를 받을 수 있습니다. 같은 키로 다른 내용을 보내면 HTTP 409를 받습니다.

서버에는 기본으로 파싱 워커 두 개와 업로드 자리 네 개가 있습니다. 처리 중인 작업을 포함해 최대 1,024건을 대기시킬 수 있습니다. 파일 하나는 50 MiB, 대기 원본 합계는 512 MiB까지 받습니다. 작업 수와 원본 용량 중 먼저 도달한 상한이 적용됩니다. `Content-Length` 없이 chunked로 보내는 업로드는 받는 동안 대기 용량을 1 MiB 단위로 미리 잡습니다.

큐나 동기 응답 보관 용량이 가득 차거나 재전송 중 기존 작업의 보관 기간이 끝나면 서버는 HTTP 503과 `Retry-After`로 답합니다. 여러 파일을 보낼 때는 업로드 동시 수를 제한하고, 접수되지 않은 요청은 안내된 시간 이후에 다시 보내세요. 완료 기록과 멱등성 키는 기본 24시간 동안 보관합니다. 보관 중인 작업을 포함해 기록은 최대 2,048건, 결과 파일은 512 MiB까지 저장합니다. 기록 수 한도에 걸린 `POST /v1/jobs`에는 가장 오래된 기록의 보관 기간이 끝날 때까지 남은 초를 `Retry-After`로 알립니다. 동기 요청 `POST /v1/parse`는 응답과 함께 기록을 지우므로 기록 수 한도를 적용하지 않습니다.

결과를 받은 작업은 `DELETE /v1/jobs/<jobId>`로 보관 기간 전에 지울 수 있습니다. 지우면 HTTP 204를 받고 기록·결과 파일·멱등성 키가 함께 사라집니다. 대기 중이거나 처리 중인 작업은 HTTP 409 `JOB_NOT_FINISHED`, 없는 작업은 HTTP 404를 반환합니다.

```bash
curl --fail-with-body -X DELETE 'http://127.0.0.1:8787/v1/jobs/<jobId>'
```

## 파싱 옵션

두 POST 경로 모두 쿼리 문자열로 옵션을 받습니다. 각 요청은 파일 한 개를 `application/octet-stream` 본문으로 보냅니다.

| 옵션 | 값 | 기본값 |
| --- | --- | --- |
| `ocr` | `false`, `true`, `force` | `false` |
| `blocks` | `true`면 구조화된 블록을 결과에 포함 | `false` |
| `pages` | `1-3,5` 형식의 쪽 범위 | 전체 문서 |

`--max-result-bytes`는 요청한 필드로 만든 결과 JSON에 적용합니다.

OCR을 사용하려면 같은 운영 계정에서 지원 모델을 미리 설치하세요. 서버 워커는 오프라인 모드에서 실행됩니다. [모델 설치](offline-deployment.md)

## 운영 설정

워커가 두 개 이상이면 일반 요청을 위해 한 자리를 남깁니다. 예를 들어 `--workers 2 --ocr-workers 2`로 실행해도 OCR 작업은 한 번에 한 건만 처리합니다. 워커가 하나이고 OCR이 켜져 있으면 그 워커가 일반 작업과 OCR 작업을 접수 순서대로 한 건씩 처리합니다.

**OCR을 끄기 전에 기존 OCR 작업이 끝났는지 확인하세요.** 같은 데이터 디렉터리로 `--ocr-workers 0`을 지정해 서버를 시작하면 복구한 작업을 포함해 대기 중인 OCR 작업을 `OCR_DISABLED`로 실패 처리하고 업로드 원본을 삭제합니다. 이때 처리한 건수를 표준 오류에 출력합니다. 새 OCR 요청에는 HTTP 400을 반환합니다.

`kordoc serve --help`에서 업로드 크기, 대기 파일 총용량, 작업 수, 제한 시간, 결과 보관 기간, OCR 워커 수를 설정할 수 있습니다. `--max-upload-bytes`가 `--max-pending-bytes`보다 크거나 `--max-result-bytes`가 `--max-retained-bytes`보다 크면 시작할 때 경고하고 앞의 값을 뒤의 값으로 줄입니다. 그래서 합계 상한보다 큰 업로드는 HTTP 413, 큰 결과는 `RESULT_TOO_LARGE`로 실패합니다. 워커 하나가 한 번에 문서 한 건을 처리합니다. 워커가 처리 중 비정상 종료되거나 제한 시간을 넘기면 해당 작업을 한 번 재시도합니다. 결과 파일을 저장할 때 열린 파일 수나 디스크 공간이 부족하면 1초 간격으로 세 번까지 다시 저장하고, 그래도 안 되면 `RESULT_STORAGE_FAILED`로 실패합니다. 서버를 정상 종료하면 진행 중인 작업을 대기열에 돌려놓습니다. 정상 종료로 중단된 작업은 재시도 횟수를 차감하지 않습니다. 컨테이너로 실행할 때는 `--data-dir` 경로를 영속 볼륨에 마운트하세요. Linux에서 서버를 gVisor로 격리하려면 컨테이너 런타임을 사용하세요. [gVisor 운영 설정](sandbox.md#서버-운영)

루프백 외의 주소로 열 때는 환경 변수 `KORDOC_SERVE_TOKEN`을 설정해야 합니다. 호출자는 `Authorization: Bearer <token>` 헤더를 보냅니다. 토큰은 `openssl rand -base64 32`처럼 길고 무작위인 값을 쓰세요. 16자보다 짧으면 시작할 때 경고합니다. 토큰이 없거나 틀린 요청에는 1초 뒤 HTTP 401로 답합니다. 한 주소에서 답을 기다리는 인증 실패가 4건이면 그 주소의 다음 요청은 토큰을 확인하지 않고 HTTP 429와 `Retry-After`로 답합니다. 프록시 뒤에서는 모든 요청이 프록시 주소에서 오므로 프록시에서도 인증 실패 속도를 제한하세요. 외부 네트워크에서 접속한다면 토큰을 설정하고 HTTPS 프록시 뒤에 서버를 두세요. 프록시가 루프백 서버로 전달할 때는 업스트림 `Host`를 `127.0.0.1`로 설정하세요. 서버는 `Origin` 헤더가 포함된 요청에 HTTP 403을 반환합니다. 연결한 뒤 5초 안에 요청 헤더를 다 보내지 않은 연결은 닫습니다. 그런 연결이 최대 연결 수의 4분의 1을 넘으면 가장 오래 기다린 연결부터 닫습니다. 본문은 POST 요청에만 보낼 수 있습니다. 본문이 있는 GET·DELETE 요청에는 HTTP 400을 반환하고 연결을 닫습니다.
