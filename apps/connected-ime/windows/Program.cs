using System;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace CustomImeBridge
{
    internal static class Program
    {
        [STAThread]
        private static void Main()
        {
            bool created;
            using (var singleInstance = new Mutex(true, "Local\\CustomImeBridge.Windows.v1", out created))
            {
                if (!created) { MessageBox.Show("工具已在运行，请从系统托盘打开。", "自定义输入法 · 设备同步"); return; }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                try { Application.Run(new BridgeForm()); }
                catch (Exception error) { MessageBox.Show("无法启动同步工具：" + error.Message, "启动失败", MessageBoxButtons.OK, MessageBoxIcon.Error); }
            }
        }
    }

    internal sealed class WindowsClipboard : IClipboardAdapter, IDisposable
    {
        [DllImport("user32.dll", SetLastError = true)] private static extern bool AddClipboardFormatListener(IntPtr window);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool RemoveClipboardFormatListener(IntPtr window);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool OpenClipboard(IntPtr window);
        [DllImport("user32.dll")] private static extern bool CloseClipboard();
        [DllImport("user32.dll")] private static extern bool EmptyClipboard();
        [DllImport("user32.dll")] private static extern uint GetClipboardSequenceNumber();
        [DllImport("user32.dll")] private static extern IntPtr SetClipboardData(uint format, IntPtr memory);
        [DllImport("user32.dll")] private static extern bool IsClipboardFormatAvailable(uint format);
        [DllImport("user32.dll")] private static extern IntPtr GetClipboardData(uint format);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern uint RegisterClipboardFormat(string name);
        [DllImport("kernel32.dll")] private static extern IntPtr GlobalLock(IntPtr memory);
        [DllImport("kernel32.dll")] private static extern bool GlobalUnlock(IntPtr memory);
        [DllImport("kernel32.dll")] private static extern UIntPtr GlobalSize(IntPtr memory);
        [DllImport("kernel32.dll")] private static extern IntPtr GlobalAlloc(uint flags, UIntPtr size);
        [DllImport("kernel32.dll")] private static extern IntPtr GlobalFree(IntPtr memory);
        public event Action<string> Changed;
        public bool FiltersOwnWrites { get { return true; } }
        private readonly Control owner;
        private readonly System.Windows.Forms.Timer retryTimer;
        private bool enabled;
        private readonly ClipboardSequenceFilter ownWrites = new ClipboardSequenceFilter();
        private int retries;
        public WindowsClipboard(Control owner)
        {
            this.owner = owner;
            retryTimer = new System.Windows.Forms.Timer { Interval = 70 };
            retryTimer.Tick += delegate { ReadChange(); };
        }
        public void Enable(bool value)
        {
            if (enabled == value) return;
            if (value && !AddClipboardFormatListener(owner.Handle)) throw new InvalidOperationException("无法注册剪贴板监听。");
            if (!value) RemoveClipboardFormatListener(owner.Handle);
            enabled = value;
            ownWrites.Reset();
            retryTimer.Stop();
            // Deliberately do not read the existing clipboard at activation.
        }
        public void OnClipboardUpdate()
        {
            if (!enabled) return;
            retries = 0;
            retryTimer.Start();
        }
        private void ReadChange()
        {
            retryTimer.Stop();
            if (!enabled) return;
            try
            {
                string text;
                uint sequence;
                if (!TryReadAllowedText(out text, out sequence)) { if (++retries < 4) retryTimer.Start(); return; }
                if (ownWrites.IsOwnWrite(sequence)) return;
                if (text == null) return;
                var changed = Changed;
                if (changed != null) changed(text);
            }
            catch (ExternalException) { if (++retries < 4) retryTimer.Start(); }
        }
        private bool TryReadAllowedText(out string text, out uint sequence)
        {
            text = null;
            sequence = 0;
            if (!OpenClipboard(owner.Handle)) return false;
            try
            {
                sequence = GetClipboardSequenceNumber();
                uint exclude = RegisterClipboardFormat(ClipboardPolicy.Exclude);
                uint history = RegisterClipboardFormat(ClipboardPolicy.History);
                uint cloud = RegisterClipboardFormat(ClipboardPolicy.Cloud);
                if (exclude == 0 || history == 0 || cloud == 0) return true;
                // Inspect metadata and text inside the same clipboard lock. Never use
                // GetData on untrusted custom formats, which could deserialize objects.
                if (!ClipboardPolicy.CanSync(IsClipboardFormatAvailable(exclude), ReadFlag(history), ReadFlag(cloud))) return true;
                const uint unicodeText = 13;
                if (!IsClipboardFormatAvailable(unicodeText)) return true;
                IntPtr memory = GetClipboardData(unicodeText);
                if (memory == IntPtr.Zero) return true;
                ulong size = GlobalSize(memory).ToUInt64();
                if (size < 2 || size > (ulong)(Protocol.MaxTextBytes * 2 + 2)) return true;
                IntPtr pointer = GlobalLock(memory);
                if (pointer == IntPtr.Zero) return true;
                try
                {
                    var chars = new char[(int)(size / 2)];
                    Marshal.Copy(pointer, chars, 0, chars.Length);
                    int end = Array.IndexOf(chars, '\0');
                    if (end < 0) return true;
                    text = new string(chars, 0, end);
                    sequence = GetClipboardSequenceNumber();
                    return true;
                }
                finally { GlobalUnlock(memory); }
            }
            finally { CloseClipboard(); }
        }
        private static uint? ReadFlag(uint format)
        {
            if (!IsClipboardFormatAvailable(format)) return null;
            IntPtr memory = GetClipboardData(format);
            // Malformed privacy flags are conservatively treated as opt-out.
            if (memory == IntPtr.Zero || GlobalSize(memory).ToUInt64() < 4) return 0;
            IntPtr pointer = GlobalLock(memory);
            if (pointer == IntPtr.Zero) return 0;
            try { return unchecked((uint)Marshal.ReadInt32(pointer)); }
            finally { GlobalUnlock(memory); }
        }
        public bool WriteText(string text)
        {
            if (owner.IsDisposed || !owner.IsHandleCreated) return false;
            if (owner.InvokeRequired)
            {
                try { return (bool)owner.Invoke(new Func<string, bool>(WriteText), text); }
                catch (InvalidOperationException) { return false; }
            }
            if (!enabled) return false;
            return SetText(text, false);
        }
        public bool CopyPairingString(string text) { return SetText(text, true); }
        private bool SetText(string text, bool secret)
        {
            uint[] formats = secret ? new uint[] { RegisterClipboardFormat(ClipboardPolicy.Exclude), RegisterClipboardFormat(ClipboardPolicy.History), RegisterClipboardFormat(ClipboardPolicy.Cloud), 13 } : new uint[] { 13 };
            var allocated = new IntPtr[formats.Length];
            bool opened = false;
            try
            {
                // Allocate all formats first; privacy metadata is written before text.
                // Capture the resulting sequence while still holding OpenClipboard,
                // so another application's copy cannot be mistaken for our own write.
                for (int i = 0; i < formats.Length; i++)
                {
                    if (formats[i] == 0) return false;
                    byte[] payload = formats[i] == 13 ? System.Text.Encoding.Unicode.GetBytes(text + "\0") : new byte[4];
                    allocated[i] = GlobalAlloc(0x42, new UIntPtr((uint)payload.Length));
                    if (allocated[i] == IntPtr.Zero) return false;
                    IntPtr pointer = GlobalLock(allocated[i]);
                    if (pointer == IntPtr.Zero) return false;
                    try { Marshal.Copy(payload, 0, pointer, payload.Length); }
                    finally { GlobalUnlock(allocated[i]); }
                }
                if (!OpenClipboard(owner.Handle)) return false;
                opened = true;
                if (!EmptyClipboard()) return false;
                for (int i = 0; i < formats.Length; i++)
                {
                    if (SetClipboardData(formats[i], allocated[i]) == IntPtr.Zero)
                    {
                        EmptyClipboard(); // Do not leave a secret without all privacy flags.
                        return false;
                    }
                    allocated[i] = IntPtr.Zero; // Windows now owns the memory.
                }
                ownWrites.Remember(GetClipboardSequenceNumber());
                return true;
            }
            finally
            {
                if (opened) CloseClipboard();
                for (int i = 0; i < allocated.Length; i++) if (allocated[i] != IntPtr.Zero) GlobalFree(allocated[i]);
            }
        }
        public void Dispose() { Enable(false); retryTimer.Dispose(); }
    }

    internal sealed class BridgeForm : Form
    {
        private readonly Identity identity;
        private readonly string identityPath;
        private readonly WindowsClipboard clipboard;
        private readonly SyncServer server;
        private readonly NotifyIcon tray;
        private readonly ComboBox host = new ComboBox();
        private readonly ComboBox mode = new ComboBox();
        private readonly Button configureRelay = new Button();
        private readonly Label routeInstruction = new Label();
        private readonly Label relayAddress = new Label();
        private readonly TextBox pair = new TextBox();
        private readonly Label status = new Label();
        private readonly Button toggle = new Button();
        private readonly bool previewMode;
        private bool quitting;
        private bool resourcesDisposed;
        private RelayConfig relayConfig;
        public BridgeForm() : this(false) { }
        internal BridgeForm(bool previewMode)
        {
            this.previewMode = previewMode;
            Text = "自定义输入法 · 设备同步";
            Font = new Font("Microsoft YaHei UI", 10F);
            ClientSize = new Size(720, 680);
            MinimumSize = new Size(700, 700);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(246, 248, 251);
            Icon = SystemIcons.Application;
            identityPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CustomImeBridge", "identity.dpapi");
            identity = previewMode ? Identity.Create() : Identity.LoadOrCreate(identityPath);
            if (!previewMode && File.Exists(RelayConfigPath))
            {
                try { relayConfig = RelayConfig.Load(RelayConfigPath); }
                catch { relayConfig = null; }
            }

            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(26, 22, 26, 20), ColumnCount = 1, RowCount = 11 };
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            layout.Controls.Add(new Label { Text = "手机复制，电脑粘贴。", AutoSize = true, Font = new Font(Font.FontFamily, 22F, FontStyle.Bold), Margin = new Padding(0, 0, 0, 8) });
            layout.Controls.Add(new Label { Text = "小米手机 ↔ Windows  ·  本地直连 / 跨网络中继  ·  文字同步预览版", AutoSize = true, ForeColor = Color.DimGray, Margin = new Padding(0, 0, 0, 16) });
            var modes = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, Margin = new Padding(0, 0, 0, 16) };
            mode.DropDownStyle = ComboBoxStyle.DropDownList;
            mode.Width = 235;
            mode.Items.AddRange(new object[] { "同一局域网", "跨网络中继" });
            mode.SelectedIndex = 0;
            mode.SelectedIndexChanged += delegate { UpdateModeControls(); UpdatePairing(); };
            modes.Controls.Add(mode);
            configureRelay.Text = "中继设置";
            configureRelay.AutoSize = true;
            configureRelay.Click += delegate { ConfigureRelay(); };
            modes.Controls.Add(configureRelay);
            layout.Controls.Add(modes);
            status.Text = "同步已停用 · 点击后才开始监听";
            status.AutoSize = true;
            status.ForeColor = Color.FromArgb(33, 85, 163);
            status.Margin = new Padding(0, 0, 0, 12);
            layout.Controls.Add(status);

            var toolbar = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, Margin = new Padding(0, 0, 0, 20) };
            toggle.Text = "启用同步";
            toggle.AutoSize = true;
            toggle.BackColor = Color.FromArgb(32, 78, 146);
            toggle.ForeColor = Color.White;
            toggle.FlatStyle = FlatStyle.Flat;
            toggle.Padding = new Padding(14, 7, 14, 7);
            toggle.Click += delegate { Toggle(); };
            toolbar.Controls.Add(toggle);
            var revoke = new Button { Text = "撤销配对", AutoSize = true, Padding = new Padding(10, 7, 10, 7), Margin = new Padding(12, 3, 3, 3) };
            revoke.Click += delegate { Revoke(); };
            toolbar.Controls.Add(revoke);
            layout.Controls.Add(toolbar);
            routeInstruction.AutoSize = true;
            layout.Controls.Add(routeInstruction);
            host.DropDownStyle = ComboBoxStyle.DropDownList;
            host.Dock = DockStyle.Fill;
            host.Margin = new Padding(0, 8, 0, 18);
            LoadAddresses();
            host.SelectedIndexChanged += delegate { UpdatePairing(); };
            var routePanel = new Panel { Dock = DockStyle.Fill, Height = 52, Margin = new Padding(0) };
            host.Dock = DockStyle.Top;
            relayAddress.Dock = DockStyle.Fill;
            relayAddress.Padding = new Padding(2, 10, 0, 4);
            relayAddress.ForeColor = Color.FromArgb(33, 85, 163);
            routePanel.Controls.Add(host);
            routePanel.Controls.Add(relayAddress);
            layout.Controls.Add(routePanel);
            layout.Controls.Add(new Label { Text = "2  仅把下方配对信息发给自己的手机，在输入法设置中粘贴", AutoSize = true });
            pair.Multiline = true;
            pair.ReadOnly = true;
            pair.ShortcutsEnabled = false; // Copy via the button, which adds privacy metadata.
            pair.Dock = DockStyle.Fill;
            pair.Height = 95;
            pair.ScrollBars = ScrollBars.Vertical;
            pair.Font = new Font("Consolas", 9F);
            pair.Margin = new Padding(0, 8, 0, 8);
            layout.RowStyles.Clear();
            for (int i = 0; i < 8; i++) layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 104));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.Controls.Add(pair);
            var actions = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, Margin = new Padding(0, 0, 0, 10) };
            var copy = new Button { Text = "复制配对信息", AutoSize = true };
            copy.Click += delegate
            {
                if (!pair.Text.StartsWith("imebridge://pair?", StringComparison.Ordinal)) { MessageBox.Show(this, "请先连接局域网，再刷新地址。", "尚无配对地址"); return; }
                if (!clipboard.CopyPairingString(pair.Text)) MessageBox.Show(this, "剪贴板正在被占用，请稍后重试。", "未能复制");
            };
            actions.Controls.Add(copy);
            var refresh = new Button { Text = "刷新地址", AutoSize = true };
            refresh.Click += delegate { if (mode.SelectedIndex == 0) { LoadAddresses(); UpdatePairing(); } };
            actions.Controls.Add(refresh);
            layout.Controls.Add(actions);
            layout.Controls.Add(new Label { Text = "配对信息含设备密钥，请勿公开。仅同步新复制的文字，单条最多 64 KiB，不补发旧内容。关闭窗口后继续托盘运行；请点停用或从托盘退出以停止。\r\n\r\n跨网络模式需要你配置可达的中继服务，两端均主动连接，电脑无需开放入站端口。当前未内置在线服务器。切换模式或修改配置前请先停用。", Dock = DockStyle.Fill, ForeColor = Color.DimGray, AutoSize = true, MaximumSize = new Size(660, 0) });
            Controls.Add(layout);
            IntPtr window = Handle;
            clipboard = new WindowsClipboard(this);
            server = new SyncServer(identity, clipboard);
            server.StatusChanged += SetStatus;
            tray = new NotifyIcon { Icon = SystemIcons.Application, Text = "设备同步 · 已停用", Visible = !previewMode };
            var menu = new ContextMenuStrip();
            menu.Items.Add("打开设置", null, delegate { ShowSettings(); });
            menu.Items.Add("启用 / 停用同步", null, delegate { Toggle(); });
            menu.Items.Add("退出", null, delegate { quitting = true; Close(); });
            tray.ContextMenuStrip = menu;
            tray.DoubleClick += delegate { ShowSettings(); };
            FormClosing += OnFormClosingRequested;
            UpdateModeControls();
            UpdatePairing();
        }
        private string RelayConfigPath { get { return Path.Combine(Path.GetDirectoryName(identityPath), "relay.dpapi"); } }
        private void UpdateModeControls()
        {
            bool relay = mode.SelectedIndex == 1;
            bool running = server != null && server.IsRunning;
            mode.Enabled = !running;
            configureRelay.Enabled = relay && !running;
            if (!running && status.Text.StartsWith("同步已停用", StringComparison.Ordinal)) status.Text = relay ? "同步已停用 · 点击后连接中继" : "同步已停用 · 点击后开始监听";
            host.Visible = !relay;
            relayAddress.Visible = relay;
            routeInstruction.Text = relay ? "1  两端连接同一中继服务；可分别使用 Wi-Fi、手机流量或其他网络" : "1  手机与电脑连接同一个可信 Wi-Fi，选择电脑的局域网地址";
            relayAddress.Text = relayConfig == null ? "尚未配置中继 · 点击“中继设置”导入服务器配置" : "中继地址：" + relayConfig.Host + ":" + relayConfig.Port;
        }
        private void ConfigureRelay()
        {
            if (server.IsRunning) return;
            using (var dialog = new Form { Text = "配置跨网络中继", ClientSize = new Size(640, 290), StartPosition = FormStartPosition.CenterParent, Font = Font, MinimizeBox = false, MaximizeBox = false, FormBorderStyle = FormBorderStyle.FixedDialog })
            {
                var description = new Label { Text = "粘贴自己的中继服务器生成的 imebridge://relay 配置。\r\n配置含访问密钥，仅保存在当前 Windows 用户的加密文件中。", Location = new Point(18, 18), Size = new Size(602, 50) };
                var input = new TextBox { Multiline = true, ScrollBars = ScrollBars.Vertical, Location = new Point(18, 80), Size = new Size(602, 125) };
                var save = new Button { Text = "验证并保存", Location = new Point(470, 225), Size = new Size(150, 34) };
                save.Click += delegate
                {
                    try
                    {
                        var parsed = RelayConfig.Parse(input.Text);
                        parsed.Save(RelayConfigPath);
                        relayConfig = parsed;
                        dialog.DialogResult = DialogResult.OK;
                    }
                    catch (Exception error) { MessageBox.Show(dialog, error is FormatException ? error.Message : "无法保存中继配置，请检查应用数据目录访问权限。", "配置未保存"); }
                };
                dialog.Controls.Add(description); dialog.Controls.Add(input); dialog.Controls.Add(save);
                if (dialog.ShowDialog(this) == DialogResult.OK) { UpdateModeControls(); UpdatePairing(); SetStatus("中继配置已保存 · 点击启用同步后连接"); }
            }
        }
        internal void PreviewRelayMode()
        {
            if (!previewMode) return;
            relayConfig = RelayConfig.Parse("imebridge://relay?host=relay.example.com&port=443&fp=" + new string('0', 64) + "&access=" + new string('A', 43));
            mode.SelectedIndex = 1;
        }
        private void LoadAddresses()
        {
            host.Items.Clear();
            if (previewMode) { host.Items.Add("192.0.2.1"); host.SelectedIndex = 0; return; }
            foreach (NetworkInterface adapter in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (adapter.OperationalStatus != OperationalStatus.Up || adapter.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                foreach (UnicastIPAddressInformation address in adapter.GetIPProperties().UnicastAddresses)
                    if (IsPrivateIpv4(address.Address) && !host.Items.Contains(address.Address.ToString()))
                        host.Items.Add(address.Address.ToString());
            }
            if (host.Items.Count == 0) host.Items.Add("未发现局域网 IPv4 地址");
            host.SelectedIndex = 0;
        }
        private static bool IsPrivateIpv4(IPAddress address)
        {
            if (address.AddressFamily != AddressFamily.InterNetwork) return false;
            byte[] bytes = address.GetAddressBytes();
            return bytes[0] == 10 || (bytes[0] == 172 && bytes[1] >= 16 && bytes[1] <= 31) || (bytes[0] == 192 && bytes[1] == 168);
        }
        private void UpdatePairing()
        {
            if (identity == null || host.SelectedItem == null) return;
            if (mode.SelectedIndex == 1)
            {
                pair.Text = relayConfig == null ? "请先点击“中继设置”，导入服务器生成的配置。" : relayConfig.PairingUri(identity);
                if (previewMode && relayConfig != null) pair.Text = "imebridge://pair?mode=relay&host=relay.example.com&port=443&rfp=" + new string('0', 64) + "&access=" + new string('A', 43) + "&fp=" + new string('0', 64) + "&token=" + new string('A', 43);
                return;
            }
            IPAddress address;
            if (!IPAddress.TryParse(host.SelectedItem.ToString(), out address)) { pair.Text = "请先让电脑连接可信的局域网，再点击“刷新地址”。"; return; }
            pair.Text = previewMode ? "imebridge://pair?host=192.0.2.1&port=42179&fp=" + new string('0', 64) + "&token=" + new string('A', 43) : identity.PairingUri(host.SelectedItem.ToString(), Protocol.DefaultPort);
        }
        private void SetStatus(string text)
        {
            if (IsDisposed || Disposing) return;
            if (InvokeRequired)
            {
                try { BeginInvoke(new Action<string>(SetStatus), text); } catch (InvalidOperationException) { }
                return;
            }
            status.Text = text;
            if (tray != null) tray.Text = server != null && server.IsRunning ? "设备同步 · 已启用" : "设备同步 · 已停用";
        }
        private void Toggle()
        {
            if (server.IsRunning) { clipboard.Enable(false); server.Stop(); toggle.Text = "启用同步"; UpdateModeControls(); }
            else
            {
                IPAddress selectedAddress;
                if (mode.SelectedIndex == 1 && relayConfig == null) { MessageBox.Show(this, "请先在“中继设置”中导入自己的服务器配置。", "尚未配置中继"); return; }
                if (mode.SelectedIndex == 0 && !IPAddress.TryParse(host.SelectedItem.ToString(), out selectedAddress)) { MessageBox.Show(this, "请先连接可信的局域网，再刷新地址。", "尚无局域网连接"); return; }
                try
                {
                    clipboard.Enable(true);
                    if (mode.SelectedIndex == 1) server.StartRelay(relayConfig); else server.Start(IPAddress.Any, Protocol.DefaultPort);
                    toggle.Text = "停用同步";
                    UpdateModeControls();
                }
                catch (Exception error)
                {
                    clipboard.Enable(false);
                    server.Stop();
                    MessageBox.Show(this, "无法启用同步：" + error.Message, "连接设置", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
            }
        }
        private void Revoke()
        {
            clipboard.Enable(false);
            server.Stop();
            toggle.Text = "启用同步";
            UpdateModeControls();
            identity.RotateToken();
            try { identity.Save(identityPath); UpdatePairing(); SetStatus("旧配对已撤销 · 使用新配对信息重新连接"); }
            catch (Exception error)
            {
                toggle.Enabled = false;
                UpdatePairing();
                SetStatus("未能保存撤销结果 · 同步已停用");
                MessageBox.Show(this, "新密钥保存失败。本次同步已停用，但旧凭据在重启后仍可能有效。请解决文件访问问题后重新撤销。\r\n" + error.Message, "撤销未完成");
            }
        }
        private void ShowSettings() { Show(); WindowState = FormWindowState.Normal; Activate(); }
        private void OnFormClosingRequested(object sender, FormClosingEventArgs args)
        {
            if (!quitting && args.CloseReason == CloseReason.UserClosing)
            {
                args.Cancel = true;
                Hide();
                tray.ShowBalloonTip(2500, "设备同步", server.IsRunning ? "同步继续运行；从托盘菜单可以停用或退出。" : "工具已收起；同步保持停用。", ToolTipIcon.Info);
                return;
            }
        }
        protected override void Dispose(bool disposing)
        {
            if (disposing && !resourcesDisposed)
            {
                resourcesDisposed = true;
                if (tray != null) tray.Visible = false;
                if (clipboard != null) clipboard.Enable(false);
                if (server != null) server.Dispose();
                if (clipboard != null) clipboard.Dispose();
                if (identity != null) identity.Dispose();
                if (tray != null) tray.Dispose();
            }
            base.Dispose(disposing);
        }
        protected override void WndProc(ref Message message)
        {
            if (message.Msg == 0x031D && clipboard != null) clipboard.OnClipboardUpdate();
            base.WndProc(ref message);
        }
    }
}
