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

  // Pure ASCII .cmd + embedded PowerShell hardened for diverse Windows 10/11 PCs:
  // - Immune to GBK/UTF-8 codepages, Chinese usernames, spaces/brackets in paths, broken PATH
  // - Supports x64, ARM64, and 32-bit Windows (/platform:anycpu + Framework64/Framework fallback)
  // - Uses Win32 Registry API directly (no PowerShell Set-Item provider bugs on fresh PCs)
  // - Merges allowed_origins so Chrome and Edge installations never overwrite each other
  // - Safely unlocks/retries if an older PromptButler.TopMostHost.exe is currently running
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    "$cmdPath = $env:PROMI_INSTALLER_CMD",
    "$extId = $env:PROMI_EXTENSION_ID",
    "if (-not $cmdPath -or -not (Test-Path -LiteralPath $cmdPath)) { throw 'Installer script path not found.' }",
    "if ($extId -notmatch '^[a-p]{32}$') { throw ('Invalid Extension ID: ' + $extId) }",
    "$rawLines = [System.IO.File]::ReadAllLines($cmdPath, [System.Text.Encoding]::ASCII)",
    "$start = [Array]::IndexOf($rawLines, '::PROMI_HOST_SOURCE_BASE64_BEGIN')",
    "$end = [Array]::IndexOf($rawLines, '::PROMI_HOST_SOURCE_BASE64_END')",
    "if ($start -lt 0 -or $end -le $start) { throw 'Embedded source payload is corrupted.' }",
    "$b64 = (($rawLines[($start + 1)..($end - 1)] | ForEach-Object { $_ -replace '^::', '' }) -join '')",
    "$csBytes = [Convert]::FromBase64String($b64)",
    "$hostName = 'com.promptbutler.window'",
    "$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "$publicDocs = [Environment]::GetFolderPath([Environment+SpecialFolder]::CommonDocuments)",
    "$installDir = if ($env:PROMI_INSTALL_DIR_OVERRIDE) { $env:PROMI_INSTALL_DIR_OVERRIDE } elseif ($publicDocs) { Join-Path $publicDocs ('PromptButler\\NativeHost\\' + $sid) } else { Join-Path $env:LOCALAPPDATA 'PromptButler\\NativeHost' }",
    "$baseTmp = if ($publicDocs -and ($publicDocs -match '^[\\x00-\\x7F]+$')) { Join-Path $publicDocs 'PromptButler\\Temp' } else { $env:TEMP }",
    "$tmpDir = Join-Path $baseTmp ('install-' + [guid]::NewGuid().ToString('N'))",
    "$hostExe = Join-Path $installDir 'PromptButler.TopMostHost.exe'",
    "$hostManifest = Join-Path $installDir ($hostName + '.json')",
    "try {",
    "  try { New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null } catch { $tmpDir = Join-Path $env:TEMP ('promi-host-' + [guid]::NewGuid().ToString('N')); New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null }",
    "  $csFile = Join-Path $tmpDir 'FrameworkHost.cs'",
    "  $builtExe = Join-Path $tmpDir 'PromptButler.TopMostHost.exe'",
    "  [System.IO.File]::WriteAllBytes($csFile, $csBytes)",
    "  $cscCandidates = @((Join-Path $env:WINDIR 'Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe'), (Join-Path $env:WINDIR 'Microsoft.NET\\Framework\\v4.0.30319\\csc.exe'))",
    "  $csc = $cscCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1",
    "  if (-not $csc) { throw 'Windows .NET Framework 4.x (v4.0.30319) was not found on this PC.' }",
    "  & $csc /nologo /utf8output /target:exe /platform:anycpu ('/out:' + $builtExe) /reference:System.Web.Extensions.dll /reference:System.Drawing.dll /reference:System.Windows.Forms.dll /reference:Microsoft.VisualBasic.dll $csFile",
    "  if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $builtExe)) { throw 'Failed to compile Promi native helper.' }",
    "  try { New-Item -ItemType Directory -Path $installDir -Force | Out-Null } catch {",
    "    if (-not $env:PROMI_INSTALL_DIR_OVERRIDE) {",
    "      $installDir = Join-Path $env:LOCALAPPDATA 'PromptButler\\NativeHost'",
    "      $hostExe = Join-Path $installDir 'PromptButler.TopMostHost.exe'",
    "      $hostManifest = Join-Path $installDir ($hostName + '.json')",
    "      New-Item -ItemType Directory -Path $installDir -Force | Out-Null",
    "    } else { throw }",
    "  }",
    "  $copied = $false",
    "  for ($attempt = 1; $attempt -le 5; $attempt++) {",
    "    try {",
    "      Copy-Item -LiteralPath $builtExe -Destination $hostExe -Force",
    "      $copied = $true",
    "      break",
    "    } catch {",
    "      Get-Process -Name 'PromptButler.TopMostHost' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue",
    "      Start-Sleep -Milliseconds 260",
    "    }",
    "  }",
    "  if (-not $copied) { throw 'Cannot overwrite PromptButler.TopMostHost.exe (in use by another process). Close Chrome/Edge and retry.' }",
    "  $origin = 'chrome-extension://' + $extId + '/'",
    "  $origins = New-Object System.Collections.Generic.List[string]",
    "  if (Test-Path -LiteralPath $hostManifest) {",
    "    try {",
    "      $prev = [System.IO.File]::ReadAllText($hostManifest, [System.Text.Encoding]::UTF8) | ConvertFrom-Json",
    "      if ($prev -and $prev.allowed_origins) {",
    "        foreach ($item in $prev.allowed_origins) {",
    "          if ($item -and -not $origins.Contains([string]$item)) { $origins.Add([string]$item) }",
    "        }",
    "      }",
    "    } catch {}",
    "  }",
    "  if (-not $origins.Contains($origin)) { $origins.Add($origin) }",
    "  $manifest = [ordered]@{ name = $hostName; description = 'Promi local window pin & inspiration sync helper'; path = $hostExe; type = 'stdio'; allowed_origins = @($origins.ToArray()) }",
    "  $utf8 = New-Object System.Text.UTF8Encoding($false)",
    "  [System.IO.File]::WriteAllText($hostManifest, ($manifest | ConvertTo-Json -Depth 3), $utf8)",
    "  if (-not $env:PROMI_SKIP_REGISTRY) {",
    "    $regSubKeys = if ($env:PROMI_REG_SUBKEY_OVERRIDE) { @($env:PROMI_REG_SUBKEY_OVERRIDE) } else { @('Software\\Google\\Chrome\\NativeMessagingHosts\\' + $hostName, 'Software\\Microsoft\\Edge\\NativeMessagingHosts\\' + $hostName, 'Software\\Chromium\\NativeMessagingHosts\\' + $hostName, 'Software\\BraveSoftware\\Brave-Browser\\NativeMessagingHosts\\' + $hostName) }",
    "    $views = @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)",
    "    $isAdmin = (New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)",
    "    $hives = if ($isAdmin -and -not $env:PROMI_REG_SUBKEY_OVERRIDE) { @([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryHive]::LocalMachine) } else { @([Microsoft.Win32.RegistryHive]::CurrentUser) }",
    "    foreach ($hive in $hives) {",
    "      foreach ($view in $views) {",
    "        $baseKey = $null",
    "        try {",
    "          $baseKey = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)",
    "          foreach ($subKey in $regSubKeys) {",
    "            $rk = $baseKey.CreateSubKey($subKey)",
    "            if ($null -ne $rk) {",
    "              try { $rk.SetValue('', $hostManifest, [Microsoft.Win32.RegistryValueKind]::String) } finally { $rk.Dispose() }",
    "            }",
    "          }",
    "        } catch {",
    "          if ($hive -eq [Microsoft.Win32.RegistryHive]::CurrentUser -and $view -eq [Microsoft.Win32.RegistryView]::Registry64) { throw }",
    "        } finally {",
    "          if ($null -ne $baseKey) { $baseKey.Dispose() }",
    "        }",
    "      }",
    "    }",
    "  }",
    "  if (-not (Test-Path -LiteralPath $hostExe)) { throw 'PromptButler.TopMostHost.exe was removed right after install (possibly blocked by antivirus / Windows Defender).' }",
    "  if (-not (Test-Path -LiteralPath $hostManifest)) { throw 'Host manifest JSON was not created.' }",
    "  $psi = New-Object System.Diagnostics.ProcessStartInfo",
    "  $psi.FileName = $hostExe",
    "  $psi.UseShellExecute = $false",
    "  $psi.RedirectStandardInput = $true",
    "  $psi.RedirectStandardOutput = $true",
    "  $psi.CreateNoWindow = $true",
    "  $proc = [System.Diagnostics.Process]::Start($psi)",
    "  try {",
    "    $pingBytes = [System.Text.Encoding]::UTF8.GetBytes('{\"type\":\"inspiration:ping\"}')",
    "    $lenBytes = [BitConverter]::GetBytes([int]$pingBytes.Length)",
    "    $proc.StandardInput.BaseStream.Write($lenBytes, 0, 4)",
    "    $proc.StandardInput.BaseStream.Write($pingBytes, 0, $pingBytes.Length)",
    "    $proc.StandardInput.BaseStream.Flush()",
    "    $proc.StandardInput.Close()",
    "    if (-not $proc.WaitForExit(5000)) { try { $proc.Kill() } catch {}; throw 'Self-test timed out (helper may be blocked by antivirus).' }",
    "    $hdr = New-Object byte[] 4",
    "    if ($proc.StandardOutput.BaseStream.Read($hdr, 0, 4) -ne 4) { throw 'Self-test failed: helper exited without response (check antivirus / Defender).' }",
    "    $rlen = [BitConverter]::ToInt32($hdr, 0)",
    "    $rbuf = New-Object byte[] $rlen",
    "    $got = 0; while ($got -lt $rlen) { $n = $proc.StandardOutput.BaseStream.Read($rbuf, $got, $rlen - $got); if ($n -le 0) { break }; $got += $n }",
    "    $pingResp = [System.Text.Encoding]::UTF8.GetString($rbuf, 0, $got)",
    "    if ($pingResp -notmatch '\"ok\"\\s*:\\s*true') { throw ('Self-test failed: ' + $pingResp) }",
    "  } finally { $proc.Dispose() }",
    "  Write-Host ''",
    "  Write-Host '[OK] Promi local helper installed and self-tested successfully!' -ForegroundColor Green",
    "  Write-Host ('Extension ID: ' + $extId)",
    "  Write-Host ('Installed to: ' + $hostExe)",
    "  Write-Host ('Manifest:     ' + $hostManifest)",
    "  Write-Host 'Return to Chrome/Edge and click Re-check (or reload the extension).' -ForegroundColor Cyan",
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
    "set \"PROMI_PS=%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\"",
    "if not exist \"%PROMI_PS%\" set \"PROMI_PS=powershell.exe\"",
    "\"%PROMI_PS%\" -NoProfile -ExecutionPolicy Bypass -Command \"$l=[System.IO.File]::ReadAllLines($env:PROMI_INSTALLER_CMD,[System.Text.Encoding]::ASCII);$a=[Array]::IndexOf($l,'::PROMI_PS_BEGIN');$b=[Array]::IndexOf($l,'::PROMI_PS_END');$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String((($l[($a+1)..($b-1)]|ForEach-Object{$_ -replace '^::',''})-join'')));Invoke-Expression $s\"",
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
    "2. 若 Windows 弹出蓝色安全提示“Windows 已保护你的电脑”，点击「更多信息」→「仍要运行」即可。",
    "3. 等待黑窗显示 [OK] Promi local helper installed successfully! 后按任意键关闭。",
    "4. 回到浏览器里的 Promi 提示词管家，点击「重新检测助手」或重新加载扩展即可生效。",
    "",
    "环境说明：仅使用 Windows 10/11 自带 .NET Framework 4.x，无需安装 Node.js 或 .NET SDK；支持 Chrome 与 Edge 同时使用。"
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
