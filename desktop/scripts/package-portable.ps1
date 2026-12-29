$ErrorActionPreference = 'Stop'

$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..\..')
$DesktopDir = Join-Path $RepoRoot 'desktop'
$ReleaseDir = Join-Path $DesktopDir 'src-tauri\target\release'
$DistDir = Join-Path $RepoRoot 'dist-release'

New-Item -ItemType Directory -Force -Path $DistDir | Out-Null

$ExePath = Join-Path $ReleaseDir 'liuxia-desktop.exe'
if (-not (Test-Path $ExePath)) {
    throw "未找到 release 可执行文件：$ExePath，请先运行 tauri build"
}

# 1. Copy NSIS installer if present
$NsisDir = Join-Path $ReleaseDir 'bundle\nsis'
$NsisExe = Get-ChildItem -Path $NsisDir -Filter '*-setup.exe' -ErrorAction SilentlyContinue | Select-Object -First 1
if ($NsisExe) {
    $SetupOut = Join-Path $DistDir 'liuxia-desktop-v1.0.0-x64-setup.exe'
    Copy-Item -Force -Path $NsisExe.FullName -Destination $SetupOut
    $SetupHash = (Get-FileHash -Algorithm SHA256 $SetupOut).Hash.ToLower()
    $SetupBytes = (Get-Item $SetupOut).Length
    Write-Output "SETUP_EXE=$SetupOut"
    Write-Output "SETUP_BYTES=$SetupBytes"
    Write-Output "SETUP_SHA256=$SetupHash"
}

# 2. Build zero-registry portable ZIP with portable.flag
$StageDir = Join-Path $DistDir '_portable_stage'
if (Test-Path $StageDir) { Remove-Item -Recurse -Force $StageDir }
New-Item -ItemType Directory -Force -Path $StageDir | Out-Null

Copy-Item -Path $ExePath -Destination (Join-Path $StageDir 'liuxia-desktop.exe')
New-Item -ItemType File -Force -Path (Join-Path $StageDir 'portable.flag') | Out-Null

$ReadmeText = @"
流匣桌面端（LiuXia Desktop）v1.0.0 绿色便携版
================================================

1. 直接双击 liuxia-desktop.exe 即可使用，无需安装、不写系统注册表。
2. 同目录下存在 portable.flag，所有配置与设备信任证书均保存在本目录 data/ 文件夹内，不占用 C 盘。
3. 建议在「设置护盘」中将接收保存目录指向非系统数据盘（如 D:\流匣接收），享受 4 MB 顺序直写与固态硬盘零临时副本保护。
4. 默认关闭窗口时收起至右下角系统托盘并销毁界面（仅占约 10 MB 内存）；如需完全退出，请右键托盘图标选择「退出流匣」。
5. 开源主页与版本发布：https://github.com/hyfbba/liuxia
"@
[System.IO.File]::WriteAllText((Join-Path $StageDir '使用说明.txt'), $ReadmeText, [System.Text.UTF8Encoding]::new($false))

$ZipOut = Join-Path $DistDir 'liuxia-desktop-v1.0.0-x64-portable.zip'
if (Test-Path $ZipOut) { Remove-Item -Force $ZipOut }
Compress-Archive -Path (Join-Path $StageDir '*') -DestinationPath $ZipOut -CompressionLevel Optimal
Remove-Item -Recurse -Force $StageDir

$ZipHash = (Get-FileHash -Algorithm SHA256 $ZipOut).Hash.ToLower()
$ZipBytes = (Get-Item $ZipOut).Length
Write-Output "PORTABLE_ZIP=$ZipOut"
Write-Output "PORTABLE_BYTES=$ZipBytes"
Write-Output "PORTABLE_SHA256=$ZipHash"
