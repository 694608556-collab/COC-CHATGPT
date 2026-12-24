package coc.logbook;

import android.content.ContentProvider;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.CancellationSignal;
import com.getcapacitor.PermissionState;
import java.io.*;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.Base64;
import org.json.JSONObject;
import org.junit.*;
import org.junit.rules.TemporaryFolder;
import org.junit.runner.RunWith;
import org.robolectric.RobolectricTestRunner;
import org.robolectric.RuntimeEnvironment;
import org.robolectric.annotation.Config;
import org.robolectric.shadows.ShadowContentResolver;
import static org.junit.Assert.*;
import static org.robolectric.Shadows.shadowOf;

/** Synthetic inputs and in-memory media provider. Never access a user's real gallery. */
@RunWith(RobolectricTestRunner.class)
@Config(sdk = 35, manifest = Config.NONE)
public class AlbumImageTest {
    private static final byte[] PNG = Base64.getDecoder().decode(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=");
    private static final Uri TREE = Uri.parse("content://com.android.externalstorage.documents/tree/primary%3Atest");
    private static final String URI = TREE + "/document/primary%3Atest%2Fsample.png";
    private static final String NAME = "COC-精彩片段.png";
    private final CancellationSignal cancel = new CancellationSignal();
    private final ByteArrayOutputStream bytes = new ByteArrayOutputStream();
    @Rule public TemporaryFolder temp = new TemporaryFolder();
    private ContentResolver resolver;
    private boolean damaged, updateFails, insertFails, cancelOnRead;
    private ContentValues added, published;
    private Uri inserted, removed;

    private JSONObject receipt() throws Exception {
        return new JSONObject().put("name", NAME).put("uri", URI)
            .put("purpose", "export").put("mime", "image/png").put("bytes", PNG.length)
            .put("sha256", BackupSession.digestHex(MessageDigest.getInstance("SHA-256").digest(PNG)));
    }
    private AlbumImage image() throws Exception { return new AlbumImage(URI, TREE, receipt()); }
    private InputStream source() { return new ByteArrayInputStream(PNG); }

    @Before public void prepare() {
        resolver = RuntimeEnvironment.getApplication().getContentResolver();
        shadowOf(resolver).registerInputStreamSupplier(Uri.parse(URI), this::source);
        ShadowContentResolver.registerProviderInternal("media", new ContentProvider() {
            @Override public boolean onCreate() { return true; }
            @Override public String getType(Uri uri) { return "image/png"; }
            @Override public Cursor query(Uri u, String[] cols, String q, String[] args, String sort) {
                throw new AssertionError("must not enumerate other media");
            }
            @Override public Uri insert(Uri u, ContentValues values) {
                added = new ContentValues(values);
                if (insertFails) return null;
                inserted = Uri.withAppendedPath(u, "123");
                shadowOf(resolver).registerOutputStream(inserted, bytes);
                shadowOf(resolver).registerInputStreamSupplier(inserted, () -> {
                    byte[] result = bytes.toByteArray();
                    if (damaged) result[17] ^= 1;
                    if (cancelOnRead) cancel.cancel();
                    return new ByteArrayInputStream(result);
                });
                return inserted;
            }
            @Override public int update(Uri u, ContentValues values, String where, String[] args) {
                assertEquals(inserted, u);
                if (updateFails) return 0;
                published = new ContentValues(values);
                return 1;
            }
            @Override public int delete(Uri u, String where, String[] args) {
                assertEquals(inserted, u);
                assertNotEquals(URI, u.toString());
                removed = u;
                return 1;
            }
        });
    }

    @Test public void pendingUntilVerifiedAndPngIsNotReencoded() throws Exception {
        image().publish(resolver, cancel);
        assertEquals(NAME, added.getAsString("_display_name"));
        assertEquals("image/png", added.getAsString("mime_type"));
        assertEquals("Pictures/COC 跑团记录簿", added.getAsString("relative_path"));
        assertEquals(1, added.getAsInteger("is_pending").intValue());
        assertEquals(0, published.getAsInteger("is_pending").intValue());
        assertArrayEquals(PNG, bytes.toByteArray());
        assertNull(removed);
    }

    @Test public void modernAndroidNeverChecksLegacyPermissions() {
        assertEquals(PermissionState.GRANTED, LogbookPlugin.albumAccess(true, () -> {
            throw new AssertionError("must not query legacy storage access");
        }));
    }

    @Test @Config(sdk = 28) public void android9OnlyPromptsOnceAndRespectsDenialAndCancellation() {
        assertEquals(PermissionState.PROMPT, LogbookPlugin.albumAccess(true, () -> PermissionState.PROMPT));
        assertEquals(PermissionState.DENIED, LogbookPlugin.albumAccess(false, () -> PermissionState.PROMPT));
        assertEquals(PermissionState.DENIED, LogbookPlugin.albumAccess(true, () -> PermissionState.PROMPT_WITH_RATIONALE));
        assertEquals(PermissionState.DENIED, LogbookPlugin.albumAccess(true, () -> PermissionState.DENIED));
        assertEquals(PermissionState.GRANTED, LogbookPlugin.albumAccess(false, () -> PermissionState.GRANTED));
    }

    @Test public void rejectsForeignNonPngAndNonExportMetadataBeforeInsert() throws Exception {
        for (String key : new String[]{"name", "uri", "purpose", "mime", "sha256"}) {
            try {
                new AlbumImage(URI, TREE, receipt().put(key, key.equals("name") ? "../escape.png" : "backup"));
                fail(key);
            } catch (IOException expected) { }
        }
        try {
            new AlbumImage(URI, Uri.parse(TREE + "old"), receipt());
            fail("changed tree");
        } catch (IOException expected) { }
        assertNull(added);
    }

    @Test public void wrongSignatureIsNeverPublished() throws Exception {
        byte[] bad = PNG.clone(); bad[1] = 0;
        try {
            image().publishPending(resolver, new ByteArrayInputStream(bad), cancel);
            fail("non-PNG");
        } catch (IOException expected) { }
        assertNull(published);
        assertNotNull(removed);
    }

    @Test public void changedDestinationRemovesOnlyPendingCopy() throws Exception {
        damaged = true;
        try { image().publish(resolver, cancel); fail("damaged"); } catch (IOException expected) { }
        assertNull(published);
        assertNotNull(removed);
    }

    @Test public void truncatedSourceCannotBePublished() throws Exception {
        try {
            image().publishPending(resolver, new ByteArrayInputStream(PNG, 0, PNG.length - 1), cancel);
            fail("incomplete PNG");
        } catch (IOException expected) { }
        assertNull(published);
        assertNotNull(removed);
    }

    @Test public void failedPublishDoesNotLeavePendingRows() throws Exception {
        updateFails = true;
        try { image().publish(resolver, cancel); fail("failed update"); } catch (IOException expected) { }
        assertNull(published);
        assertNotNull(removed);
        assertArrayEquals(PNG, bytes.toByteArray());
    }

    @Test public void cancellationPriorToPublishCleansOnlyNewRow() throws Exception {
        cancelOnRead = true;
        try { image().publish(resolver, cancel); fail("cancelled"); }
        catch (android.os.OperationCanceledException expected) { }
        assertNull(published);
        assertNotNull(removed);
    }

    @Test @Config(sdk = 28) public void android9KeepsExistingImageAndRegistersNewCopy() throws Exception {
        File dir = temp.newFolder("COC 跑团记录簿");
        File existing = new File(dir, NAME);
        Files.write(existing.toPath(), new byte[]{42});
        image().publishLegacy(resolver, source(), cancel, temp.getRoot());
        assertArrayEquals(new byte[]{42}, Files.readAllBytes(existing.toPath()));
        assertEquals(2, dir.list().length);
        File target = new File(added.getAsString("_data"));
        assertEquals(dir.getCanonicalFile(), target.getParentFile());
        assertArrayEquals(PNG, Files.readAllBytes(target.toPath()));
    }

    @Test @Config(sdk = 28) public void android9FailedInsertRollsBackNewCopy() throws Exception {
        insertFails = true;
        try { image().publishLegacy(resolver, source(), cancel, temp.getRoot()); fail("failed insert"); }
        catch (IOException expected) { }
        assertNotNull(added);
        assertEquals(0, new File(temp.getRoot(), "COC 跑团记录簿").list().length);
    }
}
