# ==============================================================================
# LD Chat - Self-Hosted OTA Dağıtım & Yayınlama Otomasyonu
# ==============================================================================
param(
    [string]$Notes = "",
    [switch]$SkipBuild = $false,
    [string]$ServerHost = "116.202.14.171",
    [string]$SshKey = "$env:USERPROFILE\.ssh\id_ed25519",
    [string]$RemoteUpdateDir = "/opt/tylorindar-safelink/static/updates/ld-chat",
    [string]$RemoteAppsDir = "/opt/tylorindar-safelink/static/downloads/ld-apps",
    [string]$BaseUrl = "https://ttmadethat.shop/updates/ld-chat"
)

$ErrorActionPreference = "Stop"

Write-Host ""
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "     LD CHAT - SELF-HOSTED OTA YAYINLAMA SISTEMI          " -ForegroundColor Green
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host ""

$projectRoot = $PSScriptRoot
Set-Location $projectRoot

[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

# 1. Minisign Private Key Kontrolü
$keyPath = Join-Path $projectRoot ".keys\updater.key"
if (!(Test-Path $keyPath)) {
    Write-Host "[HATA] Minisign anahtarı bulunamadı: $keyPath" -ForegroundColor Red
    exit 1
}

$privateKey = (Get-Content -Raw $keyPath).Trim()
# PowerShell clears empty env vars on Windows, which makes tauri build prompt for a password.
# Build without TAURI_SIGNING_PRIVATE_KEY and sign explicitly with `tauri signer sign --password=""`.
Remove-Item Env:\TAURI_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue
Remove-Item Env:\TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue

# 2. Versiyon Numarasını tauri.conf.json İçinden Oku
$tauriConfigPath = Join-Path $projectRoot "src-tauri\tauri.conf.json"
$tauriConfig = Get-Content $tauriConfigPath -Raw | ConvertFrom-Json
$version = $tauriConfig.version
Write-Host "[BILGI] Paketlenecek Sürüm: v$version" -ForegroundColor Yellow

# Otomatik sürüm notları: son commit başlıkları, conventional-commit önekleri temizlenir
if ([string]::IsNullOrWhiteSpace($Notes)) {
    try {
        $logLines = & git log -20 --pretty=format:"%s" 2>$null
        if ($LASTEXITCODE -eq 0 -and $logLines) {
            $clean = @()
            foreach ($line in $logLines) {
                $text = $line.Trim()
                if ($text -match '^(chore|docs|test|style)\b') { continue }
                $text = $text -replace '^(feat|fix|refactor|perf|build|ci)(\([^)]*\))?:\s*', ''
                if ($text) { $clean += "- $text" }
                if ($clean.Count -ge 6) { break }
            }
            if ($clean.Count -gt 0) {
                $Notes = ((@("LD Chat v$version") + $clean) -join "`n")
            }
        }
    } catch { /* git yoksa varsayılan nota düş */ }
    if ([string]::IsNullOrWhiteSpace($Notes)) {
        $Notes = "LD Chat v$version - iyileştirmeler ve hata düzeltmeleri."
    }
    Write-Host "[BILGI] Sürüm notları git geçmişinden oluşturuldu." -ForegroundColor DarkGray
}

# 3. Derleme ve İmzalama (npm run tauri build)
$targetRoot = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { "D:\cargo_targets\ld-chat" }
$targetBase = Join-Path $targetRoot "release"
$nsisExe = Join-Path $targetBase "bundle\nsis\LD Chat_${version}_x64-setup.exe"
$nsisSig = Join-Path $targetBase "bundle\nsis\LD Chat_${version}_x64-setup.exe.sig"
$msiFile = Join-Path $targetBase "bundle\msi\LD Chat_${version}_x64_en-US.msi"

if (!$SkipBuild) {
    Write-Host "[1/4] Tauri v2 Release derlemesi ve kriptografik imzalama başlatılıyor..." -ForegroundColor Cyan
    $localTmp = Join-Path $projectRoot ".tmp"
    New-Item -ItemType Directory -Path $localTmp -Force | Out-Null
    $prevTemp = $env:TEMP
    $prevTmp = $env:TMP
    $env:TEMP = $localTmp
    $env:TMP = $localTmp
    try {
        $noSignCfg = Join-Path $localTmp "tauri-no-sign.json"
        $utf8NoBomTmp = [System.Text.UTF8Encoding]::new($false)
        [System.IO.File]::WriteAllText($noSignCfg, '{"bundle":{"createUpdaterArtifacts":false}}', $utf8NoBomTmp)
        npx tauri build --config "$noSignCfg"
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[HATA] Tauri build başarısız oldu!" -ForegroundColor Red
            exit 1
        }
        if (Test-Path $nsisExe) {
            npx tauri signer sign -f "$keyPath" --password="" "$nsisExe"
            if ($LASTEXITCODE -ne 0) {
                Write-Host "[HATA] Kurulum paketi imzalanamadı!" -ForegroundColor Red
                exit 1
            }
        }
    } finally {
        $env:TEMP = $prevTemp
        $env:TMP = $prevTmp
        Remove-Item -Path $localTmp -Recurse -Force -ErrorAction SilentlyContinue
    }
} else {
    Write-Host "[BILGI] Derleme adımı (-SkipBuild) atlandı, mevcut release paketleri kullanılıyor." -ForegroundColor Yellow
}

if (!(Test-Path $nsisExe) -or !(Test-Path $nsisSig)) {
    Write-Host "[HATA] Kurulum paketi veya imza dosyası üretilemedi: $nsisExe" -ForegroundColor Red
    exit 1
}

# 4. Yerel Yayın Klasörlerini Hazırla
$updatesDir = Join-Path $projectRoot "releases\updates"
$publishDir = Join-Path $projectRoot "publish"
if (!(Test-Path $updatesDir)) { New-Item -ItemType Directory -Path $updatesDir -Force | Out-Null }
if (!(Test-Path $publishDir)) { New-Item -ItemType Directory -Path $publishDir -Force | Out-Null }

$localSetupName = "LD-Chat-Setup-v${version}.exe"
$destSetupExe = Join-Path $updatesDir $localSetupName
$destSetupSig = Join-Path $updatesDir "${localSetupName}.sig"
$destMsi = Join-Path $updatesDir "LD-Chat-${version}.msi"

Copy-Item -Path $nsisExe -Destination $destSetupExe -Force
Copy-Item -Path $nsisSig -Destination $destSetupSig -Force
if (Test-Path $msiFile) {
    Copy-Item -Path $msiFile -Destination $destMsi -Force
}

Copy-Item -Path $destSetupExe -Destination (Join-Path $publishDir $localSetupName) -Force

# 5. latest.json Manifestini Oluştur
$sigContent = (Get-Content -Raw $nsisSig).Trim()
$pubDate = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
$downloadUrl = "${BaseUrl}/${localSetupName}?v=${version}"

$latestManifest = [ordered]@{
    "version" = "v$version"
    "notes" = $Notes
    "pub_date" = $pubDate
    "platforms" = [ordered]@{
        "windows-x86_64" = [ordered]@{
            "signature" = $sigContent
            "url" = $downloadUrl
        }
    }
}

$latestJsonPath = Join-Path $updatesDir "latest.json"
$jsonString = $latestManifest | ConvertTo-Json -Depth 5
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
[System.IO.File]::WriteAllText($latestJsonPath, $jsonString, $utf8NoBom)
[System.IO.File]::WriteAllText((Join-Path $publishDir "latest.json"), $jsonString, $utf8NoBom)

Write-Host "[2/4] Yerel OTA paketleri ve manifest başarıyla oluşturuldu:" -ForegroundColor Green
Write-Host "      - Setup    : $destSetupExe" -ForegroundColor White
Write-Host "      - Signature: $destSetupSig" -ForegroundColor White
Write-Host "      - Manifest : $latestJsonPath" -ForegroundColor White

# 6. Sunucu Bağlantı Kontrolü ve Dağıtım
Write-Host "[3/4] Sunucu bağlantı durumu kontrol ediliyor ($ServerHost)..." -ForegroundColor Cyan

$isServerReachable = $false
try {
    $pingResult = & ssh -i "$SshKey" -o ConnectTimeout=3 -o BatchMode=yes -o StrictHostKeyChecking=no root@$ServerHost "echo PONG" 2>$null
    if ($pingResult -match "PONG") {
        $isServerReachable = $true
    }
} catch {
    $isServerReachable = $false
}

if ($isServerReachable) {
    Write-Host "[BILGI] Sunucu aktif! Dosyalar SCP ile sunucuya yükleniyor..." -ForegroundColor Green
    & ssh -i "$SshKey" -o StrictHostKeyChecking=no root@$ServerHost "mkdir -p $RemoteUpdateDir $RemoteAppsDir"
    # Upload the installer under temporary names first, then atomically rename.
    # Uploading straight to the final name let the CDN cache a half-written
    # installer, which produced "signature verification failed" on clients.
    $remoteExeTmp = "$RemoteUpdateDir/.upload-$localSetupName"
    $remoteSigTmp = "$RemoteUpdateDir/.upload-$localSetupName.sig"
    & scp -i "$SshKey" -o StrictHostKeyChecking=no "$destSetupExe" "root@${ServerHost}:${remoteExeTmp}"
    $exeScpOk = ($LASTEXITCODE -eq 0)
    & scp -i "$SshKey" -o StrictHostKeyChecking=no "$destSetupSig" "root@${ServerHost}:${remoteSigTmp}"
    $sigScpOk = ($LASTEXITCODE -eq 0)
    if ($exeScpOk -and $sigScpOk) {
        & ssh -i "$SshKey" -o StrictHostKeyChecking=no root@$ServerHost "mv -f '$remoteExeTmp' '$RemoteUpdateDir/$localSetupName' && mv -f '$remoteSigTmp' '$RemoteUpdateDir/$localSetupName.sig'"
        $renameOk = ($LASTEXITCODE -eq 0)
    } else { $renameOk = $false }
    & scp -i "$SshKey" -o StrictHostKeyChecking=no "$latestJsonPath" "root@${ServerHost}:${RemoteUpdateDir}/latest.json"
    $otaOk = ($renameOk -and ($LASTEXITCODE -eq 0))

    $appsArgs = @("$destSetupExe")
    if (Test-Path $destMsi) { $appsArgs += $destMsi }
    & scp -i "$SshKey" -o StrictHostKeyChecking=no @appsArgs "root@${ServerHost}:${RemoteAppsDir}/"
    $appsOk = ($LASTEXITCODE -eq 0)

    if ($otaOk -and $appsOk) {
        Write-Host ""
        Write-Host "==========================================================" -ForegroundColor Green
        Write-Host "   OTA GUNCELLEMESI SUNUCUYA BASARIYLA YAYINLANDI!        " -ForegroundColor Green
        Write-Host "==========================================================" -ForegroundColor Green
        Write-Host "Manifest URL: ${BaseUrl}/latest.json" -ForegroundColor Cyan
        Write-Host "İndirme URL : $downloadUrl" -ForegroundColor Cyan
        Write-Host ""
    } else {
        Write-Host "[UYARI] SCP kopyalama sırasında bir hata oluştu." -ForegroundColor Yellow
    }
} else {
    Write-Host ""
    Write-Host "----------------------------------------------------------" -ForegroundColor Yellow
    Write-Host "[BİLGİ] Sunucuya şu anda SSH ile ulaşılamadı ($ServerHost)." -ForegroundColor Yellow
    Write-Host "Tüm imzalı güncelleme dosyaları ve 'latest.json' manifesti" -ForegroundColor White
    Write-Host "yerel 'releases/updates/' klasöründe başarıyla hazırlandı." -ForegroundColor White
    Write-Host "Sunucunuz hazır olduğunda 'publish.bat' çalıştırarak" -ForegroundColor White
    Write-Host "tek tıkla yayına alabilirsiniz!" -ForegroundColor Green
    Write-Host "----------------------------------------------------------" -ForegroundColor Yellow
}
