package coc.logbook;

import java.util.*;
import java.io.*;
import org.json.*;

/** Additive table candidates never own existing native bodies or unrelated metadata. */
final class TableImport {
    /**
     * Compare the decoded UTF-16 source, not the spelling of JSON escapes. The
     * caller owns the SQLite cursors and no complete old transcript is copied.
     */
    private static final class BodyText {
        private final BufferedReader input;
        private boolean ended;
        BodyText(Reader source)throws IOException {
            input=new BufferedReader(source);
            int c;do{c=input.read();}while(c>=0&&Character.isWhitespace(c));
            if(c!='"')throw conflict();
        }
        int next()throws IOException {
            if(ended)return -1;
            int c=input.read();
            if(c=='"'){ended=true;return -1;}
            if(c<32)throw conflict();
            if(c!='\\')return c;
            switch(c=input.read()){
                case '"':case '/':case '\\':return c;
                case 'n':return '\n';
                case 'r':return '\r';
                case 't':return '\t';
                case 'f':return '\f';
                case 'b':return '\b';
                case 'u':
                    int value=0;
                    for(int i=0;i<4;i++){
                        int digit=Character.digit(input.read(),16);
                        if(digit<0)throw conflict();
                        value=value*16+digit;
                    }
                    return value;
                default:throw conflict();
            }
        }
        void expect(String part)throws IOException {
            for(int i=0;i<part.length();i++)if(next()!=part.charAt(i))throw conflict();
        }
    }
    private static IOException conflict(){
        return new IOException("同名场次有本地编辑或无法核对的整理稿。已保留原文，请先备份并在正文整理中核对。");
    }
    static boolean equalText(Reader left,Reader right)throws IOException {
        BodyText a=new BodyText(left), b=new BodyText(right);
        for(;;){int c=a.next();if(c!=b.next())return false;if(c<0)return true;}
    }
    /** Only discard a local, non-edited parse that reconstructs this exact source.
     * Opaque legacy blobs and empty caches keep every original number and byte. */
    static boolean replaceableManual(Reader raw,Reader previous)throws Exception {
        final BodyText[] old={null};
        final boolean[] current={false};
        new RawJson(raw).object((name,value)->{
            if(name.equals("parserVersion"))current[0]="2".equals(value.take());
            else if(name.equals("messages"))value.array(item->{
                if(old[0]==null)old[0]=new BodyText(previous);
                JSONObject message=new JSONObject(item.take()),source=message.optJSONObject("raw");
                if(source==null||source.has("__logbook110")||"logbook-deleted".equals(message.optString("type"))
                    ||!Arrays.asList("plain","organized","qq").contains(source.optString("manualFormat"))
                    ||!(message.opt("text") instanceof String)||!(source.opt("separator") instanceof String))throw conflict();
                String prefix=source.optString("before",""),display=message.optString("displayName","");
                if(!display.isEmpty()&&!display.equals("未署名")&&!display.equals("未知发言者")&&!prefix.contains(display))throw conflict();
                old[0].expect(prefix);
                old[0].expect(message.getString("text"));
                old[0].expect(source.getString("separator"));
            });
            else value.skip();
        });
        if(old[0]==null)return false;
        if(!current[0]||old[0].next()!=-1)throw conflict();
        return true;
    }
    static boolean dateChange(JSONObject old,JSONObject row){
        if(!"manual".equals(row.optString("dateSource"))||!(row.opt("playDate") instanceof String))return false;
        String value=row.optString("playDate");
        if(!value.matches("[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}"))return false;
        Calendar date=new GregorianCalendar(TimeZone.getTimeZone("UTC"),Locale.ROOT);
        date.clear();date.setLenient(false);
        date.set(Integer.parseInt(value.substring(0,4)),Integer.parseInt(value.substring(5,7))-1,Integer.parseInt(value.substring(8)));
        try{date.getTimeInMillis();}catch(IllegalArgumentException invalid){return false;}
        return !value.equals(old.optString("playDate"))||!"manual".equals(old.optString("dateSource"));
    }
    static boolean equal(Object a,Object b)throws Exception {
        if(a==b)return true;
        if(a==null||b==null)return false;
        if(a instanceof JSONObject && b instanceof JSONObject){
            JSONObject x=(JSONObject)a,y=(JSONObject)b;
            if(x.length()!=y.length())return false;
            Iterator<String> keys=x.keys();while(keys.hasNext()){String key=keys.next();if(!y.has(key)||!equal(x.get(key),y.get(key)))return false;}return true;
        }
        if(a instanceof JSONArray && b instanceof JSONArray){JSONArray x=(JSONArray)a,y=(JSONArray)b;if(x.length()!=y.length())return false;for(int i=0;i<x.length();i++)if(!equal(x.get(i),y.get(i)))return false;return true;}
        if(a instanceof Number && b instanceof Number)return Double.compare(((Number)a).doubleValue(),((Number)b).doubleValue())==0;
        return a.equals(b);
    }
    private static JSONObject without(JSONObject value,String... keys)throws Exception {JSONObject copy=new JSONObject(value.toString());for(String key:keys)copy.remove(key);return copy;}
    private static void fail(){throw new IllegalArgumentException("表格候选包含旧数据删除、来源变更或非手动覆盖；未保存。");}
    static JSONObject delta(JSONObject delta,Map<String,String> previous,String now)throws Exception {
        Set<String> keys=new HashSet<>(Arrays.asList("protocolVersion","initialSettings","modulesAdded","moduleParticipants","charactersAdded","recordsAdded","manualUpdates"));
        if(delta.length()!=keys.size())fail();Iterator<String> names=delta.keys();while(names.hasNext())if(!keys.contains(names.next()))fail();
        if(!(delta.get("protocolVersion") instanceof Number)||((Number)delta.get("protocolVersion")).doubleValue()!=1)fail();
        boolean fresh=!previous.containsKey("settings");
        JSONObject result=fresh?new JSONObject():new JSONObject(JsonFields.join(previous));
        result.put("schemaVersion",2);result.put("exportedAt",now);
        if(fresh)result.put("settings",delta.getJSONObject("initialSettings"));
        else if(!equal(result.get("settings"),delta.getJSONObject("initialSettings")))fail();
        String[][] groups={{"modules","modulesAdded","moduleParticipants"},{"characters","charactersAdded",""},{"records","recordsAdded","manualUpdates"}};
        for(String[] group:groups){
            JSONArray rows=fresh?new JSONArray():result.getJSONArray(group[0]);
            Map<String,Integer> positions=new HashMap<>();for(int i=0;i<rows.length();i++)positions.put(rows.getJSONObject(i).getString("id"),i);
            Set<String> seen=new HashSet<>();
            JSONArray changed=group[2].isEmpty()?new JSONArray():delta.getJSONArray(group[2]),added=delta.getJSONArray(group[1]);
            for(int i=0;i<changed.length();i++){
                JSONObject value=changed.getJSONObject(i);Object rawID=value.get("id");if(!(rawID instanceof String))fail();String id=(String)rawID;
                if(!seen.add(id)||!positions.containsKey(id))fail();
                JSONObject old=rows.getJSONObject(positions.get(id));
                String[] ignored;
                if(group[0].equals("records")){
                    if(!"manual".equals(old.optString("sourceType"))||value.has("rawContent")||
                            (value.has("manualContent")?!(value.opt("manualContent") instanceof String):!dateChange(old,value)))fail();
                    ignored=new String[]{"manualContent","updatedAt","playDate","dateSource"};
                }else ignored=new String[]{"kps","pairs"};
                if(!equal(without(old,ignored),without(value,ignored)))fail();
                rows.put(positions.get(id),value);
            }
            for(int i=0;i<added.length();i++){
                JSONObject value=added.getJSONObject(i);Object rawID=value.get("id");if(!(rawID instanceof String))fail();String id=(String)rawID;
                if(id.isEmpty()||!seen.add(id)||positions.containsKey(id)||group[0].equals("records")&&(value.has("rawContent")||value.has("manualContent")&&!(value.get("manualContent") instanceof String)))fail();rows.put(value);
            }
            result.put(group[0],rows);
        }
        validateLinks(result);
        return result;
    }
    /** Validate references against the complete merged graph, including unchanged entities. */
    private static void validateLinks(JSONObject candidate)throws Exception {
        JSONArray modules=candidate.getJSONArray("modules"),characters=candidate.getJSONArray("characters");
        Set<String> characterIDs=new HashSet<>(),moduleIDs=new HashSet<>();
        for(int i=0;i<modules.length();i++)moduleIDs.add(modules.getJSONObject(i).getString("id"));
        for(int i=0;i<characters.length();i++)characterIDs.add(characters.getJSONObject(i).getString("id"));
        for(int i=0;i<characters.length();i++){
            JSONObject character=characters.getJSONObject(i);
            if(character.has("moduleId")&&(!(character.get("moduleId") instanceof String)||!moduleIDs.contains(character.getString("moduleId"))))fail();
            if(character.has("moduleIds")){
                JSONArray linked=character.getJSONArray("moduleIds");Set<String> seen=new HashSet<>();
                for(int m=0;m<linked.length();m++){
                    Object id=linked.get(m);
                    if(!(id instanceof String)||!moduleIDs.contains(id)||!seen.add((String)id))fail();
                }
            }
        }
        for(int i=0;i<modules.length();i++){
            JSONObject module=modules.getJSONObject(i);
            if(module.has("pairs")){
                JSONArray pairs=module.getJSONArray("pairs");
                for(int p=0;p<pairs.length();p++){
                    JSONObject pair=pairs.getJSONObject(p);
                    if(pair.has("characterId")&&(!(pair.get("characterId") instanceof String)||!characterIDs.contains(pair.getString("characterId"))))fail();
                }
            }
        }
    }
    static void validate(JSONObject candidate,Map<String,String> previous)throws Exception {
        JSONArray records=candidate.getJSONArray("records");
        for(int i=0;i<records.length();i++){JSONObject row=records.getJSONObject(i);if(row.has("rawContent")||row.has("manualContent")&&!(row.get("manualContent") instanceof String))fail();}
        if(previous==null||!previous.containsKey("settings"))return;
        if(!equal(candidate.get("settings"),new JSONObject(previous.get("settings"))))fail();
        for(String kind:new String[]{"modules","characters","records"}){
            JSONArray before=new JSONArray(previous.get(kind)),after=candidate.getJSONArray(kind);
            if(after.length()<before.length())fail();
            for(int i=0;i<before.length();i++){
                JSONObject old=before.getJSONObject(i),next=after.getJSONObject(i);
                if(!old.getString("id").equals(next.getString("id")))fail();
                if(kind.equals("modules")){if(!equal(without(old,"kps","pairs"),without(next,"kps","pairs")))fail();}
                else if(kind.equals("characters")){if(!equal(old,next))fail();}
                else {
                    boolean touched=next.has("manualContent")||dateChange(old,next);
                    if(touched&&!"manual".equals(old.optString("sourceType")))fail();
                    String[] ignored=touched?new String[]{"manualContent","updatedAt","playDate","dateSource"}:new String[]{};
                    if(!equal(without(old,ignored),without(next,ignored)))fail();
                }
            }
        }
    }
}
