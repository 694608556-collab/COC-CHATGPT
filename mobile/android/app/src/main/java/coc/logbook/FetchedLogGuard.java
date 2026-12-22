package coc.logbook;

import java.io.*;
import java.net.URI;
import java.util.*;
import org.json.JSONArray;
import org.json.JSONObject;

/** Validate staged normalized messages without allocating a string for the entire body
 * or parsing the source's raw JSON numbers into floating point. */
final class FetchedLogGuard {
    private static final String ERROR = "未收到完整有效的日志正文，未覆盖本机数据。";

    static void copy(RawJson value, Writer out) throws Exception {
        boolean[] found = {false};
        object(value, out, (name, field) -> {
            if (!name.equals("messages")) { field.copy(out); return; }
            array(field, out, row -> {
                boolean[] text = {false}, id = {false}, image = {false}, textField = {false};
                object(row, out, (key, raw) -> {
                    switch (key) {
                        case "text":
                            textField[0] = true;
                            text[0] = visibleString(raw, out);
                            break;
                        case "id":
                            id[0] = visibleString(raw, out);
                            break;
                        case "images":
                            array(raw, out, item -> {
                                boolean[] valid = {false};
                                object(item, out, (prop, ref) -> {
                                    if (!prop.equals("url")) { ref.copy(out); return; }
                                    String token = ref.take();
                                    if (!token.startsWith("\"")) throw new IllegalArgumentException(ERROR);
                                    URI uri = URI.create(new JSONArray("["+token+"]").getString(0));
                                    String scheme = uri.getScheme(), host = uri.getRawAuthority();
                                    if (!("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme))
                                            || host == null || host.isEmpty() || host.contains("@"))
                                        throw new IllegalArgumentException(ERROR);
                                    valid[0] = true;
                                    out.write(token);
                                });
                                if (!valid[0]) throw new IllegalArgumentException(ERROR);
                                image[0] = true;
                            });
                            break;
                        default: raw.copy(out);
                    }
                });
                if (text[0] || image[0]) found[0] = true;
                else if (!(id[0] && textField[0])) throw new IllegalArgumentException(ERROR);
            });
        });
        if (!found[0]) throw new IllegalArgumentException(ERROR);
    }

    private static void object(RawJson value, Writer out, RawJson.Field visit) throws Exception {
        Set<String> seen = new HashSet<>();
        out.write('{');
        value.object((name, raw) -> {
            if (!seen.add(name)) throw new IllegalArgumentException(ERROR);
            if (seen.size() > 1) out.write(',');
            out.write(JSONObject.quote(name));
            out.write(':');
            visit.accept(name, raw);
        });
        out.write('}');
    }

    private static void array(RawJson value, Writer out, RawJson.Element visit) throws Exception {
        boolean[] comma = {false};
        out.write('[');
        value.array(item -> {
            if (comma[0]) out.write(',');
            comma[0] = true;
            visit.accept(item);
        });
        out.write(']');
    }

    private static boolean visibleString(RawJson value, Writer out) throws Exception {
        VisibleString check = new VisibleString(out);
        value.copy(check);
        return check.visible;
    }

    /** Input has already passed strict JSON validation. Escapes may straddle token blocks. */
    private static final class VisibleString extends Writer {
        private final Writer destination;
        private boolean first = true, escape, visible;
        private int digits, code;
        VisibleString(Writer destination) { this.destination = destination; }

        public void write(char[] data, int offset, int length) throws IOException {
            for (int i = offset; !visible && i < offset + length; ++i) {
                char c = data[i];
                if (first) {
                    first = false;
                    if (c != '"') throw new IOException(ERROR);
                    continue;
                }
                if (digits != 0) {
                    code = code * 16 + Character.digit(c, 16);
                    if (--digits != 0) continue;
                    c = (char)code;
                } else if (escape) {
                    escape = false;
                    if (c == 'u') { digits = 4; code = 0; continue; }
                    if ("bfnrt".indexOf(c) >= 0) continue;
                } else if (c == '\\') { escape = true; continue; }
                else if (c == '"') continue;
                visible = !Character.isWhitespace(c) && !Character.isSpaceChar(c)
                    && (c < 0x200b || c > 0x200f) && c != 0x2060 && c != 0xfeff;
            }
            destination.write(data, offset, length);
        }
        public void flush() throws IOException {destination.flush();}
        public void close() {}
    }
}
