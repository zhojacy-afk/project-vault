using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace TrafficLens.Desktop
{
    internal sealed class MainForm : Form
    {
        private readonly BackendClient client;
        private readonly AppIdentityCache appIdentities;
        private readonly Timer poll = new Timer();
        private readonly Timer searchDelay = new Timer();
        private readonly ToolTip hints = new ToolTip();
        private bool busy, ready, paused, changing, closing, transitioning;
        private int filterVersion;
        private string selectedApp = "", selectedHost = "";
        private Dictionary<string, object> latest;
        private ComboBox range, route, device;
        private TextBox search;
        private Label status, filterLabel, totalValue, transferValue, speedValue, speedNote, quotaValue, quotaNote, quotaSource, footer, routeFooter;
        private Button pauseButton, clearButton, exportButton;
        private TrafficGrid apps, hosts, connections, devices;
        private TrendView trend;
        private readonly Color ink = Color.FromArgb(36, 54, 48);
        private readonly Color accent = Color.FromArgb(43, 112, 85);
        private readonly Color muted = Color.FromArgb(101, 117, 108);
        private static readonly DateTime Epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);

        public MainForm(BackendClient backend)
        {
            SuspendLayout();
            AutoScaleDimensions = new SizeF(96F, 96F);
            AutoScaleMode = AutoScaleMode.Dpi;
            client = backend;
            appIdentities = new AppIdentityCache(client.Root);
            Text = "流量透镜";
            StartPosition = FormStartPosition.CenterScreen;
            Size = new Size(1280, 900);
            MinimumSize = new Size(940, 720);
            Font = new Font("Microsoft YaHei UI", 10F);
            BackColor = Color.FromArgb(246, 248, 246);
            ForeColor = ink;
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            Build();
            poll.Interval = 3000;
            poll.Tick += async delegate { if (ready && !paused && Visible && WindowState != FormWindowState.Minimized) await RefreshDataAsync(); };
            searchDelay.Interval = 350;
            searchDelay.Tick += async delegate { searchDelay.Stop(); await RefreshDataAsync(); };
            Shown += async delegate { await StartAsync(); if (!closing) poll.Start(); };
            FormClosing += delegate { closing = true; poll.Stop(); searchDelay.Stop(); };
            FormClosed += delegate { hints.Dispose(); poll.Dispose(); searchDelay.Dispose(); appIdentities.Dispose(); };
            ResumeLayout(false);
            PerformAutoScale();
        }

        private Label LabelOf(string text, float size, FontStyle style)
        { return new Label { Text = text, Font = new Font("Microsoft YaHei UI", size, style), ForeColor = ink, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft, AutoEllipsis = true, Margin = Padding.Empty }; }
        private Button ButtonOf(string text, int width, bool primary)
        {
            var b = new Button { Text = text, Width = width, Height = 34, FlatStyle = FlatStyle.Flat, BackColor = primary ? ink : Color.White, ForeColor = primary ? Color.White : ink, Cursor = Cursors.Hand, Margin = new Padding(0, 0, 8, 0), UseVisualStyleBackColor = false };
            b.FlatAppearance.BorderColor = Color.FromArgb(217, 226, 220); b.FlatAppearance.BorderSize = 1;
            return b;
        }
        private ComboBox Combo(int width)
        { return new ComboBox { Width = width, DropDownStyle = ComboBoxStyle.DropDownList, FlatStyle = FlatStyle.Flat, BackColor = Color.White, ForeColor = ink, Margin = new Padding(0, 3, 8, 0) }; }
        private TableLayoutPanel Table(int columns)
        { return new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = columns, Margin = Padding.Empty, Padding = Padding.Empty, BackColor = Color.Transparent }; }

        private void Build()
        {
            var main = Table(1); main.Padding = new Padding(24, 16, 24, 12); main.RowCount = 6;
            main.RowStyles.Add(new RowStyle(SizeType.Absolute, 77)); main.RowStyles.Add(new RowStyle(SizeType.Absolute, 45));
            main.RowStyles.Add(new RowStyle(SizeType.Absolute, 31)); main.RowStyles.Add(new RowStyle(SizeType.Absolute, 151));
            main.RowStyles.Add(new RowStyle(SizeType.Percent, 100)); main.RowStyles.Add(new RowStyle(SizeType.Absolute, 41));
            Controls.Add(main);

            var header = Table(2); header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 55)); header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 45));
            var title = Table(1); title.RowCount = 2; title.RowStyles.Add(new RowStyle(SizeType.Absolute, 43)); title.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            title.Controls.Add(LabelOf("流量透镜", 24, FontStyle.Bold), 0, 0);
            var subtitle = LabelOf("WINDOWS 独立应用  /  这台电脑上的流量账本", 9F, FontStyle.Regular); subtitle.ForeColor = muted; title.Controls.Add(subtitle, 0, 1);
            header.Controls.Add(title, 0, 0);
            var right = Table(3); right.Padding = new Padding(0, 18, 0, 25); right.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100)); right.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 78)); right.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 100));
            pauseButton = ButtonOf("暂停记录", 100, false); pauseButton.Dock = DockStyle.Fill; pauseButton.Margin = Padding.Empty; pauseButton.Click += async delegate { await ToggleCollectionAsync(); }; right.Controls.Add(pauseButton, 2, 0);
            var refresh = ButtonOf("刷新", 70, false); refresh.Dock = DockStyle.Fill; refresh.Click += async delegate { if (transitioning) return; if (paused) { footer.Text = "记录已暂停。点击“继续记录”恢复后台。"; return; } if (ready) await RefreshDataAsync(); else await StartAsync(); }; right.Controls.Add(refresh, 1, 0);
            status = new Label { Text = "正在连接后台…", AutoSize = false, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleRight, ForeColor = muted, Margin = new Padding(0, 0, 15, 0) }; right.Controls.Add(status, 0, 0); header.Controls.Add(right, 1, 0); main.Controls.Add(header, 0, 0);

            var tools = new FlowLayoutPanel { Dock = DockStyle.Fill, WrapContents = false, Padding = new Padding(0, 5, 0, 0), Margin = Padding.Empty };
            range = Combo(96); range.AccessibleName = "日期范围"; range.Items.AddRange(new object[] { new Choice("今天", "today"), new Choice("近 7 天", "7d"), new Choice("近 30 天", "30d"), new Choice("全部记录", "all") }); range.SelectedIndex = 0;
            route = Combo(123); route.AccessibleName = "流量类型"; route.Items.AddRange(new object[] { new Choice("代理流量", "proxy"), new Choice("全部流量", "all"), new Choice("直连流量", "direct"), new Choice("未识别路由", "unknown") }); route.SelectedIndex = 0;
            device = Combo(180); device.AccessibleName = "设备筛选"; device.Items.Add(new Choice("全部设备", "all")); device.SelectedIndex = 0;
            search = new TextBox { Width = 205, Margin = new Padding(0, 3, 8, 0), BorderStyle = BorderStyle.FixedSingle, AccessibleName = "搜索软件或网站" }; hints.SetToolTip(search, "搜索软件进程名或域名");
            search.HandleCreated += delegate { NativeHint.SendMessage(search.Handle, 0x1501, IntPtr.Zero, "搜索软件或网站…"); };
            exportButton = ButtonOf("导出 CSV", 100, false); exportButton.Click += async delegate { await ExportAsync(); };
            tools.Controls.AddRange(new Control[] { range, route, device, search, exportButton });
            main.Controls.Add(tools, 0, 1);
            range.SelectedIndexChanged += FilterChanged; route.SelectedIndexChanged += FilterChanged; device.SelectedIndexChanged += FilterChanged;
            search.TextChanged += delegate { if (changing) return; filterVersion++; searchDelay.Stop(); searchDelay.Start(); };

            var filters = Table(2); filters.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100)); filters.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 95));
            filterLabel = LabelOf("点击下方软件或网站，可交叉查看流量去向", 9F, FontStyle.Regular); filterLabel.ForeColor = muted;
            clearButton = ButtonOf("清除筛选", 95, false); clearButton.Dock = DockStyle.Fill; clearButton.Margin = new Padding(0, 0, 0, 4); clearButton.Visible = false;
            clearButton.Click += async delegate { changing = true; selectedApp = selectedHost = ""; search.Text = ""; changing = false; filterVersion++; UpdateFilterText(); await RefreshDataAsync(); };
            filters.Controls.Add(filterLabel, 0, 0); filters.Controls.Add(clearButton, 1, 0); main.Controls.Add(filters, 0, 2);

            var metrics = Table(3); for (int i = 0; i < 3; i++) metrics.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 33.333F));
            var totalCard = Card("当前筛选 · 累计用量", 0); totalValue = LabelOf("—", 25F, FontStyle.Bold); totalValue.Name = "CumulativeTraffic"; transferValue = LabelOf("下载 —    上传 —", 9.5F, FontStyle.Regular); transferValue.ForeColor = muted; totalCard.Controls.Add(totalValue, 0, 1); totalCard.Controls.Add(transferValue, 0, 2); metrics.Controls.Add(totalCard, 0, 0);
            var speedCard = Card("设备实时速率", 1); speedValue = LabelOf("↓ —    ↑ —", 15F, FontStyle.Bold); speedValue.Name = "LiveDeviceSpeed"; speedNote = LabelOf("设备全部流量，不随软件或网站筛选", 9F, FontStyle.Regular); speedNote.ForeColor = muted; speedCard.Controls.Add(speedValue, 0, 1); speedCard.Controls.Add(speedNote, 0, 2); metrics.Controls.Add(speedCard, 1, 0);
            var quotaCard = Card("机场套餐 · 订阅缓存", 2); quotaValue = LabelOf("等待订阅信息", 16F, FontStyle.Bold); quotaNote = LabelOf("", 9F, FontStyle.Regular); quotaNote.ForeColor = muted; quotaSource = LabelOf("非实时账单", 8.5F, FontStyle.Regular); quotaSource.ForeColor = muted;
            quotaCard.RowCount = 4; quotaCard.RowStyles.Clear(); quotaCard.RowStyles.Add(new RowStyle(SizeType.Absolute, 25)); quotaCard.RowStyles.Add(new RowStyle(SizeType.Percent, 100)); quotaCard.RowStyles.Add(new RowStyle(SizeType.Absolute, 23)); quotaCard.RowStyles.Add(new RowStyle(SizeType.Absolute, 19)); quotaCard.Controls.Add(quotaValue, 0, 1); quotaCard.Controls.Add(quotaNote, 0, 2); quotaCard.Controls.Add(quotaSource, 0, 3); metrics.Controls.Add(quotaCard, 2, 0); main.Controls.Add(metrics, 0, 3);

            var tabs = new TabControl { Dock = DockStyle.Fill, Padding = new Point(21, 8), Margin = new Padding(0, 12, 0, 0), Font = new Font("Microsoft YaHei UI", 10F) };
            var overview = Page("软件与网站"); var live = Page("当前连接"); var devicesPage = Page("接入设备"); var about = Page("统计说明"); tabs.TabPages.AddRange(new TabPage[] { overview, live, devicesPage, about }); main.Controls.Add(tabs, 0, 4);
            BuildOverview(overview); BuildConnections(live); BuildDevices(devicesPage); BuildAbout(about);
            footer = LabelOf("正在启动本机后台。关闭窗口后，后台仍继续记录。", 8.7F, FontStyle.Regular); footer.ForeColor = muted; main.Controls.Add(footer, 0, 5);
            NormalizeTables(main);
        }

        private void NormalizeTables(Control parent)
        {
            var panel = parent as TableLayoutPanel;
            if (panel != null && panel.RowStyles.Count == 0) { panel.RowCount = 1; panel.RowStyles.Add(new RowStyle(SizeType.Percent, 100)); }
            foreach (Control child in parent.Controls) NormalizeTables(child);
        }

        private TableLayoutPanel Card(string heading, int position)
        {
            var card = Table(1); card.BackColor = Color.White; card.Padding = new Padding(18, 12, 18, 12); card.Margin = new Padding(position == 0 ? 0 : 5, 5, position == 2 ? 0 : 5, 0); card.RowCount = 3;
            card.RowStyles.Add(new RowStyle(SizeType.Absolute, 28)); card.RowStyles.Add(new RowStyle(SizeType.Percent, 100)); card.RowStyles.Add(new RowStyle(SizeType.Absolute, 24));
            card.Paint += delegate(object s, PaintEventArgs e) { using (var pen = new Pen(Color.FromArgb(224, 231, 225))) e.Graphics.DrawRectangle(pen, 0, 0, card.Width - 1, card.Height - 1); };
            card.Controls.Add(LabelOf(heading, 10F, FontStyle.Bold), 0, 0); return card;
        }
        private TabPage Page(string name) { return new TabPage(name) { BackColor = Color.White, Padding = new Padding(14) }; }
        private void BuildOverview(TabPage page)
        {
            var layout = Table(1); layout.RowCount = 4; layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 29)); layout.RowStyles.Add(new RowStyle(SizeType.Percent, 38)); layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 28)); layout.RowStyles.Add(new RowStyle(SizeType.Percent, 62)); page.Controls.Add(layout);
            layout.Controls.Add(LabelOf("流量趋势  ·  下载 / 上传", 10F, FontStyle.Bold), 0, 0);
            trend = new TrendView { Dock = DockStyle.Fill, Margin = Padding.Empty }; layout.Controls.Add(trend, 0, 1);
            routeFooter = LabelOf("代理 —    直连 —    未识别路由 —    未归因 —", 8.7F, FontStyle.Regular); routeFooter.ForeColor = muted; hints.SetToolTip(routeFooter, "这些分类只按设备和日期汇总；未归因是内核总计与可分配明细的差额，不等同于“未识别软件”。"); layout.Controls.Add(routeFooter, 0, 2);
            var rank = Table(2); rank.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50)); rank.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
            apps = RankingGrid("软件 / 进程"); hosts = RankingGrid("网站 / 域名");
            apps.CellPainting += PaintAppIdentity; apps.CellToolTipTextNeeded += AppIdentityToolTip;
            var left = Table(1); left.Margin = new Padding(0, 0, 8, 0); var right = Table(1); right.Margin = new Padding(8, 0, 0, 0);
            left.Controls.Add(apps); right.Controls.Add(hosts); rank.Controls.Add(left, 0, 0); rank.Controls.Add(right, 1, 0); layout.Controls.Add(rank, 0, 3);
            apps.CellClick += async delegate(object sender, DataGridViewCellEventArgs e) { if (e.RowIndex < 0) return; var item = apps.Rows[e.RowIndex].Tag; selectedApp = Json.Text(item, "name"); filterVersion++; UpdateFilterText(); await RefreshDataAsync(); };
            hosts.CellClick += async delegate(object sender, DataGridViewCellEventArgs e) { if (e.RowIndex < 0) return; var item = hosts.Rows[e.RowIndex].Tag; selectedHost = Json.Text(item, "name"); filterVersion++; UpdateFilterText(); await RefreshDataAsync(); };
            hints.SetToolTip(apps, "点击某行查看对应域名。“未识别软件”表示未取得进程身份，仍可查看其域名和流量。"); hints.SetToolTip(hosts, "点击某行查看访问这个域名的软件。域名不包含 HTTPS 中的具体页面。");
        }
        private TrafficGrid RankingGrid(string heading)
        {
            var grid = Grid(); AddColumn(grid, "name", heading, 52); AddColumn(grid, "download", "下载", 16); AddColumn(grid, "upload", "上传", 16); AddColumn(grid, "total", "合计", 16); grid.CellFormatting += FormatByteColumns; return grid;
        }
        private TrafficGrid Grid()
        { return new TrafficGrid { Dock = DockStyle.Fill, BackgroundColor = Color.White, BorderStyle = BorderStyle.None, RowHeadersVisible = false, AllowUserToAddRows = false, AllowUserToDeleteRows = false, AllowUserToResizeRows = false, ReadOnly = true, MultiSelect = false, SelectionMode = DataGridViewSelectionMode.FullRowSelect, AutoSizeColumnsMode = DataGridViewAutoSizeColumnsMode.Fill, ColumnHeadersHeight = 36, ColumnHeadersHeightSizeMode = DataGridViewColumnHeadersHeightSizeMode.DisableResizing, EnableHeadersVisualStyles = false, GridColor = Color.FromArgb(235, 239, 235), CellBorderStyle = DataGridViewCellBorderStyle.SingleHorizontal, ColumnHeadersBorderStyle = DataGridViewHeaderBorderStyle.None, RowTemplate = { Height = 34 }, ColumnHeadersDefaultCellStyle = new DataGridViewCellStyle { BackColor = Color.FromArgb(240, 245, 241), ForeColor = ink, Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold), Padding = new Padding(6, 0, 3, 0) }, DefaultCellStyle = new DataGridViewCellStyle { BackColor = Color.White, ForeColor = ink, SelectionBackColor = Color.FromArgb(224, 239, 228), SelectionForeColor = ink, Padding = new Padding(6, 0, 3, 0), Font = new Font("Microsoft YaHei UI", 9F), NullValue = "—" } }; }
        private void AddColumn(DataGridView grid, string name, string heading, float weight)
        {
            var col = new DataGridViewTextBoxColumn { Name = name, HeaderText = heading, FillWeight = weight, SortMode = DataGridViewColumnSortMode.Automatic, MinimumWidth = name == "name" || name == "host" ? 110 : 65 };
            if (name == "upload" || name == "download" || name == "total") { col.ValueType = typeof(double); col.DefaultCellStyle.Alignment = DataGridViewContentAlignment.MiddleRight; }
            grid.Columns.Add(col);
        }
        private void FormatByteColumns(object sender, DataGridViewCellFormattingEventArgs e)
        { var grid = (DataGridView)sender; string name = grid.Columns[e.ColumnIndex].Name; if ((name == "upload" || name == "download" || name == "total") && e.Value != null) { e.Value = Bytes(Convert.ToDouble(e.Value)); e.FormattingApplied = true; } }

        private void PaintAppIdentity(object sender, DataGridViewCellPaintingEventArgs e)
        {
            if (closing || e.RowIndex < 0 || e.ColumnIndex != 0) return;
            string name = Convert.ToString(e.Value) ?? "";
            AppIdentity identity = appIdentities.Get(name);
            e.Paint(e.ClipBounds, DataGridViewPaintParts.Background | DataGridViewPaintParts.SelectionBackground | DataGridViewPaintParts.Border);
            var saved = e.Graphics.Save();
            try
            {
                e.Graphics.SetClip(Rectangle.Intersect(e.ClipBounds, e.CellBounds));
                float scale = e.Graphics.DpiX / 96F;
                int size = Math.Max(16, (int)Math.Round(20 * scale));
                int inset = (int)Math.Round(7 * scale), gap = (int)Math.Round(8 * scale);
                var imageBounds = new Rectangle(e.CellBounds.Left + inset, e.CellBounds.Top + (e.CellBounds.Height - size) / 2, size, size);
                if (identity.Image != null) e.Graphics.DrawImage(identity.Image, imageBounds);
                int left = imageBounds.Right + gap;
                var textBounds = new Rectangle(left, e.CellBounds.Top, Math.Max(0, e.CellBounds.Right - left - inset), e.CellBounds.Height);
                Color color = (e.State & DataGridViewElementStates.Selected) != 0 ? e.CellStyle.SelectionForeColor : e.CellStyle.ForeColor;
                TextRenderer.DrawText(e.Graphics, name, e.CellStyle.Font, textBounds, color, TextFormatFlags.VerticalCenter | TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.PreserveGraphicsClipping);
            }
            finally { e.Graphics.Restore(saved); }
            e.Paint(e.ClipBounds, DataGridViewPaintParts.Focus);
            e.Handled = true;
        }

        private void AppIdentityToolTip(object sender, DataGridViewCellToolTipTextNeededEventArgs e)
        {
            if (e.RowIndex < 0 || e.ColumnIndex != 0) return;
            var grid = (DataGridView)sender;
            e.ToolTipText = appIdentities.Describe(Convert.ToString(grid.Rows[e.RowIndex].Cells[0].Value));
        }

        private void UpdateAppToolTips(TrafficGrid grid)
        { foreach (DataGridViewRow row in grid.Rows) row.Cells[0].ToolTipText = appIdentities.Describe(Convert.ToString(row.Cells[0].Value)); }
        private void BuildConnections(TabPage page)
        {
            var layout = Table(1); layout.RowCount = 2; layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 40)); layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100)); page.Controls.Add(layout);
            var caption = LabelOf("最近上报的活跃连接；字节数为整条连接累计，不受日期范围限制。软件、网站和路由筛选仍生效。", 9F, FontStyle.Regular); caption.ForeColor = muted; layout.Controls.Add(caption, 0, 0);
            connections = Grid(); AddColumn(connections, "app", "软件", 21); AddColumn(connections, "host", "目标域名 / IP", 29); AddColumn(connections, "route", "路由", 10); AddColumn(connections, "node", "节点", 20); AddColumn(connections, "download", "下载", 10); AddColumn(connections, "upload", "上传", 10); connections.CellFormatting += FormatByteColumns; layout.Controls.Add(connections, 0, 1);
            connections.CellPainting += PaintAppIdentity; connections.CellToolTipTextNeeded += AppIdentityToolTip;
        }
        private void BuildDevices(TabPage page)
        {
            var layout = Table(1); layout.RowCount = 3; layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 44)); layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100)); layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 42)); page.Controls.Add(layout);
            var actions = new FlowLayoutPanel { Dock = DockStyle.Fill, WrapContents = false, Margin = Padding.Empty };
            var add = ButtonOf("添加设备", 110, true); add.Click += async delegate { await AddDeviceAsync(); };
            var revoke = ButtonOf("撤销选中设备", 140, false); revoke.Click += async delegate { await RevokeDeviceAsync(); }; actions.Controls.AddRange(new Control[] { add, revoke }); layout.Controls.Add(actions, 0, 0);
            devices = Grid(); AddColumn(devices, "name", "设备名称", 44); AddColumn(devices, "online", "状态", 18); AddColumn(devices, "lastSeen", "最近上报（北京时间）", 38); layout.Controls.Add(devices, 0, 1);
            var note = LabelOf("当前服务器只供本机访问。其他设备接入需要可达的服务器地址；添加设备本身不会完成网络连接。", 9F, FontStyle.Regular); note.ForeColor = muted; layout.Controls.Add(note, 0, 2);
        }
        private void BuildAbout(TabPage page)
        {
            var text = new TextBox { Dock = DockStyle.Fill, Multiline = true, ReadOnly = true, BorderStyle = BorderStyle.None, BackColor = Color.White, ForeColor = ink, ScrollBars = ScrollBars.Vertical, Font = new Font("Microsoft YaHei UI", 11F), Text =
                "这是原生 Windows 软件，界面不会启动 Chrome 或其他浏览器。\r\n\r\n" +
                "累计用量与实时速度\r\n软件和域名排行榜显示所选日期内累计的上传、下载量，软件关闭后历史用量不会消失。顶部“设备实时速率”反映所选设备的全部流量，不随软件、域名或路由筛选改变。\r\n\r\n" +
                "未识别软件\r\n表示当时没有取得对应进程名，仍然记录了域名和流量。点击此行可查看其目标网站；不能仅凭域名把历史流量确定归到某个软件。短连接、UDP 或进程匹配失败可能落在此分组。\r\n\r\n" +
                "机场套餐\r\n来自当前活动订阅的缓存，并非机场实时账单。缓存超过 24 小时、已到期或不确定时不展示当前余额。请在 Clash 中刷新有效订阅。机场倍率、其他设备与计费周期可能造成账单和设备记录不同。\r\n\r\n" +
                "记录范围\r\n只记录经过 Clash 且采集器能观察到的流量，从安装后开始累计。软件与域名两个排行榜是同一份流量的两种视角，不能相加。域名不包含 HTTPS 页面、视频或消息内容。\r\n\r\n" +
                "后台与数据\r\n关闭此窗口后，后台仍继续记录；需要停止时点击右上角“暂停记录”。重新打开软件会恢复后台。数据保存在本机安装目录的 data 文件夹，备份前请先暂停记录。手机和其他电脑须另行接入。" };
            page.Controls.Add(text);
        }

        private async void FilterChanged(object sender, EventArgs e)
        { if (changing) return; filterVersion++; UpdateFilterText(); await RefreshDataAsync(); }
        private string Value(ComboBox box) { var choice = box.SelectedItem as Choice; return choice == null ? "all" : choice.Value; }
        private string Query()
        {
            return "range=" + Uri.EscapeDataString(Value(range)) + "&route=" + Uri.EscapeDataString(Value(route)) + "&device=" + Uri.EscapeDataString(Value(device)) + "&app=" + Uri.EscapeDataString(selectedApp) + "&host=" + Uri.EscapeDataString(selectedHost) + "&q=" + Uri.EscapeDataString(search.Text.Trim());
        }
        private void UpdateFilterText()
        {
            var parts = new List<string>(); if (selectedApp.Length > 0) parts.Add("软件：" + selectedApp); if (selectedHost.Length > 0) parts.Add("域名：" + selectedHost); if (search.Text.Trim().Length > 0) parts.Add("搜索：" + search.Text.Trim());
            filterLabel.Text = parts.Count == 0 ? "点击下方软件或网站，可交叉查看流量去向" : String.Join("  /  ", parts.ToArray()); clearButton.Visible = parts.Count > 0;
        }
        private async Task StartAsync()
        {
            if (transitioning || closing) return;
            transitioning = true;
            pauseButton.Enabled = false; status.Text = "正在连接后台…"; bool passwordRequired = false;
            try { await client.EnsureReadyAsync(); if (closing) return; ready = true; paused = false; pauseButton.Text = "暂停记录"; await RefreshDataAsync(); }
            catch (System.Security.Authentication.AuthenticationException e)
            {
                if (!closing) { passwordRequired = true; ready = false; status.Text = "需要登录"; footer.Text = e.Message; pauseButton.Text = "重新登录"; }
            }
            catch (Exception e) { if (!closing) { ready = false; status.Text = "连接未完成"; footer.Text = e.Message; pauseButton.Text = "启动记录"; } }
            finally { if (!passwordRequired) { transitioning = false; if (!closing) pauseButton.Enabled = true; } }
            if (passwordRequired && !closing) using (var login = new PasswordDialog())
            {
                if (login.ShowDialog(this) == DialogResult.OK)
                {
                    pauseButton.Enabled = false;
                    try { await client.LoginWithPasswordAsync(login.Password); if (!closing) { ready = true; paused = false; pauseButton.Text = "暂停记录"; await RefreshDataAsync(); } }
                    catch (Exception error) { if (!closing) footer.Text = error.Message; }
                    finally { if (!closing) pauseButton.Enabled = true; }
                }
            }
            transitioning = false; if (!closing) pauseButton.Enabled = true;
        }
        private async Task RefreshDataAsync()
        {
            if (!ready || paused || busy || closing) return;
            busy = true; int version = filterVersion; string query = Query();
            try
            {
                var data = await client.DashboardAsync(query);
                if (closing || version != filterVersion || paused) return;
                latest = data; Render(data); UpdateFilterText();
                await appIdentities.WarmAsync(Json.Items(data, "apps").Select(item => Json.Text(item, "name")).Concat(Json.Items(data, "connections").Select(item => Json.Text(item, "app"))));
                if (!closing) { UpdateAppToolTips(apps); UpdateAppToolTips(connections); apps.InvalidateColumn(0); connections.InvalidateColumn(0); }
            }
            catch (Exception e) { if (!closing && version == filterVersion) { status.Text = "后台连接中断"; status.ForeColor = Color.FromArgb(155, 93, 51); speedValue.Text = "↓ —    ↑ —"; footer.Text = e.Message + "  ·  页面保留上次收到的数据"; } }
            finally { busy = false; if (!closing && version != filterVersion) BeginInvoke(new Action(async delegate { await RefreshDataAsync(); })); }
        }
        private void Render(Dictionary<string, object> data)
        {
            var state = Json.Get(data, "status"); var totals = Json.Get(data, "totals"); var speed = Json.Get(data, "speed"); var meta = Json.Get(data, "meta");
            bool connected = Json.Flag(state, "connected"); status.Text = connected ? "正在记录" : "等待 Clash 连接"; status.ForeColor = connected ? accent : Color.FromArgb(155, 93, 51);
            totalValue.Text = Bytes(Json.Number(totals, "upload") + Json.Number(totals, "download"));
            transferValue.Text = "↓ 下载 " + Bytes(Json.Number(totals, "download")) + "    ↑ 上传 " + Bytes(Json.Number(totals, "upload"));
            speedValue.Text = connected ? "↓ " + Bytes(Json.Number(speed, "download")) + "/s\r\n↑ " + Bytes(Json.Number(speed, "upload")) + "/s" : "↓ —    ↑ —";
            speedNote.Text = (Value(device) == "all" ? "全部在线设备" : "选中设备") + " · 全部路由，与软件筛选无关";
            RenderQuota(Json.Get(data, "subscription"));
            var deviceRows = Json.Items(data, "devices"); UpdateDeviceChoices(deviceRows);
            FillGrid(apps, Json.Items(data, "apps"), "name"); FillGrid(hosts, Json.Items(data, "hosts"), "name");
            FillGrid(connections, Json.Items(data, "connections"), "id"); FillGrid(devices, deviceRows, "id");
            UpdateAppToolTips(apps); UpdateAppToolTips(connections);
            trend.UpdateSeries(Json.Items(data, "series"), Value(range) == "today");
            routeFooter.Text = "代理 " + Bytes(Json.Number(totals, "proxy")) + "    直连 " + Bytes(Json.Number(totals, "direct")) + "    未识别路由 " + Bytes(Json.Number(totals, "unknown")) + "    未归因 " + Bytes(Json.Number(totals, "unattributed"));
            string error = Json.Text(state, "error");
            footer.Text = (error.Length > 0 ? error + "  ·  " : "") + "最近记录 " + TimeText(Json.Number(meta, "lastRecordedAt"), false) + "  ·  关闭窗口后，后台仍继续记录";
        }
        private void RenderQuota(object sub)
        {
            double updated = Json.Number(sub, "updatedAt"), expires = Json.Number(sub, "expire");
            double now = (DateTime.UtcNow - Epoch).TotalMilliseconds;
            string problem = Json.Text(sub, "error");
            if (!Json.Flag(sub, "available")) problem = problem.Length > 0 ? problem : "尚未取得有效订阅缓存";
            else if (updated <= 0 || now - updated > 86400000) problem = "缓存超过 24 小时，请在 Clash 刷新订阅";
            else if (expires > 0 && expires < now) problem = "缓存中的套餐已到期，请核对机场后台";
            if (problem.Length > 0)
            {
                quotaValue.Text = "订阅未同步"; quotaValue.ForeColor = Color.FromArgb(155, 93, 51); quotaNote.Text = problem; hints.SetToolTip(quotaNote, problem);
                quotaSource.Text = updated > 0 ? "旧缓存 " + TimeText(updated, false) + " · 非当前余额" : "不使用其他订阅的历史余额"; return;
            }
            double used = Json.Number(sub, "upload") + Json.Number(sub, "download"), quota = Json.Number(sub, "total");
            quotaValue.ForeColor = ink; quotaValue.Text = "已用 " + Bytes(used);
            quotaNote.Text = quota > 0 ? "剩余 " + Bytes(Math.Max(0, quota - used)) + " / 总额 " + Bytes(quota) : "总额度未提供";
            quotaSource.Text = "缓存 " + TimeText(updated, false) + " · 非实时账单"; hints.SetToolTip(quotaSource, "来源：" + Json.Text(sub, "source") + "\r\n到期：" + TimeText(expires, true));
        }
        private void UpdateDeviceChoices(List<object> values)
        {
            string selected = Value(device); var choices = new List<Choice> { new Choice("全部设备", "all") };
            foreach (var v in values) choices.Add(new Choice(Json.Text(v, "name") + (Json.Flag(v, "revoked") ? "（已撤销）" : ""), Json.Text(v, "id")));
            bool same = device.Items.Count == choices.Count; if (same) for (int i = 0; i < choices.Count; i++) { var old = (Choice)device.Items[i]; if (old.Value != choices[i].Value || old.Label != choices[i].Label) { same = false; break; } }
            if (same) return; changing = true; device.BeginUpdate(); device.Items.Clear(); device.Items.AddRange(choices.Cast<object>().ToArray()); device.SelectedIndex = Math.Max(0, choices.FindIndex(c => c.Value == selected)); device.EndUpdate(); changing = false;
        }
        private void FillGrid(TrafficGrid grid, List<object> values, string identity)
        {
            string selected = grid.SelectedRows.Count > 0 ? Json.Text(grid.SelectedRows[0].Tag, identity) : "";
            int scroll = grid.FirstDisplayedScrollingRowIndex; string sort = grid.SortedColumn == null ? "" : grid.SortedColumn.Name; SortOrder order = grid.SortOrder;
            grid.SuspendLayout();
            while (grid.Rows.Count > values.Count) grid.Rows.RemoveAt(grid.Rows.Count - 1);
            while (grid.Rows.Count < values.Count) grid.Rows.Add();
            for (int i = 0; i < values.Count; i++)
            {
                object item = values[i]; var row = grid.Rows[i]; row.Tag = item;
                foreach (DataGridViewColumn col in grid.Columns)
                {
                    object value;
                    if (col.Name == "download" || col.Name == "upload" || col.Name == "total") value = Json.Number(item, col.Name);
                    else if (col.Name == "route") value = RouteText(Json.Text(item, col.Name));
                    else if (col.Name == "online") value = Json.Flag(item, "revoked") ? "已撤销" : Json.Flag(item, "online") ? "在线" : "离线";
                    else if (col.Name == "lastSeen") value = TimeText(Json.Number(item, col.Name), false);
                    else value = Json.Text(item, col.Name);
                    row.Cells[col.Index].Value = value;
                }
            }
            if (sort.Length > 0 && order != SortOrder.None) grid.Sort(grid.Columns[sort], order == SortOrder.Ascending ? ListSortDirection.Ascending : ListSortDirection.Descending);
            grid.ClearSelection(); foreach (DataGridViewRow row in grid.Rows) if (selected.Length > 0 && Json.Text(row.Tag, identity) == selected) row.Selected = true;
            if (scroll >= 0 && grid.Rows.Count > 0) try { grid.FirstDisplayedScrollingRowIndex = Math.Min(scroll, grid.Rows.Count - 1); } catch { }
            grid.ResumeLayout();
        }
        private async Task ToggleCollectionAsync()
        {
            if (transitioning || closing) return;
            if (paused || !ready) { await StartAsync(); return; }
            transitioning = true;
            pauseButton.Enabled = false; paused = true; filterVersion++; status.Text = "正在保存并暂停…";
            try { await client.StopAsync(); if (closing) return; status.Text = "记录已暂停"; status.ForeColor = muted; pauseButton.Text = "继续记录"; speedValue.Text = "↓ —    ↑ —"; footer.Text = "后台已停止；历史记录已保留。点击“继续记录”恢复采集。"; }
            catch (Exception e) { if (!closing) { paused = false; footer.Text = e.Message; } }
            finally { transitioning = false; if (!closing) pauseButton.Enabled = true; }
        }
        private async Task ExportAsync()
        {
            if (paused || !ready) { MessageBox.Show(this, "请先恢复后台记录，再导出已保存的数据。", "导出 CSV"); return; }
            using (var dialog = new SaveFileDialog { Title = "导出当前筛选的流量记录", Filter = "CSV 表格 (*.csv)|*.csv", FileName = "流量记录-" + DateTime.Now.ToString("yyyyMMdd-HHmm") + ".csv", AddExtension = true })
            {
                if (dialog.ShowDialog(this) != DialogResult.OK) return; exportButton.Enabled = false;
                try { string csv = await client.CsvAsync(Query()); File.WriteAllText(dialog.FileName, csv.TrimStart('\ufeff'), new UTF8Encoding(true)); if (!closing) footer.Text = "已导出当前筛选结果：" + Path.GetFileName(dialog.FileName); }
                catch (Exception e) { if (!closing) MessageBox.Show(this, e.Message, "导出未完成", MessageBoxButtons.OK, MessageBoxIcon.Warning); }
                finally { if (!closing) exportButton.Enabled = true; }
            }
        }
        private async Task AddDeviceAsync()
        {
            if (paused || !ready) { MessageBox.Show(this, "请先启动后台。", "添加设备"); return; }
            using (var dialog = new DeviceNameDialog())
            {
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                try
                {
                    var result = await client.CreateDeviceAsync(dialog.DeviceName);
                    if (closing) return;
                    using (var config = new DeviceConfigDialog(Json.Serialize(Json.Get(result, "collectorConfig")))) config.ShowDialog(this);
                    await RefreshDataAsync();
                }
                catch (Exception e) { if (!closing) MessageBox.Show(this, e.Message, "添加未完成", MessageBoxButtons.OK, MessageBoxIcon.Warning); }
            }
        }
        private async Task RevokeDeviceAsync()
        {
            if (paused || !ready) { MessageBox.Show(this, "请先启动后台。", "撤销设备"); return; }
            if (devices.SelectedRows.Count == 0) { MessageBox.Show(this, "请先选中一台设备。", "撤销设备"); return; }
            object item = devices.SelectedRows[0].Tag; if (Json.Flag(item, "revoked")) return;
            if (MessageBox.Show(this, "撤销“" + Json.Text(item, "name") + "”的上传权限？\r\n该设备将停止上传，已有历史记录仍保留。", "撤销设备", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
            try { await client.RevokeDeviceAsync(Json.Text(item, "id")); await RefreshDataAsync(); } catch (Exception e) { if (!closing) MessageBox.Show(this, e.Message, "撤销未完成"); }
        }
        internal static string Bytes(double value)
        { if (Double.IsNaN(value) || Double.IsInfinity(value)) return "—"; value = Math.Max(0, value); string[] units = { "B", "KiB", "MiB", "GiB", "TiB" }; int index = 0; while (value >= 1024 && index < units.Length - 1) { value /= 1024; index++; } return value.ToString(index == 0 ? "N0" : "N2", CultureInfo.InvariantCulture) + " " + units[index]; }
        internal static string TimeText(double ms, bool dateOnly)
        { if (ms <= 0) return "暂无"; try { return Epoch.AddMilliseconds(ms).AddHours(8).ToString(dateOnly ? "yyyy/MM/dd" : "MM/dd HH:mm:ss", CultureInfo.InvariantCulture); } catch { return "暂无"; } }
        private string RouteText(string value) { return value == "proxy" ? "代理" : value == "direct" ? "直连" : "未识别"; }

        protected override void Dispose(bool disposing)
        {
            if (disposing) { closing = true; poll.Stop(); searchDelay.Stop(); if (appIdentities != null) appIdentities.Dispose(); }
            base.Dispose(disposing);
        }
    }

    internal sealed class Choice
    { public string Label, Value; public Choice(string label, string value) { Label = label; Value = value; } public override string ToString() { return Label; } }
    internal sealed class TrafficGrid : DataGridView
    {
        public TrafficGrid() { DoubleBuffered = true; }
        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            using (var graphics = CreateGraphics())
            {
                float scale = graphics.DpiY / 96F;
                ColumnHeadersHeight = (int)Math.Round(36 * scale);
                RowTemplate.Height = (int)Math.Round(34 * scale);
                foreach (DataGridViewRow row in Rows) row.Height = RowTemplate.Height;
            }
        }
    }
    internal static class NativeHint
    { [DllImport("user32.dll", CharSet = CharSet.Unicode)] internal static extern IntPtr SendMessage(IntPtr handle, uint message, IntPtr wParam, string lParam); }

    internal sealed class DeviceNameDialog : Form
    {
        private readonly TextBox input = new TextBox();
        public string DeviceName { get { return input.Text.Trim(); } }
        public DeviceNameDialog()
        {
            SuspendLayout(); AutoScaleDimensions = new SizeF(96F, 96F); AutoScaleMode = AutoScaleMode.Dpi;
            Text = "添加接入设备"; Font = new Font("Microsoft YaHei UI", 10F); Size = new Size(450, 220); FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = MinimizeBox = false; StartPosition = FormStartPosition.CenterParent;
            var label = new Label { Text = "为设备起一个便于识别的名称", Left = 22, Top = 20, Width = 390, Height = 25 }; input.SetBounds(22, 57, 390, 28); input.MaxLength = 60;
            var save = new Button { Text = "创建设备", Left = 292, Top = 110, Width = 120, Height = 34 }; save.Click += delegate { if (DeviceName.Length == 0) { input.Focus(); return; } DialogResult = DialogResult.OK; };
            Controls.AddRange(new Control[] { label, input, save }); AcceptButton = save;
            ResumeLayout(false); PerformAutoScale();
        }
    }
    internal sealed class PasswordDialog : Form
    {
        private readonly TextBox input = new TextBox();
        public string Password { get { return input.Text; } }
        public PasswordDialog()
        {
            SuspendLayout(); AutoScaleDimensions = new SizeF(96F, 96F); AutoScaleMode = AutoScaleMode.Dpi;
            Text = "登录本机流量账本"; Font = new Font("Microsoft YaHei UI", 10F); Size = new Size(470, 220); FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = MinimizeBox = false; StartPosition = FormStartPosition.CenterParent;
            var label = new Label { Text = "请输入面板 owner 账号的密码（不是机场密码）", Left = 22, Top = 20, Width = 410, Height = 25 }; input.SetBounds(22, 57, 410, 28); input.UseSystemPasswordChar = true; input.MaxLength = 1024;
            var save = new Button { Text = "登录", Left = 312, Top = 110, Width = 120, Height = 34, DialogResult = DialogResult.OK }; Controls.AddRange(new Control[] { label, input, save }); AcceptButton = save;
            ResumeLayout(false); PerformAutoScale();
        }
        protected override void Dispose(bool disposing) { if (disposing) input.Clear(); base.Dispose(disposing); }
    }
    internal sealed class DeviceConfigDialog : Form
    {
        private string configuration;
        public DeviceConfigDialog(string value)
        {
            SuspendLayout(); AutoScaleDimensions = new SizeF(96F, 96F); AutoScaleMode = AutoScaleMode.Dpi;
            configuration = value; Text = "设备配置已创建"; Font = new Font("Microsoft YaHei UI", 10F); Size = new Size(620, 390); MinimumSize = new Size(500, 330); StartPosition = FormStartPosition.CenterParent;
            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(20), RowCount = 4, ColumnCount = 1 }; layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 45)); layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100)); layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 53)); layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 40)); Controls.Add(layout);
            layout.Controls.Add(new Label { Text = "接入令牌仅显示这一次，请保存设备配置。", Dock = DockStyle.Fill }, 0, 0);
            var box = new TextBox { Dock = DockStyle.Fill, Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, Text = configuration, Font = new Font("Consolas", 10F) }; layout.Controls.Add(box, 0, 1);
            layout.Controls.Add(new Label { Text = "配置含独立上传令牌。当前本机地址无法从其他设备访问；跨设备使用前需要改为可达的账本服务器地址。", Dock = DockStyle.Fill, Padding = new Padding(0, 8, 0, 0) }, 0, 2);
            var actions = new FlowLayoutPanel { Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft }; var save = new Button { Text = "保存配置 JSON", Width = 150, Height = 32 }; var copy = new Button { Text = "复制", Width = 80, Height = 32 };
            save.Click += delegate { using (var dialog = new SaveFileDialog { Filter = "JSON 文件 (*.json)|*.json", FileName = "collector.config.json", AddExtension = true }) { if (dialog.ShowDialog(this) == DialogResult.OK) { try { File.WriteAllText(dialog.FileName, configuration, new UTF8Encoding(false)); } catch (Exception error) { MessageBox.Show(this, error.Message, "保存未完成"); } } } };
            copy.Click += delegate { try { Clipboard.SetText(configuration); copy.Text = "已复制"; } catch { MessageBox.Show(this, "剪贴板暂时不可用，请保存文件。", "复制"); } };
            actions.Controls.Add(save); actions.Controls.Add(copy); layout.Controls.Add(actions, 0, 3); FormClosed += delegate { configuration = ""; box.Clear(); };
            ResumeLayout(false); PerformAutoScale();
        }
    }

    internal sealed class TrendView : Control
    {
        private List<object> points = new List<object>(); private bool hourly;
        public TrendView() { DoubleBuffered = true; BackColor = Color.White; Font = new Font("Microsoft YaHei UI", 8F); }
        public void UpdateSeries(List<object> values, bool isHourly) { points = values; hourly = isHourly; Invalidate(); }
        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e); var g = e.Graphics; g.SmoothingMode = System.Drawing.Drawing2D.SmoothingMode.AntiAlias;
            if (Width < 180 || Height < 55) return;
            if (points.Count == 0) { TextRenderer.DrawText(g, "当前筛选暂无记录", Font, ClientRectangle, Color.FromArgb(129, 143, 132), TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter); return; }
            float scale = g.DpiX / 96F;
            float left = 82 * scale, right = Width - 21 * scale, top = 12 * scale, bottom = Height - 28 * scale;
            double max = Math.Max(1, points.Max(p => Math.Max(Json.Number(p, "upload"), Json.Number(p, "download")))) * 1.12;
            double first = points.Min(p => Json.Number(p, "time")), last = points.Max(p => Json.Number(p, "time"));
            using (var grid = new Pen(Color.FromArgb(232, 237, 232))) using (var brush = new SolidBrush(Color.FromArgb(117, 132, 121)))
            {
                for (int i = 0; i < 3; i++) { float y = top + (bottom - top) * i / 2; g.DrawLine(grid, left, y, right, y); var label = MainForm.Bytes(max * (1 - i / 2.0)); var size = g.MeasureString(label, Font); g.DrawString(label, Font, brush, left - size.Width - 8 * scale, y - 7 * scale); }
                int labels = Math.Min(Width < 500 ? 3 : 6, points.Count);
                for (int i = 0; i < labels; i++) { int index = labels == 1 ? 0 : (int)Math.Round(i * (points.Count - 1.0) / (labels - 1)); var item = points[index]; double time = Json.Number(item, "time"); float x = first == last ? (left + right) / 2 : left + (float)((time - first) / (last - first)) * (right - left); string label; try { label = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc).AddMilliseconds(time).AddHours(8).ToString(hourly ? "HH:mm" : "MM/dd"); } catch { label = ""; } var size = g.MeasureString(label, Font); g.DrawString(label, Font, brush, Math.Max(left - 10, Math.Min(right - size.Width + 10, x - size.Width / 2)), bottom + 8); }
            }
            string[] fields = { "download", "upload" }; Color[] colors = { Color.FromArgb(67, 145, 107), Color.FromArgb(187, 154, 107) };
            for (int f = 0; f < 2; f++)
            {
                var coords = new List<PointF>(); foreach (var p in points) { float x = first == last ? (left + right) / 2 : left + (float)((Json.Number(p, "time") - first) / (last - first)) * (right - left); float y = bottom - (float)(Json.Number(p, fields[f]) / max) * (bottom - top); coords.Add(new PointF(x, y)); }
                using (var pen = new Pen(colors[f], 2F)) using (var brush = new SolidBrush(colors[f])) { if (coords.Count > 1) g.DrawLines(pen, coords.ToArray()); else if (coords.Count == 1) g.FillEllipse(brush, coords[0].X - 3, coords[0].Y - 3, 6, 6); }
            }
        }
    }
}
