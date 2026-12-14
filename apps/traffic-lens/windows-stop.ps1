$ErrorActionPreference = 'Stop'
$request = Join-Path $PSScriptRoot 'data\stop.request'
Set-Content -LiteralPath $request -Value 'stop' -Encoding ascii
