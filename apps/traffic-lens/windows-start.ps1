param([switch]$Background)
$ErrorActionPreference = 'Stop'
$appRoot = $PSScriptRoot
$settings = Get-Content -LiteralPath (Join-Path $appRoot 'windows-settings.json') -Raw | ConvertFrom-Json
$baseUrl = 'http://127.0.0.1:' + $settings.port
function Test-TrafficHost {
    try { return (Invoke-RestMethod -Uri ($baseUrl + '/api/health') -TimeoutSec 2).ok -eq $true } catch { return $false }
}
if (-not (Test-TrafficHost)) {
    $nodePath = Join-Path $appRoot 'runtime\node.exe'
    $hostScript = Join-Path $appRoot 'windows-host.mjs'
    Start-Process -FilePath $nodePath -ArgumentList @('"' + $hostScript + '"') -WorkingDirectory $appRoot -WindowStyle Hidden
    for ($attempt = 0; $attempt -lt 30; $attempt++) {
        Start-Sleep -Milliseconds 500
        if (Test-TrafficHost) { break }
    }
}
if (-not (Test-TrafficHost)) { throw '流量账本未启动，请查看程序 data 文件夹中的 background.log。' }
if (-not $Background) {
    $desktopApp = Join-Path $appRoot 'TrafficLens.exe'
    if (-not (Test-Path -LiteralPath $desktopApp)) { throw '缺少独立桌面程序 TrafficLens.exe，请重新安装桌面版本。' }
    Start-Process -FilePath $desktopApp -WorkingDirectory $appRoot -WindowStyle Normal
}
