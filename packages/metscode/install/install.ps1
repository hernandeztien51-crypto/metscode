# Metscode one-line installer for Windows (PowerShell).
#   From the folder that holds the binaries:  powershell -ExecutionPolicy Bypass -File install.ps1
#   From GitHub:  irm https://raw.githubusercontent.com/hernandeztien51-crypto/metscode/main/install.ps1 | iex
# Installs metscode.exe to %LOCALAPPDATA%\Metscode\bin and adds that folder to your user PATH.
$ErrorActionPreference = "Stop"
$name = "metscode-windows-x64.exe.gz"
$repo = if ($env:METSCODE_REPO) { $env:METSCODE_REPO } else { "hernandeztien51-crypto/metscode" }
$download = if ($env:METSCODE_DOWNLOAD) { $env:METSCODE_DOWNLOAD } else { "https://github.com/$repo/releases/latest/download" }
$bin = if ($env:METSCODE_BIN) { $env:METSCODE_BIN } else { Join-Path $env:LOCALAPPDATA "Metscode\bin" }
$here = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("metscode-" + [guid]::NewGuid())
New-Item -ItemType Directory -Force -Path $tmp, $bin | Out-Null
$gz = Join-Path $tmp $name
if (Test-Path (Join-Path $here $name)) { Copy-Item (Join-Path $here $name) $gz }
else {
  Write-Host "Downloading $name ..."
  try { Invoke-WebRequest ($download.TrimEnd('/') + "/" + $name) -OutFile $gz -UseBasicParsing }
  catch {
    # A private repo needs a signed-in GitHub CLI.
    if (Get-Command gh -ErrorAction SilentlyContinue) { gh release download -R $repo -p $name -D $tmp --clobber }
    if (-not (Test-Path $gz)) { throw "Couldn't download $name from $download. If the repo is private, run 'gh auth login' first." }
  }
  try {
    $sums = (Invoke-WebRequest ($download.TrimEnd('/') + "/SHA256SUMS") -UseBasicParsing).Content
    if ($sums -is [byte[]]) { $sums = [Text.Encoding]::UTF8.GetString($sums) }
    $want = ($sums -split "`n" | Where-Object { $_ -match [regex]::Escape($name) } | Select-Object -First 1) -split "\s+" | Select-Object -First 1
    if ($want) {
      $got = (Get-FileHash $gz -Algorithm SHA256).Hash.ToLower()
      if ($got -ne $want.ToLower()) { throw "Checksum mismatch for $name; not installing." }
      Write-Host "Checksum OK"
    }
  } catch { if ($_.Exception.Message -like "Checksum mismatch*") { throw } }
}
$in = [IO.File]::OpenRead($gz); $out = [IO.File]::Create((Join-Path $bin "metscode.exe"))
$z = New-Object IO.Compression.GZipStream($in, [IO.Compression.CompressionMode]::Decompress); $z.CopyTo($out); $z.Close(); $out.Close(); $in.Close()
Remove-Item -Recurse -Force $tmp
$path = [Environment]::GetEnvironmentVariable("Path", "User")
if (-not ($path -split ";" | Where-Object { $_ -eq $bin })) { [Environment]::SetEnvironmentVariable("Path", "$path;$bin", "User"); Write-Host "Added $bin to your PATH (open a new terminal)." }
Write-Host "Installed Metscode. Start with: metscode"
