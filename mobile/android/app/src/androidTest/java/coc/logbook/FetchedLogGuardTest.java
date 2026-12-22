package coc.logbook;

import java.io.*;
import java.util.Arrays;
import org.junit.Test;
import static org.junit.Assert.*;

/** No device or network dependencies. Run on JVM too, with Android's JSON interface. */
public class FetchedLogGuardTest {
    private String check(String body) throws Exception {
        StringWriter dst = new StringWriter();
        RawJson raw = new RawJson(new StringReader(body));
        FetchedLogGuard.copy(raw, dst);
        raw.end();
        return dst.toString();
    }

    @Test public void rejectsEmptyOrMalformedCandidatesAtStorageBoundary() throws Exception {
        for (String invalid : Arrays.asList("null","{}","{\"messages\":[]}",
            "{\"messages\":[{\"section\":\"概览\"}]}",
            "{\"messages\":[{\"text\":\"有效\"},{\"section\":\"目录\"}]}",
            "{\"messages\":[{\"text\":\" \\\\ \"},{\"text\":null}]}",
            "{\"messages\":[{\"id\":\"1\",\"text\":\" \\u200b\\t\\n\"}]}",
            "{\"messages\":[{\"id\":\"1\",\"text\":\"\",\"images\":[{\"url\":\"file:///c:/no.jpg\"}]}]}",
            "{\"messages\":[{\"text\":\"ok\",\"text\":\"\"}]}",
            "{\"messages\":[{\"text\":\"ok\"}],\"messages\":[]}")) {
            try {check(invalid);fail("Unexpected accepted body: "+invalid);}
            catch (IOException | IllegalArgumentException expected) { /* rejected */ }
        }
    }

    @Test public void keepsPureAttachmentsAndOriginalTokens() throws Exception {
        for (String valid : Arrays.asList(
            "{\"messages\":[{\"id\":\"1\",\"text\":\"\",\"images\":[{\"url\":\"https://example.org/中文.jpg\"}]}]}",
            "{\"messages\":[{\"text\":\"先\"},{\"id\":\"2\",\"text\":\"\"},{\"text\":\"后\"}]}",
            "{\"messages\":[{\"text\":\"\\u9996\\u5e55\",\"raw\":{\"id\":900719925474099312345}}]}",
            "{\"messages\":[{\"text\":\"  \\\"  \"}]}")) assertEquals(valid,check(valid));
        char[] large = new char[65532]; Arrays.fill(large,' ');
        String spaced = "{\"messages\":[{\"text\":\""+new String(large)+"\\u9752😀\",\"raw\":-1.25000e+20}]}";
        assertEquals(spaced, check(spaced));
    }
}
