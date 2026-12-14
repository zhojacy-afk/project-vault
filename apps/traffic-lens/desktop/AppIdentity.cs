using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;

namespace TrafficLens.Desktop
{
    internal sealed class AppIdentity
    {
        public string ProcessName = "", ProductName = "", ExecutablePath = "", IconSourcePath = "", IconSourceDescription = "";
        public Image Image;
        public bool Resolved, FromCache;
        public DateTime AttemptedAt;
    }

    // Images come from local executable resources. Network lookups are never used.
    internal sealed class AppIdentityCache : IDisposable
    {
        private readonly object sync = new object();
        private readonly Dictionary<string, AppIdentity> entries = new Dictionary<string, AppIdentity>(StringComparer.OrdinalIgnoreCase);
        private readonly HashSet<string> pending = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        private readonly string cacheDirectory;
        private readonly AppIdentity generic, unknown;
        private bool disposed;

        public AppIdentityCache(string root)
        {
            cacheDirectory = Path.Combine(root, "data", "app-icons");
            generic = new AppIdentity { Image = SystemIcons.Application.ToBitmap() };
            unknown = new AppIdentity { Image = SystemIcons.Question.ToBitmap() };
        }

        public AppIdentity Get(string name)
        {
            lock (sync)
            {
                AppIdentity value;
                if (entries.TryGetValue(name ?? "", out value)) return value;
                return IsExecutableName(name) ? generic : unknown;
            }
        }

        public string Describe(string name)
        {
            AppIdentity value = Get(name);
            if (!IsExecutableName(name)) return (name ?? "未识别软件") + "\r\n这些记录缺少进程身份，不能可靠补成软件名；不能仅凭访问域名确定具体软件。";
            if (!value.Resolved) return "进程：" + name + "\r\n未找到可读取的本机程序文件，显示 Windows 通用程序图标。";
            string product = value.ProductName.Length > 0 ? value.ProductName + "\r\n" : "";
            if (value.IconSourceDescription.Length > 0) return product + "进程：" + name + "\r\n" + value.ExecutablePath + "\r\n图标：" + value.IconSourceDescription + (value.FromCache ? "（本机缓存）" : "") + "\r\n" + value.IconSourcePath;
            return product + "进程：" + name + "\r\n" + value.ExecutablePath + (value.FromCache ? "\r\n图标来自此电脑此前保存的程序图标。" : "\r\n图标来自本机程序文件。");
        }

        public Task WarmAsync(IEnumerable<string> names)
        {
            var work = new List<string>();
            lock (sync)
            {
                if (disposed) return Task.FromResult(0);
                foreach (string name in names.Where(IsExecutableName).Distinct(StringComparer.OrdinalIgnoreCase))
                {
                    AppIdentity entry;
                    if (entries.TryGetValue(name, out entry) && (entry.Resolved || DateTime.UtcNow - entry.AttemptedAt < TimeSpan.FromSeconds(60))) continue;
                    if (pending.Add(name)) work.Add(name);
                }
            }
            if (work.Count == 0) return Task.FromResult(0);
            return Task.Run(delegate
            {
                foreach (string name in work)
                {
                    lock (sync) { if (disposed) { pending.Remove(name); continue; } }
                    AppIdentity entry = null;
                    try { entry = Resolve(name); } catch { }
                    if (entry == null) entry = new AppIdentity { ProcessName = name, Image = generic.Image, AttemptedAt = DateTime.UtcNow };
                    lock (sync)
                    {
                        pending.Remove(name);
                        if (disposed) { if (entry.Resolved && entry.Image != null) entry.Image.Dispose(); }
                        else entries[name] = entry;
                    }
                }
            });
        }

        private AppIdentity Resolve(string name)
        {
            string executable = RunningExecutable(name);
            if (executable == null)
                foreach (string candidate in StandardPaths(name))
                    if (IsLocalExecutable(candidate, name)) { executable = candidate; break; }
            if (executable != null)
            {
                try
                {
                    string iconExecutable = executable;
                    bool codexMainIcon = false;
                    if (String.Equals(name, "codex.exe", StringComparison.OrdinalIgnoreCase) && IsCodexHelperPath(executable))
                    {
                        string main = RunningExecutable("ChatGPT.exe", IsCodexMainProduct) ?? RunningExecutable("Codex.exe", IsCodexMainProduct);
                        if (main != null) { iconExecutable = main; codexMainIcon = true; }
                    }
                    using (Icon icon = Icon.ExtractAssociatedIcon(iconExecutable))
                    {
                        if (icon != null)
                        {
                            var entry = new AppIdentity { ProcessName = name, ExecutablePath = executable, Image = icon.ToBitmap(), Resolved = true, AttemptedAt = DateTime.UtcNow };
                            try { var info = FileVersionInfo.GetVersionInfo(iconExecutable); entry.ProductName = Clean(info.ProductName, 160); if (entry.ProductName.Length == 0) entry.ProductName = Clean(info.FileDescription, 160); } catch { }
                            if (codexMainIcon) { entry.IconSourcePath = iconExecutable; entry.IconSourceDescription = "来自所属 Codex 主程序"; }
                            Save(entry);
                            return entry;
                        }
                    }
                }
                catch { }
            }
            return Read(name);
        }

        private static bool IsExecutableName(string value)
        {
            if (String.IsNullOrWhiteSpace(value) || value.Length > 200 || !value.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) return false;
            return value.IndexOfAny(Path.GetInvalidFileNameChars()) < 0 && value.IndexOf('\\') < 0 && value.IndexOf('/') < 0;
        }

        private static string RunningExecutable(string name, Func<string, bool> accept = null)
        {
            Process[] processes;
            try { processes = Process.GetProcessesByName(Path.GetFileNameWithoutExtension(name)); } catch { return null; }
            string found = null;
            foreach (Process process in processes)
            {
                using (process)
                {
                    if (found != null) continue;
                    string path = null;
                    try { path = process.MainModule.FileName; } catch { }
                    if (path == null) path = LimitedProcessPath(process.Id);
                    if (IsLocalExecutable(path, name) && (accept == null || accept(path))) found = path;
                }
            }
            return found;
        }

        private static bool IsCodexHelperPath(string path)
        {
            try
            {
                string folder = Path.GetFullPath(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"OpenAI\Codex\bin")) + Path.DirectorySeparatorChar;
                return Path.GetFullPath(path).StartsWith(folder, StringComparison.OrdinalIgnoreCase);
            }
            catch { return false; }
        }

        private static bool IsCodexMainProduct(string path)
        {
            try { return !IsCodexHelperPath(path) && String.Equals(FileVersionInfo.GetVersionInfo(path).ProductName, "Codex", StringComparison.OrdinalIgnoreCase); }
            catch { return false; }
        }

        private static string LimitedProcessPath(int pid)
        {
            IntPtr handle = IntPtr.Zero;
            try
            {
                handle = OpenProcess(0x1000, false, pid);
                if (handle == IntPtr.Zero) return null;
                var buffer = new StringBuilder(32768); int length = buffer.Capacity;
                return QueryFullProcessImageName(handle, 0, buffer, ref length) ? buffer.ToString() : null;
            }
            catch { return null; }
            finally { if (handle != IntPtr.Zero) CloseHandle(handle); }
        }

        private static bool IsLocalExecutable(string path, string name)
        {
            if (String.IsNullOrWhiteSpace(path)) return false;
            try
            {
                if (path.Length < 3 || !Char.IsLetter(path[0]) || path[1] != ':' || path[2] != '\\') return false;
                if (!String.Equals(Path.GetFileName(path), name, StringComparison.OrdinalIgnoreCase)) return false;
                var drive = new DriveInfo(Path.GetPathRoot(path));
                return drive.DriveType != DriveType.Network && File.Exists(path);
            }
            catch { return false; }
        }

        private static IEnumerable<string> StandardPaths(string name)
        {
            string relative = null;
            if (String.Equals(name, "chrome.exe", StringComparison.OrdinalIgnoreCase)) relative = @"Google\Chrome\Application\chrome.exe";
            else if (String.Equals(name, "msedge.exe", StringComparison.OrdinalIgnoreCase)) relative = @"Microsoft\Edge\Application\msedge.exe";
            else if (String.Equals(name, "firefox.exe", StringComparison.OrdinalIgnoreCase)) relative = @"Mozilla Firefox\firefox.exe";
            if (relative != null)
            {
                yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), relative);
                yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), relative);
                yield return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), relative);
            }
            if (String.Equals(name, "svchost.exe", StringComparison.OrdinalIgnoreCase) || String.Equals(name, "dllhost.exe", StringComparison.OrdinalIgnoreCase))
                yield return Path.Combine(Environment.SystemDirectory, name);
        }

        private void Save(AppIdentity entry)
        {
            try
            {
                Directory.CreateDirectory(cacheDirectory);
                string key = Key(entry.ProcessName);
                entry.Image.Save(Path.Combine(cacheDirectory, key + ".png"), ImageFormat.Png);
                File.WriteAllText(Path.Combine(cacheDirectory, key + ".json"), Json.Serialize(new { processName = entry.ProcessName, productName = entry.ProductName, executablePath = entry.ExecutablePath, iconSourcePath = entry.IconSourcePath, iconSourceDescription = entry.IconSourceDescription }), new UTF8Encoding(false));
            }
            catch { }
        }

        private AppIdentity Read(string name)
        {
            try
            {
                string key = Key(name), imagePath = Path.Combine(cacheDirectory, key + ".png");
                var meta = Json.Parse(File.ReadAllText(Path.Combine(cacheDirectory, key + ".json"), Encoding.UTF8));
                if (!String.Equals(Json.Text(meta, "processName"), name, StringComparison.OrdinalIgnoreCase)) return null;
                var file = new FileInfo(imagePath);
                if (!file.Exists || file.Length > 1024 * 1024) return null;
                using (Image image = Image.FromFile(imagePath))
                {
                    if (image.Width > 256 || image.Height > 256) return null;
                    return new AppIdentity { ProcessName = name, ProductName = Clean(Json.Text(meta, "productName"), 160), ExecutablePath = Clean(Json.Text(meta, "executablePath"), 1024), IconSourcePath = Clean(Json.Text(meta, "iconSourcePath"), 1024), IconSourceDescription = Clean(Json.Text(meta, "iconSourceDescription"), 160), Image = new Bitmap(image), Resolved = true, FromCache = true, AttemptedAt = DateTime.UtcNow };
                }
            }
            catch { return null; }
        }

        private static string Clean(string value, int limit)
        { value = (value ?? "").Replace('\r', ' ').Replace('\n', ' ').Trim(); return value.Length > limit ? value.Substring(0, limit) : value; }
        private static string Key(string name)
        { using (var hash = SHA256.Create()) return BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(name.ToLowerInvariant()))).Replace("-", "").ToLowerInvariant(); }

        public void Dispose()
        {
            lock (sync)
            {
                if (disposed) return; disposed = true;
                foreach (AppIdentity entry in entries.Values) if (entry.Resolved && entry.Image != null) entry.Image.Dispose();
                entries.Clear(); pending.Clear(); generic.Image.Dispose(); unknown.Image.Dispose();
            }
        }

        [DllImport("kernel32.dll", SetLastError = true)] private static extern IntPtr OpenProcess(uint access, bool inherit, int id);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] private static extern bool QueryFullProcessImageName(IntPtr process, int flags, StringBuilder path, ref int size);
        [DllImport("kernel32.dll")] private static extern bool CloseHandle(IntPtr handle);
    }
}
