param([string]$JavaHome, [string]$ConscryptJar)
$ErrorActionPreference = 'Stop'
$taskRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
if (-not $JavaHome) {
    $taskJdks = @(Get-ChildItem -LiteralPath (Join-Path $taskRoot '.tools\java') -Directory -ErrorAction SilentlyContinue)
    if ($taskJdks.Count -gt 0) { $JavaHome = $taskJdks[0].FullName }
    elseif ($env:JAVA_HOME) { $JavaHome = $env:JAVA_HOME }
    else { throw 'Provide -JavaHome for JDK 17 or later.' }
}
if (-not $ConscryptJar) { $ConscryptJar = Join-Path $taskRoot '.downloads\conscrypt\conscrypt-openjdk-uber-2.7.0.jar' }
foreach ($taskRequired in @((Join-Path $JavaHome 'bin\javac.exe'), (Join-Path $JavaHome 'bin\java.exe'), (Join-Path $JavaHome 'bin\keytool.exe'), $ConscryptJar)) {
    if (-not (Test-Path -LiteralPath $taskRequired)) { throw "Missing prerequisite: $taskRequired" }
}
$taskExpectedHash = 'A82C2EFE7D75DF6CB077CB72A3CBD9BB437FB9624D62B469013F10114B0CFFA4'
$taskActualHash = (Get-FileHash -LiteralPath $ConscryptJar -Algorithm SHA256).Hash
if ($taskActualHash -ne $taskExpectedHash) { throw 'Conscrypt 2.7.0 artifact SHA256 mismatch.' }
$taskOutput = Join-Path $PSScriptRoot '.build\nested'
$taskFixtures = Join-Path $taskOutput ('fixture-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $taskFixtures -Force | Out-Null
$taskResults = Join-Path $PSScriptRoot 'results'
New-Item -ItemType Directory -Path $taskResults -Force | Out-Null
$taskLog = Join-Path $taskResults 'nested-tls-last-run.log'
@('Real JVM nested TLS loopback checks', ('Run UTC: ' + [DateTimeOffset]::UtcNow.ToString('o')),
    ('Conscrypt 2.7.0 SHA256: ' + $taskActualHash),
    'Production API pattern: local Conscrypt.newProvider + setUseEngineSocket(factory,true)',
    'Fixtures: isolated temporary test certificates; no real pairing secrets or OS clipboard',
    'Android runtime and public-network deployment: NOT TESTED') | Set-Content -LiteralPath $taskLog -Encoding utf8
$previousTestPass = $env:IME_EPHEMERAL_STORE_PASS
try {
$env:IME_EPHEMERAL_STORE_PASS = [Guid]::NewGuid().ToString('N')
foreach ($taskName in @('relay', 'pc')) {
    $taskKeyStore = Join-Path $taskFixtures ($taskName + '.p12')
    $taskKeyResult = @(& (Join-Path $JavaHome 'bin\keytool.exe') '-genkeypair' '-alias' 'test' '-keyalg' 'RSA' '-keysize' '2048' '-validity' '2' '-dname' "CN=$taskName-loopback-test" '-storetype' 'PKCS12' '-storepass:env' 'IME_EPHEMERAL_STORE_PASS' '-keypass:env' 'IME_EPHEMERAL_STORE_PASS' '-keystore' $taskKeyStore '-noprompt' 2>&1)
    if ($LASTEXITCODE -ne 0) { throw 'Failed generating isolated test certificate.' }
}
$taskPrelude = Join-Path $taskRoot 'android\app\src\main\java\com\yuyan\bridge\RelayPrelude.java'
$taskCompile = @(& (Join-Path $JavaHome 'bin\javac.exe') '--release' '17' '-encoding' 'UTF-8' '-cp' $ConscryptJar '-d' $taskOutput $taskPrelude (Join-Path $PSScriptRoot 'NestedTlsChecks.java') 2>&1)
$taskCompileExit = $LASTEXITCODE
$taskCompile | ForEach-Object { $_.ToString() } | Add-Content -LiteralPath $taskLog -Encoding utf8
if ($taskCompileExit -ne 0) { throw "Nested test compilation failed: $taskLog" }
$taskRun = @(& (Join-Path $JavaHome 'bin\java.exe') '-cp' "$taskOutput;$ConscryptJar" 'com.yuyan.bridge.NestedTlsChecks' (Join-Path $taskFixtures 'relay.p12') (Join-Path $taskFixtures 'pc.p12') 2>&1)
$taskRunExit = $LASTEXITCODE
$taskRun | ForEach-Object { $_.ToString() } | Tee-Object -FilePath $taskLog -Append
if ($taskRunExit -ne 0 -or -not ($taskRun -match '^NESTED_TLS_CHECKS_PASSED=\d+$')) { throw "Nested TLS checks failed: $taskLog" }
Write-Output "Result log: $taskLog"

} finally {
    $env:IME_EPHEMERAL_STORE_PASS = $previousTestPass
}
