package rocks.aston.hongguotv;

import org.junit.Test;
import static org.junit.Assert.*;
import java.io.OutputStream;
import java.io.IOException;
import java.nio.charset.Charset;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

public class NativeRangeOwnerPipeTest {
    @Test public void currentNativeOwnerReplacesAndRevokesWithoutStaleRevocation() throws Exception {
        CoreEndpoint core=CoreEndpoint.fromReadyLine("HONGGUO_TV_READY 1234 instance","instance");
        String url=core.url+"minireel-proxy/media/0123456789abcdef01234567.mp4";
        NativeRangeOwner first=NativeRangeOwner.create(core,url);
        NativeRangeOwner second=NativeRangeOwner.create(core,url);
        LinkedBlockingQueue<String> writes=new LinkedBlockingQueue<>();
        OutputStream output=new OutputStream() {
            @Override public void write(int value) throws IOException { throw new IOException("unexpected single-byte write"); }
            @Override public void write(byte[] bytes) { writes.offer(new String(bytes,Charset.forName("US-ASCII"))); }
        };
        NativeRangeOwnerPipe pipe=new NativeRangeOwnerPipe(core.instanceId,output);
        try {
            assertFalse(pipe.publish("other-instance",first));
            assertTrue(pipe.publish(core.instanceId,first));
            assertEquals("RANGE_OWNER_V1 1 "+first.token+" "+first.proof+"\n",writes.poll(2,TimeUnit.SECONDS));
            assertTrue(pipe.publish(core.instanceId,second));
            assertEquals("RANGE_OWNER_V1 2 "+second.token+" "+second.proof+"\n",writes.poll(2,TimeUnit.SECONDS));
            pipe.revoke(first);
            assertNull(writes.poll(100,TimeUnit.MILLISECONDS));
            pipe.revoke(second);
            assertEquals("RANGE_OWNER_V1 3 - -\n",writes.poll(2,TimeUnit.SECONDS));
        } finally { pipe.close(); }
        assertFalse(pipe.publish(core.instanceId,second));
    }
}
