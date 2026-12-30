package rocks.aston.hongguotv;

import org.junit.Test;
import static org.junit.Assert.*;

public class NativeRangeOwnerTest {
    private static final String PATH="minireel-proxy/media/0123456789abcdef01234567.mp4";
    private static CoreEndpoint endpoint(int port) {
        return CoreEndpoint.fromReadyLine("HONGGUO_TV_READY "+port+" test-instance","test-instance");
    }
    @Test public void exactChildAndPerItemIdentityOnly() {
        CoreEndpoint core=endpoint(1234);
        NativeRangeOwner old=NativeRangeOwner.create(core,core.url+PATH);
        NativeRangeOwner current=NativeRangeOwner.create(core,core.url+PATH);
        assertNotNull(old);
        assertNotNull(current);
        assertNotEquals(old.key,current.key);
        assertNotEquals(old.proof,current.proof);
        assertEquals(current.proof,current.headers(core,current.key,current.url,true).get(NativeRangeOwner.HEADER));
        assertTrue(current.headers(core,old.key,current.url,true).isEmpty());
        assertTrue(current.headers(core,current.key,current.url,false).isEmpty());
        assertTrue(current.headers(endpoint(1234),current.key,current.url,true).isEmpty());
        assertTrue(current.headers(core,current.key,"https://example.test/"+PATH,true).isEmpty());
        assertNull(NativeRangeOwner.create(core,"http://127.0.0.1:9876/"+PATH));
        assertNull(NativeRangeOwner.create(core,core.url+PATH+"?q=1"));
        assertNull(NativeRangeOwner.create(core,core.url+PATH+"#f"));
        assertNull(NativeRangeOwner.create(core,core.url+"other/"+PATH));
    }
}
