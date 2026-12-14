using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace TrafficLens.Desktop
{
    internal static class Json
    {
        public static Dictionary<string, object> Obj(object value)
        { return value as Dictionary<string, object> ?? new Dictionary<string, object>(); }
        public static object Get(object value, string key)
        { object result; return Obj(value).TryGetValue(key, out result) ? result : null; }
        public static string Text(object value, string key)
        { return Convert.ToString(Get(value, key)) ?? ""; }
        public static double Number(object value, string key)
        { double result; return Double.TryParse(Convert.ToString(Get(value, key)), System.Globalization.NumberStyles.Any, System.Globalization.CultureInfo.InvariantCulture, out result) ? result : 0; }
        public static bool Flag(object value, string key)
        { return Get(value, key) is bool && (bool)Get(value, key); }
        public static List<object> Items(object value, string key)
        {
            var result = new List<object>(); var sequence = Get(value, key) as IEnumerable;
            if (sequence != null && !(sequence is string)) foreach (var item in sequence) result.Add(item);
            return result;
        }
        public static object Parse(string value)
        { return new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024, RecursionLimit = 80 }.DeserializeObject(value.TrimStart('\ufeff')); }
        public static string Serialize(object value)
        { return new JavaScriptSerializer { MaxJsonLength = 32 * 1024 * 1024 }.Serialize(value); }
    }

    internal sealed class BackendClient : IDisposable
    {
        public string Root { get; private set; }
        public string BaseUrl { get; private set; }
        private readonly HttpClient http;
        private readonly SemaphoreSlim readyLock = new SemaphoreSlim(1, 1);
        private bool loggedIn;
        private bool disposed;

        public BackendClient(string root)
        {
            Root = Path.GetFullPath(root);
            var settingsPath = Path.Combine(Root, "windows-settings.json");
            if (!File.Exists(settingsPath)) throw new InvalidOperationException("没有找到本机安装配置，请运行安装程序。");
            var settings = Json.Parse(File.ReadAllText(settingsPath, Encoding.UTF8));
            int port = (int)Json.Number(settings, "port");
            if (port < 1024 || port > 65535) throw new InvalidOperationException("本机服务端口无效。");
            BaseUrl = "http://127.0.0.1:" + port;
            var handler = new HttpClientHandler { UseProxy = false, UseCookies = true, CookieContainer = new CookieContainer(), AllowAutoRedirect = false };
            http = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(12) };
            http.DefaultRequestHeaders.TryAddWithoutValidation("Origin", BaseUrl);
            http.DefaultRequestHeaders.TryAddWithoutValidation("Cache-Control", "no-store");
        }

        public async Task<bool> IsRunningAsync()
        {
            if (disposed) return false;
            try
            {
                using (var deadline = new CancellationTokenSource(1600))
                using (var response = await http.GetAsync(BaseUrl + "/api/health", deadline.Token).ConfigureAwait(false))
                {
                    if (!response.IsSuccessStatusCode) return false;
                    return Json.Flag(Json.Parse(await response.Content.ReadAsStringAsync().ConfigureAwait(false)), "ok");
                }
            }
            catch { return false; }
        }

        public async Task EnsureReadyAsync()
        {
            await readyLock.WaitAsync().ConfigureAwait(false);
            try
            {
                if (!await IsRunningAsync().ConfigureAwait(false))
                {
                    string node = Path.Combine(Root, "runtime", "node.exe");
                    string host = Path.Combine(Root, "windows-host.mjs");
                    if (!File.Exists(node) || !File.Exists(host)) throw new IOException("后台程序不完整，请重新安装流量透镜。");
                    Process.Start(new ProcessStartInfo(node, Quote(host)) { WorkingDirectory = Root, UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden });
                    bool started = false;
                    for (int i = 0; i < 25; i++)
                    {
                        await Task.Delay(400).ConfigureAwait(false);
                        if (await IsRunningAsync().ConfigureAwait(false)) { started = true; break; }
                    }
                    if (!started) throw new IOException("后台未能启动，请查看安装目录 data 中的 background.log。");
                }
                await LoginAsync().ConfigureAwait(false);
            }
            finally { readyLock.Release(); }
        }

        private async Task LoginAsync()
        {
            string protectedPath = Path.Combine(Root, "data", "desktop-login.bin");
            if (File.Exists(protectedPath))
            {
                try
                {
                    string saved = Encoding.UTF8.GetString(ProtectedData.Unprotect(File.ReadAllBytes(protectedPath), null, DataProtectionScope.CurrentUser));
                    await AuthenticateAsync(saved).ConfigureAwait(false); return;
                }
                catch (CryptographicException) { }
            }
            string passwordPath = Path.Combine(Root, "data", "initial-password.txt");
            if (!File.Exists(passwordPath)) throw new AuthenticationException("请输入流量账本的面板密码。");
            string password = File.ReadAllText(passwordPath, Encoding.UTF8).Trim();
            await AuthenticateAsync(password).ConfigureAwait(false);
        }
        public async Task LoginWithPasswordAsync(string password)
        {
            await AuthenticateAsync(password).ConfigureAwait(false);
            byte[] protectedBytes = ProtectedData.Protect(Encoding.UTF8.GetBytes(password), null, DataProtectionScope.CurrentUser);
            File.WriteAllBytes(Path.Combine(Root, "data", "desktop-login.bin"), protectedBytes);
        }
        private async Task AuthenticateAsync(string password)
        {
            using (var request = new HttpRequestMessage(HttpMethod.Post, BaseUrl + "/api/login"))
            {
                request.Content = new StringContent(Json.Serialize(new { username = "owner", password = password }), Encoding.UTF8, "application/json");
                using (var response = await http.SendAsync(request).ConfigureAwait(false))
                {
                    if (response.StatusCode == HttpStatusCode.Unauthorized) throw new AuthenticationException("本机登录凭据已失效，请输入流量账本的面板密码。");
                    if (!response.IsSuccessStatusCode) throw new InvalidOperationException("本机登录暂时失败，请稍后重试。");
                    loggedIn = true;
                }
            }
        }

        private async Task<string> SendAsync(HttpMethod method, string relative, object body, bool retry)
        {
            if (disposed) throw new ObjectDisposedException("BackendClient");
            if (!loggedIn) await LoginAsync().ConfigureAwait(false);
            using (var request = new HttpRequestMessage(method, BaseUrl + relative))
            {
                if (body != null) request.Content = new StringContent(Json.Serialize(body), Encoding.UTF8, "application/json");
                using (var response = await http.SendAsync(request).ConfigureAwait(false))
                {
                    if (response.StatusCode == HttpStatusCode.Unauthorized && retry)
                    {
                        loggedIn = false; await LoginAsync().ConfigureAwait(false);
                        return await SendAsync(method, relative, body, false).ConfigureAwait(false);
                    }
                    string text = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                    if (!response.IsSuccessStatusCode)
                    {
                        string message = "服务请求失败（" + (int)response.StatusCode + "）";
                        try { var error = Json.Text(Json.Parse(text), "error"); if (!String.IsNullOrEmpty(error)) message = error; } catch { }
                        throw new InvalidOperationException(message);
                    }
                    return text;
                }
            }
        }
        public async Task<Dictionary<string, object>> DashboardAsync(string query)
        { return Json.Obj(Json.Parse(await SendAsync(HttpMethod.Get, "/api/dashboard?" + query, null, true).ConfigureAwait(false))); }
        public Task<string> CsvAsync(string query)
        { return SendAsync(HttpMethod.Get, "/api/export.csv?" + query, null, true); }
        public async Task<Dictionary<string, object>> CreateDeviceAsync(string name)
        { return Json.Obj(Json.Parse(await SendAsync(HttpMethod.Post, "/api/devices", new { name = name }, true).ConfigureAwait(false))); }
        public async Task RevokeDeviceAsync(string id)
        { await SendAsync(HttpMethod.Delete, "/api/devices/" + Uri.EscapeDataString(id), null, true).ConfigureAwait(false); }
        public async Task StopAsync()
        {
            string request = Path.Combine(Root, "data", "stop.request");
            File.WriteAllText(request, "stop", Encoding.ASCII);
            for (int i = 0; i < 35; i++)
            {
                await Task.Delay(500).ConfigureAwait(false);
                if (!await IsRunningAsync().ConfigureAwait(false)) { loggedIn = false; return; }
            }
            throw new InvalidOperationException("后台仍在保存数据，请稍后再检查状态。");
        }
        internal static string Quote(string value) { return "\"" + value.Replace("\"", "") + "\""; }
        public void Dispose() { if (disposed) return; disposed = true; http.Dispose(); readyLock.Dispose(); }
    }
}
