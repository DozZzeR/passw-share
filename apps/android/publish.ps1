# Builds the signed release APK and puts it where the web app offers it for download.
# Keeps the signing key on this computer: a build server holding it could ship a malicious update.
param(
    [string]$Server = 'hetzner',
    [string]$RemoteDir = 'passw-share/docker/apk'
)
$ErrorActionPreference = 'Stop'
$android = $PSScriptRoot
$properties = Join-Path $android 'keystore.properties'

if (-not (Test-Path $properties)) {
    $store = Join-Path $HOME '.passwshare\release.jks'
    if (Test-Path $store) { throw "$store exists but keystore.properties does not. Restore it from your backup." }
    $keytool = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME 'bin\keytool.exe' } else { 'keytool' }
    $bytes = New-Object byte[] 24
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
    New-Item -ItemType Directory -Force (Split-Path $store) | Out-Null
    # Through the environment, so the password is not visible on a command line.
    $env:PWS_STOREPASS = [Convert]::ToBase64String($bytes) -replace '[+/=]', 'x'
    try {
        & $keytool -genkeypair -keystore $store -storetype PKCS12 -alias passwshare -keyalg RSA -keysize 4096 `
            -validity 10000 -dname 'CN=PasswShare' -storepass:env PWS_STOREPASS
        if ($LASTEXITCODE -ne 0) { throw 'keytool failed' }
        $lines = "storeFile=$($store -replace '\\', '/')", 'keyAlias=passwshare', "storePassword=$env:PWS_STOREPASS"
        [IO.File]::WriteAllLines($properties, $lines)
    } finally {
        Remove-Item Env:PWS_STOREPASS
    }
    Write-Host "Created a signing key. BACK UP $store and $properties."
}

Push-Location $android
try {
    & .\gradlew.bat :app:testDebugUnitTest :app:assembleRelease
    if ($LASTEXITCODE -ne 0) { throw 'The build failed.' }
} finally {
    Pop-Location
}

$apk = Join-Path $android 'app\build\outputs\apk\release\app-release.apk'
# Uploaded under another name first, so nobody downloads half a file.
scp $apk "${Server}:$RemoteDir/passwshare.apk.part"
if ($LASTEXITCODE -ne 0) { throw "Upload failed. Has $RemoteDir been created by 'git pull' on the server?" }
ssh $Server "cd $RemoteDir && chmod 644 passwshare.apk.part && mv passwshare.apk.part passwshare.apk"
if ($LASTEXITCODE -ne 0) { throw 'Could not move the uploaded file into place.' }
Write-Host 'Published. It is offered on the Connected clients page.'
