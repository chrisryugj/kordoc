# Python SDK Changelog

## Unreleased

- node 를 `runsc do`·`bwrap --unshare-pid` 처럼 PID 네임스페이스를 나누는 실행기로 감싸면 아래 부모 감시가 보이지 않는 부모를 끝난 것으로 보아, 0.5초 넘게 걸리는 문서마다 워커를 끄던 것을 고쳤습니다(`KordocWorkerCrashed`, code 137). 시작할 때 부모가 보이지 않으면 감시하지 않습니다.
- Windows: 워커를 작업 개체(job object)에 넣어, quit 로 스스로 끝난 워커가 남긴 자식도 끕니다. 종전 Windows 경로는 끝난 워커에 `taskkill /T` 를 쓸 수 없어(끝난 워커의 자식을 찾지 못함) 아무것도 하지 않았습니다(코드상, Windows 실행 확인 못 함). 작업은 핸들이 닫히면 안의 프로세스를 끄도록 두어(KILL_ON_JOB_CLOSE) 이 프로세스가 끝날 때도 워커와 자식이 함께 끝납니다. 작업 개체를 못 쓰면 종전처럼 `taskkill /T` 로 끕니다.
- PATH 에서 `node`·`kordoc` 를 찾을 때 현재 폴더를 보지 않습니다. 종전엔 `shutil.which` 가 Windows 에서 현재 폴더를 PATH 보다 먼저 보아 문서 폴더 같은 곳의 `node.exe` 를 실행할 수 있었고(코드상), PATH 의 빈 항목·상대 항목도 현재 폴더 기준이었습니다. PATH 의 절대 경로 항목만 차례로 보고(Windows 는 따옴표를 걷고 `.exe`·`.cmd` 를 붙여서도), `node="node"` 처럼 이름만 준 것도 같은 방식으로 찾아 절대 경로로 실행합니다.
- **동작 변경**: `KordocConfig(env=...)` 를 만들 때 꼴을 봅니다. 이름·값이 문자열이 아니면 `TypeError`, 이름이 비었거나 `=`·NUL 이 들었거나 값에 NUL 이 있으면 `ValueError` 입니다. 종전엔 그대로 받아 워커를 띄울 때 asyncio 의 `TypeError`·`ValueError` 가 그대로 샜습니다.
- 요청 id 가 클라이언트마다 다른 묶음에서 나옵니다(클라이언트마다 2^32 개, 묶음 시작은 프로세스마다 무작위, JSON 안전 정수 안). 종전엔 클라이언트마다 1 부터라 같은 `assets_dir` 를 쓰는 두 클라이언트의 자산 폴더 이름이 `kordoc-1-*` 로 겹쳐, 제한 시간 메시지가 안내하는 `kordoc-<id>-*` 정리가 다른 클라이언트의 폴더까지 가리켰습니다. 요청 id 를 1 부터라고 가정하지 마세요.
- 스스로 끝난 워커(요청 중 장애, 요청 사이 종료)가 남긴 자식을 끕니다. 종전엔 `kill()` 이 끝난 워커를 보고 아무것도 하지 않아, 워커가 띄운 자식이 고아로 남았습니다(60초 사는 자식: 60초 → 0.1초 안팎). 끝난 워커의 프로세스 그룹을 한 번 끕니다(그룹에 프로세스가 남은 동안 그 id 는 다른 프로세스가 받지 못합니다).
- 상대 경로 `cli`(와 폴더가 붙은 `node`)는 `KordocConfig` 를 만들 때, 상대 경로 `KORDOC_CLI` 는 클라이언트가 처음 워커를 띄울 때의 현재 폴더로 한 번 풉니다. 종전엔 워커를 띄울 때마다 그때의 현재 폴더로 다시 풀어, 시작 뒤 `os.chdir` 하면 교체 워커가 `KordocStartError` 로 뜨지 않아 그 뒤 요청이 모두 실패했습니다.
- 링크 뒤 `..` 가 든 경로(`"link/../doc.hwpx"`)를 OS 가 여는 파일 그대로 보냅니다. 종전엔 `os.path.abspath` 가 `..` 를 글자로 줄여, 링크가 가리키는 폴더의 위가 아니라 링크가 놓인 폴더의 `doc.hwpx`(다른 파일)를 파싱했습니다. `..` 가 있으면 그 앞 폴더를 실제 경로로 푼 뒤 이름을 붙입니다(문서 파일, `assets_dir`, `warmup` 문서, OCR 모델 파일 경로).
- 부모 감시: 이 프로세스가 `close()` 없이 끝나면(터미널 닫힘 SIGHUP, SIGKILL) 파싱 중인 워커도 0.5초 안팎에 그룹째 끝납니다. 종전엔 워커가 제 세션이라 터미널 그룹 신호가 닿지 않고 파싱하는 동안 stdin 을 읽지 않아, 파싱이 끝날 때까지 고아로 돌았습니다(10초 파싱 중 SIGHUP: 부모 뒤 9.7초 → 0.5초 안팎, 멈춘 문서면 끝없이 → 같음). 워커 안 감시 스레드(`_watch.cjs`, `NODE_OPTIONS` 의 `--require` 로 덧붙임)가 0.5초마다 부모를 봅니다. 워커마다 RSS 가 8MB 쯤 늘어납니다.
- 비동기 클라이언트가 먼저 기다린 요청에게 먼저 자리를 줍니다. 종전엔 돌려받은 자리를 같은 루프 차례에 다음 요청을 보낸 작업이 먼저 가져가, 요청을 잇달아 보내는 작업 옆에서 기다리던 요청이 밀렸습니다(0.1초짜리 요청 20개를 잇달아 보내는 작업 옆에서 3초 동안 한 번도 자리를 못 받고 `KordocTimeout` → 앞 요청 하나 뒤에 끝남).
- 응답 `error` 가 객체가 아니면(문자열) `AttributeError` 가 새어 나갔습니다. `KordocWorkerCrashed` 로 알리고 그 워커를 버립니다.
- **동작 변경**: `KordocConfig` 가 잘못된 값을 만들 때 `ValueError` 로 알립니다. 제한 시간(`request_timeout` 은 `None` 도 됨)은 0 보다 큰 초, `max_request_bytes`·`max_response_bytes`·`max_worker_rss_bytes` 는 1 이상 정수, `stderr_tail_bytes` 는 0 이상 정수입니다. 종전엔 검사 없이 받았습니다.
- `KordocTimeout.request_id`: 제한 시간을 넘긴 요청의 id. `image_transport="files"` 요청이면 `assets_dir` 아래 `kordoc-<request_id>-*` 폴더가 남았을 수 있다고 메시지에도 적습니다(호출자 소유라 SDK 는 지우지 않습니다).

- 큰 응답 한 줄을 조각으로 읽어 한 버퍼에 모으고, 바이트·글·객체를 차례로 하나씩 놓습니다. 종전엔 `readline` 의 읽기 버퍼와 돌려준 바이트, `json.loads` 안의 글을 함께 쥐어 응답 크기의 3배가 들었습니다(2천만 자 응답: 3.0배 → 2.1배, 결과 글과 그것을 읽어 낸 응답 글은 함께 있어야 해 2배가 바닥입니다). 응답 줄 상한은 엔진에 준 `max_response_bytes` 와 같게 셉니다(종전 64KiB 여유).

- 응답의 `assetsDir` 는 `image_transport="files"` 요청이 준 `assets_dir` 바로 아래 이 요청의 `kordoc-<id>-*` 폴더일 때만 받고, 아니면 `KordocWorkerCrashed` 로 그 워커를 버립니다. 이미지 `dataRef.path` 는 그 폴더 안 파일 이름만 받고(경로·`..`·절대 경로면 `read()` 가 `ValueError`), 폴더 밖을 가리키는 링크도 읽지 않습니다. 종전엔 워커가 준 값을 그대로 이어 inline 요청에도 호스트 파일(`/etc/hosts`)을 이미지로 읽었습니다.

- **동작 변경**: 워커를 제 프로세스 그룹(POSIX 새 세션, Windows 새 프로세스 그룹)으로 띄우고, 제한 시간·취소·close 로 끝낼 때 워커의 자손까지 끕니다. 종전엔 워커만 끝내 node 를 감싼 샌드박스 실행기(gVisor `runsc` 등)나 워커가 띄운 자식이 남았습니다. POSIX 는 그룹째 끄고 끄기 전에 잡은 자손 목록(Linux `/proc`, 그 밖 `ps`)도 끄며, quit 로 스스로 끝난 워커도 quit 전에 잡은 자손을 끕니다. Windows 는 `taskkill /T` 로 끕니다. 새 세션이라 터미널의 그룹 신호(SIGHUP·Ctrl-C)는 워커에 닿지 않습니다. 부모가 끝났을 때는 아래 부모 감시가 워커를 끝냅니다(엔진은 파싱하는 동안 stdin 을 읽지 않아, stdin 이 닫히는 것만으로는 요청 사이에서만 끝납니다).

- 파싱 옵션 `image_alt`·`xlsx_percent`·`pptx_order`(`"xml"`·`"position"`)·`max_images`·`max_image_bytes`·`memos` 를 받습니다. 엔진 워커는 받는데 SDK 허용 목록에 없어 `TypeError` 가 났습니다. 허용 목록은 엔진 워커 목록의 사본(`sdk/fixtures/protocol-v2.json` 의 `options`)과 같은지 시험이 봅니다.

- **동작 변경**: `parse_bytes(suffix=...)` 의 `suffix` 는 빈 문자열이거나 점 하나와 영숫자 1~16자(`".hwpx"`)만 받고, 아니면 `ValueError` 를 냅니다. 종전엔 검사하지 않아 Windows 에서 `"\\..\\..\\x"` 꼴이면 임시 폴더 밖에 쓰고, 끝난 뒤 지우는 폴더가 그 위 폴더일 수 있었습니다. 임시 파일이 요청 임시 폴더 안인지도 확인합니다.
- `result.ocr_dewarp` — `ocr_lines` 와 같은 자리에 페이지마다 행별 기울기 보정(`OcrDewarp(cx, knots)`)을 받습니다. 행마다 펴지 않은 페이지는 `None` 입니다. 기존 `OcrPageLines` 는 그대로입니다. `dewarp` 를 내는 npm kordoc 엔진이 필요합니다.
- `ocr_chars`(`True` 또는 1~5, `ocr_lines` 와 함께) — 줄마다 글자별 신뢰도·상자를 `result.ocr_chars`(`ocr_lines` 와 같은 자리의 `OcrChar(text, box, confidence, alternatives)` 튜플)로 받습니다. 숫자를 주면 글자마다 대안(`OcrCharAlternative(text, confidence)`)을 그 개수까지 함께 받습니다. 기존 `OcrLine` 은 그대로입니다. 이 옵션을 받는 npm kordoc 엔진이 필요합니다.
- `ocr_line_candidates=N`(1~5, `ocr_lines` 와 함께) — 줄마다 인식 모델의 읽기 후보를 `result.ocr_line_candidates`(`ocr_lines` 와 같은 자리의 `OcrLineCandidate(text, probability)` 튜플)로 받습니다. 기존 `OcrLine` 은 그대로입니다. 이 옵션을 받는 npm kordoc 엔진이 필요합니다.
- `ocr_watermark=True`(실험적, 기본 꺼짐)로 스캔의 워터마크를 OCR 입력에서 옅게 하고, `page_images="watermark-reduced"` 로 워터마크를 옅게 한 쪽 그림을 PNG 로 받습니다. npm kordoc 4.26.7 이상이 필요합니다.
- `page_images`(`True`·`"png"`·`"webp"`) — 엔진의 OCR 경로가 읽은 페이지 래스터를 `result.page_images`(`PageImage(page_number, width, height, image)`)로 받습니다. 이 옵션을 받는 npm kordoc 엔진이 필요합니다.
- **동작 변경**: `max_worker_rss_bytes` 로 워커를 바꿀 때, 같은 슬롯의 다음 요청은 이전 워커의 종료·회수가 끝난 뒤 새 워커를 띄웁니다. 보통은 바로 끝나지만 워커가 quit 에 응하지 않으면 `close_timeout`(기본 10초)에 강제 종료 정리 3초를 더한 만큼까지 기다리며, 이 대기는 요청 제한 시간에 들어갑니다.
- **동작 변경**: `worker_pids()`·`worker_info()` 가 ready 전이거나 종료를 기다리는 중이어도 살아 있는 소유 워커를 포함합니다(ready 전 워커는 버전·rss 가 없을 수 있습니다).
- 취소·실패한 요청의 워커도 종료·회수가 끝난 뒤 같은 슬롯의 교체 워커를 띄웁니다. 회수 작업이 예외·취소로 끝나도 그 슬롯의 이후 요청에 그 예외를 다시 던지지 않고, 이전 워커가 남아 있으면 먼저 끝냅니다.
- 동기 클라이언트는 시작하지 못한 루프를 그 루프에 넘긴 마지막 호출이 끝날 때 한 번 멈춥니다. 실패한 `start()` 가 다른 스레드의 성공한 시작을 멈추지 않고, 같은 시작을 기다리다 함께 실패한 호출이 있어도 루프 스레드를 남기지 않습니다.
- 닫기가 이미 끝난 회수 작업을 되풀이해 기다리며 멈출 수 있던 문제(Python 3.12+)를 고칩니다. 워커를 강제 종료할 때 파이프를 물려받은 자손 프로세스는 기다리지 않습니다(1초 뒤 우리 쪽 파이프를 닫습니다).
- 확보한 독립 워커의 워밍업을 병렬로 실행하며 보고서 순서와 교체 워밍업 규칙을 유지합니다. 실패·취소 시 모든 워밍업과 종료 정리가 끝난 뒤 슬롯을 반환합니다.

## 0.2.1 — 2026-10-21

- 블록 단위 검수 `lint_blocks(blocks, **options)` — 문단·표 칸을 id 가 붙은 블록으로 넘기면 지적을 블록 id·블록 안 위치로 돌려줍니다. npm kordoc 엔진 4.24.0 이상이 필요합니다(희소 표·예산 검산 수정은 4.24.1).
- 워커 요청 한 줄 기본 상한을 1MiB 에서 8MiB 로(`max_request_bytes`), 엔진 기본값과 같게.

## 0.2.0 — 2026-10-16

- OCR 줄·상자·신뢰도 내보내기(`ocr_lines`)와 검출 모델·해상도·로컬 인식 모델 선택을 지원합니다. `OcrModelFile`, `OcrPageLines`, `OcrLine`, `OcrBox` 타입을 제공합니다. 새 OCR 기능은 npm kordoc 엔진 4.22.0 이상이 필요합니다.
- 동시 시작·종료, 워커 교체·warmup 중 취소, timeout 후 복구 및 임시 파일 정리를 보완했습니다. Python 3.14에서 동기 `close()`가 시작되기 전에 Ctrl-C로 중단되어도 워커를 종료합니다.
- NaN·Infinity 등 JSON으로 보낼 수 없는 옵션과 존재하지 않는 엔진 경로를 워커 실행 전에 거부합니다.

## 0.1.0 — 2026-10-10

- 상주 엔진 워커를 사용하는 동기·비동기 Python SDK 최초 배포.
