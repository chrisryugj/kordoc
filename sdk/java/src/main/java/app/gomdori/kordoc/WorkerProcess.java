package app.gomdori.kordoc;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/** 상주 워커 프로세스 하나 — 한 번에 요청 하나만 보낸다. stdout·stderr 는 전용 스레드가 계속 읽는다. */
final class WorkerProcess {
    private static final Object EOF = new Object();
    private static final Object TOO_LARGE = new Object();
    private static final List<String> REQUIRED_CAPABILITIES = List.of("parse", "options");
    /** 워커 환경에 넣는 표지 이름 — 워커가 띄운 자식이 물려받아, 워커가 끝난 뒤에도 그 자식을 찾는다({@link #endTagged}) */
    static final String TAG_ENV = "KORDOC_SDK_WORKER_TAG";
    /** kill 이 강제 종료한 프로세스의 회수를 기다리는 상한 */
    static final java.time.Duration KILL_WAIT = java.time.Duration.ofSeconds(3);
    private static final boolean WINDOWS =System.getProperty("os.name", "").toLowerCase(java.util.Locale.ROOT).contains("win");

    private final KordocConfig config;
    private final BlockingQueue<Object> lines = new LinkedBlockingQueue<>();
    private final byte[] stderrTail;
    private int stderrLen;
    /** kill 은 다른 스레드(close·취소)에서도 부른다 — 시작 중에 부르면 띄운 뒤의 값을 봐야 한다. 시험이 끝나지 않는 프로세스를 넣는 자리 */
    volatile Process proc;
    /** kill 을 불렀다 — 프로세스가 생기기 전에 불렀으면 start 가 띄운 직후 이것을 보고 종료한다 */
    private volatile boolean killed;
    private final String tag = java.util.UUID.randomUUID().toString();
    /** 표지로 남은 자식을 이미 껐다 */
    private volatile boolean tagEnded;
    private OutputStream stdin;
    private Thread stdoutThread;
    private Thread stderrThread;
    String version;
    volatile Long lastRss;

    WorkerProcess(KordocConfig config) {
        this.config = config;
        this.stderrTail = new byte[Math.max(0, config.stderrTailBytes)];
    }

    long pid() { return proc == null ? -1 : proc.pid(); }

    boolean alive() { return proc != null && proc.isAlive(); }

    synchronized String stderrTail() {
        return new String(stderrTail, 0, stderrLen, StandardCharsets.UTF_8);
    }

    void start() {
        List<String> cmd = config.command();
        ProcessBuilder pb = new ProcessBuilder(cmd);
        pb.environment().putAll(config.env);
        pb.environment().put(TAG_ENV, tag);
        try {
            proc = pb.start();
        } catch (IOException e) {
            throw new KordocStartException("워커를 띄우지 못했습니다: " + cmd.get(0) + " " + cmd.get(1) + " — " + e.getMessage(), e);
        }
        stdin = proc.getOutputStream();
        stdoutThread = daemon("kordoc-worker-stdout-" + proc.pid(), this::readStdout);
        stderrThread = daemon("kordoc-worker-stderr-" + proc.pid(), this::readStderr);
        try {
            if (killed) throw new KordocStartException("워커를 띄우는 중에 종료 요청을 받았습니다");
            handshake();
        } catch (RuntimeException e) {
            kill();
            throw e;
        }
    }

    private void handshake() {
        Object first;
        try {
            first = lines.poll(config.startTimeout.toMillis(), TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new KordocStartException("워커 시작을 기다리다 중단됐습니다");
        }
        if (first == null) {
            throw new KordocStartException("워커가 " + config.startTimeout.toSeconds() + "초 안에 ready 를 보내지 않았습니다\n" + stderrTail());
        }
        if (!(first instanceof Line line)) {
            reap();
            throw new KordocStartException("워커가 ready 전에 끝났습니다 (code " + exitCode() + ")\n" + stderrTail());
        }
        byte[] head = line.head(PREVIEW + 1);
        JsonNode ready;
        try {
            ready = Json.MAPPER.readTree(line.stream());
        } catch (IOException e) {
            throw new KordocIncompatibleEngineException("ready 줄이 JSON 이 아닙니다: " + preview(head));
        }
        if (!ready.path("ready").asBoolean(false) || ready.path("protocol").asInt(-1) != 2) {
            throw new KordocIncompatibleEngineException("parse-worker protocol 2 를 지원하지 않는 엔진입니다: " + ready);
        }
        for (String cap : REQUIRED_CAPABILITIES) {
            boolean has = false;
            for (JsonNode c : ready.path("capabilities")) has |= cap.equals(c.asText());
            if (!has) throw new KordocIncompatibleEngineException("엔진에 필요한 기능이 없습니다: " + cap + " (version " + ready.path("version").asText() + ")");
        }
        version = ready.path("version").asText(null);
    }

    /** 지금 이 워커가 처리 중인 작업 (killIfRunning 이 다른 작업을 받은 워커를 죽이지 않게). stderr 꼬리와 다른 잠금 —
     *  kill 이 stderr 스레드를 기다리는 동안 그 스레드가 this 잠금(appendTail)에서 막히지 않게 */
    private final Object currentLock = new Object();
    private Object current;
    /** killIfRunning 으로 이 워커를 죽인 작업 — 응답이 이미 와 있어도 그 작업의 결과로 쓰지 않는다 */
    private Object killedFor;

    /**
     * 이 워커가 job 을 맡는다고 표시한다. {@link #request} 전에, 취소·제한 시간이 이 워커를 찾을 수 있게 되는 시점과 같은 잠금 안에서
     * 부른다 — 그 사이에 온 취소가 "아직 이 작업을 하지 않는다"로 보고 kill 을 건너뛰지 않게
     */
    void assign(Object job) {
        synchronized (currentLock) {
            current = job;
        }
    }

    /**
     * 요청 하나(requestLine — 미리 직렬화한 msg)를 보내고 같은 id 의 응답을 돌려준다. job 은 {@link #assign} 으로 맡긴 작업이다.
     * 워커가 거부하면 KordocProtocolException(워커는 멀쩡하다). 워커가 끝났거나 응답이 깨졌거나 이 작업 때문에
     * {@link #killIfRunning} 으로 종료됐으면 KordocWorkerCrashedException — 이 워커는 더 쓰지 않는다.
     */
    ObjectNode request(ObjectNode msg, byte[] requestLine, Object job) {
        ObjectNode resp;
        boolean killedForJob;
        try {
            resp = exchange(msg, requestLine);
        } finally {
            synchronized (currentLock) {
                killedForJob = killedFor == job;
                current = null;
            }
        }
        if (killedForJob) throw new KordocWorkerCrashedException("취소·제한 시간으로 워커를 종료했습니다", stderrTail());
        return resp;
    }

    /** 이 워커가 아직 job 을 처리 중일 때만 죽인다 — 늦은 응답과 겹쳐 이미 다음 작업을 받은 워커를 죽이지 않는다 */
    void killIfRunning(Object job) {
        synchronized (currentLock) {
            if (current != job) return;
            killedFor = job;
            kill();
        }
    }

    private ObjectNode exchange(ObjectNode msg, byte[] requestLine) {
        try {
            stdin.write(requestLine);
            stdin.write('\n');
            stdin.flush();
        } catch (IOException e) {
            throw new KordocWorkerCrashedException("워커에 요청을 쓰지 못했습니다: " + e.getMessage(), stderrTail());
        }
        Object next;
        try {
            next = lines.take();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            kill();
            throw new KordocWorkerCrashedException("응답을 기다리다 중단됐습니다", stderrTail());
        }
        if (next == TOO_LARGE) {
            throw new KordocWorkerCrashedException("응답이 SDK 상한(" + config.maxResponseBytes + "바이트)을 넘습니다", stderrTail());
        }
        if (next == EOF) {
            reap();
            throw new KordocWorkerCrashedException("응답 전에 워커가 끝났습니다 (code " + exitCode() + ")", stderrTail());
        }
        if (next instanceof Partial p) {
            reap();
            throw new KordocWorkerCrashedException("응답이 중간에 끊겼습니다 (code " + exitCode() + "): " + preview(p.bytes), stderrTail());
        }
        Line line = (Line) next;
        byte[] head = line.head(PREVIEW + 1);
        JsonNode resp;
        try {
            resp = Json.MAPPER.readTree(line.stream());
        } catch (IOException e) {
            throw new KordocWorkerCrashedException("응답이 JSON 이 아닙니다: " + preview(head), stderrTail());
        }
        if (!(resp instanceof ObjectNode obj)) {
            throw new KordocWorkerCrashedException("응답이 객체가 아닙니다: " + preview(head), stderrTail());
        }
        if (!obj.path("id").isIntegralNumber() || obj.path("id").asLong() != msg.path("id").asLong()) {
            throw new KordocWorkerCrashedException("응답 id 가 요청과 다릅니다 (요청 " + msg.path("id") + ", 응답 " + obj.path("id") + ")", stderrTail());
        }
        if (obj.path("rss").isIntegralNumber()) lastRss = obj.path("rss").asLong();
        JsonNode err = obj.get("error");
        if (err != null && !err.isNull()) {
            // protocol 2 의 error 는 {code, message} 다. 문자열이면 code UNKNOWN·빈 message 로 내용을 잃었다. 규약을 모르는 워커로 보고 버린다
            if (!err.isObject()) throw new KordocWorkerCrashedException("응답 error 가 객체가 아닙니다: " + err, stderrTail());
            throw new KordocProtocolException(err.path("code").asText("UNKNOWN"), err.path("message").asText(""));
        }
        if (!obj.path("result").isObject()) {
            throw new KordocWorkerCrashedException("응답에 result 가 없습니다", stderrTail());
        }
        if (obj.has("assetsDir") && !ownAssetsDir(msg, obj.get("assetsDir"))) {
            throw new KordocWorkerCrashedException("응답 assetsDir 가 요청한 자산 폴더 아래 이 요청의 폴더가 아닙니다: " + obj.get("assetsDir"), stderrTail());
        }
        return obj;
    }

    /**
     * 응답 assetsDir 가 이 요청이 FILES 전송으로 준 자산 폴더 바로 아래 {@code kordoc-<id>-*} 폴더인가. INLINE 요청에는 자산 폴더가 없다.
     * 워커가 준 경로를 그대로 믿으면 INLINE 요청에도 호스트 파일(/etc/hosts)을 이미지로 읽었다. 링크는 실제 경로로 따진다
     */
    static boolean ownAssetsDir(ObjectNode msg, JsonNode got) {
        JsonNode t = msg.path("transport");
        if (!"files".equals(t.path("images").asText()) || !t.path("assetsDir").isTextual() || !got.isTextual()) return false;
        try {
            java.nio.file.Path p = java.nio.file.Path.of(got.asText());
            if (!p.isAbsolute()) return false;
            java.nio.file.Path real = p.toRealPath();
            java.nio.file.Path want = java.nio.file.Path.of(t.path("assetsDir").asText()).toRealPath();
            return java.nio.file.Files.isDirectory(real) && want.equals(real.getParent())
                    && real.getFileName().toString().startsWith("kordoc-" + msg.path("id").asLong() + "-");
        } catch (IOException | RuntimeException e) {
            return false;
        }
    }

    /**
     * 즉시 종료하고 회수한다. 어느 스레드에서 불러도 된다. node 를 감싸는 실행기(gVisor 등 샌드박스 래퍼)를 node 로 주면 실제 엔진은
     * 그 자식이라, 바깥 프로세스만 끄면 엔진이 남았다. 바깥이 끝나면 자식이 고아가 돼 자손으로 안 보이므로 먼저 자손 목록을 잡고 함께 끈다
     */
    void kill() {
        killed = true;
        Process p = proc;
        if (p == null) return;
        List<ProcessHandle> descendants = p.descendants().toList();
        p.destroyForcibly();
        for (ProcessHandle d : descendants) d.destroyForcibly();
        endTagged();
        // interrupt 된 스레드(중단된 warmup·parse)에서 불러도 회수를 기다린다 — 돌아온 뒤 alive() 가 참이면 다음 요청이 죽어 가는 워커에 쓴다.
        // 기다림은 KILL_WAIT 까지: 강제 종료에도 끝나지 않는 프로세스(디스크 대기 등)면 종전엔 끝없이 기다려 close·제한 시간 정리가 멈췄다.
        // 넘기면 alive() 가 참인 채 돌아온다(자리는 그 워커를 버리고 새 워커를 띄운다)
        boolean interrupted = Thread.interrupted();
        long until = System.nanoTime() + KILL_WAIT.toNanos();
        for (long left; (left = until - System.nanoTime()) > 0; ) {
            try {
                if (p.waitFor(left, TimeUnit.NANOSECONDS)) break;
            } catch (InterruptedException e) {
                interrupted = true;
            }
        }
        joinQuietly(stdoutThread);
        joinQuietly(stderrThread);
        if (interrupted) Thread.currentThread().interrupt();
    }

    /**
     * quit 를 보내고 끝나기를 기다린다. 제한 시간을 넘기면 강제 종료. 워커가 스스로 끝나도 워커가 띄운 자손은 끈다. 끝나면 자손이
     * 고아가 되어 찾을 수 없으므로 quit 전에 목록을 잡는다(ProcessHandle 은 시작 시각을 함께 보므로 같은 pid 를 받은 다른 프로세스는 끄지 않는다)
     */
    void quit(long timeoutMillis) {
        Process p = proc;
        if (p == null) return;
        if (p.isAlive()) {
            List<ProcessHandle> descendants = p.descendants().toList();
            try {
                stdin.write("{\"cmd\":\"quit\"}\n".getBytes(StandardCharsets.UTF_8));
                stdin.flush();
                stdin.close();
            } catch (IOException ignored) {
                // 이미 끝난 워커
            }
            // interrupt 돼도 남은 시간까지 기다린다 — close 는 interrupt 와 관계없이 closeTimeout 을 유예한다
            boolean interrupted = Thread.interrupted();
            long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(Math.max(1, timeoutMillis));
            for (long left; (left = deadline - System.nanoTime()) > 0; ) {
                try {
                    if (p.waitFor(left, TimeUnit.NANOSECONDS)) break;
                } catch (InterruptedException e) {
                    interrupted = true;
                }
            }
            if (interrupted) Thread.currentThread().interrupt();
            if (!p.isAlive()) for (ProcessHandle d : descendants) d.destroyForcibly();
        }
        kill();
    }

    /**
     * 워커 환경의 표지(TAG_ENV=tag)를 물려받은 프로세스를 끈다. 워커가 스스로 끝나면(장애·quit) 그 자식은 고아가 되어 자손으로 안 보여
     * 종전엔 남았다(Java 는 워커를 제 프로세스 그룹으로 띄울 수 없어 그룹째 끌 수도 없다). 표지는 워커마다 무작위라 다른 프로세스는
     * 끄지 않는다. Linux 는 /proc/[pid]/environ, macOS 등 그 밖 POSIX 는 ps -E 로 본다. 환경을 지운 자식과 Windows 는 찾지 못한다
     */
    private void endTagged() {
        if (tagEnded || WINDOWS) return;
        tagEnded = true; // 한 번만 — 워커를 끝낼 때마다 프로세스 목록을 훑지 않는다
        String mark = TAG_ENV + "=" + tag;
        long self = ProcessHandle.current().pid();
        for (long pid : tagged(mark)) {
            if (pid != self) ProcessHandle.of(pid).ifPresent(ProcessHandle::destroyForcibly);
        }
    }

    /** 환경(또는 ps -E 줄)에 mark 가 든 프로세스 pid. 못 읽으면 빈 목록 */
    static List<Long> tagged(String mark) {
        List<Long> found = new ArrayList<>();
        java.nio.file.Path procfs = java.nio.file.Path.of("/proc");
        try {
            if (java.nio.file.Files.isDirectory(procfs.resolve("self"))) {
                byte[] want = ("\0" + mark + "\0").getBytes(StandardCharsets.UTF_8);
                try (var dirs = java.nio.file.Files.newDirectoryStream(procfs, "[0-9]*")) {
                    for (java.nio.file.Path d : dirs) {
                        byte[] env;
                        try {
                            env = java.nio.file.Files.readAllBytes(d.resolve("environ"));
                        } catch (IOException | RuntimeException e) {
                            continue; // 끝났거나 남의 프로세스
                        }
                        byte[] padded = new byte[env.length + 1]; // 첫 변수 앞에도 \0 을 둬 이름 앞부분만 같은 변수와 헷갈리지 않게
                        System.arraycopy(env, 0, padded, 1, env.length);
                        if (indexOf(padded, want) >= 0) found.add(Long.parseLong(d.getFileName().toString()));
                    }
                }
                return found;
            }
            Process ps = new ProcessBuilder("ps", "-A", "-E", "-ww", "-o", "pid=,command=").redirectErrorStream(false).start();
            ps.getOutputStream().close();
            daemon("kordoc-sdk-ps-stderr", () -> {
                try (InputStream err = ps.getErrorStream()) {
                    err.transferTo(OutputStream.nullOutputStream());
                } catch (IOException ignored) {
                    // 끝남
                }
            });
            String out = new String(ps.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            if (!ps.waitFor(5, TimeUnit.SECONDS)) ps.destroyForcibly();
            for (String line : out.split("\n")) {
                String l = line.strip();
                if (!l.contains(mark)) continue;
                int sp = l.indexOf(' ');
                if (sp > 0) found.add(Long.parseLong(l.substring(0, sp)));
            }
        } catch (IOException | RuntimeException e) {
            // ps 가 없음 등 — 자손 목록으로만 끈다
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        return found;
    }

    private static int indexOf(byte[] hay, byte[] needle) {
        outer:
        for (int i = 0; i + needle.length <= hay.length; i++) {
            for (int j = 0; j < needle.length; j++) if (hay[i + j] != needle[j]) continue outer;
            return i;
        }
        return -1;
    }

    private void readStdout() {
        // 엔진에 준 응답 줄 상한(줄 끝 \n 뺀 바이트)과 같다. 엔진은 그보다 긴 줄을 보내지 않는다
        long limit = config.maxResponseBytes;
        try (InputStream in = proc.getInputStream()) {
            // 줄은 읽은 조각 그대로 모은다(Line). 줄마다 새 목록이라 큰 응답 뒤에 그 크기 버퍼를 워커 수명 내내 쥐지 않는다
            List<byte[]> parts = new ArrayList<>();
            long len = 0;
            boolean discarding = false;
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) {
                int start = 0;
                for (int i = 0; i < n; i++) {
                    if (buf[i] != '\n') continue;
                    if (!discarding) {
                        if (i > start) parts.add(Arrays.copyOfRange(buf, start, i));
                        len += i - start;
                        lines.add(len > limit ? TOO_LARGE : new Line(parts));
                    }
                    parts = new ArrayList<>();
                    len = 0;
                    discarding = false;
                    start = i + 1;
                }
                if (!discarding && start < n) {
                    parts.add(Arrays.copyOfRange(buf, start, n));
                    len += n - start;
                    if (len > limit) {
                        // 상한을 넘은 줄은 모으지 않는다 — 잘린 성공으로 쓰지 않고 이 워커를 버린다
                        parts = new ArrayList<>();
                        len = 0;
                        discarding = true;
                        lines.add(TOO_LARGE);
                    }
                }
            }
            if (!discarding && len > 0) lines.add(new Partial(new Line(parts).head(PREVIEW + 1)));
        } catch (IOException ignored) {
            // 종료로 파이프가 닫힘
        } finally {
            lines.add(EOF);
        }
    }

    private void readStderr() {
        try (InputStream in = proc.getErrorStream()) {
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) != -1) appendTail(buf, n);
        } catch (IOException ignored) {
            // 종료로 파이프가 닫힘
        }
    }

    /** stderr 를 계속 비운다(안 비우면 워커가 쓰다 막힌다). 끝부분만 진단용으로 남긴다 */
    private synchronized void appendTail(byte[] buf, int n) {
        int cap = stderrTail.length;
        if (cap == 0) return;
        if (n >= cap) {
            System.arraycopy(buf, n - cap, stderrTail, 0, cap);
            stderrLen = cap;
            return;
        }
        int keep = Math.min(stderrLen, cap - n);
        System.arraycopy(stderrTail, stderrLen - keep, stderrTail, 0, keep);
        System.arraycopy(buf, 0, stderrTail, keep, n);
        stderrLen = keep + n;
    }

    private void reap() {
        try {
            proc.waitFor(1, TimeUnit.SECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private String exitCode() {
        return proc.isAlive() ? "실행 중" : Integer.toString(proc.exitValue());
    }

    /**
     * 워커 출력 한 줄. 읽은 조각을 이어 붙이지 않고 들고 있다가 JSON 파서에 스트림으로 넘기고, 파서가 지나간 조각은 바로 놓는다.
     * 한 배열에 이어 붙이면 줄이 자라는 동안 배열을 두 배씩 다시 잡고 다 읽은 뒤 또 복사해 응답 크기의 4~5배가 들었다.
     * 줄 끝 \r 은 JSON 공백이라 그대로 둔다. {@link #stream()} 은 한 번만 쓴다
     */
    static final class Line {
        private final byte[][] parts;

        Line(List<byte[]> parts) {
            this.parts = parts.toArray(new byte[0][]);
        }

        /** 앞 max 바이트 (진단용, stream 전에 부른다) */
        byte[] head(int max) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            for (byte[] p : parts) {
                if (p == null || out.size() >= max) break;
                out.write(p, 0, Math.min(p.length, max - out.size()));
            }
            return out.toByteArray();
        }

        InputStream stream() {
            return new InputStream() {
                private int k;
                private int off;

                @Override
                public int read() {
                    byte[] one = new byte[1];
                    return read(one, 0, 1) < 0 ? -1 : one[0] & 0xff;
                }

                @Override
                public int read(byte[] b, int at, int len) {
                    if (len == 0) return 0;
                    while (k < parts.length) {
                        byte[] p = parts[k];
                        if (off < p.length) {
                            int n = Math.min(len, p.length - off);
                            System.arraycopy(p, off, b, at, n);
                            off += n;
                            return n;
                        }
                        parts[k++] = null;
                        off = 0;
                    }
                    return -1;
                }
            };
        }
    }

    /** 진단에 싣는 응답 앞부분 바이트 수 */
    private static final int PREVIEW = 200;

    private static String preview(byte[] b) {
        String s = new String(b, 0, Math.min(b.length, PREVIEW), StandardCharsets.UTF_8);
        return b.length > PREVIEW ? s + "…" : s;
    }

    private static Thread daemon(String name, Runnable r) {
        Thread t = new Thread(r, name);
        t.setDaemon(true);
        t.start();
        return t;
    }

    private static void joinQuietly(Thread t) {
        if (t == null) return;
        try {
            t.join(2000);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private record Partial(byte[] bytes) {}
}
