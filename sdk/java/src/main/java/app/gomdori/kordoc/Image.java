package app.gomdori.kordoc;

import com.fasterxml.jackson.databind.JsonNode;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.Optional;

/** 결과 이미지. 바이트는 {@link #read()} 를 부를 때만 해독(INLINE)하거나 파일에서 읽는다(FILES). */
public final class Image {
    private final String filename;
    private final String mimeType;
    private final String source;
    private final String base64;
    private final Path path;
    private final Long byteLength;
    /** 자산 폴더 안 파일 이름이 아니어서 받지 않은 dataRef.path */
    private final String refused;

    Image(JsonNode raw, Path assetsDir) {
        this.filename = textOrNull(raw, "filename");
        this.mimeType = textOrNull(raw, "mimeType");
        this.source = textOrNull(raw, "source");
        JsonNode data = raw.get("data");
        this.base64 = data != null && data.isTextual() ? data.asText() : null;
        JsonNode ref = raw.get("dataRef");
        Path p = null;
        Long len = null;
        String bad = null;
        if (ref != null && assetsDir != null) {
            // dataRef.path 는 자산 폴더 안 파일 이름이다. 경로(/etc/shells·../x)는 받지 않는다 — 그대로 이으면 폴더 밖을 읽었다
            JsonNode name = ref.get("path");
            if (fileName(name)) {
                p = assetsDir.resolve(name.asText());
                len = ref.path("byteLength").asLong();
            } else {
                bad = String.valueOf(name);
            }
        }
        this.path = p;
        this.byteLength = len;
        this.refused = bad;
    }

    private static boolean fileName(JsonNode name) {
        if (name == null || !name.isTextual()) return false;
        String s = name.asText();
        if (s.isEmpty() || s.equals(".") || s.equals("..") || s.indexOf('/') >= 0 || s.indexOf('\\') >= 0 || s.indexOf(':') >= 0) return false;
        try {
            Path p = Path.of(s);
            return !p.isAbsolute() && p.getNameCount() == 1;
        } catch (RuntimeException e) {
            return false;
        }
    }

    /** Markdown 이 가리키는 이름 (예: image_001.png) */
    public String filename() { return filename; }

    public String mimeType() { return mimeType; }

    /** 원본 컨테이너 안 항목명 — 없을 수 있다 */
    public Optional<String> source() { return Optional.ofNullable(source); }

    /** FILES 전송의 파일 경로 */
    public Optional<Path> path() { return Optional.ofNullable(path); }

    public Optional<Long> byteLength() { return Optional.ofNullable(byteLength); }

    /** 이미지 바이트 (FILES 전송이면 파일을 읽는다. 자산 폴더 밖을 가리키는 링크는 읽지 않는다) */
    public byte[] read() {
        if (path != null) {
            try {
                Path real = path.toRealPath();
                if (!real.getParent().equals(path.getParent().toRealPath())) {
                    throw new IllegalStateException("이미지 파일이 자산 폴더 밖을 가리킵니다: " + path);
                }
                return Files.readAllBytes(real);
            } catch (IOException e) {
                throw new UncheckedIOException(e);
            }
        }
        if (refused != null) throw new IllegalStateException("dataRef.path 가 자산 폴더 안 파일 이름이 아닙니다: " + refused);
        if (base64 != null) return Base64.getDecoder().decode(base64);
        throw new IllegalStateException("이미지 바이트가 결과에 없습니다 (images(false))");
    }

    private static String textOrNull(JsonNode n, String key) {
        JsonNode v = n.get(key);
        return v == null || v.isNull() ? null : v.asText();
    }

    @Override
    public String toString() {
        return "Image{filename=" + filename + ", mimeType=" + mimeType + (path != null ? ", path=" + path : ", inline") + "}";
    }
}
