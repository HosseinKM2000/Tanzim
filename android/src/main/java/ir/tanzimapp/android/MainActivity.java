package ir.tanzimapp.android;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Color;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import android.view.View;
import android.webkit.CookieManager;
import android.webkit.PermissionRequest;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.OnBackPressedCallback;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.annotation.NonNull;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;
import androidx.core.content.ContextCompat;
import androidx.core.content.FileProvider;
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.Constraints;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

public class MainActivity extends AppCompatActivity {

    private static final String APP_URL = "https://app.tanzimapp.ir/";
    private static final String VERSION_URL = "https://tanzimapp.ir/android/version.json";
    private static final String UPDATE_CHANNEL_ID = "tanzim_updates";
    private static final int UPDATE_NOTIFICATION_ID = 1001;

    private WebView webView;
    private SwipeRefreshLayout swipeRefresh;
    private LinearLayout offlineOverlay;

    // In-app update banner views
    private LinearLayout updateBanner;
    private TextView updateTitle;
    private TextView updateSubtitle;
    private Button updateActionBtn;
    private TextView updateDismissBtn;
    private ProgressBar updateProgressBar;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private ValueCallback<Uri[]> filePathCallback;
    private PermissionRequest pendingWebPermissionRequest;

    private String remoteApkUrl;
    private String remoteVersionName;
    private File downloadedApkFile;
    private boolean isDownloading = false;

    private final ActivityResultLauncher<Intent> fileChooserLauncher =
        registerForActivityResult(new ActivityResultContracts.StartActivityForResult(), result -> {
            if (filePathCallback == null) return;
            Uri[] results = null;
            if (result.getResultCode() == RESULT_OK && result.getData() != null) {
                Intent data = result.getData();
                if (data.getClipData() != null) {
                    int count = data.getClipData().getItemCount();
                    results = new Uri[count];
                    for (int i = 0; i < count; i++) {
                        results[i] = data.getClipData().getItemAt(i).getUri();
                    }
                } else if (data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        });

    private final ActivityResultLauncher<String[]> webPermissionsLauncher =
        registerForActivityResult(new ActivityResultContracts.RequestMultiplePermissions(), results -> {
            if (pendingWebPermissionRequest != null) {
                boolean allGranted = !results.isEmpty();
                for (Boolean granted : results.values()) {
                    if (granted == null || !granted) {
                        allGranted = false;
                        break;
                    }
                }
                if (allGranted) {
                    pendingWebPermissionRequest.grant(pendingWebPermissionRequest.getResources());
                } else {
                    pendingWebPermissionRequest.deny();
                }
                pendingWebPermissionRequest = null;
            }
        });

    private final ActivityResultLauncher<String> notificationPermissionLauncher =
        registerForActivityResult(new ActivityResultContracts.RequestPermission(), granted -> {
            // Best-effort permission for update notifications on Android 13+.
        });

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            getWindow().setStatusBarColor(Color.parseColor("#FFFFFF"));
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        }

        bindViews();
        createUpdateNotificationChannel();
        requestNotificationPermissionIfNeeded();
        configureWebView();
        setupBackNavigation();

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(APP_URL);
        }

        checkForAppUpdate();
        scheduleBackgroundUpdateChecks();
    }

    @Override
    protected void onResume() {
        super.onResume();
        checkForAppUpdate();
    }

    private void scheduleBackgroundUpdateChecks() {
        Constraints constraints = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .build();
        PeriodicWorkRequest request = new PeriodicWorkRequest.Builder(UpdateCheckWorker.class, 6, TimeUnit.HOURS)
            .setConstraints(constraints)
            .build();
        WorkManager.getInstance(this).enqueueUniquePeriodicWork(
            "tanzim-android-update",
            ExistingPeriodicWorkPolicy.UPDATE,
            request
        );
    }

    private void bindViews() {
        webView = findViewById(R.id.webView);
        swipeRefresh = findViewById(R.id.swipeRefresh);
        offlineOverlay = findViewById(R.id.offlineOverlay);
        Button retryBtn = findViewById(R.id.retryBtn);

        updateBanner = findViewById(R.id.updateBanner);
        updateTitle = findViewById(R.id.updateTitle);
        updateSubtitle = findViewById(R.id.updateSubtitle);
        updateActionBtn = findViewById(R.id.updateActionBtn);
        updateDismissBtn = findViewById(R.id.updateDismissBtn);
        updateProgressBar = findViewById(R.id.updateProgressBar);

        swipeRefresh.setColorSchemeColors(Color.parseColor("#5B21B6"), Color.parseColor("#FBBF24"));
        swipeRefresh.setOnRefreshListener(() -> webView.reload());

        retryBtn.setOnClickListener(v -> {
            offlineOverlay.setVisibility(View.GONE);
            webView.loadUrl(APP_URL);
        });

        updateDismissBtn.setOnClickListener(v -> {
            if (!isDownloading) {
                updateBanner.setVisibility(View.GONE);
            }
        });

        updateActionBtn.setOnClickListener(v -> {
            if (downloadedApkFile != null && downloadedApkFile.exists()) {
                promptInstallApk(downloadedApkFile);
            } else if (!isDownloading && remoteApkUrl != null) {
                startInBannerDownload(remoteApkUrl);
            }
        });
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportZoom(false);
        settings.setCacheMode(isNetworkAvailable() ? WebSettings.LOAD_DEFAULT : WebSettings.LOAD_CACHE_ELSE_NETWORK);
        String agent = settings.getUserAgentString();
        if (agent == null || !agent.contains("TanzimAndroid/")) {
            settings.setUserAgentString((agent == null ? "" : agent) + " TanzimAndroid/" + BuildConfig.VERSION_CODE);
        }
        webView.addJavascriptInterface(new TanzimShell(this), "TanzimShell");

        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            if (url == null || url.isEmpty()) return;
            String safeMime = (mimeType != null && !mimeType.isEmpty()) ? mimeType : "application/octet-stream";
            String guessed = URLUtil.guessFileName(url, contentDisposition, safeMime);
            if (url.startsWith("blob:")) {
                String jsUrl = JSONObject.quote(url);
                String jsName = JSONObject.quote(guessed);
                String jsMime = JSONObject.quote(safeMime);
                String script =
                    "(function(){"
                    + "fetch(" + jsUrl + ").then(function(r){return r.blob();}).then(function(b){"
                    + "var fr=new FileReader();"
                    + "fr.onloadend=function(){"
                    + "var s=typeof fr.result==='string'?fr.result:'';"
                    + "var i=s.indexOf(',');"
                    + "var b64=i>=0?s.slice(i+1):s;"
                    + "if(b64&&window.TanzimShell&&window.TanzimShell.saveFileBase64){"
                    + "window.TanzimShell.saveFileBase64(b64," + jsName + ",b.type||" + jsMime + ");"
                    + "}"
                    + "};"
                    + "fr.readAsDataURL(b);"
                    + "}).catch(function(){});"
                    + "})();";
                webView.evaluateJavascript(script, null);
            } else if (url.startsWith("data:")) {
                int comma = url.indexOf(',');
                if (comma > 0) {
                    String b64 = url.substring(comma + 1);
                    saveBase64ToDownloads(b64, guessed, safeMime);
                }
            } else if (url.startsWith("http://") || url.startsWith("https://")) {
                downloadHttpFileToDownloads(url, guessed, safeMime);
            }
        });

        android.content.SharedPreferences prefs = getSharedPreferences("tanzim_shell_prefs", MODE_PRIVATE);
        int lastVersion = prefs.getInt("last_webview_version_code", -1);
        if (lastVersion != BuildConfig.VERSION_CODE) {
            webView.clearCache(true);
            prefs.edit().putInt("last_webview_version_code", BuildConfig.VERSION_CODE).apply();
        }

        CookieManager cookieManager = CookieManager.getInstance();
        cookieManager.setAcceptCookie(true);
        cookieManager.setAcceptThirdPartyCookies(webView, true);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
                String host = uri.getHost() != null ? uri.getHost().toLowerCase() : "";

                if (("https".equals(scheme) || "http".equals(scheme)) &&
                    ("app.tanzimapp.ir".equals(host) || host.endsWith(".tanzimapp.ir"))) {
                    return false;
                }

                try {
                    Intent intent = new Intent(Intent.ACTION_VIEW, uri);
                    startActivity(intent);
                } catch (Exception ignored) {
                    Toast.makeText(MainActivity.this, "برنامه‌ای برای باز کردن این لینک پیدا نشد", Toast.LENGTH_SHORT).show();
                }
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                offlineOverlay.setVisibility(View.GONE);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                swipeRefresh.setRefreshing(false);
                CookieManager.getInstance().flush();
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame() && !isNetworkAvailable()) {
                    swipeRefresh.setRefreshing(false);
                    offlineOverlay.setVisibility(View.VISIBLE);
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                mainHandler.post(() -> {
                    java.util.List<String> missingPermissions = new java.util.ArrayList<>();
                    for (String res : request.getResources()) {
                        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(res)) {
                            if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.CAMERA)
                                    != PackageManager.PERMISSION_GRANTED) {
                                missingPermissions.add(Manifest.permission.CAMERA);
                            }
                        } else if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(res)) {
                            if (ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.RECORD_AUDIO)
                                    != PackageManager.PERMISSION_GRANTED) {
                                missingPermissions.add(Manifest.permission.RECORD_AUDIO);
                            }
                        }
                    }
                    if (missingPermissions.isEmpty()) {
                        request.grant(request.getResources());
                    } else {
                        pendingWebPermissionRequest = request;
                        webPermissionsLauncher.launch(missingPermissions.toArray(new String[0]));
                    }
                });
            }

            @Override
            public boolean onShowFileChooser(
                WebView webView,
                ValueCallback<Uri[]> filePathCallback,
                FileChooserParams fileChooserParams
            ) {
                if (MainActivity.this.filePathCallback != null) {
                    MainActivity.this.filePathCallback.onReceiveValue(null);
                }
                MainActivity.this.filePathCallback = filePathCallback;

                Intent intent = fileChooserParams.createIntent();
                try {
                    fileChooserLauncher.launch(intent);
                } catch (Exception e) {
                    MainActivity.this.filePathCallback = null;
                    return false;
                }
                return true;
            }
        });
    }

    private void setupBackNavigation() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack();
                } else {
                    setEnabled(false);
                    getOnBackPressedDispatcher().onBackPressed();
                }
            }
        });
    }

    private boolean isNetworkAvailable() {
        ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return false;
        NetworkInfo active = cm.getActiveNetworkInfo();
        return active != null && active.isConnected();
    }

    private void createUpdateNotificationChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel channel = new NotificationChannel(
                UPDATE_CHANNEL_ID,
                "به‌روزرسانی اپلیکیشن تنظیم",
                NotificationManager.IMPORTANCE_DEFAULT
            );
            channel.setDescription("اطلاع‌رسانی نسخه‌های جدید اپلیکیشن تنظیم");
            NotificationManager manager = getSystemService(NotificationManager.class);
            if (manager != null) {
                manager.createNotificationChannel(channel);
            }
        }
    }

    private void requestNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                    != PackageManager.PERMISSION_GRANTED) {
                notificationPermissionLauncher.launch(Manifest.permission.POST_NOTIFICATIONS);
            }
        }
    }

    private void checkForAppUpdate() {
        executor.execute(() -> {
            try {
                URL url = new URL(VERSION_URL + "?t=" + System.currentTimeMillis());
                HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(6000);
                conn.setRequestMethod("GET");

                if (conn.getResponseCode() != 200) return;

                BufferedReader reader = new BufferedReader(new InputStreamReader(conn.getInputStream()));
                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = reader.readLine()) != null) {
                    sb.append(line);
                }
                reader.close();

                JSONObject json = new JSONObject(sb.toString());
                int remoteCode = json.optInt("versionCode", 0);
                String versionName = json.optString("versionName", "");
                String apkUrl = json.optString("apkUrl", "https://tanzimapp.ir/android/tanzim.apk");
                String releaseNotes = json.optString("releaseNotes", "نسخه جدید با بهبود سرعت و امکانات آماده نصب است.");

                if (remoteCode > BuildConfig.VERSION_CODE) {
                    mainHandler.post(() -> {
                        remoteApkUrl = apkUrl;
                        remoteVersionName = versionName;
                        showUpdateBannerAndNotify(versionName, releaseNotes);
                    });
                }
            } catch (Exception ignored) {
                // Silent failure when offline or unreachable.
            }
        });
    }

    private void showUpdateBannerAndNotify(String versionName, String releaseNotes) {
        updateTitle.setText("نسخه جدید تنظیم (" + versionName + ") آماده است");
        updateSubtitle.setText(releaseNotes);
        updateActionBtn.setText("آپدیت");
        updateActionBtn.setEnabled(true);
        updateProgressBar.setVisibility(View.GONE);
        updateBanner.setVisibility(View.VISIBLE);

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            return;
        }

        Intent intent = new Intent(this, MainActivity.class);
        intent.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pendingIntent = PendingIntent.getActivity(
            this,
            0,
            intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, UPDATE_CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("نسخه جدید تنظیم (" + versionName + ")")
            .setContentText(releaseNotes)
            .setPriority(NotificationCompat.PRIORITY_DEFAULT)
            .setAutoCancel(true)
            .setContentIntent(pendingIntent);

        NotificationManagerCompat.from(this).notify(UPDATE_NOTIFICATION_ID, builder.build());
    }

    private void startInBannerDownload(String apkUrl) {
        isDownloading = true;
        downloadedApkFile = null;
        updateActionBtn.setEnabled(false);
        updateActionBtn.setText("در حال دانلود...");
        updateDismissBtn.setVisibility(View.GONE);
        updateProgressBar.setVisibility(View.VISIBLE);
        updateProgressBar.setIndeterminate(false);
        updateProgressBar.setProgress(0);
        updateSubtitle.setText("در حال دانلود مستقیم داخل برنامه... ۰٪");

        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(apkUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                conn.connect();

                if (conn.getResponseCode() != HttpURLConnection.HTTP_OK) {
                    throw new RuntimeException("HTTP " + conn.getResponseCode());
                }

                int fileLength = conn.getContentLength();
                File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                if (dir == null) dir = getCacheDir();
                File outFile = new File(dir, "tanzim-update.apk");

                try (InputStream input = conn.getInputStream();
                     FileOutputStream output = new FileOutputStream(outFile)) {
                    byte[] buffer = new byte[8192];
                    long total = 0;
                    int count;
                    int lastPercent = -1;
                    while ((count = input.read(buffer)) != -1) {
                        total += count;
                        output.write(buffer, 0, count);
                        if (fileLength > 0) {
                            int percent = (int) ((total * 100) / fileLength);
                            if (percent != lastPercent) {
                                lastPercent = percent;
                                final int p = percent;
                                mainHandler.post(() -> {
                                    updateProgressBar.setProgress(p);
                                    updateSubtitle.setText("در حال دانلود مستقیم داخل برنامه... " + p + "٪");
                                });
                            }
                        }
                    }
                    output.flush();
                }

                mainHandler.post(() -> {
                    isDownloading = false;
                    downloadedApkFile = outFile;
                    updateProgressBar.setProgress(100);
                    updateTitle.setText("دانلود نسخه جدید (" + remoteVersionName + ") کامل شد");
                    updateSubtitle.setText("برای نصب نسخه جدید روی دکمه نصب بزنید.");
                    updateActionBtn.setText("نصب");
                    updateActionBtn.setEnabled(true);
                    updateDismissBtn.setVisibility(View.VISIBLE);
                    promptInstallApk(outFile);
                });
            } catch (Exception e) {
                mainHandler.post(() -> {
                    isDownloading = false;
                    updateProgressBar.setVisibility(View.GONE);
                    updateSubtitle.setText("خطا در دانلود آپدیت. دوباره تلاش کنید.");
                    updateActionBtn.setText("تلاش مجدد");
                    updateActionBtn.setEnabled(true);
                    updateDismissBtn.setVisibility(View.VISIBLE);
                });
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private void promptInstallApk(@NonNull File apkFile) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !getPackageManager().canRequestPackageInstalls()) {
            Toast.makeText(
                this,
                "لطفاً اجازه نصب از این منبع را فعال کنید و سپس دکمه نصب را بزنید.",
                Toast.LENGTH_LONG
            ).show();
            Intent permIntent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getPackageName())
            );
            startActivity(permIntent);
            return;
        }

        Uri apkUri = FileProvider.getUriForFile(
            this,
            getPackageName() + ".fileprovider",
            apkFile
        );
        Intent installIntent = new Intent(Intent.ACTION_VIEW);
        installIntent.setDataAndType(apkUri, "application/vnd.android.package-archive");
        installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        startActivity(installIntent);
    }

    @Override
    protected void onSaveInstanceState(@NonNull Bundle outState) {
        super.onSaveInstanceState(outState);
        webView.saveState(outState);
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
    }

    @Override
    protected void onDestroy() {
        super.onDestroy();
        executor.shutdownNow();
    }

    private static String sanitizeDownloadName(String rawName, String mimeType) {
        String name = (rawName == null ? "" : rawName.trim())
            .replaceAll("[\\\\/:*?\"<>|\\r\\n]", "_");
        if (name.isEmpty() || "downloadfile.bin".equalsIgnoreCase(name)) {
            if (mimeType != null && mimeType.contains("tanzim.backup")) {
                return "tanzim-backup.tanzimbackup";
            }
            if (mimeType != null && mimeType.contains("json")) {
                return "tanzim-export.json";
            }
            return "tanzim-file.dat";
        }
        return name;
    }

    private void saveBase64ToDownloads(String base64Data, String filename, String mimeType) {
        if (base64Data == null || base64Data.isEmpty()) return;
        executor.execute(() -> {
            try {
                byte[] bytes = Base64.decode(base64Data, Base64.DEFAULT);
                saveBytesToDownloads(bytes, filename, mimeType);
            } catch (Exception e) {
                mainHandler.post(() -> Toast.makeText(
                    MainActivity.this,
                    "ذخیره فایل ناموفق بود. دوباره تلاش کنید.",
                    Toast.LENGTH_LONG
                ).show());
            }
        });
    }

    private void downloadHttpFileToDownloads(String urlStr, String filename, String mimeType) {
        executor.execute(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                conn.setConnectTimeout(15000);
                conn.setReadTimeout(30000);
                String cookies = CookieManager.getInstance().getCookie(urlStr);
                if (cookies != null && !cookies.isEmpty()) {
                    conn.setRequestProperty("Cookie", cookies);
                }
                conn.connect();
                if (conn.getResponseCode() != HttpURLConnection.HTTP_OK) {
                    throw new RuntimeException("HTTP " + conn.getResponseCode());
                }
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                try (InputStream in = conn.getInputStream()) {
                    byte[] buf = new byte[8192];
                    int read;
                    while ((read = in.read(buf)) != -1) {
                        baos.write(buf, 0, read);
                    }
                }
                saveBytesToDownloads(baos.toByteArray(), filename, mimeType);
            } catch (Exception e) {
                mainHandler.post(() -> Toast.makeText(
                    MainActivity.this,
                    "دانلود فایل ناموفق بود. دوباره تلاش کنید.",
                    Toast.LENGTH_LONG
                ).show());
            } finally {
                if (conn != null) conn.disconnect();
            }
        });
    }

    private void saveBytesToDownloads(byte[] bytes, String rawFilename, String mimeType) throws Exception {
        String safeName = sanitizeDownloadName(rawFilename, mimeType);
        String safeMime = (mimeType != null && !mimeType.isEmpty()) ? mimeType : "application/octet-stream";

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
            values.put(MediaStore.Downloads.MIME_TYPE, safeMime);
            values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS);
            values.put(MediaStore.Downloads.IS_PENDING, 1);

            ContentResolver resolver = getContentResolver();
            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) {
                throw new RuntimeException("MediaStore insert returned null");
            }
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new RuntimeException("OutputStream unavailable");
                out.write(bytes);
                out.flush();
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(uri, values, null, null);

            mainHandler.post(() -> Toast.makeText(
                MainActivity.this,
                "فایل " + safeName + " در پوشه دانلودها ذخیره شد.",
                Toast.LENGTH_LONG
            ).show());
            return;
        }

        File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) dir = getCacheDir();
        File outFile = new File(dir, safeName);
        try (FileOutputStream fos = new FileOutputStream(outFile)) {
            fos.write(bytes);
            fos.flush();
        }
        Uri fileUri = FileProvider.getUriForFile(this, getPackageName() + ".fileprovider", outFile);
        mainHandler.post(() -> {
            Toast.makeText(
                MainActivity.this,
                "فایل " + safeName + " آماده ذخیره یا اشتراک‌گذاری است.",
                Toast.LENGTH_LONG
            ).show();
            Intent shareIntent = new Intent(Intent.ACTION_SEND);
            shareIntent.setType(safeMime);
            shareIntent.putExtra(Intent.EXTRA_STREAM, fileUri);
            shareIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(Intent.createChooser(shareIntent, "ذخیره فایل " + safeName));
        });
    }

    public static class TanzimShell {
        private final MainActivity activity;

        public TanzimShell(MainActivity activity) {
            this.activity = activity;
        }

        @android.webkit.JavascriptInterface
        public int getVersionCode() {
            return BuildConfig.VERSION_CODE;
        }

        @android.webkit.JavascriptInterface
        public String getVersionName() {
            return BuildConfig.VERSION_NAME;
        }

        @android.webkit.JavascriptInterface
        public void saveFileBase64(String base64Data, String filename, String mimeType) {
            activity.saveBase64ToDownloads(base64Data, filename, mimeType);
        }
    }
}
