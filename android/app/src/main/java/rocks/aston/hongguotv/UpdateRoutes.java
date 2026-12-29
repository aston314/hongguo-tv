package rocks.aston.hongguotv;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** A route's recent success only changes priority, never the allowed route set. */
final class UpdateRoutes {
    static final int FIRST_BYTE_MS = 5000;
    static final int MANIFEST_MS = 10000;
    static final int PROBE_BYTES = 32 * 1024;
    static final int LOW_SPEED_WINDOW_MS = 10000;
    static final long MIN_BYTES_PER_SECOND = 16 * 1024;
    static final long ROUTE_MEMORY_MS = 24L * 60 * 60 * 1000;

    static String recent(String prefix, long timestamp, long now) {
        if (timestamp <= 0 || now < timestamp || now - timestamp >= ROUTE_MEMORY_MS) return "";
        for (String proxy : UpdatePolicy.BUILTIN_PROXIES) if (proxy.equals(prefix)) return prefix;
        return "";
    }

    static String prefix(String origin, String source) {
        for (String proxy : UpdatePolicy.BUILTIN_PROXIES) if ((proxy + origin).equals(source)) return proxy;
        return "";
    }

    /** A remembered proxy alone, then groups of at most two other distinct proxies, direct alone last. */
    static List<List<String>> batches(String origin, String recent) {
        List<List<String>> result = new ArrayList<>();
        List<String> others = new ArrayList<>();
        for (String proxy : UpdatePolicy.BUILTIN_PROXIES) {
            String source = proxy + origin;
            if (proxy.equals(recent)) result.add(Arrays.asList(source));
            else if (!others.contains(source)) others.add(source);
        }
        for (int i = 0; i < others.size(); i += 2)
            result.add(new ArrayList<>(others.subList(i, Math.min(i + 2, others.size()))));
        result.add(Arrays.asList(origin));
        return result;
    }

    /** Clock injected for deterministic low-speed testing; no rate threshold until a complete window. */
    static final class SpeedWindow {
        private long started = -1, baseline;
        void received(long bytes, long now) throws IOException {
            if (started < 0 || now < started) { started = now; baseline = bytes; return; }
            long elapsed = now - started;
            if (elapsed < LOW_SPEED_WINDOW_MS) return;
            long delta = bytes - baseline;
            if (delta * 1000L < MIN_BYTES_PER_SECOND * elapsed)
                throw new IOException("更新线路持续低速，正在切换线路");
            started = now; baseline = bytes;
        }
    }
}
