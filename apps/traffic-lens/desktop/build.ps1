$ErrorActionPreference = 'Stop'
$framework = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$csc = Join-Path $framework 'csc.exe'
$sourceDir = $PSScriptRoot
$output = Join-Path (Split-Path $sourceDir -Parent) 'TrafficLens.exe'
$arguments = @('/nologo','/target:winexe','/platform:x64','/optimize+','/utf8output','/langversion:5',('/out:'+$output),('/win32manifest:'+(Join-Path $sourceDir 'app.manifest')))
foreach($assembly in @('System.dll','System.Core.dll','System.Security.dll','System.Windows.Forms.dll','System.Drawing.dll','System.Net.Http.dll','System.Web.Extensions.dll','System.Windows.Forms.DataVisualization.dll')) { $arguments += '/reference:'+(Join-Path $framework $assembly) }
if(Test-Path -LiteralPath (Join-Path $sourceDir 'app.ico')) { $arguments += '/win32icon:'+(Join-Path $sourceDir 'app.ico') }
$arguments += @(Get-ChildItem -LiteralPath $sourceDir -Filter '*.cs' | ForEach-Object {$_.FullName})
& $csc @arguments
if($LASTEXITCODE -ne 0) { throw '编译未成功。' }
Write-Output $output
