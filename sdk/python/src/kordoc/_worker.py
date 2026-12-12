"""상주 워커 프로세스 하나 — asyncio subprocess 로 띄우고 한 번에 요청 하나만 보낸다."""

from __future__ import annotations

import asyncio
import ctypes
import functools
import json
import os
import signal
import subprocess
from pathlib import Path
from typing import Any

from ._config import REQUIRED_CAPABILITIES, KordocConfig
from ._errors import KordocIncompatibleEngine, KordocProtocolError, KordocStartError, KordocWorkerCrashed
from ._protocol import PROTOCOL
from ._result import WorkerWarmup

#: 응답 줄을 읽는 조각 크기
_READ_CHUNK = 1024 * 1024

#: 워커를 제 프로세스 그룹으로 띄운다. 끝낼 때 그룹째 끈다(node 를 감싼 샌드박스 실행기·워커가 띄운 자식까지).
#: 새 세션이라 터미널의 그룹 신호(SIGHUP·Ctrl-C)는 워커에 닿지 않는다. 부모가 끝나면 워커 안 감시 스레드(_watch.cjs)가 끝낸다
_GROUP: dict[str, Any] = (
    {"creationflags": subprocess.CREATE_NEW_PROCESS_GROUP} if os.name == "nt" else {"start_new_session": True})

#: 워커 안에서 부모(이 프로세스)를 0.5초마다 보는 감시 스크립트. 엔진은 파싱하는 동안 stdin 을 읽지 않아, 부모가 정리 없이
#: 끝나면(SIGHUP·SIGKILL) 파싱이 끝날 때까지 고아로 돌았다
_WATCH = Path(__file__).with_name("_watch.cjs")


def _watch_env(env: dict[str, str]) -> dict[str, str]:
    """워커 환경에 부모 감시를 넣는다. NODE_OPTIONS 는 겹따옴표 안에서 \\ 와 " 만 이스케이프로 읽는다(공백 든 경로)"""
    quoted = '"' + str(_WATCH).replace("\\", "\\\\").replace('"', '\\"') + '"'
    env = dict(env)
    env["NODE_OPTIONS"] = f"{env.get('NODE_OPTIONS', '')} --require {quoted}".lstrip()
    env["KORDOC_SDK_PARENT_PID"] = str(os.getpid())
    return env


def _descendants(pid: int) -> list[int]:
    """pid 의 자손 pid (POSIX). Linux 는 /proc, 그 밖은 ps 로 부모 관계를 읽는다. 못 읽으면 빈 목록(그룹 종료만 한다)"""
    children: dict[int, list[int]] = {}
    try:
        if os.path.isdir("/proc/self"):
            for name in os.listdir("/proc"):
                if not name.isdigit():
                    continue
                try:
                    with open(f"/proc/{name}/stat", "rb") as f:
                        stat = f.read()
                except OSError:
                    continue
                # "pid (이름) 상태 ppid ...": 이름에 괄호·공백이 들 수 있어 마지막 ")" 뒤를 센다
                children.setdefault(int(stat[stat.rfind(b")") + 2:].split()[1]), []).append(int(name))
        else:
            out = subprocess.run(["ps", "-A", "-o", "pid=", "-o", "ppid="], capture_output=True, timeout=5, check=False).stdout.split()
            for k in range(0, len(out) - 1, 2):
                children.setdefault(int(out[k + 1]), []).append(int(out[k]))
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return []
    found, todo = [], [pid]
    while todo:
        for c in children.get(todo.pop(), ()):
            if c not in found:
                found.append(c)
                todo.append(c)
    return found


class _JobLimits(ctypes.Structure):
    """JOBOBJECT_EXTENDED_LIMIT_INFORMATION (Windows). 64비트 144바이트, 32비트 112바이트"""

    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64), ("LimitFlags", ctypes.c_uint32),
        ("MinimumWorkingSetSize", ctypes.c_size_t), ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", ctypes.c_uint32), ("Affinity", ctypes.c_size_t), ("PriorityClass", ctypes.c_uint32),
        ("SchedulingClass", ctypes.c_uint32),
        ("IoCounters", ctypes.c_uint64 * 6),
        ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


_JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
_JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
_PROCESS_SET_QUOTA_AND_TERMINATE = 0x0100 | 0x0001


@functools.cache
def _kernel32() -> Any:
    k = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined]
    handle = ctypes.c_void_p  # 핸들은 포인터 크기. 기본 int 반환형이면 64비트에서 잘린다
    k.CreateJobObjectW.restype, k.CreateJobObjectW.argtypes = handle, (ctypes.c_void_p, ctypes.c_wchar_p)
    k.OpenProcess.restype, k.OpenProcess.argtypes = handle, (ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32)
    k.SetInformationJobObject.argtypes = (handle, ctypes.c_int, ctypes.c_void_p, ctypes.c_uint32)
    k.AssignProcessToJobObject.argtypes = (handle, handle)
    k.TerminateJobObject.argtypes = (handle, ctypes.c_uint)
    k.CloseHandle.argtypes = (handle,)
    return k


def _job_for(pid: int, k: Any = None) -> Any:
    """Windows: pid 를 새 작업 개체에 넣고 그 핸들을 돌려준다(못 하면 None, 그때는 taskkill 로 끈다). 워커가 띄운 자식도 작업에 따라
    들어와, 워커가 quit 로 스스로 끝난 뒤에도 남은 자식을 끌 수 있다(taskkill /T 는 끝난 워커의 자식을 찾지 못해 종전엔 남았다).
    핸들이 닫히면(이 프로세스가 끝날 때 포함) 작업 안 프로세스가 모두 끝난다(KILL_ON_JOB_CLOSE)"""
    k = k or _kernel32()
    job = k.CreateJobObjectW(None, None)
    if not job:
        return None
    limits = _JobLimits()
    limits.LimitFlags = _JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    proc = None
    try:
        proc = k.OpenProcess(_PROCESS_SET_QUOTA_AND_TERMINATE, False, pid)
        if (k.SetInformationJobObject(job, _JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, ctypes.byref(limits), ctypes.sizeof(limits))
                and proc and k.AssignProcessToJobObject(job, proc)):
            return job
    finally:
        if proc:
            k.CloseHandle(proc)
    k.CloseHandle(job)
    return None


def _end_job(job: Any, k: Any = None) -> None:
    """작업 안 프로세스(워커와 그 자손)를 모두 끄고 핸들을 닫는다"""
    k = k or _kernel32()
    k.TerminateJobObject(job, 1)
    k.CloseHandle(job)


def _kill_tree(pid: int, rest: list[int] | None = None, job: Any = None) -> None:
    """워커와 그 자손을 끈다. 워커 아래 실행기가 자식을 새 세션으로 띄워도(샌드박스) 남지 않게 자손 목록을 먼저 잡는다
    (워커가 끝나면 자손이 고아가 되어 찾을 수 없다. 그때는 끝나기 전에 잡은 rest 를 준다). 회수 전이거나 막 회수한 직후에만 부른다.
    오래 지나면 그 pid·그룹 id 를 다른 프로세스가 받았을 수 있다. Windows 는 작업 개체(job)째 끄고, 없으면 살아 있는 워커만
    taskkill /T 로 끈다"""
    if os.name == "nt":
        if job is not None:
            _end_job(job)
        elif rest is None:
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(pid)], capture_output=True, check=False)
        return
    if rest is None:
        rest = _descendants(pid)
    try:
        os.killpg(pid, signal.SIGKILL)
    except (ProcessLookupError, PermissionError):
        pass
    for d in rest:
        try:
            os.kill(d, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass


def _own_assets_dir(msg: dict[str, Any], got: Any) -> bool:
    """응답 assetsDir 가 이 요청이 files 전송으로 준 자산 폴더 바로 아래 ``kordoc-<id>-*`` 폴더인가. inline 요청에는 자산 폴더가 없다.
    워커가 준 경로를 그대로 믿으면 inline 요청에도 호스트 파일(/etc/hosts)을 이미지로 읽었다. 링크는 실제 경로로 따진다"""
    transport = msg.get("transport") or {}
    want = transport.get("assetsDir") if transport.get("images") == "files" else None
    if want is None or not isinstance(got, str) or not os.path.isabs(got):
        return False
    real = os.path.realpath(got)
    return (os.path.dirname(real) == os.path.realpath(want) and os.path.basename(real).startswith(f"kordoc-{msg['id']}-")
            and os.path.isdir(real))


class Worker:
    def __init__(self, config: KordocConfig, command: list[str] | None = None) -> None:
        self._config = config
        self._command = command  # 클라이언트가 처음 띄울 때 한 번 푼 실행 인자. 없으면 띄울 때 config.command()
        self._proc: asyncio.subprocess.Process | None = None
        self._stderr_task: asyncio.Task[None] | None = None
        self._stderr_tail = bytearray()
        self.version: str | None = None
        self.capabilities: tuple[str, ...] = ()
        self.last_rss: int | None = None
        self.warmup: WorkerWarmup | None = None
        #: 읽은 응답 줄 뒤에 이미 받은 바이트 (_read_line)
        self._pending = bytearray()
        #: 워커의 프로세스 그룹을 이미 껐다. 오래 지나 그 id 를 다른 프로세스가 받았을 수 있어 되풀이하지 않는다
        self._group_ended = False
        #: Windows 작업 개체 핸들(_job_for). 워커와 그 자손을 담는다
        self._job: Any = None

    @property
    def pid(self) -> int | None:
        return self._proc.pid if self._proc else None

    @property
    def alive(self) -> bool:
        return self._proc is not None and self._proc.returncode is None

    def stderr_tail(self) -> str:
        return self._stderr_tail.decode("utf-8", "replace")

    async def start(self) -> None:
        cmd = self._command or self._config.command()
        try:
            # 응답 줄은 _read_line 이 조각으로 읽는다. 읽기 버퍼 상한(limit, 그 두 배에서 읽기를 멈춘다)은 조각 몇 개 크기로 둔다.
            # 응답 상한만큼 두면 응답이 읽기 버퍼에도 통째로 쌓일 수 있었다. ready 줄(readline)은 작다
            self._proc = await asyncio.create_subprocess_exec(
                *cmd, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
                env=_watch_env(self._config.environment()), limit=_READ_CHUNK * 4, **_GROUP)
        except OSError as e:
            raise KordocStartError(f"워커를 띄우지 못했습니다: {cmd[0]} {cmd[1]} — {e}") from e
        if os.name == "nt":
            try:
                self._job = _job_for(self._proc.pid)  # 워커는 ready 전에 자식을 띄우지 않는다
            except OSError:
                self._job = None  # 작업 개체를 못 쓰면 taskkill /T 로 끈다
        self._stderr_task = asyncio.create_task(self._drain_stderr())
        try:
            await self._handshake()
        except BaseException:
            # 취소돼도 띄운 프로세스를 남기지 않는다
            await asyncio.shield(self.kill())
            raise

    async def _handshake(self) -> None:
        assert self._proc is not None
        try:
            line = await asyncio.wait_for(self._proc.stdout.readline(), self._config.start_timeout)  # type: ignore[union-attr]
        except TimeoutError:
            await self.kill()
            raise KordocStartError(f"워커가 {self._config.start_timeout}초 안에 ready 를 보내지 않았습니다\n{self.stderr_tail()}") from None
        except (ValueError, asyncio.LimitOverrunError) as e:
            await self.kill()
            raise KordocStartError(f"워커 ready 줄을 읽지 못했습니다: {e}") from e
        if not line:
            await self.kill()
            raise KordocStartError(f"워커가 ready 전에 끝났습니다 (code {self._proc.returncode})\n{self.stderr_tail()}")
        try:
            ready = json.loads(line)
        except json.JSONDecodeError:
            await self.kill()
            raise KordocIncompatibleEngine(f"ready 줄이 JSON 이 아닙니다: {line[:200]!r}") from None
        if not isinstance(ready, dict) or ready.get("ready") is not True or ready.get("protocol") != PROTOCOL:
            await self.kill()
            raise KordocIncompatibleEngine(f"parse-worker protocol {PROTOCOL} 를 지원하지 않는 엔진입니다: {ready!r}")
        caps = tuple(ready.get("capabilities") or ())
        missing = [c for c in REQUIRED_CAPABILITIES if c not in caps]
        if missing:
            await self.kill()
            raise KordocIncompatibleEngine(f"엔진에 필요한 기능이 없습니다: {missing} (version {ready.get('version')})")
        self.version = ready.get("version")
        self.capabilities = caps

    async def _drain_stderr(self) -> None:
        """stderr 를 계속 비운다(안 비우면 워커가 쓰다 막힌다). 끝부분만 진단용으로 남긴다."""
        assert self._proc and self._proc.stderr
        limit = self._config.stderr_tail_bytes
        while True:
            chunk = await self._proc.stderr.read(64 * 1024)
            if not chunk:
                return
            self._stderr_tail += chunk
            if len(self._stderr_tail) > limit:
                del self._stderr_tail[: len(self._stderr_tail) - limit]

    async def request(self, msg: dict[str, Any], line: bytes) -> dict[str, Any]:
        """요청 하나(line — protocol.encode_request 로 미리 만든 줄)를 보내고 같은 id 의 응답을 돌려준다.
        워커가 거부하면 KordocProtocolError(워커는 멀쩡하다). 워커가 끝났거나 응답이 깨졌으면 KordocWorkerCrashed — 이 워커는 더 쓰지 않는다."""
        proc = self._proc
        if proc is None or proc.returncode is not None:
            raise KordocWorkerCrashed("워커가 실행 중이 아닙니다", self.stderr_tail())
        assert proc.stdin and proc.stdout
        try:
            proc.stdin.write(line)
            await proc.stdin.drain()
        except (BrokenPipeError, ConnectionResetError) as e:
            raise KordocWorkerCrashed(f"워커에 요청을 쓰지 못했습니다: {e}", self.stderr_tail()) from e
        try:
            buf = await self._read_line(proc.stdout)
        except ValueError as e:
            raise KordocWorkerCrashed(f"응답이 SDK 상한({self._config.max_response_bytes}바이트)을 넘습니다", self.stderr_tail()) from e
        if not buf.endswith(b"\n"):
            await self._reap()
            what = "응답이 중간에 끊겼습니다" if buf else "응답 전에 워커가 끝났습니다"
            raise KordocWorkerCrashed(f"{what} (code {proc.returncode})", self.stderr_tail())
        head = bytes(buf[:200])
        # 바이트 → 글 → 객체 차례로 하나씩 놓는다(한꺼번에 쥐면 응답 크기의 3배 넘게 들었다)
        try:
            text = buf.decode("utf-8")
            del buf
            resp = json.loads(text)
        except ValueError:  # UTF-8 아님·JSON 아님
            raise KordocWorkerCrashed(f"응답이 JSON 이 아닙니다: {head!r}", self.stderr_tail()) from None
        del text
        if not isinstance(resp, dict):
            raise KordocWorkerCrashed(f"응답이 객체가 아닙니다: {head!r}", self.stderr_tail())
        if resp.get("id") != msg["id"]:
            raise KordocWorkerCrashed(f"응답 id 가 요청과 다릅니다 (요청 {msg['id']}, 응답 {resp.get('id')})", self.stderr_tail())
        if isinstance(resp.get("rss"), int):
            self.last_rss = resp["rss"]
        err = resp.get("error")
        if err is not None:
            if not isinstance(err, dict):
                # protocol 2 의 error 는 {code, message} 다. 문자열이면 AttributeError 로 새어 나갔다. 규약을 모르는 워커로 보고 버린다
                raise KordocWorkerCrashed(f"응답 error 가 객체가 아닙니다: {str(err)[:200]!r}", self.stderr_tail())
            raise KordocProtocolError(str(err.get("code", "UNKNOWN")), str(err.get("message", "")))
        if not isinstance(resp.get("result"), dict):
            raise KordocWorkerCrashed("응답에 result 가 없습니다", self.stderr_tail())
        if "assetsDir" in resp and not _own_assets_dir(msg, resp["assetsDir"]):
            raise KordocWorkerCrashed(f"응답 assetsDir 가 요청한 자산 폴더 아래 이 요청의 폴더가 아닙니다: {resp['assetsDir']!r}", self.stderr_tail())
        return resp

    async def _read_line(self, stdout: asyncio.StreamReader) -> bytearray:
        """응답 한 줄(끝 줄바꿈 포함, 그 전에 끝나면 받은 데까지)을 조각으로 읽어 bytearray 하나에 모은다. readline 은 읽기 버퍼와
        돌려줄 bytes 를 따로 쥐어 응답 크기의 두 배가 들었다. 줄(끝 줄바꿈 뺀 바이트)이 엔진에 준 응답 상한을 넘으면 ValueError.
        엔진은 그보다 긴 줄을 보내지 않으므로 넘으면 깨진 워커다"""
        limit = self._config.max_response_bytes
        buf, self._pending = self._pending, bytearray()
        start = 0
        while True:
            i = buf.find(b"\n", start)
            if i > limit:
                raise ValueError("응답 줄 상한 초과")
            if i >= 0:
                self._pending = buf[i + 1:]
                del buf[i + 1:]
                return buf
            if len(buf) > limit:
                raise ValueError("응답 줄 상한 초과")
            start = len(buf)
            chunk = await stdout.read(_READ_CHUNK)
            if not chunk:
                return buf
            buf += chunk

    async def _reap(self) -> None:
        if self._proc and self._proc.returncode is None:
            try:
                await asyncio.wait_for(self._proc.wait(), 1.0)
            except TimeoutError:
                pass

    async def kill(self) -> None:
        """즉시 종료하고 회수한다. 워커의 자손(프로세스 그룹·자손 목록)도 함께 끈다. 파이프를 물려받은 자손이 남아도 기다리지 않는다.
        스스로 끝난 워커도 그룹에 남은 자식을 한 번 끈다."""
        proc = self._proc
        if proc is not None and proc.returncode is None:
            # 그룹 id 는 워커 pid 다(start_new_session). 회수 전이라 그 pid 를 다른 프로세스가 받지 않았다
            self._group_ended = True
            job, self._job = self._job, None
            await asyncio.to_thread(_kill_tree, proc.pid, None, job)
            try:
                proc.kill()
            except ProcessLookupError:
                pass
            try:
                await asyncio.wait_for(proc.wait(), 1.0)
            except TimeoutError:
                # 워커는 끝났어도 자손이 파이프를 쥐면 wait 가 풀리지 않는 Python 이 있다(gh-119710 전) — 우리 쪽 파이프를 닫아 푼다
                transport = getattr(proc, "_transport", None)
                if transport is not None:
                    transport.close()
                try:
                    await asyncio.wait_for(proc.wait(), 1.0)
                except TimeoutError:
                    pass  # 아직 회수되지 않았다 — alive 로 남아 소유를 유지하고, 교체 전에 다시 끝낸다
        elif proc is not None and not self._group_ended:
            # 스스로 끝난 워커(장애·quit): 워커가 띄운 자식은 고아가 되어 자손으로 안 보이고 그룹에만 남는다. 종전엔 아무것도 하지 않아
            # 자식이 남았다. 그룹에 프로세스가 남아 있는 동안 그 id(워커 pid)는 다른 프로세스가 받지 못해 그룹째 끄면 된다
            self._group_ended = True
            job, self._job = self._job, None
            await asyncio.to_thread(_kill_tree, proc.pid, [], job)
        await self._finish_stderr()

    async def quit(self, timeout: float) -> None:
        """quit 를 보내고 끝나기를 기다린다. 제한 시간을 넘기거나 기다리는 중에 취소되면 강제 종료.
        워커가 스스로 끝나도 남은 자손(워커가 띄운 자식)은 끈다. 끝나기 전에 자손 목록을 잡아 둔다."""
        proc = self._proc
        try:
            if proc is not None and proc.returncode is None and proc.stdin:
                rest = await asyncio.to_thread(_descendants, proc.pid) if os.name != "nt" else []
                try:
                    proc.stdin.write(b'{"cmd":"quit"}\n')
                    await proc.stdin.drain()
                    proc.stdin.close()
                except (BrokenPipeError, ConnectionResetError):
                    pass
                try:
                    await asyncio.wait_for(proc.wait(), timeout)
                except TimeoutError:
                    pass
                else:
                    self._group_ended = True
                    job, self._job = self._job, None  # Windows: 워커가 끝난 뒤에도 작업에 남은 자식을 끈다
                    await asyncio.to_thread(_kill_tree, proc.pid, rest, job)  # 막 회수해 그룹 id 는 아직 이 워커 것이다
        finally:
            await self.kill()

    async def _finish_stderr(self) -> None:
        # 먼저 떼어 낸다 — 같은 워커를 두 곳에서 동시에 끝내도(aclose 와 실패 요청 정리) 서로의 정리를 깨지 않는다
        task, self._stderr_task = self._stderr_task, None
        if task is None:
            return
        try:
            await asyncio.wait_for(task, 1.0)
        except (TimeoutError, asyncio.CancelledError):
            task.cancel()
            # 워커가 끝나도 stderr 를 물려받은 손자 프로세스가 파이프를 쥐고 있다 — 우리 쪽 파이프를 닫아 둔다(닫힌 루프에서
            # transport 가 뒤늦게 정리되며 경고를 내지 않게)
            transport = getattr(self._proc, "_transport", None)
            if transport is not None:
                transport.close()
