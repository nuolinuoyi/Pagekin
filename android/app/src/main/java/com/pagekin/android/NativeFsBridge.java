package com.pagekin.android;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;
import android.util.Base64;
import android.webkit.JavascriptInterface;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * 手机共享存储（/storage/emulated/0）文件桥：把真实文件的浏览、读取、写入暴露给 WebView，
 * 供目录选择器浏览手机存储、导入文件与导出文件使用。
 *
 * @author AI-Generated
 */
public class NativeFsBridge {

    private static final int REQUEST_STORAGE_PERMISSION = 53201;
    private static final long MAX_READ_BYTES = 64L * 1024 * 1024;

    private final Activity mActivity;
    private final File mRoot;

    public NativeFsBridge(Activity activity) {
        mActivity = activity;
        mRoot = Environment.getExternalStorageDirectory();
    }

    /** 返回授权状态与存储根目录的 JSON */
    @JavascriptInterface
    public String info() {
        try {
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("sdk", Build.VERSION.SDK_INT);
            out.put("granted", isAccessGranted());
            out.put("root", mRoot.getCanonicalPath());
            return out.toString();
        } catch (IOException | JSONException error) {
            return failure("INFO_FAILED", error.getMessage());
        }
    }

    /** 跳转系统设置申请「所有文件访问权限」 */
    @JavascriptInterface
    public void requestAccess() {
        mActivity.runOnUiThread(() -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try {
                    Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION);
                    intent.setData(Uri.parse("package:" + mActivity.getPackageName()));
                    mActivity.startActivity(intent);
                } catch (ActivityNotFoundException error) {
                    mActivity.startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
                }
            } else {
                mActivity.requestPermissions(new String[] {
                        Manifest.permission.READ_EXTERNAL_STORAGE,
                        Manifest.permission.WRITE_EXTERNAL_STORAGE }, REQUEST_STORAGE_PERMISSION);
            }
        });
    }

    /** 列出目录内容 */
    @JavascriptInterface
    public String list(String path) {
        if (!isAccessGranted()) return failureCode("NO_ACCESS");
        try {
            File dir = resolve(path);
            if (!dir.exists() || !dir.isDirectory()) return failureCode("NOT_A_DIRECTORY");
            File[] children = dir.listFiles();
            List<File> files = new ArrayList<>();
            if (children != null) files.addAll(Arrays.asList(children));
            files.sort((left, right) -> {
                if (left.isDirectory() != right.isDirectory()) return left.isDirectory() ? -1 : 1;
                return left.getName().compareToIgnoreCase(right.getName());
            });
            JSONArray entries = new JSONArray();
            for (File child : files) {
                if (child.getName().startsWith(".")) continue;
                JSONObject entry = new JSONObject();
                entry.put("name", child.getName());
                entry.put("dir", child.isDirectory());
                entry.put("size", child.isDirectory() ? 0 : child.length());
                entry.put("mtimeMs", child.lastModified());
                entries.put(entry);
            }
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("entries", entries);
            return out.toString();
        } catch (IOException | JSONException error) {
            return failure("LIST_FAILED", error.getMessage());
        }
    }

    /** 查询文件或目录信息 */
    @JavascriptInterface
    public String stat(String path) {
        try {
            File file = resolve(path);
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("exists", file.exists());
            out.put("dir", file.isDirectory());
            out.put("size", file.isDirectory() ? 0 : file.length());
            out.put("mtimeMs", file.lastModified());
            return out.toString();
        } catch (IOException | JSONException error) {
            return failure("STAT_FAILED", error.getMessage());
        }
    }

    /** 读取文件并返回 Base64 */
    @JavascriptInterface
    public String read(String path) {
        if (!isAccessGranted()) return failureCode("NO_ACCESS");
        try {
            File file = resolve(path);
            if (!file.exists() || !file.isFile()) return failureCode("NOT_A_FILE");
            if (file.length() > MAX_READ_BYTES) return failureCode("FILE_TOO_LARGE");
            byte[] data = new byte[(int) file.length()];
            try (FileInputStream input = new FileInputStream(file)) {
                int offset = 0;
                while (offset < data.length) {
                    int count = input.read(data, offset, data.length - offset);
                    if (count < 0) break;
                    offset += count;
                }
            }
            JSONObject out = new JSONObject();
            out.put("ok", true);
            out.put("data", Base64.encodeToString(data, Base64.NO_WRAP));
            return out.toString();
        } catch (IOException | JSONException error) {
            return failure("READ_FAILED", error.getMessage());
        }
    }

    /** 把 Base64 写入文件，父目录不存在时自动创建 */
    @JavascriptInterface
    public String write(String path, String base64) {
        if (!isAccessGranted()) return failureCode("NO_ACCESS");
        try {
            File file = resolve(path);
            File parent = file.getParentFile();
            if (parent != null && !parent.exists() && !parent.mkdirs()) return failureCode("MKDIR_FAILED");
            byte[] data = Base64.decode(base64 == null ? "" : base64, Base64.DEFAULT);
            try (FileOutputStream output = new FileOutputStream(file)) {
                output.write(data);
            }
            return success();
        } catch (IOException | IllegalArgumentException error) {
            return failure("WRITE_FAILED", error.getMessage());
        }
    }

    /** 创建目录 */
    @JavascriptInterface
    public String mkdirs(String path) {
        if (!isAccessGranted()) return failureCode("NO_ACCESS");
        try {
            File dir = resolve(path);
            if (dir.exists() && dir.isDirectory()) return success();
            return dir.mkdirs() ? success() : failureCode("MKDIR_FAILED");
        } catch (IOException error) {
            return failure("MKDIR_FAILED", error.getMessage());
        }
    }

    /** 删除文件或目录 */
    @JavascriptInterface
    public String delete(String path) {
        if (!isAccessGranted()) return failureCode("NO_ACCESS");
        try {
            deleteRecursively(resolve(path));
            return success();
        } catch (IOException error) {
            return failure("DELETE_FAILED", error.getMessage());
        }
    }

    /** 重命名或移动文件 */
    @JavascriptInterface
    public String rename(String from, String to) {
        if (!isAccessGranted()) return failureCode("NO_ACCESS");
        try {
            File source = resolve(from);
            File target = resolve(to);
            if (!source.exists()) return failureCode("NOT_FOUND");
            File parent = target.getParentFile();
            if (parent != null && !parent.exists() && !parent.mkdirs()) return failureCode("MKDIR_FAILED");
            if (target.exists()) deleteRecursively(target);
            return source.renameTo(target) ? success() : failureCode("RENAME_FAILED");
        } catch (IOException error) {
            return failure("RENAME_FAILED", error.getMessage());
        }
    }

    private boolean isAccessGranted() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            return Environment.isExternalStorageManager();
        }
        return mActivity.checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE)
                == PackageManager.PERMISSION_GRANTED;
    }

    private File resolve(String path) throws IOException {
        String target = path == null || path.isEmpty() ? mRoot.getAbsolutePath() : path;
        String rootPath = mRoot.getCanonicalPath();
        String canonical = new File(target).getCanonicalPath();
        if (!canonical.equals(rootPath) && !canonical.startsWith(rootPath + File.separator)) {
            throw new IOException("OUTSIDE_STORAGE_ROOT");
        }
        return new File(canonical);
    }

    private void deleteRecursively(File target) {
        if (target.isDirectory()) {
            File[] children = target.listFiles();
            if (children != null) {
                for (File child : children) deleteRecursively(child);
            }
        }
        if (target.exists()) target.delete();
    }

    private String success() {
        try {
            JSONObject out = new JSONObject();
            out.put("ok", true);
            return out.toString();
        } catch (JSONException error) {
            return failureCode("JSON_FAILED");
        }
    }

    private String failure(String errorCode, String message) {
        try {
            JSONObject out = new JSONObject();
            out.put("ok", false);
            out.put("error", errorCode + ": " + (message == null ? "unknown" : message));
            return out.toString();
        } catch (JSONException error) {
            return failureCode(errorCode);
        }
    }

    private String failureCode(String errorCode) {
        return "{\"ok\":false,\"error\":\"" + errorCode + "\"}";
    }
}
