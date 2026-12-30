package rocks.aston.hongguotv;

import java.io.OutputStream;
import java.io.IOException;
import java.nio.charset.Charset;

/** Private child stdin; never writes on UI or Media3 loader threads. */
final class NativeRangeOwnerPipe {
    private final String instance;
    private final OutputStream output;
    private long generation;
    private String pending;
    private NativeRangeOwner current;
    private boolean closed;

    NativeRangeOwnerPipe(String instance, OutputStream output) {
        this.instance = instance;
        this.output = output;
        Thread worker = new Thread(this::run, "hongguo-native-range-owner");
        worker.setDaemon(true);
        worker.start();
    }

    synchronized boolean publish(String expectedInstance, NativeRangeOwner owner) {
        if (closed || !instance.equals(expectedInstance)) return false;
        // Latest state wins, including revocation; a superseding activation
        // revokes the former owner in Go. Bounded one-message queue.
        current = owner;
        pending = "RANGE_OWNER_V1 " + (++generation) + " " +
                (owner == null ? "- -" : owner.token + " " + owner.proof) + "\n";
        notifyAll();
        return true;
    }

    synchronized void revoke(NativeRangeOwner owner) {
        if (owner != null && owner == current) publish(owner.endpoint.instanceId, null);
    }

    private void run() {
        try {
            while (true) {
                String line;
                synchronized (this) {
                    while (pending == null && !closed) wait();
                    if (closed) return;
                    line = pending;
                    pending = null;
                }
                output.write(line.getBytes(Charset.forName("US-ASCII")));
                output.flush();
            }
        } catch (IOException | InterruptedException ignored) {
            // EOF closes the owner in Go. No secret is logged.
        } finally {
            synchronized (this) { closed = true; pending = null; }
            try { output.close(); } catch (IOException ignored) {}
        }
    }

    synchronized void close() {
        closed = true;
        pending = null;
        notifyAll();
        // CoreService destroys its child separately; terminating the child
        // unblocks any pending write, without waiting on the UI thread.
    }
}
