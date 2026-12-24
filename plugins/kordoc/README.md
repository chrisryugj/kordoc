# KorDoc for Claude

Claude에서 HWP·HWPX 문서를 읽고, Markdown 초안을 HWPX로 만들고, 결과 파일의 구조를 검사하는 스킬입니다.

## 사용 예시

- 「첨부한 회의록에서 결정 사항과 기한을 표로 정리해 줘.」
- 「이 초안으로 보고서.hwpx를 만들고 구조를 검증해 줘. 원본은 그대로 둬.」

Claude가 명령을 실행하고 작업 파일을 읽고 쓸 수 있는 환경에서 사용하세요. Node.js 20 이상과 npm이 필요합니다. 첫 실행 때 npm에서 스킬이 지정한 버전을 내려받습니다. 실행 요청이 표시되면 명령과 파일 경로를 확인하세요. 배포 전에 생성된 문서의 글꼴, 표와 쪽 나눔을 확인하세요.

## English

This skill reads Korean HWP and HWPX documents, generates HWPX files from Markdown and checks their structure. Try asking Claude to extract decisions and deadlines from the attached meeting minutes or create and validate a new HWPX report while keeping the original.

Claude needs access to the working files and a command environment with Node.js 20 or later and npm. The first run downloads the CLI version pinned in the skill. Review the command and file paths when prompted. Check fonts, tables and page breaks before sharing the output.
