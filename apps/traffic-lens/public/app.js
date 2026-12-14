'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const numeric = (value) => value !== null && value !== undefined && Number.isFinite(Number(value));
  const number = (value) => numeric(value) ? Math.max(0, Number(value)) : 0;
  const fmt = (bytes, precision = 2) => {
    if (!numeric(bytes)) return ['—', ''];
    const n = number(bytes);
    const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
    const index = n > 0 ? Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1) : 0;
    return [(n / 1024 ** index).toLocaleString('zh-CN', { maximumFractionDigits: index ? precision : 0, minimumFractionDigits: index > 1 ? 2 : 0 }), units[index]];
  };
  const bytes = (value) => fmt(value).join(' ').trim();
  const date = (value) => {
    if (!value) return null;
    const result = new Date(typeof value === 'number' && value < 1e12 ? value * 1000 : value);
    return Number.isNaN(result.getTime()) ? null : result;
  };
  const dateTime = (value, options) => date(value)?.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', ...(options || { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) }) || '未提供';
  const routeNames = { proxy: '代理', direct: '直连', unknown: '未识别路由', all: '全部流量' };
  const ranges = { today: '今天', '7d': '近 7 天', '30d': '近 30 天', all: '全部记录' };
  const state = { range: 'today', route: 'proxy', device: 'all', app: '', host: '', q: '', data: null, showAll: false, poll: null, requestId: 0, abort: null, history: [], config: '', deviceId: '', creating: false, authenticated: false };

  function showLogin(message = '') {
    state.authenticated = false;
    clearTimeout(state.poll);
    state.abort?.abort();
    state.requestId++;
    state.data = null;
    state.history = [];
    state.config = '';
    $('device-token').value = '';
    $('collector-config').value = '';
    $('device-dialog').close();
    $('login-screen').hidden = false;
    $('logout').hidden = true;
    document.querySelector('main').inert = true;
    document.querySelector('.sidebar').inert = true;
    document.body.classList.add('auth-pending');
    $('login-error').textContent = message;
    $('login-error').hidden = !message;
  }

  function hideLogin() {
    state.authenticated = true;
    $('login-screen').hidden = true;
    $('logout').hidden = false;
    $('login-password').value = '';
    document.querySelector('main').inert = false;
    document.querySelector('.sidebar').inert = false;
    document.body.classList.remove('auth-pending');
  }

  async function checkSession() {
    showLogin();
    $('login-submit').disabled = true;
    try {
      const response = await fetch('/api/me', { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (response.status === 401) return;
      if (!response.ok) throw new Error('暂时无法连接账本，请确认账本服务与网络连接正常。');
      const result = await response.json();
      if (result.authenticated) { hideLogin(); await refresh(); }
    } catch (error) { showLogin(error.message); }
    finally { $('login-submit').disabled = false; }
  }

  function query() {
    const params = new URLSearchParams();
    for (const key of ['range', 'route', 'device', 'app', 'host', 'q']) if (state[key]) params.set(key, state[key]);
    return params.toString();
  }

  function toast(message) {
    $('toast').textContent = message;
    $('toast').hidden = false;
    clearTimeout(toast.timeout);
    toast.timeout = setTimeout(() => { $('toast').hidden = true; }, 3200);
  }

  function updateFilters() {
    document.querySelectorAll('[data-range]').forEach((button) => {
      const active = button.dataset.range === state.range;
      button.classList.toggle('selected', active);
      button.setAttribute('aria-pressed', String(active));
    });
    $('export').href = '/api/export.csv?' + query();
    $('range-label').textContent = ranges[state.range] + ' · ' + routeNames[state.route];
    const chips = [];
    if (state.app) chips.push(`<button class="filter-chip" data-clear="app" title="取消软件筛选">软件：${escapeHtml(state.app)} ×</button>`);
    if (state.host) chips.push(`<button class="filter-chip" data-clear="host" title="取消网站筛选">网站：${escapeHtml(state.host)} ×</button>`);
    if (state.q) chips.push(`<button class="filter-chip" data-clear="q" title="取消搜索">搜索：${escapeHtml(state.q)} ×</button>`);
    $('active-filters').hidden = chips.length === 0;
    $('active-filters').innerHTML = chips.length ? '<span>正在筛选</span>' + chips.join('') + '<button class="clear-filters" data-clear="all">清除</button>' : '';
  }

  async function refresh() {
    if (!state.authenticated) return;
    clearTimeout(state.poll);
    if (state.abort) state.abort.abort();
    const controller = new AbortController();
    state.abort = controller;
    const requestId = ++state.requestId;
    const timeout = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch('/api/dashboard?' + query(), { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
      if (response.status === 401) { showLogin('登录已失效，请重新登录面板。'); return; }
      if (!response.ok) throw new Error('暂时无法读取账本数据（' + response.status + '）');
      const data = await response.json();
      if (requestId !== state.requestId) return;
      state.data = data;
      render(data);
    } catch (error) {
      if (requestId !== state.requestId) return;
      setStatus(false, '账本连接中断');
      $('error-banner').hidden = false;
      $('error-banner').textContent = (error.name === 'AbortError' ? '读取账本数据超时，请检查账本服务和网络连接。' : error.message) + (state.data ? ' 页面保留上次收到的数据。' : '');
      $('speed-down').textContent = '—';
      $('speed-up').textContent = '—';
    } finally {
      clearTimeout(timeout);
      if (state.authenticated && requestId === state.requestId) state.poll = setTimeout(refresh, 3000);
    }
  }

  function setStatus(connected, label) {
    $('connection-status').className = 'status-badge ' + (connected ? '' : 'offline');
    $('connection-status').replaceChildren(Object.assign(document.createElement('i'), {}), document.createTextNode(label));
  }

  function render(data) {
    const status = data.status || {};
    const totals = data.totals || {};
    const speed = data.speed || {};
    const meta = data.meta || {};
    const online = (data.devices || []).filter((device) => device.online && (state.device === 'all' || device.id === state.device)).length;
    setStatus(Boolean(status.connected), status.connected ? (online ? `${online} 台设备记录中` : '设备正在记录') : '暂无设备在线');
    $('error-banner').hidden = !status.error;
    $('error-banner').textContent = status.error || '';
    const hasTotal = numeric(totals.upload) && numeric(totals.download);
    const total = hasTotal ? number(totals.upload) + number(totals.download) : null;
    const totalParts = fmt(total);
    $('usage-total').innerHTML = `${escapeHtml(totalParts[0])} <span>${escapeHtml(totalParts[1] || '尚未读取')}</span>`;
    $('usage-down').textContent = bytes(totals.download);
    $('usage-up').textContent = bytes(totals.upload);
    const speedMarkup = (value) => {
      if (!numeric(value) || !status.connected) return '—';
      const [amount, unit] = fmt(value, 1);
      return `${escapeHtml(amount)}<small>${escapeHtml(unit)}/s</small>`;
    };
    $('speed-down').innerHTML = speedMarkup(speed.download);
    $('speed-up').innerHTML = speedMarkup(speed.upload);
    if (status.connected && numeric(speed.download) && numeric(speed.upload)) {
      state.history.push({ download: number(speed.download), upload: number(speed.upload) });
      state.history = state.history.slice(-24);
    } else state.history = [];
    spark('download', 'spark-down');
    spark('upload', 'spark-up');
    $('recording-since').textContent = meta.firstRecordedAt ? '首条记录 ' + dateTime(meta.firstRecordedAt) + ' · 数据按当前筛选汇总' : '连接设备后开始累计软件与网站明细';
    $('route-proxy').textContent = bytes(totals.proxy);
    $('route-direct').textContent = bytes(totals.direct);
    $('route-unknown').textContent = bytes(totals.unknown);
    $('unattributed-label').textContent = '未归因流量 ' + bytes(totals.unattributed);
    $('unattributed-label').title = '路由分类与未归因流量只按日期和设备汇总，不随软件、网站或搜索筛选改变。短连接等可能没有完整明细。';
    const selectedDevice = (data.devices || []).find((device) => device.id === state.device);
    document.querySelector('.live-label').innerHTML = '<i></i>' + (selectedDevice ? '所选设备' : '全部在线设备');
    $('trend-description').textContent = ranges[state.range] + ' · ' + (selectedDevice?.name || '全部设备') + ' · ' + routeNames[state.route] + ' · 按有记录的时段汇总';
    renderSubscription(data.subscription || {});
    renderChart(Array.isArray(data.series) ? data.series : []);
    renderRanking('apps', Array.isArray(data.apps) ? data.apps : []);
    renderRanking('hosts', Array.isArray(data.hosts) ? data.hosts : []);
    renderConnections(Array.isArray(data.connections) ? data.connections : []);
    renderDevices(Array.isArray(data.devices) ? data.devices : []);
    $('last-updated').textContent = '页面更新 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) + (meta.lastRecordedAt ? ' · 最近记录 ' + dateTime(meta.lastRecordedAt) : '');
    updateFilters();
  }

  function spark(field, id) {
    const list = state.history.map((item) => item[field]);
    const max = Math.max(1, ...list);
    const path = list.length > 1 ? list.map((n, i) => `${i ? 'L' : 'M'} ${(i / (list.length - 1) * 120).toFixed(1)} ${(35 - n / max * 28).toFixed(1)}`).join(' ') : '';
    $(id).setAttribute('d', path);
  }

  function renderSubscription(sub) {
    const container = $('subscription-data');
    const updated = date(sub.updatedAt);
    const expires = date(sub.expire);
    const stale = updated && Date.now() - updated.getTime() > 24 * 60 * 60 * 1000;
    const expired = expires && expires.getTime() <= Date.now();
    const error = String(sub.error || '').trim();
    const fullDate = { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false };
    const provenance = `<div class="subscription-foot subscription-source">来源：${escapeHtml(sub.source || 'Clash 订阅缓存')}<br>缓存更新：${updated ? escapeHtml(dateTime(sub.updatedAt, fullDate)) : '未提供'}${expires ? '<br>缓存所记到期：' + escapeHtml(dateTime(sub.expire, { year: 'numeric', month: '2-digit', day: '2-digit' })) : ''}</div>`;
    if (!sub.available || !numeric(sub.upload) || !numeric(sub.download) || !updated || stale || expired || error) {
      const reasons = [];
      if (error) reasons.push(error);
      if (stale) reasons.push('缓存已超过 24 小时，不能代表当前套餐。');
      if (expired) reasons.push('缓存所记到期时间已过，不能据此判断当前套餐。');
      if (!updated) reasons.push('缓存更新时间未提供，无法确认是否已同步。');
      if (!reasons.length) reasons.push('尚未取得可用的订阅用量缓存。');
      container.innerHTML = `<div class="subscription-name">Clash 订阅缓存（非实时账单）</div><div class="subscription-placeholder subscription-unsynced">订阅未同步</div><div class="subscription-sync-message" role="status">${reasons.map(reason => '<p>' + escapeHtml(reason) + '</p>').join('')}</div>${provenance}<p class="subscription-sync-action">当前用量请以机场账户中心为准。</p>`;
      return;
    }
    const used = number(sub.upload) + number(sub.download);
    const hasQuota = numeric(sub.total) && Number(sub.total) > 0;
    const quota = hasQuota ? number(sub.total) : null;
    const percentage = hasQuota ? used / quota * 100 : 0;
    const remaining = hasQuota ? Math.max(0, quota - used) : null;
    container.innerHTML = `<div class="subscription-name" title="${escapeHtml(sub.name || '')}">Clash 订阅缓存（非实时账单）</div><div class="subscription-used">${escapeHtml(bytes(used))} <span>/ ${hasQuota ? escapeHtml(bytes(quota)) : '总额度未提供'}</span></div>${hasQuota ? `<div class="quota-track" role="progressbar" aria-label="缓存中的套餐已用流量" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, Math.round(percentage))}"><i class="${percentage >= 95 ? 'over' : ''}" style="width:${Math.min(100, percentage).toFixed(2)}%"></i></div><div class="quota-meta"><span>缓存已用 ${percentage.toFixed(1)}%</span><span>${used > quota ? '缓存显示超出额度' : '缓存剩余 ' + escapeHtml(bytes(remaining))}</span></div>` : ''}${provenance}<p class="subscription-sync-action">当前用量请以机场账户中心为准。</p>`;
  }

  function renderChart(raw) {
    const list = raw.filter((item) => date(item.time)).sort((a, b) => date(a.time) - date(b.time));
    if (!list.length) {
      $('trend-chart').innerHTML = '<div class="empty-state"><span class="empty-glyph" aria-hidden="true">⌁</span><strong>这个范围暂时没有流量记录</strong><p>接入设备后开始记录，也可以尝试调整日期或筛选条件。</p></div>';
      return;
    }
    const width = Math.max(280, $('trend-chart').clientWidth), height = $('trend-chart').clientHeight || 220, left = 61, right = 16, top = 12, bottom = 30;
    const plotWidth = width - left - right, plotHeight = height - top - bottom;
    const max = Math.max(1, ...list.flatMap((item) => [number(item.download), number(item.upload)])) * 1.15;
    const first = date(list[0].time).getTime(), last = date(list[list.length - 1].time).getTime();
    const x = (item) => first === last ? left + plotWidth / 2 : left + (date(item.time).getTime() - first) / (last - first) * plotWidth;
    const y = (value) => top + plotHeight * (1 - number(value) / max);
    let content = '';
    for (let i = 0; i <= 3; i++) {
      const ypos = top + plotHeight * i / 3;
      content += `<line x1="${left}" x2="${width - right}" y1="${ypos}" y2="${ypos}" class="chart-grid"/><text x="${left - 12}" y="${ypos + 3}" text-anchor="end" class="chart-axis">${escapeHtml(bytes(max * (1 - i / 3)))}</text>`;
    }
    const count = Math.min(width < 520 ? 3 : 6, list.length);
    const indices = new Set(Array.from({ length: count }, (_, i) => count === 1 ? 0 : Math.round(i * (list.length - 1) / (count - 1))));
    for (const index of indices) {
      const item = list[index];
      const label = date(item.time).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', ...(state.range === 'today' ? { hour: '2-digit', minute: '2-digit', hour12: false } : { month: '2-digit', day: '2-digit' }) });
      content += `<text x="${x(item)}" y="${height - 6}" text-anchor="middle" class="chart-axis">${escapeHtml(label)}</text>`;
    }
    for (const field of ['upload', 'download']) {
      const prefix = field === 'download' ? 'down' : 'up';
      const path = list.map((item, i) => `${i ? 'L' : 'M'} ${x(item).toFixed(2)} ${y(item[field]).toFixed(2)}`).join(' ');
      if (list.length > 1) content += `<path d="${path} L ${x(list[list.length - 1])} ${top + plotHeight} L ${x(list[0])} ${top + plotHeight} Z" class="chart-${prefix}-area"/><path d="${path}" class="chart-${prefix}-line"/>`;
      list.forEach((item) => { content += `<circle cx="${x(item)}" cy="${y(item[field])}" r="${list.length > 60 ? 2 : 3}" fill="${field === 'download' ? '#4d987b' : '#c0a07a'}" opacity="${list.length === 1 ? '1' : '.25'}"><title>${escapeHtml(dateTime(item.time))} · ${field === 'download' ? '下载' : '上传'} ${escapeHtml(bytes(item[field]))}</title></circle>`; });
    }
    $('trend-chart').innerHTML = `<svg viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" role="img" aria-label="${escapeHtml(ranges[state.range])}流量趋势；下载为绿色，上传为棕色"><title>当前筛选条件下的分时流量</title>${content}</svg>`;
  }

  function renderRanking(type, entries) {
    const values = entries.slice().sort((a, b) => number(b.total) - number(a.total));
    const key = type === 'apps' ? 'app' : 'host';
    const max = Math.max(1, ...values.map((item) => number(item.total)));
    $(type + '-count').textContent = values.length + (type === 'apps' ? ' 个软件' : ' 个网站');
    if (!values.length) {
      $(type + '-list').innerHTML = `<div class="empty-state compact"><strong>没有符合条件的${type === 'apps' ? '软件' : '网站'}记录</strong><p>等待设备上传，或调整筛选条件。</p></div>`;
      return;
    }
    $(type + '-list').innerHTML = values.map((item, index) => {
      const name = String(item.name || (type === 'apps' ? '未知软件' : '未知网站'));
      const total = numeric(item.total) ? Number(item.total) : number(item.upload) + number(item.download);
      const active = state[key] === name;
      return `<button class="ranking-row ${type === 'hosts' ? 'host' : ''} ${active ? 'selected' : ''}" data-filter="${key}" data-name="${escapeHtml(name)}" aria-pressed="${active}" title="${active ? '取消筛选：' : '筛选：'}${escapeHtml(name)}"><span class="rank-number">${String(index + 1).padStart(2, '0')}</span><span class="app-icon ${type === 'hosts' ? 'host' : ''}" aria-hidden="true">${escapeHtml(name.replace(/^(www\.|https?:\/\/)/i, '').slice(0, 1).toUpperCase())}</span><span class="rank-detail"><span class="rank-name">${escapeHtml(name)}</span><span class="rank-bar"><i style="width:${Math.min(100, total / max * 100).toFixed(2)}%"></i></span></span><span class="rank-stats"><strong>${escapeHtml(bytes(total))}</strong><small>↓ ${escapeHtml(bytes(item.download))} <span>·</span> ↑ ${escapeHtml(bytes(item.upload))}</small></span></button>`;
    }).join('');
  }

  function renderConnections(items) {
    $('connections-count').textContent = String(items.length);
    $('show-connections').hidden = items.length <= 10;
    $('show-connections').textContent = state.showAll ? '收起' : '展开全部';
    $('show-connections').setAttribute('aria-expanded', String(state.showAll));
    const shown = state.showAll ? items : items.slice(0, 10);
    $('connections-body').innerHTML = shown.length ? shown.map((item) => `<tr><td title="${escapeHtml(item.app || '')}">${escapeHtml(item.app || '未知软件')}${item.deviceName ? `<span class="subline">${escapeHtml(item.deviceName)}</span>` : ''}</td><td title="${escapeHtml(item.host || item.ip || '')}">${escapeHtml(item.host || item.ip || '未知目标')}${item.host && item.ip ? `<span class="subline">${escapeHtml(item.ip)}</span>` : ''}</td><td title="${escapeHtml(item.node || '')}"><span class="route-tag ${item.route === 'direct' ? 'direct' : item.route === 'proxy' ? '' : 'unknown'}">${escapeHtml(routeNames[item.route] || '未识别')}</span>${escapeHtml(item.node || '—')}</td><td class="number">${escapeHtml(bytes(item.download))}</td><td class="number">${escapeHtml(bytes(item.upload))}</td></tr>`).join('') : '<tr><td colspan="5" class="table-empty">暂无符合当前筛选的连接</td></tr>';
  }

  function renderDevices(devices) {
    $('nav-device-count').textContent = String(devices.length);
    const select = $('device-filter');
    const signature = JSON.stringify(devices.map((item) => [item.id, item.name, item.revoked]));
    if (select.dataset.signature !== signature) {
      select.innerHTML = '<option value="all">全部设备</option>' + devices.map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name || item.id)}${item.revoked ? '（已撤销）' : ''}</option>`).join('');
      select.dataset.signature = signature;
      if (state.device !== 'all' && !devices.some((item) => item.id === state.device)) state.device = 'all';
      select.value = state.device;
    }
    $('device-list').innerHTML = devices.length ? devices.map((item) => `<div class="device-item"><span class="device-icon" aria-hidden="true">▣</span><div class="device-info"><strong title="${escapeHtml(item.name || '')}">${escapeHtml(item.name || '未命名设备')}</strong><small>${item.lastSeen ? '最近上报 ' + escapeHtml(dateTime(item.lastSeen)) : '等待首次接入'}</small></div><div><span class="device-state ${item.online ? '' : 'offline'}"><i></i>${item.revoked ? '已撤销' : item.online ? '在线' : '离线'}</span>${item.revoked ? '' : `<button class="revoke-device" data-revoke="${escapeHtml(item.id)}" data-device-name="${escapeHtml(item.name || '此设备')}">撤销接入</button>`}</div></div>`).join('') : '<div class="empty-state compact"><strong>还没有接入设备</strong><p>添加运行 Clash Verge 或 CMFA 的设备，开始记录软件与网站明细。</p></div>';
  }

  async function apiMutation(path, method, body) {
    const response = await fetch(path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    let result = {};
    if (response.status !== 204) {
      try { result = await response.json(); } catch { /* A status error below remains meaningful if the response is not JSON. */ }
    }
    if (response.status === 401 && path !== '/api/login') showLogin('登录已失效，请重新登录面板。');
    if (!response.ok) throw new Error(result.error || result.message || '操作未成功（' + response.status + '），请重试。');
    return result;
  }

  async function copyText(text) {
    try {
      if (!text) throw new Error('empty');
      await navigator.clipboard.writeText(text);
      toast('已复制');
    } catch { toast('无法自动复制，请选中文本后按 Ctrl+C。'); }
  }

  function closeDialog() {
    if (state.creating) return;
    $('device-token').value = '';
    $('collector-config').value = '';
    state.config = '';
    $('device-dialog').close();
  }

  $('login-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const button = $('login-submit');
    if (button.disabled) return;
    button.disabled = true;
    button.textContent = '正在登录…';
    $('login-error').hidden = true;
    try {
      await apiMutation('/api/login', 'POST', { username: $('login-username').value.trim(), password: $('login-password').value });
      hideLogin();
      await refresh();
    } catch (error) {
      $('login-error').textContent = error.message;
      $('login-error').hidden = false;
    } finally {
      button.disabled = false;
      button.innerHTML = '登录流量账本 <span aria-hidden="true">→</span>';
    }
  });
  $('logout').addEventListener('click', async () => {
    try { await apiMutation('/api/logout', 'POST', {}); showLogin(); }
    catch (error) { toast(error.message); }
  });

  $('add-device').addEventListener('click', () => {
    $('device-created').hidden = true;
    $('device-error').hidden = true;
    $('device-name').value = '';
    $('device-name').disabled = false;
    $('create-device').hidden = false;
    $('device-token').value = '';
    $('collector-config').value = '';
    state.config = '';
    state.deviceId = '';
    $('device-dialog').showModal();
    $('device-name').focus();
  });
  $('close-dialog').addEventListener('click', closeDialog);
  $('device-dialog').addEventListener('cancel', (event) => { if (state.creating) event.preventDefault(); });
  $('device-dialog').addEventListener('close', () => {
    $('device-token').value = '';
    $('collector-config').value = '';
    state.config = '';
  });
  $('device-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = $('device-name').value.trim();
    if (!name || state.creating) return;
    state.creating = true;
    $('create-device').disabled = true;
    $('create-device').textContent = '正在创建…';
    $('device-error').hidden = true;
    try {
      const result = await apiMutation('/api/devices', 'POST', { name });
      if (!result.id || !result.token || !result.collectorConfig) throw new Error('服务未返回完整接入配置，请检查设备列表后重试。');
      state.deviceId = String(result.id);
      state.config = typeof result.collectorConfig === 'string' ? result.collectorConfig : JSON.stringify(result.collectorConfig, null, 2);
      $('device-token').value = result.token;
      $('collector-config').value = state.config;
      $('device-created').hidden = false;
      $('device-name').disabled = true;
      $('create-device').hidden = true;
      refresh();
    } catch (error) {
      $('device-error').textContent = error.message;
      $('device-error').hidden = false;
    } finally {
      state.creating = false;
      $('create-device').disabled = false;
      $('create-device').textContent = '创建设备配置';
    }
  });
  $('copy-token').addEventListener('click', () => copyText($('device-token').value));
  $('copy-config').addEventListener('click', () => copyText(state.config));
  $('download-config').addEventListener('click', () => {
    if (!state.config) return;
    const blob = new Blob([state.config], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'collector-config.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  $('device-list').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-revoke]');
    if (!button) return;
    if (!confirm(`撤销“${button.dataset.deviceName}”的接入？该设备当前的令牌将失效，无法继续上传流量记录。`)) return;
    button.disabled = true;
    try {
      await apiMutation('/api/devices/' + encodeURIComponent(button.dataset.revoke), 'DELETE');
      toast('已撤销设备接入');
      await refresh();
    } catch (error) { toast(error.message); button.disabled = false; }
  });
  document.querySelectorAll('[data-range]').forEach((button) => button.addEventListener('click', () => { state.range = button.dataset.range; updateFilters(); refresh(); }));
  $('route-filter').addEventListener('change', (event) => { state.route = event.target.value; updateFilters(); refresh(); });
  $('device-filter').addEventListener('change', (event) => { state.device = event.target.value; updateFilters(); refresh(); });
  $('refresh').addEventListener('click', refresh);
  let searchTimeout;
  $('search').addEventListener('input', () => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => { state.q = $('search').value.trim(); updateFilters(); refresh(); }, 350);
  });
  $('active-filters').addEventListener('click', (event) => {
    const button = event.target.closest('[data-clear]');
    if (!button) return;
    if (button.dataset.clear === 'all') { state.app = ''; state.host = ''; state.q = ''; }
    else state[button.dataset.clear] = '';
    $('search').value = state.q;
    updateFilters();
    refresh();
  });
  $('breakdown').addEventListener('click', (event) => {
    const button = event.target.closest('[data-filter]');
    if (!button) return;
    const key = button.dataset.filter;
    state[key] = state[key] === button.dataset.name ? '' : button.dataset.name;
    updateFilters();
    refresh();
  });
  $('show-connections').addEventListener('click', () => { state.showAll = !state.showAll; renderConnections(state.data?.connections || []); });
  document.querySelectorAll('.nav-link').forEach((link) => link.addEventListener('click', () => { document.querySelectorAll('.nav-link').forEach((item) => item.classList.toggle('active', item === link)); }));
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
  let resizeTimeout;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimeout);
    resizeTimeout = setTimeout(() => { if (state.data) renderChart(state.data.series || []); }, 120);
  });
  updateFilters();
  checkSession();
})();
