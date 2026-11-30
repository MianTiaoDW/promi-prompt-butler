param(
  [ValidatePattern('^[a-p]{32}$')]
  [string]$ExtensionId = "kacphaiefjcgokdfakpjdpjplfpnkpai",
  [string]$InstallDirectory = (Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::CommonDocuments)) ("PromptButler\NativeHost\" + [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value))
)

$ErrorActionPreference = "Stop"

$hostName = "com.promptbutler.window"
$projectRoot = Split-Path -Parent $PSScriptRoot
$publishDirectory = Join-Path $env:TEMP ("prompt-butler-native-host-" + [guid]::NewGuid().ToString("N"))
$hostExecutable = Join-Path $installDirectory "PromptButler.TopMostHost.exe"
$hostManifest = Join-Path $installDirectory "$hostName.json"

try {
  New-Item -ItemType Directory -Path $publishDirectory -Force | Out-Null
  $compilerCandidates = @(
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
  )
  $compilerPath = $compilerCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  if (-not $compilerPath) {
    throw 'Windows .NET Framework 4.x is required to install the window pin host.'
  }
  & $compilerPath /nologo /utf8output /target:exe /platform:anycpu `
    "/out:$publishDirectory\PromptButler.TopMostHost.exe" `
    /reference:System.Web.Extensions.dll `
    /reference:System.Drawing.dll `
    /reference:System.Windows.Forms.dll `
    /reference:Microsoft.VisualBasic.dll `
    (Join-Path $projectRoot 'native\PromptButler.TopMostHost\FrameworkHost.cs')

  if ($LASTEXITCODE -ne 0) {
    throw "Failed to build the window pin host."
  }

  New-Item -ItemType Directory -Path $installDirectory -Force | Out-Null
  $copied = $false
  for ($attempt = 1; $attempt -le 5; $attempt++) {
    try {
      Copy-Item -LiteralPath (Join-Path $publishDirectory "PromptButler.TopMostHost.exe") -Destination $hostExecutable -Force
      $copied = $true
      break
    } catch {
      Get-Process -Name "PromptButler.TopMostHost" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
      Start-Sleep -Milliseconds 260
    }
  }
  if (-not $copied) {
    throw "Cannot overwrite PromptButler.TopMostHost.exe (in use). Close Chrome/Edge and retry."
  }

  $origin = "chrome-extension://$ExtensionId/"
  $origins = New-Object System.Collections.Generic.List[string]
  if (Test-Path -LiteralPath $hostManifest) {
    try {
      $prev = [System.IO.File]::ReadAllText($hostManifest, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
      if ($prev -and $prev.allowed_origins) {
        foreach ($item in $prev.allowed_origins) {
          if ($item -and -not $origins.Contains([string]$item)) { $origins.Add([string]$item) }
        }
      }
    } catch {}
  }
  if (-not $origins.Contains($origin)) { $origins.Add($origin) }

  $manifest = [ordered]@{
    name = $hostName
    description = "Promi local window pin & inspiration sync helper"
    path = $hostExecutable
    type = "stdio"
    allowed_origins = @($origins.ToArray())
  }
  $utf8WithoutBom = New-Object System.Text.UTF8Encoding($false)
  [System.IO.File]::WriteAllText(
    $hostManifest,
    ($manifest | ConvertTo-Json -Depth 3),
    $utf8WithoutBom
  )

  $regSubKeys = @(
    "Software\Google\Chrome\NativeMessagingHosts\$hostName",
    "Software\Microsoft\Edge\NativeMessagingHosts\$hostName",
    "Software\Chromium\NativeMessagingHosts\$hostName",
    "Software\BraveSoftware\Brave-Browser\NativeMessagingHosts\$hostName"
  )
  $views = @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)
  foreach ($view in $views) {
    $baseKey = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $view)
    try {
      foreach ($subKey in $regSubKeys) {
        $rk = $baseKey.CreateSubKey($subKey)
        if ($null -ne $rk) {
          try {
            $rk.SetValue("", $hostManifest, [Microsoft.Win32.RegistryValueKind]::String)
          } finally {
            $rk.Dispose()
          }
        }
      }
    } finally {
      $baseKey.Dispose()
    }
  }

  Write-Host "Prompt Butler window pin host installed."
  Write-Host "Allowed extension ID: $ExtensionId"
  Write-Host "Reload the extension before testing."
}
finally {
  Remove-Item -LiteralPath $publishDirectory -Recurse -Force -ErrorAction SilentlyContinue
}
