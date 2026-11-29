using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.VisualBasic.FileIO;

// Windows includes .NET Framework 4.x, so installing the helper does not require an SDK.
internal static class FrameworkHost
{
    private const int MaxInputBytes = 32 * 1024 * 1024;
    private const int ReadChunkChars = 480 * 1024;
    private static readonly string[] SupportedExtensions = new[] { ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp" };
    private static readonly HashSet<string> ReservedNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
    {
        "CON", "PRN", "AUX", "NUL",
        "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
        "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"
    };

    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer
    {
        MaxJsonLength = 64 * 1024 * 1024
    };

    private static void Main(string[] args)
    {
        using (Stream input = Console.OpenStandardInput())
        using (Stream output = Console.OpenStandardOutput())
        {
            try
            {
                long handle = 0;
                foreach (string arg in args)
                {
                    if (arg.StartsWith("--parent-window="))
                        long.TryParse(arg.Substring("--parent-window=".Length), out handle);
                }

                byte[] header = Read(input, 4);
                int length = BitConverter.ToInt32(header, 0);
                if (length <= 0 || length > MaxInputBytes)
                    throw new InvalidDataException("Native Messaging 消息长度无效。");

                var request = Json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(Read(input, length)));
                string type = GetString(request, "type");
                if (string.IsNullOrEmpty(type))
                    throw new InvalidOperationException("缺少操作类型。");

                object response;
                if (type.StartsWith("window:"))
                {
                    response = HandleWindowRequest(type, request, new IntPtr(handle));
                }
                else if (type.StartsWith("inspiration:"))
                {
                    response = HandleInspirationRequest(type, request);
                }
                else
                {
                    throw new InvalidOperationException("不支持的操作类型：" + type);
                }

                Write(output, response);
            }
            catch (Exception error)
            {
                Log(error.Message);
                Write(output, new { ok = false, message = error.Message });
            }
        }
    }

    private static object HandleWindowRequest(string type, Dictionary<string, object> request, IntPtr window)
    {
        if (window == IntPtr.Zero || !IsWindow(window))
            throw new InvalidOperationException("未获取到当前插件窗口句柄。");

        if (type == "window:set-always-on-top")
        {
            bool enabled = GetBool(request, "enabled", false);
            if (!SetWindowPos(window, new IntPtr(enabled ? -1 : -2), 0, 0, 0, 0, 0x53))
                throw new InvalidOperationException("Windows 置顶调用失败：" + Marshal.GetLastWin32Error());
        }
        else if (type != "window:get-always-on-top")
        {
            throw new InvalidOperationException("不支持的窗口操作。");
        }

        bool pinned = (GetWindowLongPtr(window, -20).ToInt64() & 8) != 0;
        return new { ok = true, enabled = pinned };
    }

    private static object HandleInspirationRequest(string type, Dictionary<string, object> request)
    {
        switch (type)
        {
            case "inspiration:ping":
            {
                string defaultDir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments),
                    "Promi灵感收藏集"
                );
                return new
                {
                    ok = true,
                    version = 3,
                    capabilities = new[] { "fs-sync", "recycle-bin", "clipboard-capture", "folder-picker", "batch-thumbnails" },
                    defaultRootDir = defaultDir
                };
            }

            case "inspiration:pick-folder":
            {
                string initialPath = GetString(request, "initialPath");
                string selectedPath = null;
                bool cancelled = true;
                RunSta(() =>
                {
                    Application.EnableVisualStyles();
                    using (var owner = new Form { TopMost = true, ShowInTaskbar = false, WindowState = FormWindowState.Minimized, StartPosition = FormStartPosition.CenterScreen })
                    using (var dialog = new FolderBrowserDialog())
                    {
                        dialog.Description = "选择 Promi 灵感集本地存储文件夹（图片与新建收藏夹将自动同步到此目录）";
                        dialog.ShowNewFolderButton = true;
                        if (!string.IsNullOrWhiteSpace(initialPath) && Directory.Exists(initialPath))
                            dialog.SelectedPath = initialPath;
                        else
                            dialog.SelectedPath = Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments);

                        owner.Show();
                        owner.Activate();
                        DialogResult result = dialog.ShowDialog(owner);
                        if (result == DialogResult.OK && !string.IsNullOrWhiteSpace(dialog.SelectedPath))
                        {
                            selectedPath = Path.GetFullPath(dialog.SelectedPath);
                            cancelled = false;
                        }
                    }
                });
                return new { ok = true, path = selectedPath ?? "", cancelled = cancelled };
            }

            case "inspiration:open-folder":
            {
                string rootDir = ResolveRootDir(GetString(request, "rootDir"), true);
                string folderName = GetString(request, "folderName");
                string target = string.IsNullOrWhiteSpace(folderName)
                    ? rootDir
                    : ResolveChildDirectory(rootDir, folderName, true);
                Process.Start(new ProcessStartInfo("explorer.exe", "\"" + target + "\"") { UseShellExecute = true });
                return new { ok = true, path = target };
            }

            case "inspiration:list":
            {
                string rootDir = ResolveRootDir(GetString(request, "rootDir"), true);
                return BuildDirectoryListing(rootDir);
            }

            case "inspiration:create-folder":
            {
                string rootDir = ResolveRootDir(GetString(request, "rootDir"), true);
                string folderName = ValidateFolderName(GetString(request, "folderName"));
                string target = Path.Combine(rootDir, folderName);
                if (Directory.Exists(target))
                    throw new InvalidOperationException("已存在同名文件夹：" + folderName);
                Directory.CreateDirectory(target);
                return new { ok = true, folderName = folderName };
            }

            case "inspiration:rename-folder":
            {
                string rootDir = ResolveRootDir(GetString(request, "rootDir"), true);
                string oldName = ValidateFolderName(GetString(request, "oldName"));
                string newName = ValidateFolderName(GetString(request, "newName"));
                string oldPath = Path.Combine(rootDir, oldName);
                string newPath = Path.Combine(rootDir, newName);
                if (!Directory.Exists(oldPath))
                    throw new InvalidOperationException("未找到要重命名的文件夹：" + oldName);
                if (string.Equals(oldName, newName, StringComparison.Ordinal))
                    return new { ok = true, folderName = newName };

                if (string.Equals(oldName, newName, StringComparison.OrdinalIgnoreCase))
                {
                    string tempPath = Path.Combine(rootDir, ".promi-rename-" + Guid.NewGuid().ToString("N"));
                    Directory.Move(oldPath, tempPath);
                    Directory.Move(tempPath, newPath);
                }
                else
                {
                    if (Directory.Exists(newPath))
                        throw new InvalidOperationException("已存在同名文件夹：" + newName);
                    Directory.Move(oldPath, newPath);
                }
                return new { ok = true, folderName = newName };
            }

            case "inspiration:delete-folder":
            {
                string rootDir = ResolveRootDir(GetString(request, "rootDir"), false);
                string folderName = ValidateFolderName(GetString(request, "folderName"));
                string target = Path.Combine(rootDir, folderName);
                if (Directory.Exists(target))
                {
                    FileSystem.DeleteDirectory(target, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
                }
                return new { ok = true, recycled = true };
            }

            case "inspiration:save-image":
            {
                string rootDir = ResolveRootDir(GetString(request, "rootDir"), true);
                string folderName = GetString(request, "folderName");
                string dataUrl = GetString(request, "dataUrl");
                string requestedName = GetString(request, "fileName");
                string prefix = GetString(request, "prefix");
                if (string.IsNullOrWhiteSpace(prefix)) prefix = "灵感";

                string mimeType;
                byte[] bytes = DecodeDataUrl(dataUrl, out mimeType);
                string ext = ExtensionFromMimeOrName(mimeType, requestedName);
                string targetDir = string.IsNullOrWhiteSpace(folderName)
                    ? rootDir
                    : ResolveChildDirectory(rootDir, folderName, true);
                string targetFile = ChooseUniqueFilePath(targetDir, requestedName, prefix, ext);
                File.WriteAllBytes(targetFile, bytes);

                var item = BuildImageItem(rootDir, targetFile, string.IsNullOrWhiteSpace(folderName) ? "" : ValidateFolderName(folderName));
                string thumb = BuildThumbnailDataUrl(targetFile, 280);
                return new { ok = true, item = item, thumbnailUrl = thumb };
            }

            case "inspiration:move-images":
            {
                string rootDir = ResolveRootDir(GetString(request, "rootDir"), true);
                string targetFolder = GetString(request, "targetFolder");
                string normalizedTargetFolder = string.IsNullOrWhiteSpace(targetFolder) ? "" : ValidateFolderName(targetFolder);
                string targetDir = string.IsNullOrWhiteSpace(normalizedTargetFolder)
                    ? rootDir
                    : ResolveChildDirectory(rootDir, normalizedTargetFolder, true);

                var relativePaths = GetStringList(request, "relativePaths");
                var moved = new List<object>();
                foreach (string rel in relativePaths)
                {
                    string src = ResolveSafeFilePath(rootDir, rel);
                    if (!File.Exists(src)) continue;
                    string srcDir = Path.GetFullPath(Path.GetDirectoryName(src) ?? rootDir);
                    if (string.Equals(srcDir, Path.GetFullPath(targetDir), StringComparison.OrdinalIgnoreCase))
                        continue;

                    string fileName = Path.GetFileName(src);
                    string ext = Path.GetExtension(fileName);
                    string dest = ChooseUniqueFilePath(targetDir, fileName, "灵感", string.IsNullOrEmpty(ext) ? ".png" : ext);
                    File.Move(src, dest);
                    moved.Add(new { from = NormalizeRelative(rel), to = BuildRelativePath(rootDir, dest) });
                }
                return new { ok = true, moved = moved };
            }

            case "inspiration:delete-images":
            {
                string rootDir = ResolveRootDir(GetString(request, "rootDir"), false);
                var relativePaths = GetStringList(request, "relativePaths");
                int deletedCount = 0;
                foreach (string rel in relativePaths)
                {
                    string fullPath = ResolveSafeFilePath(rootDir, rel);
                    if (File.Exists(fullPath))
                    {
                        FileSystem.DeleteFile(fullPath, UIOption.OnlyErrorDialogs, RecycleOption.SendToRecycleBin);
                        deletedCount++;
                    }
                }
                return new { ok = true, deleted = deletedCount, recycled = true };
            }

            case "inspiration:thumbnail":
            {
                string rootDir = ResolveRootDir(GetString(request, "rootDir"), false);
                string rel = GetString(request, "relativePath");
                int maxSize = GetInt(request, "maxSize", 280);
                if (maxSize < 64) maxSize = 64;
                if (maxSize > 640) maxSize = 640;
                string fullPath = ResolveSafeFilePath(rootDir, rel);
                if (!File.Exists(fullPath))
                    throw new FileNotFoundException("图片不存在：" + rel);
                string thumb = BuildThumbnailDataUrl(fullPath, maxSize);
                return new { ok = true, dataUrl = thumb };
            }

            case "inspiration:thumbnails-batch":
            {
                string rootDir = ResolveRootDir(GetString(request, "rootDir"), false);
                var relativePaths = GetStringList(request, "relativePaths");
                int maxSize = GetInt(request, "maxSize", 260);
                if (maxSize < 64) maxSize = 64;
                if (maxSize > 480) maxSize = 480;
                const int maxPayloadChars = 720 * 1024;
                var thumbnails = new Dictionary<string, string>();
                int totalChars = 0;

                foreach (string rel in relativePaths)
                {
                    if (string.IsNullOrWhiteSpace(rel) || thumbnails.ContainsKey(rel)) continue;
                    try
                    {
                        string fullPath = ResolveSafeFilePath(rootDir, rel);
                        if (!File.Exists(fullPath)) continue;
                        string thumb = BuildThumbnailDataUrl(fullPath, maxSize);
                        if (thumbnails.Count > 0 && totalChars + thumb.Length > maxPayloadChars)
                            break;
                        thumbnails[rel] = thumb;
                        totalChars += thumb.Length;
                    }
                    catch { }
                }
                return new { ok = true, thumbnails = thumbnails };
            }

            case "inspiration:read-image":
            {
                string rootDir = ResolveRootDir(GetString(request, "rootDir"), false);
                string rel = GetString(request, "relativePath");
                int maxDimension = GetInt(request, "maxDimension", 0);
                int chunkIndex = GetInt(request, "chunkIndex", 0);
                string fullPath = ResolveSafeFilePath(rootDir, rel);
                if (!File.Exists(fullPath))
                    throw new FileNotFoundException("图片不存在：" + rel);

                string mime;
                byte[] imageBytes;
                int width = 0, height = 0;
                if (maxDimension > 0)
                {
                    imageBytes = ResizeImageToBytes(fullPath, maxDimension, out mime, out width, out height);
                }
                else
                {
                    imageBytes = File.ReadAllBytes(fullPath);
                    mime = MimeFromExtension(Path.GetExtension(fullPath));
                    TryGetImageDimensions(fullPath, out width, out height);
                }

                string b64 = Convert.ToBase64String(imageBytes);
                int totalChunks = Math.Max(1, (int)Math.Ceiling((double)b64.Length / ReadChunkChars));
                if (chunkIndex < 0 || chunkIndex >= totalChunks)
                    throw new ArgumentOutOfRangeException("chunkIndex");
                int start = chunkIndex * ReadChunkChars;
                int len = Math.Min(ReadChunkChars, b64.Length - start);
                return new
                {
                    ok = true,
                    mimeType = mime,
                    width = width,
                    height = height,
                    chunkIndex = chunkIndex,
                    totalChunks = totalChunks,
                    chunk = b64.Substring(start, len)
                };
            }

            case "inspiration:clipboard-check":
            {
                uint lastSeq = (uint)Math.Max(0, GetInt(request, "lastSequence", -1));
                bool hasLastSeq = request.ContainsKey("lastSequence") && request["lastSequence"] != null;
                string lastHash = GetString(request, "lastHash");
                bool seedOnly = GetBool(request, "seedOnly", false);
                string autoCommitRootDir = GetString(request, "autoCommitRootDir");
                string autoCommitFolder = GetString(request, "autoCommitFolder");

                uint currentSeq = GetClipboardSequenceNumber();
                if (!seedOnly && hasLastSeq && currentSeq == lastSeq)
                {
                    return new { ok = true, sequence = (long)currentSeq, changed = false, hasImage = false };
                }

                byte[] pngBytes = null;
                int imgWidth = 0;
                int imgHeight = 0;
                RunSta(() =>
                {
                    try
                    {
                        if (Clipboard.ContainsImage())
                        {
                            using (Image clipImage = Clipboard.GetImage())
                            {
                                if (clipImage != null)
                                {
                                    imgWidth = clipImage.Width;
                                    imgHeight = clipImage.Height;
                                    using (var ms = new MemoryStream())
                                    {
                                        clipImage.Save(ms, ImageFormat.Png);
                                        pngBytes = ms.ToArray();
                                    }
                                }
                            }
                        }
                        else if (Clipboard.ContainsFileDropList())
                        {
                            var files = Clipboard.GetFileDropList();
                            if (files != null && files.Count == 1)
                            {
                                string candidate = files[0];
                                if (!string.IsNullOrEmpty(candidate) && File.Exists(candidate) && IsSupportedImagePath(candidate))
                                {
                                    pngBytes = File.ReadAllBytes(candidate);
                                    TryGetImageDimensions(candidate, out imgWidth, out imgHeight);
                                }
                            }
                        }
                    }
                    catch (Exception ex)
                    {
                        Log("读取剪贴板失败：" + ex.Message);
                    }
                });

                if (pngBytes == null || pngBytes.Length == 0)
                {
                    return new { ok = true, sequence = (long)currentSeq, changed = false, hasImage = false };
                }

                string hash = ComputeSha256(pngBytes);
                if (seedOnly)
                {
                    return new { ok = true, sequence = (long)currentSeq, changed = false, hasImage = true, hash = hash };
                }
                if (!string.IsNullOrEmpty(lastHash) && string.Equals(lastHash, hash, StringComparison.OrdinalIgnoreCase))
                {
                    return new { ok = true, sequence = (long)currentSeq, changed = false, hasImage = true, hash = hash };
                }

                string cacheFile = SaveClipboardCache(hash, pngBytes);
                string previewDataUrl = BuildThumbnailDataUrl(cacheFile, 360);

                if (!string.IsNullOrWhiteSpace(autoCommitRootDir))
                {
                    string rootDir = ResolveRootDir(autoCommitRootDir, true);
                    string normalizedFolder = string.IsNullOrWhiteSpace(autoCommitFolder) ? "" : ValidateFolderName(autoCommitFolder);
                    string targetDir = string.IsNullOrWhiteSpace(normalizedFolder)
                        ? rootDir
                        : ResolveChildDirectory(rootDir, normalizedFolder, true);
                    string dest = ChooseUniqueFilePath(targetDir, "", "截图", ".png");
                    File.Copy(cacheFile, dest, false);
                    var item = BuildImageItem(rootDir, dest, normalizedFolder);
                    return new
                    {
                        ok = true,
                        sequence = (long)currentSeq,
                        changed = true,
                        hasImage = true,
                        hash = hash,
                        width = imgWidth,
                        height = imgHeight,
                        committed = true,
                        item = item,
                        previewDataUrl = previewDataUrl
                    };
                }

                return new
                {
                    ok = true,
                    sequence = (long)currentSeq,
                    changed = true,
                    hasImage = true,
                    hash = hash,
                    width = imgWidth,
                    height = imgHeight,
                    committed = false,
                    previewDataUrl = previewDataUrl
                };
            }

            case "inspiration:clipboard-commit":
            {
                string rootDir = ResolveRootDir(GetString(request, "rootDir"), true);
                string folderName = GetString(request, "folderName");
                string hash = GetString(request, "hash");
                string normalizedFolder = string.IsNullOrWhiteSpace(folderName) ? "" : ValidateFolderName(folderName);
                string targetDir = string.IsNullOrWhiteSpace(normalizedFolder)
                    ? rootDir
                    : ResolveChildDirectory(rootDir, normalizedFolder, true);

                string cachePath = GetClipboardCachePath(hash);
                string dest = ChooseUniqueFilePath(targetDir, "", "截图", ".png");
                if (!string.IsNullOrEmpty(cachePath) && File.Exists(cachePath))
                {
                    File.Copy(cachePath, dest, false);
                }
                else
                {
                    byte[] fallbackBytes = null;
                    RunSta(() =>
                    {
                        if (Clipboard.ContainsImage())
                        {
                            using (Image clipImage = Clipboard.GetImage())
                            {
                                if (clipImage != null)
                                {
                                    using (var ms = new MemoryStream())
                                    {
                                        clipImage.Save(ms, ImageFormat.Png);
                                        fallbackBytes = ms.ToArray();
                                    }
                                }
                            }
                        }
                    });
                    if (fallbackBytes == null || fallbackBytes.Length == 0)
                        throw new InvalidOperationException("截图缓存已过期，请重新截图或按 Ctrl+V 粘贴。");
                    File.WriteAllBytes(dest, fallbackBytes);
                }

                var item = BuildImageItem(rootDir, dest, normalizedFolder);
                string thumb = BuildThumbnailDataUrl(dest, 280);
                return new { ok = true, item = item, thumbnailUrl = thumb };
            }

            default:
                throw new InvalidOperationException("不支持的灵感集操作：" + type);
        }
    }

    private static object BuildDirectoryListing(string rootDir)
    {
        var folders = new List<object>();
        var images = new List<object>();

        foreach (string file in Directory.GetFiles(rootDir))
        {
            if (!IsSupportedImagePath(file)) continue;
            images.Add(BuildImageItem(rootDir, file, ""));
        }

        foreach (string dir in Directory.GetDirectories(rootDir))
        {
            var info = new DirectoryInfo(dir);
            if ((info.Attributes & FileAttributes.Hidden) != 0 || (info.Attributes & FileAttributes.System) != 0)
                continue;
            if (info.Name.StartsWith(".")) continue;

            int count = 0;
            foreach (string file in Directory.GetFiles(dir))
            {
                if (!IsSupportedImagePath(file)) continue;
                count++;
                images.Add(BuildImageItem(rootDir, file, info.Name));
            }
            folders.Add(new
            {
                name = info.Name,
                count = count,
                updatedAt = info.LastWriteTimeUtc.ToString("o")
            });
        }

        images.Sort((left, right) =>
        {
            var l = (Dictionary<string, object>)left;
            var r = (Dictionary<string, object>)right;
            return string.Compare((string)r["modifiedAt"], (string)l["modifiedAt"], StringComparison.Ordinal);
        });

        return new
        {
            ok = true,
            rootDir = rootDir,
            folders = folders,
            images = images
        };
    }

    private static Dictionary<string, object> BuildImageItem(string rootDir, string filePath, string folderName)
    {
        var info = new FileInfo(filePath);
        int width, height;
        TryGetImageDimensions(filePath, out width, out height);
        return new Dictionary<string, object>
        {
            { "id", BuildRelativePath(rootDir, filePath) },
            { "name", info.Name },
            { "folder", folderName },
            { "size", info.Length },
            { "width", width },
            { "height", height },
            { "createdAt", info.CreationTimeUtc.ToString("o") },
            { "modifiedAt", info.LastWriteTimeUtc.ToString("o") }
        };
    }

    private static void TryGetImageDimensions(string filePath, out int width, out int height)
    {
        width = 0;
        height = 0;
        try
        {
            using (var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            using (Image img = Image.FromStream(fs, false, false))
            {
                width = img.Width;
                height = img.Height;
            }
        }
        catch { }
    }

    private static string BuildThumbnailDataUrl(string filePath, int maxSize)
    {
        string mime;
        int w, h;
        byte[] bytes = ResizeImageToBytes(filePath, maxSize, out mime, out w, out h);
        return "data:" + mime + ";base64," + Convert.ToBase64String(bytes);
    }

    private static byte[] ResizeImageToBytes(string filePath, int maxDimension, out string mimeType, out int width, out int height)
    {
        width = 0;
        height = 0;
        try
        {
            byte[] raw = File.ReadAllBytes(filePath);
            using (var inputMs = new MemoryStream(raw))
            using (Image src = Image.FromStream(inputMs))
            {
                width = src.Width;
                height = src.Height;
                double scale = Math.Min(1.0, (double)maxDimension / Math.Max(src.Width, src.Height));
                int targetW = Math.Max(1, (int)Math.Round(src.Width * scale));
                int targetH = Math.Max(1, (int)Math.Round(src.Height * scale));

                using (var bmp = new Bitmap(targetW, targetH))
                using (Graphics g = Graphics.FromImage(bmp))
                {
                    g.CompositingQuality = CompositingQuality.HighQuality;
                    g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    g.SmoothingMode = SmoothingMode.HighQuality;
                    g.Clear(Color.White);
                    g.DrawImage(src, 0, 0, targetW, targetH);

                    using (var outMs = new MemoryStream())
                    {
                        ImageCodecInfo jpegCodec = ImageCodecInfo.GetImageEncoders().FirstOrDefault(c => c.MimeType == "image/jpeg");
                        if (jpegCodec != null)
                        {
                            using (var encParams = new EncoderParameters(1))
                            {
                                encParams.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 84L);
                                bmp.Save(outMs, jpegCodec, encParams);
                            }
                            mimeType = "image/jpeg";
                        }
                        else
                        {
                            bmp.Save(outMs, ImageFormat.Png);
                            mimeType = "image/png";
                        }
                        return outMs.ToArray();
                    }
                }
            }
        }
        catch
        {
            // Fallback for formats GDI+ cannot decode natively (e.g. WebP on older Windows).
            byte[] raw = File.ReadAllBytes(filePath);
            mimeType = MimeFromExtension(Path.GetExtension(filePath));
            return raw;
        }
    }

    private static string ResolveRootDir(string rootDir, bool createIfMissing)
    {
        if (string.IsNullOrWhiteSpace(rootDir))
            throw new InvalidOperationException("请先设置灵感集本地存储路径。");
        string trimmed = rootDir.Trim().Trim('"');
        if (!Path.IsPathRooted(trimmed))
            throw new InvalidOperationException("请输入完整的绝对文件夹路径，例如 D:\\Promi灵感收藏集。");
        string full = Path.GetFullPath(trimmed);
        if (createIfMissing && !Directory.Exists(full))
            Directory.CreateDirectory(full);
        return full;
    }

    private static string ValidateFolderName(string folderName)
    {
        if (string.IsNullOrWhiteSpace(folderName))
            throw new InvalidOperationException("文件夹名称不能为空。");
        string cleaned = folderName.Trim();
        if (cleaned == "." || cleaned == ".." || cleaned.IndexOf('/') >= 0 || cleaned.IndexOf('\\') >= 0)
            throw new InvalidOperationException("文件夹名称不能包含路径符号。");
        if (cleaned.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 || cleaned.EndsWith("."))
            throw new InvalidOperationException("文件夹名称包含 Windows 不支持的特殊字符。");
        if (ReservedNames.Contains(cleaned))
            throw new InvalidOperationException("文件夹名称不能使用系统保留名称。");
        return cleaned;
    }

    private static string ResolveChildDirectory(string rootDir, string folderName, bool createIfMissing)
    {
        string safe = ValidateFolderName(folderName);
        string full = Path.GetFullPath(Path.Combine(rootDir, safe));
        EnsureInsideRoot(rootDir, full);
        if (createIfMissing && !Directory.Exists(full))
            Directory.CreateDirectory(full);
        return full;
    }

    private static string ResolveSafeFilePath(string rootDir, string relativePath)
    {
        if (string.IsNullOrWhiteSpace(relativePath))
            throw new InvalidOperationException("图片路径不能为空。");
        string normalized = relativePath.Replace('/', Path.DirectorySeparatorChar).TrimStart(Path.DirectorySeparatorChar);
        string full = Path.GetFullPath(Path.Combine(rootDir, normalized));
        EnsureInsideRoot(rootDir, full);
        return full;
    }

    private static void EnsureInsideRoot(string rootDir, string candidatePath)
    {
        string rootWithSep = rootDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
        if (!candidatePath.StartsWith(rootWithSep, StringComparison.OrdinalIgnoreCase))
            throw new UnauthorizedAccessException("路径超出当前灵感集目录范围。");
    }

    private static string BuildRelativePath(string rootDir, string fullPath)
    {
        string rootWithSep = rootDir.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar) + Path.DirectorySeparatorChar;
        if (!fullPath.StartsWith(rootWithSep, StringComparison.OrdinalIgnoreCase))
            return Path.GetFileName(fullPath);
        return fullPath.Substring(rootWithSep.Length).Replace('\\', '/');
    }

    private static string NormalizeRelative(string relativePath)
    {
        return (relativePath ?? "").Replace('\\', '/').TrimStart('/');
    }

    private static bool IsSupportedImagePath(string path)
    {
        string ext = Path.GetExtension(path);
        return SupportedExtensions.Any(item => string.Equals(item, ext, StringComparison.OrdinalIgnoreCase));
    }

    private static string MimeFromExtension(string ext)
    {
        switch ((ext ?? "").ToLowerInvariant())
        {
            case ".jpg":
            case ".jpeg":
                return "image/jpeg";
            case ".webp":
                return "image/webp";
            case ".gif":
                return "image/gif";
            case ".bmp":
                return "image/bmp";
            default:
                return "image/png";
        }
    }

    private static string ExtensionFromMimeOrName(string mimeType, string requestedName)
    {
        if (!string.IsNullOrWhiteSpace(requestedName))
        {
            string ext = Path.GetExtension(requestedName);
            if (SupportedExtensions.Any(e => string.Equals(e, ext, StringComparison.OrdinalIgnoreCase)))
                return ext.ToLowerInvariant();
        }
        switch ((mimeType ?? "").ToLowerInvariant())
        {
            case "image/jpeg": return ".jpg";
            case "image/webp": return ".webp";
            case "image/gif": return ".gif";
            case "image/bmp": return ".bmp";
            default: return ".png";
        }
    }

    private static byte[] DecodeDataUrl(string dataUrl, out string mimeType)
    {
        if (string.IsNullOrWhiteSpace(dataUrl))
            throw new InvalidOperationException("图片数据为空。");
        int comma = dataUrl.IndexOf(',');
        if (comma < 0)
            throw new InvalidOperationException("图片数据格式无效。");
        string meta = dataUrl.Substring(0, comma);
        mimeType = "image/png";
        if (meta.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
        {
            int semi = meta.IndexOf(';');
            if (semi > 5) mimeType = meta.Substring(5, semi - 5);
        }
        return Convert.FromBase64String(dataUrl.Substring(comma + 1));
    }

    private static string ChooseUniqueFilePath(string targetDir, string requestedName, string prefix, string ext)
    {
        string stem = "";
        if (!string.IsNullOrWhiteSpace(requestedName))
        {
            string baseName = Path.GetFileNameWithoutExtension(requestedName).Trim();
            foreach (char invalid in Path.GetInvalidFileNameChars())
                baseName = baseName.Replace(invalid, '_');
            baseName = baseName.Trim('.', ' ');
            if (!string.IsNullOrWhiteSpace(baseName) && !ReservedNames.Contains(baseName))
                stem = baseName.Length > 60 ? baseName.Substring(0, 60) : baseName;
        }
        if (string.IsNullOrWhiteSpace(stem))
            stem = prefix + "_" + DateTime.Now.ToString("yyyyMMdd_HHmmss");

        string candidate = Path.Combine(targetDir, stem + ext);
        int index = 2;
        while (File.Exists(candidate))
        {
            candidate = Path.Combine(targetDir, stem + "_" + index + ext);
            index++;
        }
        return candidate;
    }

    private static string GetClipboardCacheDir()
    {
        string dir = Path.Combine(Path.GetTempPath(), "PromiClipboardCache");
        if (!Directory.Exists(dir)) Directory.CreateDirectory(dir);
        return dir;
    }

    private static string GetClipboardCachePath(string hash)
    {
        if (string.IsNullOrWhiteSpace(hash) || hash.Any(c => !Uri.IsHexDigit(c))) return "";
        return Path.Combine(GetClipboardCacheDir(), hash.ToLowerInvariant() + ".png");
    }

    private static string SaveClipboardCache(string hash, byte[] pngBytes)
    {
        string dir = GetClipboardCacheDir();
        string path = Path.Combine(dir, hash.ToLowerInvariant() + ".png");
        File.WriteAllBytes(path, pngBytes);
        try
        {
            var oldFiles = new DirectoryInfo(dir).GetFiles("*.png")
                .OrderByDescending(f => f.LastWriteTimeUtc)
                .Skip(6);
            foreach (var old in oldFiles) old.Delete();
        }
        catch { }
        return path;
    }

    private static string ComputeSha256(byte[] bytes)
    {
        using (var sha = SHA256.Create())
        {
            byte[] hash = sha.ComputeHash(bytes);
            var sb = new StringBuilder(hash.Length * 2);
            foreach (byte b in hash) sb.Append(b.ToString("x2"));
            return sb.ToString();
        }
    }

    private static void RunSta(Action action)
    {
        Exception captured = null;
        var thread = new Thread(() =>
        {
            try { action(); }
            catch (Exception ex) { captured = ex; }
        });
        thread.SetApartmentState(ApartmentState.STA);
        thread.Start();
        thread.Join();
        if (captured != null) throw captured;
    }

    private static string GetString(Dictionary<string, object> dict, string key)
    {
        object value;
        return dict.TryGetValue(key, out value) && value != null ? Convert.ToString(value) : "";
    }

    private static bool GetBool(Dictionary<string, object> dict, string key, bool fallback)
    {
        object value;
        if (!dict.TryGetValue(key, out value) || value == null) return fallback;
        return value is bool ? (bool)value : fallback;
    }

    private static int GetInt(Dictionary<string, object> dict, string key, int fallback)
    {
        object value;
        if (!dict.TryGetValue(key, out value) || value == null) return fallback;
        int parsed;
        return int.TryParse(Convert.ToString(value), out parsed) ? parsed : fallback;
    }

    private static List<string> GetStringList(Dictionary<string, object> dict, string key)
    {
        var result = new List<string>();
        object value;
        if (!dict.TryGetValue(key, out value) || value == null) return result;
        var arr = value as object[];
        if (arr != null)
        {
            foreach (object item in arr)
                if (item != null) result.Add(Convert.ToString(item));
            return result;
        }
        var list = value as System.Collections.ArrayList;
        if (list != null)
        {
            foreach (object item in list)
                if (item != null) result.Add(Convert.ToString(item));
        }
        return result;
    }

    private static void Log(string message)
    {
        try
        {
            File.AppendAllText(
                Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "window-host.log"),
                DateTime.UtcNow.ToString("o") + " " + message + Environment.NewLine
            );
        }
        catch { }
    }

    private static byte[] Read(Stream input, int length)
    {
        byte[] buffer = new byte[length];
        int offset = 0;
        while (offset < length)
        {
            int count = input.Read(buffer, offset, length - offset);
            if (count == 0) throw new EndOfStreamException("Native Messaging 消息不完整。");
            offset += count;
        }
        return buffer;
    }

    private static void Write(Stream output, object response)
    {
        byte[] payload = Encoding.UTF8.GetBytes(Json.Serialize(response));
        byte[] header = BitConverter.GetBytes(payload.Length);
        output.Write(header, 0, header.Length);
        output.Write(payload, 0, payload.Length);
        output.Flush();
    }

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW", SetLastError = true)]
    private static extern IntPtr GetWindowLongPtr(IntPtr window, int index);
    [DllImport("user32.dll")]
    private static extern uint GetClipboardSequenceNumber();
}
