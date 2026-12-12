param(
    [int]$VersionCode = 0,
    [string]$VersionName = "",
    [string]$ReleaseNotes = "هم‌ترازی کامل با نسخه وب، ورود پیامکی و بله، و آپدیت درون‌برنامه‌ای",
    [switch]$Force
)

$ErrorActionPreference = "Stop"
$KeyPath = "C:/Users/EXO/.ssh/parsin-admin-key"
$Server = "root@103.75.199.135"
$GradlePath = Join-Path $PSScriptRoot "..\android\build.gradle"
$gradleText = Get-Content -Raw -Path $GradlePath
if ($VersionCode -le 0) {
    if ($gradleText -notmatch 'versionCode\s+(\d+)') { throw "versionCode was not found in android/build.gradle" }
    $VersionCode = [int]$Matches[1]
}
if ([string]::IsNullOrWhiteSpace($VersionName)) {
    if ($gradleText -notmatch "versionName\s+'([^']+)'") { throw "versionName was not found in android/build.gradle" }
    $VersionName = $Matches[1]
}
Write-Host "Publishing Android versionCode=$VersionCode versionName=$VersionName"
$sshOpts = @("-F", "NUL", "-4", "-i", $KeyPath, "-o", "ProxyCommand=none", "-o", "BatchMode=yes")
$ApkLocal = (Get-ChildItem "$PSScriptRoot\..\android\build\outputs\apk\release\*.apk" | Select-Object -First 1).FullName

if (-not $ApkLocal -or -not (Test-Path $ApkLocal)) {
    throw "Release APK not found. Run 'cd android; .\gradlew.bat assembleRelease' first."
}

$activeSlot = (& ssh @sshOpts $Server "cat /soft/tanzimapp.ir/android/active_slot 2>/dev/null || echo a").Trim()
if ($activeSlot -eq "a") { $nextSlot = "b" } else { $nextSlot = "a" }
Write-Host "Current active slot: $activeSlot -> Deploying to standby slot: $nextSlot"

& ssh @sshOpts $Server "mkdir -p /soft/tanzimapp.ir/android/slots/a /soft/tanzimapp.ir/android/slots/b"
& scp @sshOpts $ApkLocal "${Server}:/soft/tanzimapp.ir/android/slots/$nextSlot/tanzim.apk"

$verObj = [ordered]@{
    versionCode  = $VersionCode
    versionName  = $VersionName
    slot         = $nextSlot
    apkUrl       = "https://tanzimapp.ir/android/tanzim.apk"
    releaseNotes = $ReleaseNotes
    force        = [bool]$Force
}
$verJson = $verObj | ConvertTo-Json -Compress
$verTemp = "$env:TEMP\tanzim-version-$nextSlot.json"
[System.IO.File]::WriteAllText($verTemp, $verJson, (New-Object System.Text.UTF8Encoding($false)))
& scp @sshOpts $verTemp "${Server}:/soft/tanzimapp.ir/android/version.json.tmp"

$switchSh = @"
set -e
chmod 644 /soft/tanzimapp.ir/android/slots/$nextSlot/tanzim.apk /soft/tanzimapp.ir/android/version.json.tmp
ln -sfn /soft/tanzimapp.ir/android/slots/$nextSlot/tanzim.apk /soft/tanzimapp.ir/android/tanzim.apk
mv -f /soft/tanzimapp.ir/android/version.json.tmp /soft/tanzimapp.ir/android/version.json
echo -n "$nextSlot" > /soft/tanzimapp.ir/android/active_slot
echo "ACTIVE_SLOT=`$(cat /soft/tanzimapp.ir/android/active_slot)"
echo "APK_HTTP=`$(curl -s -o /dev/null -w '%{http_code}' https://tanzimapp.ir/android/tanzim.apk)"
echo "VER_HTTP=`$(curl -s -o /dev/null -w '%{http_code}' https://tanzimapp.ir/android/version.json)"
"@
$b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($switchSh.Replace("`r`n", "`n")))
& ssh @sshOpts $Server "echo $b64 | base64 -d | bash"
