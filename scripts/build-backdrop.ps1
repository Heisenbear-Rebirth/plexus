$ErrorActionPreference = 'Stop'
# Builds native\plexus-backdrop.exe, the island's Liquid Glass screen reader,
# with the C# compiler that ships with Windows. Nothing is installed; the
# compiler's temporary files stay inside the project.
$projectRoot = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$compilerPath = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path -LiteralPath $compilerPath)) { throw 'Existing Windows .NET Framework C# compiler not found. No installation was attempted.' }
$temporaryPath = Join-Path $projectRoot 'verification\runtime-temp'
[void][System.IO.Directory]::CreateDirectory($temporaryPath)
$output = Join-Path $projectRoot 'native\plexus-backdrop.exe'
$savedTemp = $env:TEMP; $savedTmp = $env:TMP
try {
  $env:TEMP = $temporaryPath; $env:TMP = $temporaryPath
  & $compilerPath /nologo /optimize+ /unsafe /target:exe /platform:x64 ('/out:' + $output) (Join-Path $projectRoot 'native\PlexusBackdrop.cs')
  if ($LASTEXITCODE -ne 0) { throw 'Backdrop reader compilation failed.' }
} finally { $env:TEMP = $savedTemp; $env:TMP = $savedTmp }
Get-Item -LiteralPath $output | Select-Object FullName,Length
