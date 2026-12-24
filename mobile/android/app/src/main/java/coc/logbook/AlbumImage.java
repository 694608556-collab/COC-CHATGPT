package coc.logbook;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.CancellationSignal;
import android.os.Environment;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.util.Locale;
import java.util.UUID;
import org.json.JSONObject;

/** A second, optional destination for an already verified export. The archive is read-only here. */
final class AlbumImage {
    private static final String ALBUM = "COC 跑团记录簿";
    private static final String MIME = "image/png";
    private final Uri source;
    private final String name, hash;
    private final long bytes;

    AlbumImage(String uri, Uri tree, JSONObject receipt) throws Exception {
        source = Uri.parse(uri);
        name = receipt.getString("name");
        hash = receipt.getString("sha256");
        bytes = receipt.getLong("bytes");
        if (!uri.equals(receipt.getString("uri")) || !"content".equals(source.getScheme())
                || !tree.getAuthority().equals(source.getAuthority())
                || !DocumentsContract.getTreeDocumentId(tree).equals(DocumentsContract.getTreeDocumentId(source))
                || !"export".equals(receipt.getString("purpose")) || !MIME.equals(receipt.getString("mime"))
                || !name.toLowerCase(Locale.ROOT).endsWith(".png") || name.startsWith(".")
                || name.matches("(?s).*[/\\\\\\x00-\\x1f].*") || !hash.matches("[a-f0-9]{64}")
                || bytes < 45 || bytes > StorageBudget.JS_SAFE_INTEGER)
            throw new IOException("仅可将已归档的 PNG 长图保存至相簿。");
    }

    void publish(ContentResolver resolver, CancellationSignal cancellation) throws Exception {
        cancellation.throwIfCanceled();
        try (InputStream input = resolver.openInputStream(source)) {
            if (input == null) throw new IOException("无法读取归档图片。");
            if (Build.VERSION.SDK_INT >= 29) publishPending(resolver, input, cancellation);
            else publishLegacy(resolver, input, cancellation,
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES));
        }
    }

    private ContentValues metadata(String displayName) {
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, displayName);
        values.put(MediaStore.Images.Media.MIME_TYPE, MIME);
        values.put(MediaStore.Images.Media.DATE_TAKEN, System.currentTimeMillis());
        return values;
    }

    // No Bitmap decode or recompression. Verify the actual destination before making it public.
    private void copy(InputStream input, OutputStream output, CancellationSignal cancellation) throws Exception {
        if (output == null) throw new IOException("无法写入系统相簿。");
        byte[] buffer = new byte[65536];
        new DataInputStream(input).readFully(buffer, 0, 16);
        java.nio.ByteBuffer header = java.nio.ByteBuffer.wrap(buffer);
        if (header.getLong() != 0x89504e470d0a1a0aL || header.getLong() != 0x0000000d49484452L)
            throw new IOException("归档图片格式不正确。");
        output.write(buffer, 0, 16);
        long size = 16;
        int count;
        while ((count = input.read(buffer)) != -1) {
            cancellation.throwIfCanceled();
            size += count;
            if (size > bytes) throw new IOException("归档图片长度已变化。");
            output.write(buffer, 0, count);
        }
        if (size != bytes) throw new IOException("归档图片不完整。");
    }

    @androidx.annotation.RequiresApi(29)
    void publishPending(ContentResolver resolver, InputStream input, CancellationSignal cancellation) throws Exception {
        ContentValues values = metadata(name);
        values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/" + ALBUM);
        values.put(MediaStore.Images.Media.IS_PENDING, 1);
        Uri collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        Uri item = resolver.insert(collection, values);
        if (item == null) throw new IOException("系统相簿无法新建图片。");
        boolean complete = false;
        try {
            try (OutputStream output = resolver.openOutputStream(item, "w")) {
                copy(input, output, cancellation);
            }
            try (InputStream result = resolver.openInputStream(item)) {
                BackupSession.streamProof(result, bytes).matches(bytes, hash);
            }
            cancellation.throwIfCanceled();
            values.clear();
            values.put(MediaStore.Images.Media.IS_PENDING, 0);
            if (resolver.update(item, values, null, null) != 1) throw new IOException("系统相簿发布失败。");
            complete = true;
        } finally {
            if (!complete) resolver.delete(item, null, null);
        }
    }

    /** Android 9 has no pending rows. Stage privately named bytes and publish only the verified PNG. */
    @SuppressWarnings("deprecation")
    void publishLegacy(ContentResolver resolver, InputStream input, CancellationSignal cancellation, File pictures) throws Exception {
        File folder = new File(pictures.getCanonicalFile(), ALBUM);
        if ((!folder.isDirectory() && !folder.mkdirs() && !folder.isDirectory())
                || !folder.equals(folder.getCanonicalFile())) throw new IOException("无法创建本机相簿。");
        StorageBudget.require(StorageBudget.volume(folder), StorageBudget.estimate(bytes, 1));
        File temp = File.createTempFile(".coc-", ".part", folder);
        try {
            try (FileOutputStream output = new FileOutputStream(temp)) {
                copy(input, output, cancellation);
                output.getFD().sync();
            }
            BackupSession.fileProof(temp, bytes).matches(bytes, hash);
            cancellation.throwIfCanceled();
            File target = new File(folder, name);
            if (target.exists()) target = new File(folder, "COC-" + UUID.randomUUID() + ".png");
            // Default move semantics refuse replacement, including concurrent exports of the same name.
            Files.move(temp.toPath(), target.toPath());
            boolean complete = false;
            try {
                ContentValues values = metadata(target.getName());
                values.put(MediaStore.Images.Media.DATA, target.getAbsolutePath());
                values.put(MediaStore.Images.Media.SIZE, bytes);
                cancellation.throwIfCanceled();
                Uri item = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
                if (item == null) throw new IOException("系统相簿登记失败。");
                complete = true;
            } finally {
                if (!complete && target.isFile() && target.equals(target.getCanonicalFile())) {
                    BackupSession.fileProof(target, bytes).matches(bytes, hash);
                    Files.delete(target.toPath());
                }
            }
        } finally {
            Files.deleteIfExists(temp.toPath());
        }
    }
}
