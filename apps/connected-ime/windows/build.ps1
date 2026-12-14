param([switch]$Test, [switch]$Preview)
$ErrorActionPreference = 'Stop'
$projectDir = $PSScriptRoot
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compiler)) { throw '.NET Framework 4.8 compiler was not found.' }
$outputDir = Join-Path $projectDir 'bin'
New-Item -ItemType Directory -Path $outputDir -Force | Out-Null
$shared = @((Join-Path $projectDir 'Protocol.cs'), (Join-Path $projectDir 'Identity.cs'), (Join-Path $projectDir 'SyncServer.cs'), (Join-Path $projectDir 'ClipboardPolicy.cs'), (Join-Path $projectDir 'RelayConfig.cs'), (Join-Path $projectDir 'RelayTransport.cs'))
$refs = @('/r:System.dll', '/r:System.Core.dll', '/r:System.Security.dll', '/r:System.Web.Extensions.dll')
& $compiler /nologo /optimize+ /warn:4 /target:winexe /platform:anycpu "/out:$outputDir\CustomImeBridge.exe" @refs /r:System.Drawing.dll /r:System.Windows.Forms.dll @shared (Join-Path $projectDir 'Program.cs')
if ($LASTEXITCODE -ne 0) { throw 'Windows application compilation failed.' }
& $compiler /nologo /optimize+ /warn:4 /target:exe /platform:anycpu "/out:$outputDir\BridgeSelfTest.exe" @refs @shared (Join-Path $projectDir 'SelfTest.cs') (Join-Path $projectDir 'RelaySelfTests.cs')
if ($LASTEXITCODE -ne 0) { throw 'Self-test compilation failed.' }
Write-Output "Built: $outputDir\CustomImeBridge.exe"
if ($Test) {
    $logDir = Join-Path $projectDir 'tests'
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    & (Join-Path $outputDir 'BridgeSelfTest.exe') 2>&1 | Tee-Object -FilePath (Join-Path $logDir 'self-test.log')
    if ($LASTEXITCODE -ne 0) { throw 'Loopback TLS self-test failed; see tests/self-test.log.' }
}
if ($Preview) {
    $logDir = Join-Path $projectDir 'tests'
    New-Item -ItemType Directory -Path $logDir -Force | Out-Null
    & $compiler /nologo /optimize+ /warn:4 /target:exe /main:CustomImeBridge.UiPreview "/out:$outputDir\BridgeUiPreview.exe" @refs /r:System.Drawing.dll /r:System.Windows.Forms.dll @shared (Join-Path $projectDir 'Program.cs') (Join-Path $projectDir 'UiPreview.cs')
    if ($LASTEXITCODE -ne 0) { throw 'UI preview compilation failed.' }
    & (Join-Path $outputDir 'BridgeUiPreview.exe') (Join-Path $logDir 'ui-preview.png')
    if ($LASTEXITCODE -ne 0) { throw 'UI preview rendering failed.' }
}
