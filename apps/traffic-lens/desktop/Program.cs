using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

[assembly: System.Reflection.AssemblyTitle("流量透镜")]
[assembly: System.Reflection.AssemblyProduct("Traffic Lens Desktop")]
[assembly: System.Reflection.AssemblyDescription("本机流量记录与软件、网站用量明细")]
[assembly: System.Reflection.AssemblyVersion("2.0.0.0")]
[assembly: System.Reflection.AssemblyFileVersion("2.0.0.0")]

namespace TrafficLens.Desktop
{
    internal static class Program
    {
        [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] private static extern bool ShowWindowAsync(IntPtr hwnd, int command);
        [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
        [DllImport("shell32.dll", CharSet = CharSet.Unicode)] private static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

        [STAThread]
        private static void Main(string[] args)
        {
            try { SetProcessDPIAware(); } catch { }
            try { SetCurrentProcessExplicitAppUserModelID("TrafficLens.Desktop"); } catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            string root = AppDomain.CurrentDomain.BaseDirectory;
            if (args.Length > 0 && args[0] == "--self-test")
            {
                string report = args.Length > 1 ? args[1] : Path.Combine(Path.GetTempPath(), "traffic-native-test.json");
                try { File.WriteAllText(report, SelfTestAsync(root).GetAwaiter().GetResult(), new UTF8Encoding(false)); }
                catch (Exception ex) { File.WriteAllText(report, Json.Serialize(new { ok = false, error = ex.Message }), new UTF8Encoding(false)); Environment.ExitCode = 1; }
                return;
            }
            bool created;
            using (var mutex = new Mutex(true, "Local\\TrafficLensDesktop-" + Environment.UserName, out created))
            {
                if (!created)
                {
                    foreach (var process in Process.GetProcessesByName("TrafficLens"))
                    {
                        if (process.Id != Process.GetCurrentProcess().Id && process.MainWindowHandle != IntPtr.Zero)
                        { ShowWindowAsync(process.MainWindowHandle, 9); SetForegroundWindow(process.MainWindowHandle); break; }
                    }
                    return;
                }
                Application.ThreadException += delegate(object sender, ThreadExceptionEventArgs e) { MessageBox.Show(e.Exception.Message, "流量透镜", MessageBoxButtons.OK, MessageBoxIcon.Error); };
                try
                {
                    using (var client = new BackendClient(root))
                    using (var window = new MainForm(client)) Application.Run(window);
                }
                catch (Exception ex) { MessageBox.Show(ex.Message, "流量透镜无法启动", MessageBoxButtons.OK, MessageBoxIcon.Error); Environment.ExitCode = 1; }
                finally { mutex.ReleaseMutex(); }
            }
        }

        private static async Task<string> SelfTestAsync(string root)
        {
            using (var client = new BackendClient(root))
            {
                await client.EnsureReadyAsync().ConfigureAwait(false);
                var data = await client.DashboardAsync("range=today&route=all&device=all").ConfigureAwait(false);
                var filtered = await client.DashboardAsync("range=today&route=proxy&app=" + Uri.EscapeDataString("未识别软件")).ConfigureAwait(false);
                string csv = await client.CsvAsync("range=today&route=proxy").ConfigureAwait(false);
                return Json.Serialize(new { ok = true, connected = Json.Flag(Json.Get(data, "status"), "connected"), appGroups = Json.Items(data, "apps").Count, hostGroups = Json.Items(data, "hosts").Count, devices = Json.Items(data, "devices").Count, observedBytes = Json.Number(Json.Get(data, "totals"), "observedTotal"), filteredHosts = Json.Items(filtered, "hosts").Count, csvHeaderValid = csv.StartsWith("\ufeff\"设备\"") || csv.StartsWith("\"设备\"") });
            }
        }
    }
}
