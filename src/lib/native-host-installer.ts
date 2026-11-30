import { strToU8, zipSync } from "fflate";
import frameworkHostSource from "../../native/PromptButler.TopMostHost/FrameworkHost.cs?raw";

const DEFAULT_FALLBACK_EXTENSION_ID = "kacphaiefjcgokdfakpjdpjplfpnkpai";

function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function wrapLines(value: string, width = 100): string[] {
  const lines: string[] = [];
  for (let i = 0; i < value.length; i += width) {
    lines.push(value.slice(i, i + width));
  }
  return lines;
}

export function buildSelfContainedNativeHostCmd(extensionId: string): string {
  const safeExtensionId = /^[a-p]{32}$/.test(extensionId) ? extensionId : DEFAULT_FALLBACK_EXTENSION_ID;
  const sourceB64Lines = wrapLines(utf8ToBase64(frameworkHostSource), 100);

  // Pure ASCII .cmd + embedded PowerShell so Chinese Windows GBK/UTF-8 codepages never mangle scripts.
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    "$cmdPath = $env:PROMI_INSTALLER_CMD",
    "$extId = $env:PROMI_EXTENSION_ID",
    "if (-not $cmdPath -or -not (Test-Path -LiteralPath $cmdPath)) { throw 'Installer script path not found.' }",
    "if ($extId -notmatch '^[a-p]{32}$') { throw ('Invalid Extension ID: ' + $extId) }",
    "$rawLines = Get-Content -LiteralPath $cmdPath",
    "$start = [Array]::IndexOf($rawLines, '::PROMI_HOST_SOURCE_BASE64_BEGIN')",
    "$end = [Array]::IndexOf($rawLines, '::PROMI_HOST_SOURCE_BASE64_END')",
    "if ($start -lt 0 -or $end -le $start) { throw 'Embedded source payload is corrupted.' }",
    "$b64 = (($rawLines[($start + 1)..($end - 1)] | ForEach-Object { $_ -replace '^::', '' }) -join '')",
    "$csBytes = [Convert]::FromBase64String($b64)",
    "$hostName = 'com.promptbutler.window'",
    "$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "$installDir = if ($env:PROMI_INSTALL_DIR_OVERRIDE) { $env:PROMI_INSTALL_DIR_OVERRIDE } else { Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::CommonDocuments)) ('PromptButler\\NativeHost\\' + $sid) }",
    "$tmpDir = Join-Path $env:TEMP ('promi-host-install-' + [guid]::NewGuid().ToString('N'))",
    "$hostExe = Join-Path $installDir 'PromptButler.TopMostHost.exe'",
    "$hostManifest = Join-Path $installDir ($hostName + '.json')",
    "try {",
    "  New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null",
    "  $csFile = Join-Path $tmpDir 'FrameworkHost.cs'",
    "  [System.IO.File]::WriteAllBytes($csFile, $csBytes)",
    "  $csc = Join-Path $env:WINDIR 'Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'",
    "  if (-not (Test-Path -LiteralPath $csc)) { throw 'Windows .NET Framework 4.x is required.' }",
    "  & $csc /nologo /target:exe /platform:x64 (\"/out:\" + (Join-Path $tmpDir 'PromptButler.TopMostHost.exe')) /reference:System.Web.Extensions.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll /reference:Microsoft.VisualBasic.dll $csFile",
    "  if ($LASTEXITCODE -ne 0) { throw 'Failed to compile Promi native helper.' }",
    "  New-Item -ItemType Directory -Path $installDir -Force | Out-Null",
    "  Copy-Item -LiteralPath (Join-Path $tmpDir 'PromptButler.TopMostHost.exe') -Destination $hostExe -Force",
    "  $manifest = [ordered]@{ name = $hostName; description = 'Promi local window pin & inspiration sync helper'; path = $hostExe; type = 'stdio'; allowed_origins = @('chrome-extension://' + $extId + '/') }",
    "  $utf8 = New-Object System.Text.UTF8Encoding($false)",
    "  [System.IO.File]::WriteAllText($hostManifest, ($manifest | ConvertTo-Json -Depth 3), $utf8)",
    "  if (-not $env:PROMI_SKIP_REGISTRY) {",
    "    $regSubKeys = if ($env:PROMI_REG_SUBKEY_OVERRIDE) { @($env:PROMI_REG_SUBKEY_OVERRIDE) } else { @('Software\\Google\\Chrome\\NativeMessagingHosts\\' + $hostName, 'Software\\Microsoft\\Edge\\NativeMessagingHosts\\' + $hostName) }",
    "    foreach ($subKey in $regSubKeys) {",
    "      $rk = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($subKey)",
    "      if ($null -eq $rk) { throw ('Failed to create registry key: HKCU\\' + $subKey) }",
    "      try { $rk.SetValue('', $hostManifest, [Microsoft.Win32.RegistryValueKind]::String) } finally { $rk.Dispose() }",
    "    }",
    "  }",
    "  Write-Host ''",
    "  Write-Host '[OK] Promi local helper installed successfully!' -ForegroundColor Green",
    "  Write-Host ('Extension ID: ' + $extId)",
    "  Write-Host ('Installed to: ' + $hostExe)",
    "  Write-Host 'Return to Promi and click Re-check (or reload the extension).' -ForegroundColor Cyan",
    "} finally {",
    "  Remove-Item -LiteralPath $tmpDir -Recurse -Force -ErrorAction SilentlyContinue",
    "}"
  ].join("\n");

  const psB64Lines = wrapLines(utf8ToBase64(psScript), 100);

  return [
    "@echo off",
    "setlocal",
    "title Promi Local Helper Installer",
    "echo ========================================================",
    "echo   Promi Local Helper Installer (Pin + Inspiration Sync)",
    `echo   Bound Extension ID: ${safeExtensionId}`,
    "echo ========================================================",
    "echo.",
    `set "PROMI_EXTENSION_ID=${safeExtensionId}"`,
    "set \"PROMI_INSTALLER_CMD=%~f0\"",
    "powershell.exe -NoProfile -ExecutionPolicy Bypass -Command \"$l=Get-Content -LiteralPath $env:PROMI_INSTALLER_CMD;$a=[Array]::IndexOf($l,'::PROMI_PS_BEGIN');$b=[Array]::IndexOf($l,'::PROMI_PS_END');$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String((($l[($a+1)..($b-1)]|ForEach-Object{$_ -replace '^::',''})-join'')));Invoke-Expression $s\"",
    "if errorlevel 1 (",
    "  echo.",
    "  echo [ERROR] Installation failed. Please check the message above.",
    ")",
    "echo.",
    "if not defined PROMI_NO_PAUSE pause",
    "exit /b %errorlevel%",
    "::PROMI_PS_BEGIN",
    ...psB64Lines.map((line) => `::${line}`),
    "::PROMI_PS_END",
    "::PROMI_HOST_SOURCE_BASE64_BEGIN",
    ...sourceB64Lines.map((line) => `::${line}`),
    "::PROMI_HOST_SOURCE_BASE64_END",
    ""
  ].join("\r\n");
}

export function buildSelfContainedNativeHostZip(extensionId: string): Uint8Array {
  const safeExtensionId = /^[a-p]{32}$/.test(extensionId) ? extensionId : DEFAULT_FALLBACK_EXTENSION_ID;
  const cmdContent = buildSelfContainedNativeHostCmd(safeExtensionId);
  const readmeContent = [
    "Promi 提示词管家 - Windows 本机助手安装说明",
    "",
    `已自动绑定当前浏览器扩展 ID：${safeExtensionId}`,
    "",
    "安装步骤：",
    "1. 双击本压缩包内的 Install-Promi-Helper.cmd（解压后双击或直接在压缩包内双击均可）。",
    "2. 等待窗口显示 [OK] Promi local helper installed successfully! 后按任意键关闭。",
    "3. 回到浏览器里的 Promi 提示词管家，点击「重新检测助手」或重新加载扩展即可生效。",
    "",
    "说明：仅使用 Windows 自带 .NET Framework，无需安装 Node.js 或 .NET SDK。"
  ].join("\r\n");

  return zipSync({
    "Install-Promi-Helper.cmd": strToU8(cmdContent),
    "安装说明.txt": strToU8("\uFEFF" + readmeContent)
  });
}

export async function downloadSelfContainedNativeHostInstaller(extensionId?: string): Promise<string> {
  const resolvedId =
    extensionId ||
    (typeof chrome !== "undefined" && chrome.runtime?.id ? chrome.runtime.id : DEFAULT_FALLBACK_EXTENSION_ID);
  const zipped = buildSelfContainedNativeHostZip(resolvedId);
  const filename = "Promi-Helper-Installer.zip";
  const blob = new Blob([new Uint8Array(zipped)], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  try {
    if (typeof chrome !== "undefined" && chrome.downloads?.download) {
      await new Promise<void>((resolve, reject) => {
        chrome.downloads.download({ url, filename, saveAs: false, conflictAction: "overwrite" }, (downloadId) => {
          const err = chrome.runtime?.lastError;
          if (err) reject(new Error(err.message));
          else if (typeof downloadId !== "number") reject(new Error("未能启动安装程序下载。"));
          else resolve();
        });
      });
    } else {
      const link = document.createElement("a");
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
    }
    return filename;
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
