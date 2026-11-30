# Tanzim for Android

The launcher opens the production Tanzim dashboard in a Trusted Web Activity. The browser supplies the web session, site storage, camera permissions and Android share sheet.

## Build a release

Use JDK 17 and Android SDK Platform 36. From this directory run `./gradlew assembleRelease` (Windows uses `gradlew.bat assembleRelease`). Gradle produces the aligned unsigned APK in `build/outputs/apk/release/`. Sign it with Android SDK Build Tools `apksigner sign` using the Tanzim release key and check it with `apksigner verify --verbose --print-certs`. Increment the version code for every APK update and use the same signing key.

The release certificate fingerprint must match `../public/.well-known/assetlinks.json`. The HTTPS virtual host uses `apache-downloads.conf` to serve that JSON file and the signed APK independently of web releases. The download path is `/downloads/tanzim.apk`.
