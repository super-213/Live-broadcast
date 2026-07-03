(function () {
  const $ = (id) => document.getElementById(id);

  const loginScreen = $('loginScreen');
  const adminShell = $('adminShell');
  const loginForm = $('loginForm');
  const loginError = $('loginError');
  const logoutButton = $('logoutButton');
  const adminRefreshButton = $('adminRefreshButton');
  const viewTitle = $('viewTitle');
  const metricGrid = $('metricGrid');
  const addressList = $('addressList');
  const dashboardCameraList = $('dashboardCameraList');
  const cameraTableBody = $('cameraTableBody');
  const cameraForm = $('cameraForm');
  const cameraFormTitle = $('cameraFormTitle');
  const cameraFormMessage = $('cameraFormMessage');
  const settingsForm = $('settingsForm');
  const settingsMessage = $('settingsMessage');
  const logList = $('logList');

  let currentView = 'dashboard';
  let dashboard = null;
  let cameraState = { cameras: [], rtmp_url: '' };
  let settingsState = null;

  const titles = {
    dashboard: '仪表盘',
    cameras: '机位管理',
    settings: '系统设置',
    logs: '日志'
  };

  const loginErrorFromQuery = new URLSearchParams(window.location.search).get('login_error');
  if (loginErrorFromQuery) {
    loginError.textContent = loginErrorFromQuery === '1' ? '用户名或密码错误' : loginErrorFromQuery;
    loginError.hidden = false;
  }

  const statusLabels = {
    online: '在线',
    waiting: '等待推流',
    offline: '离线',
    disabled: '已禁用',
    push_error: '推流异常',
    unknown: '未知',
    info: '信息',
    warn: '警告',
    warning: '警告',
    error: '错误'
  };

  const syncLabels = {
    synced: '已同步',
    single: '单机位无需同步',
    warning: '同步异常',
    error: '同步异常',
    unknown: '同步待检测'
  };

  function escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  async function api(path, options = {}) {
    const response = await fetch(path, {
      method: options.method || 'GET',
      credentials: 'include',
      headers: options.body ? { 'content-type': 'application/json' } : {},
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: 'no-store'
    });
    const text = await response.text();
    const data = text ? JSON.parse(text) : {};
    if (response.status === 401 && options.redirectOnUnauthorized !== false) {
      showLogin(data.error || '请先登录');
      throw new Error(data.error || '未登录');
    }
    if (!response.ok) throw new Error(data.error || `请求失败：${response.status}`);
    return data;
  }

  function showLogin(message = '') {
    loginScreen.hidden = false;
    adminShell.hidden = true;
    if (message) {
      loginError.textContent = message;
      loginError.hidden = false;
    }
  }

  function showAdmin() {
    loginScreen.hidden = true;
    adminShell.hidden = false;
    loginError.hidden = true;
  }

  function setView(view) {
    currentView = view;
    viewTitle.textContent = titles[view] || '仪表盘';
    document.querySelectorAll('.admin-view').forEach((section) => {
      section.classList.toggle('active', section.id === `${view}View`);
    });
    document.querySelectorAll('.nav-button').forEach((button) => {
      button.classList.toggle('active', button.dataset.view === view);
    });
    refreshCurrentView();
  }

  function formatBytes(bytes) {
    if (!Number.isFinite(bytes)) return '未知';
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let value = bytes;
    let index = 0;
    while (value >= 1024 && index < units.length - 1) {
      value /= 1024;
      index += 1;
    }
    return `${value.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
  }

  function formatDuration(seconds) {
    if (!Number.isFinite(seconds)) return '未知';
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    if (hours) return `${hours}小时 ${minutes}分`;
    return `${minutes}分`;
  }

  function metricCard(label, value, hint) {
    const item = document.createElement('div');
    item.className = 'metric-card';
    item.innerHTML = `
      <p class="eyebrow"></p>
      <span class="value"></span>
      <p class="hint"></p>
    `;
    item.querySelector('.eyebrow').textContent = label;
    item.querySelector('.value').textContent = value;
    item.querySelector('.hint').textContent = hint;
    return item;
  }

  function statusPill(status) {
    const label = statusLabels[status] || status || '未知';
    return `<span class="mini-pill status-${escapeHtml(status || 'unknown')}">${escapeHtml(label)}</span>`;
  }

  function syncPill(syncStatus) {
    const cls = syncStatus === 'synced' || syncStatus === 'single' ? 'online' : (syncStatus === 'warning' || syncStatus === 'error' ? 'warning' : 'unknown');
    return `<span class="mini-pill status-${cls}">${escapeHtml(syncLabels[syncStatus] || '同步待检测')}</span>`;
  }

  function renderDashboard() {
    if (!dashboard) return;
    const stats = dashboard.stats || {};
    const mem = stats.memory || {};
    const disk = stats.disk || {};
    const memoryUsed = mem.total_bytes ? `${Math.round((mem.used_ratio || 0) * 100)}%` : '未知';
    const diskFree = disk.free_bytes ? formatBytes(disk.free_bytes) : '未知';

    metricGrid.replaceChildren(
      metricCard('在线机位', `${dashboard.metrics.online_cameras}/${dashboard.metrics.configured_cameras}`, '启用且正在输出 HLS 的机位'),
      metricCard('当前观众', String(dashboard.metrics.viewer_count), '最近 30 秒活跃访问估算'),
      metricCard('内存占用', memoryUsed, `剩余 ${formatBytes(mem.free_bytes)}`),
      metricCard('磁盘可用', diskFree, 'HLS 缓存和日志所在磁盘')
    );

    const addresses = [
      ['前台访问地址', dashboard.addresses.public_url],
      ['后台管理地址', dashboard.addresses.admin_url],
      ['OBS 推流服务器', dashboard.addresses.rtmp_url],
      ['HLS 源模式', dashboard.addresses.hls_origin_pattern]
    ];
    addressList.innerHTML = addresses.map(([label, value]) => `
      <div class="address-item">
        <div>
          <p class="label">${escapeHtml(label)}</p>
          <div class="address-value">${escapeHtml(value)}</div>
        </div>
        <button class="small-button" data-copy="${escapeHtml(value)}" type="button">复制</button>
      </div>
    `).join('');

    dashboardCameraList.innerHTML = (dashboard.cameras || []).map((camera) => `
      <div class="status-row">
        <div>
          <h3>${escapeHtml(camera.name)}</h3>
          <p class="label">${escapeHtml(camera.id)} · ${escapeHtml(camera.current_source_ip || '未检测到来源 IP')}</p>
        </div>
        <div>${statusPill(camera.status)} ${syncPill(camera.sync_status)}</div>
      </div>
    `).join('');
  }

  function renderCameraTable() {
    const rtmp = cameraState.rtmp_url || '';
    cameraTableBody.innerHTML = (cameraState.cameras || []).map((camera) => {
      const obsConfig = `服务器：${rtmp}\n串流密钥：${camera.stream_key}`;
      return `
        <tr>
          <td>
            <strong>${escapeHtml(camera.name)}</strong>
            <p class="label">${escapeHtml(camera.id)}${camera.is_default ? ' · 默认' : ''}</p>
          </td>
          <td>
            ${statusPill(camera.status)}
            <p class="label">${escapeHtml(camera.current_source_ip || '未检测到来源 IP')}</p>
          </td>
          <td>
            <div class="address-value">${escapeHtml(rtmp)}</div>
            <div class="stream-key">${escapeHtml(camera.stream_key)}</div>
          </td>
          <td>
            ${syncPill(camera.sync_status)}
            <p class="label">${Number.isFinite(Number(camera.sync_offset_ms)) ? `${camera.sync_offset_ms}ms` : '无偏移数据'}</p>
          </td>
          <td>
            <div class="table-actions">
              <button class="small-button" data-action="edit" data-id="${escapeHtml(camera.id)}" type="button">编辑</button>
              <button class="small-button" data-action="copy" data-copy="${escapeHtml(obsConfig)}" type="button">复制 OBS</button>
              <button class="small-button" data-action="regenerate" data-id="${escapeHtml(camera.id)}" type="button">重生成密钥</button>
              <button class="small-button danger" data-action="delete" data-id="${escapeHtml(camera.id)}" type="button">删除</button>
            </div>
          </td>
        </tr>
      `;
    }).join('');
  }

  function fillCameraForm(camera = null) {
    $('cameraEditingId').value = camera?.id || '';
    $('cameraName').value = camera?.name || '';
    $('cameraId').value = camera?.id || '';
    $('cameraId').disabled = Boolean(camera);
    $('cameraStreamKey').value = camera?.stream_key || '';
    $('cameraAllowedIp').value = camera?.allowed_source_ip || '';
    $('cameraSortOrder').value = camera?.sort_order || ((cameraState.cameras || []).length + 1);
    $('cameraNote').value = camera?.note || '';
    $('cameraEnabled').checked = camera ? Boolean(camera.enabled) : true;
    $('cameraVisible').checked = camera ? Boolean(camera.visible) : true;
    $('cameraDefault').checked = Boolean(camera?.is_default);
    cameraFormTitle.textContent = camera ? `编辑 ${camera.name}` : '新增机位';
    cameraFormMessage.textContent = '';
  }

  function renderSettings() {
    if (!settingsState) return;
    const settings = settingsState.settings || {};
    $('settingLiveTitle').value = settings.live_title || '';
    $('settingNoLiveMessage').value = settings.no_live_message || '';
    $('settingHttpPort').value = settings.http_port || 8080;
    $('settingRtmpPort').value = settings.rtmp_port || 1935;
    $('settingHlsSegmentDuration').value = settings.hls_segment_duration || 2;
    $('settingDisplayIp').value = settings.display_ip || '';
    $('settingHlsPattern').value = settings.hls_origin_pattern || '';
    $('settingShowOffline').checked = Boolean(settings.show_offline_cameras);
    $('settingAllowUnknownIp').checked = Boolean(settings.allow_unrestricted_obs_sources);
  }

  function renderLogs(logs) {
    if (!logs.length) {
      logList.innerHTML = '<div class="log-row"><span>暂无日志</span></div>';
      return;
    }
    logList.innerHTML = logs.map((entry) => `
      <div class="log-row">
        <div class="log-time">${escapeHtml(new Date(entry.time).toLocaleString())}</div>
        <div>${statusPill(entry.level === 'error' ? 'error' : entry.level === 'warn' ? 'warning' : 'online')}</div>
        <div>
          <div class="log-summary">${escapeHtml(entry.summary)}</div>
          <div class="log-detail">${escapeHtml(entry.module)} · ${escapeHtml(entry.detail || '')}</div>
        </div>
      </div>
    `).join('');
  }

  async function copyText(value) {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return;
    }
    const textarea = document.createElement('textarea');
    textarea.value = value;
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.left = '-9999px';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    textarea.remove();
  }

  async function refreshDashboard() {
    dashboard = await api('/api/admin/dashboard');
    renderDashboard();
  }

  async function refreshCameras() {
    cameraState = await api('/api/admin/cameras');
    renderCameraTable();
  }

  async function refreshSettings() {
    settingsState = await api('/api/admin/settings');
    renderSettings();
  }

  async function refreshLogs() {
    const payload = await api('/api/admin/logs?limit=120');
    renderLogs(payload.logs || []);
  }

  async function refreshCurrentView() {
    try {
      if (currentView === 'dashboard') await refreshDashboard();
      if (currentView === 'cameras') await refreshCameras();
      if (currentView === 'settings') await refreshSettings();
      if (currentView === 'logs') await refreshLogs();
    } catch (error) {
      if (currentView === 'cameras') cameraFormMessage.textContent = error.message;
      if (currentView === 'settings') settingsMessage.textContent = error.message;
    }
  }

  async function refreshAll() {
    await Promise.all([refreshDashboard(), refreshCameras(), refreshSettings(), refreshLogs()]);
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const submitButton = loginForm.querySelector('button[type="submit"]');
    const originalText = submitButton.textContent;
    submitButton.disabled = true;
    submitButton.textContent = '正在登录';
    loginError.hidden = true;
    try {
      await api('/api/admin/login', {
        method: 'POST',
        body: {
          username: $('loginUsername').value.trim(),
          password: $('loginPassword').value
        }
      });
      showAdmin();
      await refreshAll();
      setView('dashboard');
    } catch (error) {
      loginError.textContent = error.message;
      loginError.hidden = false;
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = originalText;
    }
  });

  logoutButton.addEventListener('click', async () => {
    await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
    showLogin('');
  });

  adminRefreshButton.addEventListener('click', refreshCurrentView);

  document.querySelectorAll('.nav-button').forEach((button) => {
    button.addEventListener('click', () => setView(button.dataset.view));
  });

  document.body.addEventListener('click', async (event) => {
    const copyButton = event.target.closest('[data-copy]');
    if (copyButton) {
      await copyText(copyButton.dataset.copy);
      copyButton.textContent = '已复制';
      window.setTimeout(() => {
        copyButton.textContent = copyButton.dataset.action === 'copy' ? '复制 OBS' : '复制';
      }, 1200);
      return;
    }

    const actionButton = event.target.closest('[data-action]');
    if (!actionButton) return;
    const action = actionButton.dataset.action;
    const id = actionButton.dataset.id;
    const camera = (cameraState.cameras || []).find((item) => item.id === id);

    try {
      if (action === 'edit' && camera) {
        fillCameraForm(camera);
      }
      if (action === 'regenerate' && camera) {
        await api(`/api/admin/cameras/${encodeURIComponent(id)}/regenerate-key`, { method: 'POST' });
        await refreshCameras();
      }
      if (action === 'delete' && camera && window.confirm(`确认删除机位「${camera.name}」？`)) {
        await api(`/api/admin/cameras/${encodeURIComponent(id)}`, { method: 'DELETE' });
        await refreshCameras();
        fillCameraForm(null);
      }
    } catch (error) {
      cameraFormMessage.textContent = error.message;
    }
  });

  cameraForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const editingId = $('cameraEditingId').value;
    const payload = {
      name: $('cameraName').value.trim(),
      stream_key: $('cameraStreamKey').value.trim(),
      enabled: $('cameraEnabled').checked,
      visible: $('cameraVisible').checked,
      sort_order: Number($('cameraSortOrder').value || 1),
      is_default: $('cameraDefault').checked,
      allowed_source_ip: $('cameraAllowedIp').value.trim(),
      note: $('cameraNote').value.trim()
    };
    if (!editingId) payload.id = $('cameraId').value.trim();

    try {
      if (editingId) {
        await api(`/api/admin/cameras/${encodeURIComponent(editingId)}`, { method: 'PUT', body: payload });
        cameraFormMessage.textContent = '机位已保存';
      } else {
        await api('/api/admin/cameras', { method: 'POST', body: payload });
        cameraFormMessage.textContent = '机位已新增';
      }
      await refreshCameras();
      await refreshDashboard();
      fillCameraForm(null);
    } catch (error) {
      cameraFormMessage.textContent = error.message;
    }
  });

  $('cameraResetButton').addEventListener('click', () => fillCameraForm(null));

  settingsForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    settingsMessage.textContent = '';
    const payload = {
      settings: {
        live_title: $('settingLiveTitle').value.trim(),
        no_live_message: $('settingNoLiveMessage').value.trim(),
        http_port: Number($('settingHttpPort').value),
        public_port: Number($('settingHttpPort').value),
        rtmp_port: Number($('settingRtmpPort').value),
        hls_segment_duration: Number($('settingHlsSegmentDuration').value),
        display_ip: $('settingDisplayIp').value.trim(),
        hls_origin_pattern: $('settingHlsPattern').value.trim(),
        show_offline_cameras: $('settingShowOffline').checked,
        allow_unrestricted_obs_sources: $('settingAllowUnknownIp').checked,
        admin_new_password: $('settingNewPassword').value
      }
    };
    try {
      await api('/api/admin/settings', { method: 'PUT', body: payload });
      $('settingNewPassword').value = '';
      settingsMessage.textContent = '设置已保存。端口或媒体源变更需要重启服务。';
      await refreshSettings();
    } catch (error) {
      settingsMessage.textContent = error.message;
    }
  });

  api('/api/admin/me', { redirectOnUnauthorized: false })
    .then(async () => {
      showAdmin();
      await refreshAll();
      setView('dashboard');
      fillCameraForm(null);
    })
    .catch(() => {
      showLogin('');
    });
})();
