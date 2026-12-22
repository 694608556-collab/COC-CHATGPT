package coc.logbook;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import java.io.StringReader;
import org.json.*;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class TableIntegrity120dTest {
    private static final String BEFORE = "桥: 01-01 18:02:05\r\n";
    private static final String TEXT = "旧钥匙😀";
    private static JSONObject raw(boolean edited) throws Exception {
        JSONObject marker = new JSONObject().put("manualFormat","qq").put("before",BEFORE).put("separator","");
        if (edited) marker.put("__logbook110", new JSONObject().put("version",1));
        JSONObject entry = new JSONObject().put("text",TEXT).put("displayName","桥").put("raw",marker);
        return new JSONObject().put("parserVersion",2).put("messages",new JSONArray().put(entry));
    }
    @Test public void replacementRequiresVerifiedOldSourceAndProtectsEdits() throws Exception {
        String source = JSONObject.quote(BEFORE + TEXT);
        assertTrue(TableImport.replaceableManual(new StringReader(raw(false).toString()),new StringReader(source)));
        assertFalse(TableImport.replaceableManual(new StringReader("{\"opaque\":900719925474099312345}"),new StringReader(source)));
        assertFalse(TableImport.replaceableManual(new StringReader("{\"parserVersion\":1.000e0,\"messages\":[]}"),new StringReader(source)));
        assertTrue(TableImport.equalText(new StringReader("\"\\u4e2d\\n\\u0000\""),new StringReader(JSONObject.quote("中\n\0"))));
        assertFalse(TableImport.equalText(new StringReader(source),new StringReader("\"新正文\"")));
        for (boolean edited : new boolean[]{true,false}) {
            try {
                TableImport.replaceableManual(new StringReader(raw(edited).toString()), new StringReader(edited ? source : "\"不匹配\""));
                fail("conflicting or edited draft silently removed");
            } catch (java.io.IOException expected) { assertTrue(expected.getMessage().contains("整理")); }
        }
    }
}
