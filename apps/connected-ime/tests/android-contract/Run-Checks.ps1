param(
    [string]$JavaHome,
    [string]$AndroidJar,
    [string]$ConscryptJar
)
$ErrorActionPreference = 'Stop'
$taskRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
if (-not $JavaHome) {
    $taskJdks = @(Get-ChildItem -LiteralPath (Join-Path $taskRoot '.tools\java') -Directory -ErrorAction SilentlyContinue)
    if ($taskJdks.Count -gt 0) { $JavaHome = $taskJdks[0].FullName }
    elseif ($env:JAVA_HOME) { $JavaHome = $env:JAVA_HOME }
    else { throw 'Provide -JavaHome pointing to JDK 17 or later.' }
}
if (-not $AndroidJar) {
    $AndroidJar = Join-Path $taskRoot '.tools\android-sdk\platforms\android-36\android.jar'
}
$taskJavac = Join-Path $JavaHome 'bin\javac.exe'
$taskJava = Join-Path $JavaHome 'bin\java.exe'
if (-not $ConscryptJar) { $ConscryptJar = Join-Path $taskRoot '.tools\conscrypt\conscrypt-android-2.7.0-classes.jar' }
foreach ($taskRequired in @($taskJavac, $taskJava, $AndroidJar, $ConscryptJar)) {
    if (-not (Test-Path -LiteralPath $taskRequired -PathType Leaf)) { throw "Missing prerequisite: $taskRequired" }
}
$taskSourceDir = Join-Path $taskRoot 'android\app\src\main\java\com\yuyan\bridge'
$taskSources = @(Get-ChildItem -LiteralPath $taskSourceDir -Filter '*.java' | Sort-Object Name | ForEach-Object FullName)
if ($taskSources.Count -ne 6) { throw 'Expected the six production bridge source files.' }
$taskOutput = Join-Path $PSScriptRoot '.build'
$taskResults = Join-Path $PSScriptRoot 'results'
New-Item -ItemType Directory -Path $taskOutput -Force | Out-Null
New-Item -ItemType Directory -Path $taskResults -Force | Out-Null
$taskLog = Join-Path $taskResults 'last-run.log'
@(
    'Android bridge reproducible JVM contract checks',
    ('Run UTC: ' + [DateTimeOffset]::UtcNow.ToString('o')),
    ('JDK: ' + $JavaHome),
    ('Android compile/link stubs: ' + $AndroidJar),
    ('Conscrypt compile/link classes: ' + $ConscryptJar),
    'Java release: 17',
    'Android runtime/API behavior: NOT TESTED',
    'Test double: android.util.Base64 uses JDK URL-safe Base64 for pairing only',
    'Production source SHA256:'
) | Set-Content -LiteralPath $taskLog -Encoding utf8
foreach ($taskSource in $taskSources) {
    $taskHash = Get-FileHash -LiteralPath $taskSource -Algorithm SHA256
    ($taskHash.Hash + '  ' + [IO.Path]::GetFileName($taskSource)) | Add-Content -LiteralPath $taskLog -Encoding utf8
}
$taskStub = Join-Path $PSScriptRoot 'stubs\android\util\Base64.java'
$taskCompile = @(& $taskJavac '--release' '17' '-encoding' 'UTF-8' '-cp' "$AndroidJar;$ConscryptJar" '-d' $taskOutput @taskSources (Join-Path $PSScriptRoot 'BridgeContractChecks.java') $taskStub 2>&1)
$taskCompileExit = $LASTEXITCODE
$taskCompile | ForEach-Object { $_.ToString() } | Add-Content -LiteralPath $taskLog -Encoding utf8
if ($taskCompileExit -ne 0) { throw "Java compilation failed. See $taskLog" }
'JAVA_COMPILE=PASS' | Add-Content -LiteralPath $taskLog -Encoding utf8
$taskRun = @(& $taskJava '-cp' "$taskOutput;$AndroidJar;$ConscryptJar" 'com.yuyan.bridge.BridgeContractChecks' 2>&1)
$taskRunExit = $LASTEXITCODE
$taskRun | ForEach-Object { $_.ToString() } | Tee-Object -FilePath $taskLog -Append
if ($taskRunExit -ne 0) { throw "Contract checks failed. See $taskLog" }
if (-not ($taskRun -match '^BRIDGE_STATIC_CHECKS_PASSED=\d+$')) { throw 'Missing explicit successful contract-check result.' }
Write-Output "Result log: $taskLog"
