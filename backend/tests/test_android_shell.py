import json

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.routers.android_update import load_published_android_version, router


def test_android_shell_reports_published_version_and_package(tmp_path, monkeypatch):
    path = tmp_path / "version.json"
    path.write_text(json.dumps({
        "versionCode": 8,
        "versionName": "2.5.0",
        "apkUrl": "https://tanzimapp.ir/android/tanzim.apk",
        "releaseNotes": "نسخه جدید",
    }), encoding="utf-8")
    monkeypatch.setenv("TANZIM_ANDROID_VERSION_PATH", str(path))
    assert load_published_android_version()["versionCode"] == 8

    app = FastAPI()
    app.include_router(router, prefix="/api")
    response = TestClient(app).get("/api/android-shell", headers={"X-Requested-With": "ir.tanzimapp.android"})
    assert response.status_code == 200
    body = response.json()
    assert body["in_android_shell"] is True
    assert body["versionCode"] == 8
    assert body["versionName"] == "2.5.0"
