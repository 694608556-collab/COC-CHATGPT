package coc.logbook;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import android.content.Context;
import java.io.*;
import java.util.*;
import java.nio.charset.StandardCharsets;
import org.json.*;
import org.junit.Test;
import org.junit.runner.RunWith;
import static org.junit.Assert.*;

/** Exercises the normal file-backed snapshot database. The only input is synthetic. */
@RunWith(AndroidJUnit4.class)
public class Logbook120dPersistenceTest {
    private final String name = "coc-120d-test-" + UUID.randomUUID() + ".sqlite";
    private final String when = "2026-01-01T00:00:00Z";
    private Context context() { return InstrumentationRegistry.getInstrumentation().getTargetContext(); }
    private LogbookDatabase open() { return new LogbookDatabase(context(), name, true, () -> 8L << 30); }

    private JSONObject envelope(JSONObject... records) throws Exception {
        JSONArray rows=new JSONArray();
        for (JSONObject row : records) rows.put(row);
        JSONObject module=new JSONObject().put("id","m").put("name","测试").put("order",0)
            .put("createdAt",when).put("updatedAt",when).put("playStatus","running").put("collapsed",false)
            .put("kps",new JSONArray()).put("pairs",new JSONArray());
        return new JSONObject().put("schemaVersion",2).put("exportedAt",when)
            .put("modules",new JSONArray().put(module)).put("records",rows)
            .put("characters",new JSONArray()).put("settings",new JSONObject());
    }
    private JSONObject base(int id, boolean online) throws Exception {
        return new JSONObject().put("moduleId","m").put("id","r"+id).put("order",id).put("name","第"+(id+1)+"场")
            .put("sequenceNo",id+1).put("sourceType",online?"online":"manual").put("dateSource","manual")
            .put("playDate","2025-12-31").put("createdAt",when).put("updatedAt",when).put("status",online?"valid":"manual");
    }
    private JSONObject line(int i,String text) throws Exception {
        return new JSONObject().put("id","line-"+i).put("order",i).put("text",text).put("displayName","甲")
            .put("images",new JSONArray()).put("type","text").put("isDiceCommand",false).put("isOffTopic",false);
    }
    private JSONObject online(int id,int count) throws Exception {
        JSONArray lines=new JSONArray();
        String url="https://log.weizaima.com/?key=test-"+id;
        for(int i=0;i<count;i++) lines.put(line(i,"原文-"+i));
        return base(id,true).put("link",url).put("cacheSourceUrl",url).put("fetchedAt",when)
            .put("rawContent",new JSONObject().put("sourceUrl",url).put("parserVersion",2).put("messages",lines));
    }
    private JSONObject manual(boolean edited) throws Exception {
        String prefix="甲: 01-01 18:02:05\r\n";
        JSONObject raw=new JSONObject().put("manualFormat","qq").put("before",prefix).put("separator","");
        if(edited)raw.put("__logbook110",new JSONObject().put("speaker","新称呼"));
        JSONObject msg=line(0,"旧正文").put("raw",raw);
        return base(0,false).put("manualContent",prefix+"旧正文").put("rawContent",
            new JSONObject().put("parserVersion",2).put("messages",new JSONArray().put(msg)));
    }
    private void stage(FetchBatch batch, JSONObject row, boolean keep)throws Exception {
        File file=File.createTempFile("checked-",".json",context().getCacheDir());
        try {
            try (Writer out=new OutputStreamWriter(new FileOutputStream(file),StandardCharsets.UTF_8)) {
                out.write(envelope(row).toString());
            }
            batch.stage(file,keep);
        } finally {assertTrue(file.delete());}
    }
    private FetchBatch batch(LogbookDatabase db,String... ids) throws Exception {
        File dir=new File(context().getCacheDir(),"staged-test-"+UUID.randomUUID());
        return new FetchBatch(dir,"test",db.revision(),new LinkedHashSet<>(Arrays.asList(ids)),db.fields(),true,()->8L<<30);
    }
    private JSONArray rows(LogbookDatabase db)throws Exception {return new JSONObject(db.snapshot()).getJSONArray("records");}

    @Test public void catalogueAndHollowNormalizationsPreserveEveryLineOnReopen()throws Exception {
        String before;
        try(LogbookDatabase db=open()){
            db.replace(new StringReader(envelope(online(0,513)).toString()),0);
            before=db.snapshot();
            for(boolean normalized:new boolean[]{false,true}){
                try(FetchBatch b=batch(db,"r0")){
                    JSONObject corrupt=online(0,0);
                    JSONArray messages=corrupt.getJSONObject("rawContent").getJSONArray("messages");
                    for(int i=0;i<513;i++)messages.put(normalized?line(i,""):new JSONObject().put("section","目录"+i));
                    try {stage(b,corrupt,false);fail("catalogue accepted");} catch(IllegalArgumentException expected) {
                        assertTrue(expected.getMessage().contains("正文"));
                    }
                }
                assertEquals(before,db.snapshot());
                assertEquals(1,db.revision());
            }
        }
        try(LogbookDatabase db=open()){
            assertEquals(before,db.snapshot());
            JSONArray lines=rows(db).getJSONObject(0).getJSONObject("rawContent").getJSONArray("messages");
            assertEquals(513,lines.length());
            for(int i=0;i<513;i++)assertEquals("原文-"+i,lines.getJSONObject(i).getString("text"));
        } finally {context().deleteDatabase(name);}
    }

    @Test public void mixedCommitSkipsFailedRecordAndRetainsAllAttachments()throws Exception {
        String prior;
        try(LogbookDatabase db=open()){
            db.replace(new StringReader(envelope(online(0,3),online(1,1)).toString()),0);
            prior=rows(db).getJSONObject(0).toString();
            try(FetchBatch b=batch(db,"r0","r1")){
                JSONObject bad=online(0,0).put("status","fetch_failed").put("lastError","拒绝目录");
                bad.remove("rawContent");
                stage(b,bad,true);
                JSONObject photo=online(1,0);
                JSONArray messages=photo.getJSONObject("rawContent").getJSONArray("messages");
                for(int i=0;i<3;i++) messages.put(line(i,"").put("images",
                    new JSONArray().put(new JSONObject().put("url","https://example.invalid/image"+i+".png"))));
                stage(b,photo,false);
                assertEquals(1,db.revision());
                assertEquals(2,b.finish(db,when));
            }
        }
        try(LogbookDatabase db=open()){
            JSONArray rows=rows(db);
            assertEquals(2,db.revision());
            assertEquals(prior,rows.getJSONObject(0).toString());
            JSONArray messages=rows.getJSONObject(1).getJSONObject("rawContent").getJSONArray("messages");
            assertEquals(3,messages.length());
            for(int i=0;i<3;i++)assertEquals("https://example.invalid/image"+i+".png",
                messages.getJSONObject(i).getJSONArray("images").getJSONObject(0).getString("url"));
        } finally {context().deleteDatabase(name);}
    }

    private JSONObject delta(JSONObject row)throws Exception {
        JSONObject delta=new JSONObject().put("protocolVersion",1).put("initialSettings",new JSONObject());
        for(String key:Arrays.asList("modulesAdded","moduleParticipants","charactersAdded","recordsAdded"))
            delta.put(key,new JSONArray());
        return delta.put("manualUpdates",new JSONArray().put(row));
    }
    @Test public void dateOnlyThenReplacementUsesTheNewTextAndKeepsNeighbourAfterReopen()throws Exception {
        String unchanged;
        try(LogbookDatabase db=open()){
            db.replace(new StringReader(envelope(manual(false),online(1,3)).toString()),0);
            unchanged=rows(db).getJSONObject(1).toString();
            JSONObject update=base(0,false).put("playDate","2024-02-29");
            db.edit(1, store -> store.importTableDelta(delta(update),when,null));
            JSONObject saved=rows(db).getJSONObject(0);
            assertTrue(saved.getString("manualContent").endsWith("旧正文"));
            assertTrue(saved.has("rawContent"));
            assertEquals("2024-02-29",saved.getString("playDate"));
            update.put("manualContent","只此一段：全新正文。");
            db.edit(2, store -> store.importTableDelta(delta(update),when,null));
        }
        try(LogbookDatabase db=open()){
            JSONArray rows=rows(db);
            assertEquals(3,db.revision());
            assertEquals(2,rows.length());
            assertEquals(unchanged,rows.getJSONObject(1).toString());
            JSONObject first=rows.getJSONObject(0);
            assertEquals("只此一段：全新正文。",first.getString("manualContent"));
            assertFalse(first.has("rawContent"));
            assertFalse(db.snapshot().contains("旧正文"));
        } finally {context().deleteDatabase(name);}
    }
    @Test public void localEditIsNeverDiscardedByTableDelta()throws Exception {
        try(LogbookDatabase db=open()){
            db.replace(new StringReader(envelope(manual(true)).toString()),0);
            String before=db.snapshot();
            JSONObject changed=base(0,false).put("manualContent","新正文");
            try {db.edit(1,store->store.importTableDelta(delta(changed),when,null));fail("edited body changed");}
            catch(IOException expected){assertTrue(expected.getMessage().contains("整理"));}
            assertEquals(before,db.snapshot());assertEquals(1,db.revision());
        } finally {context().deleteDatabase(name);}
    }

    private JSONObject preview(LogbookDatabase db, JSONObject record) throws Exception {
        File dir = new File(context().getCacheDir(),"table-preview-"+UUID.randomUUID());
        assertTrue(dir.mkdirs());
        TableSession session = new TableSession(dir,"public",db.revision(),"record-table","public.csv",()->8L<<30);
        try {
            session.capture(new ByteArrayInputStream("模组名,场次名\n测试,第1场\n".getBytes(StandardCharsets.UTF_8)));
            byte[] bytes = ("T"+new JSONObject().put("sheetOrder",0).put("rowOrder",1).put("value",record)+"\n").getBytes(StandardCharsets.UTF_8);
            session.append("candidate",0,bytes);
            byte[] digest = java.security.MessageDigest.getInstance("SHA-256").digest(bytes);
            StringBuilder hex = new StringBuilder();
            for (byte b : digest) hex.append(String.format("%02x", b & 255));
            return session.preview(db,new BackupSession.Proof(bytes.length,hex.toString()),new JSONObject());
        } finally {
            session.close();
            dir.delete();
        }
    }

    @Test public void streamPreviewProtectsDraftWithoutChangingRevision() throws Exception {
        try (LogbookDatabase db = open()) {
            JSONObject original = manual(true);
            db.replace(new StringReader(envelope(original).toString()),0);
            String before = db.snapshot();
            JSONObject input = new JSONObject().put("moduleName","测试").put("sessionName","第1场")
                .put("link","").put("sheet","导入").put("kps",new JSONArray()).put("pairs",new JSONArray());
            input.put("manualContent",original.getString("manualContent"));
            assertEquals(1,preview(db,input).getInt("updated"));
            input.remove("manualContent");
            input.put("playDate","2026-12-19");
            assertEquals(1,preview(db,input).getInt("updated"));
            input.put("manualContent","新正文");
            try {preview(db,input);fail("preview offered an edited local body for overwrite");}
            catch(IOException expected) {assertTrue(expected.getMessage(),expected.getMessage().contains("整理"));}
            assertEquals(1,db.revision());
            assertEquals(before,db.snapshot());
        } finally {context().deleteDatabase(name);}
    }

    @Test public void equivalentEditAndDeclinedRefreshKeepTheOnDiskBody() throws Exception {
        String previous;
        String edited = "https://log.weizaima.com?key=test-0#new";
        try {
            try (LogbookDatabase db = open()) {
                db.replace(new StringReader(envelope(online(0,3),online(1,1)).toString()), 0);
                previous = rows(db).getJSONObject(0).getJSONObject("rawContent").toString();
                Map<String,String> fields = db.fields();
                Map<String,Map<String,String>> all = RecordOverlay.rows(fields);
                JSONObject meta = RecordOverlay.metadata(all.get("r0"));
                meta.remove("cacheSourceUrl"); meta.remove("fetchedAt");
                meta.put("link", edited);
                JSONObject entry = EntityEdits.record(meta, all.get("r0"), new JSONArray(fields.get("modules")), all, when);
                assertTrue(entry.getBoolean("keepBody"));
                Map<String,String> changes = new LinkedHashMap<>();
                changes.put("recordValues",new JSONObject().put("r0",entry).toString());
                assertEquals(2,db.replaceFields(changes,1));
            }
            try (LogbookDatabase db = open()) {
                JSONObject saved = rows(db).getJSONObject(0);
                assertEquals(edited,saved.getString("link"));
                assertEquals(previous,saved.getJSONObject("rawContent").toString());
                assertEquals(when,saved.getString("fetchedAt"));
                BackupValidation.record(saved);
                try (FetchBatch b = batch(db,"r0","r1")) {
                    JSONObject denied = new JSONObject(saved.toString()).put("status","fetch_failed");
                    denied.remove("rawContent");
                    stage(b,denied,true);
                    stage(b,online(1,2),false);
                    assertEquals(3,b.finish(db,when));
                }
            }
            try (LogbookDatabase db = open()) {
                JSONArray saved = rows(db);
                assertEquals(previous,saved.getJSONObject(0).getJSONObject("rawContent").toString());
                assertEquals("valid",saved.getJSONObject(0).getString("status"));
                assertEquals(2,saved.getJSONObject(1).getJSONObject("rawContent").getJSONArray("messages").length());
            }
        } finally { context().deleteDatabase(name); }
    }
}
