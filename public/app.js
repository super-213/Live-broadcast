(function () {
  const video = document.getElementById('liveVideo');
  const overlay = document.getElementById('playerOverlay');
  const liveTitle = document.getElementById('liveTitle');
  const globalStatus = document.getElementById('globalStatus');
  const cameraList = document.getElementById('cameraList');
  const currentCameraName = document.getElementById('currentCameraName');
  const syncStatus = document.getElementById('syncStatus');
  const refreshButton = document.getElementById('refreshButton');

  let config = null;
  let cameras = [];
  let activeCamera = null;
  let userSelectedCamera = false;
  let hls = null;
  let pollTimer = null;

  const statusLabels = {
    online: '在线',
    waiting: '等待推流',
    offline: '离线',
    disabled: '已禁用',
    push_error: '推流异常',
    unknown: '未知'
  };

  const syncLabels = {
    synced: '已同步',
    single: '单机位无需同步',
    warning: '同步异常',
    error: '同步异常',
    unknown: '同步待检测'
  };

  async function fetchJson(url) {
    const response = await fetch(url, { cache: 'no-store' });
    if (!response.ok) throw new Error(`请求失败：${response.status}`);
    return response.json();
  }

  function setOverlay(title, body, visible = true) {
    overlay.hidden = !visible;
    overlay.querySelector('h2').textContent = title;
    overlay.querySelector('p').textContent = body;
  }

  function setGlobalStatus() {
    const onlineCount = cameras.filter((camera) => camera.status === 'online').length;
    globalStatus.className = `status-pill ${onlineCount ? 'status-online' : 'status-waiting'}`;
    globalStatus.textContent = onlineCount ? `${onlineCount} 个机位在线` : '直播暂未开始';
  }

  function cameraStatusText(camera) {
    const status = statusLabels[camera.status] || camera.status || '未知';
    const sync = syncLabels[camera.sync_status] || '同步待检测';
    return `${status} · ${sync}`;
  }

  function renderCameras() {
    cameraList.innerHTML = '';
    if (!cameras.length) {
      setOverlay('直播暂未开始', config?.no_live_message || '当前没有可展示的机位。');
      currentCameraName.textContent = '未选择机位';
      syncStatus.textContent = '同步状态待检测';
      setGlobalStatus();
      return;
    }

    for (const camera of cameras) {
      const button = document.createElement('button');
      const playable = camera.status === 'online';
      button.type = 'button';
      button.className = `camera-button ${activeCamera?.id === camera.id ? 'active' : ''}`;
      button.disabled = !playable;
      button.setAttribute('role', 'listitem');
      button.setAttribute('aria-pressed', activeCamera?.id === camera.id ? 'true' : 'false');
      button.innerHTML = `
        <span>
          <span class="camera-name"></span>
          <span class="camera-subtext"></span>
        </span>
        <span class="mini-pill"></span>
      `;
      button.querySelector('.camera-name').textContent = camera.name;
      button.querySelector('.camera-subtext').textContent = cameraStatusText(camera);
      const pill = button.querySelector('.mini-pill');
      pill.className = `mini-pill status-${camera.status === 'online' && camera.sync_status !== 'warning' ? 'online' : camera.status || 'unknown'}`;
      pill.textContent = statusLabels[camera.status] || '未知';
      button.addEventListener('click', () => selectCamera(camera, true));
      cameraList.appendChild(button);
    }
    setGlobalStatus();
  }

  function findBestCamera() {
    if (activeCamera) {
      const refreshed = cameras.find((camera) => camera.id === activeCamera.id);
      if (refreshed?.status === 'online') return refreshed;
    }
    if (userSelectedCamera) return null;
    const onlineCameras = cameras.filter((camera) => camera.status === 'online');
    if (!onlineCameras.length) return null;
    return (
      onlineCameras.find((camera) => camera.id === config?.default_camera_id) ||
      onlineCameras[0] ||
      null
    );
  }

  function destroyHls() {
    if (hls) {
      hls.destroy();
      hls = null;
    }
  }

  function getTimelineCursor() {
    if (!activeCamera || !Number.isFinite(video.currentTime)) return null;
    const offsetSeconds = Number(activeCamera.sync_offset_ms || 0) / 1000;
    return video.currentTime + offsetSeconds;
  }

  function clampToSeekable(target) {
    if (!video.seekable || video.seekable.length === 0 || !Number.isFinite(target)) return null;
    const start = video.seekable.start(video.seekable.length - 1);
    const end = video.seekable.end(video.seekable.length - 1);
    return Math.min(Math.max(target, start), Math.max(start, end - 0.35));
  }

  function applySynchronizedSeek(camera, cursor) {
    if (cursor === null) return;
    const nextOffset = Number(camera.sync_offset_ms || 0) / 1000;
    const target = clampToSeekable(cursor - nextOffset);
    if (target !== null) {
      try {
        video.currentTime = target;
      } catch {
        // Live seek windows can move while the manifest loads; failing here should not stop playback.
      }
    }
  }

  function updateActiveMeta(camera) {
    currentCameraName.textContent = camera?.name || '未选择机位';
    const syncText = syncLabels[camera?.sync_status] || '同步待检测';
    const offset = Number.isFinite(Number(camera?.sync_offset_ms)) ? ` · 偏移 ${camera.sync_offset_ms}ms` : '';
    syncStatus.textContent = camera ? `${syncText}${offset}` : '同步状态待检测';
  }

  async function loadNative(camera, cursor) {
    return new Promise((resolve) => {
      const onLoaded = () => {
        video.removeEventListener('loadedmetadata', onLoaded);
        applySynchronizedSeek(camera, cursor);
        resolve();
      };
      video.addEventListener('loadedmetadata', onLoaded);
      video.src = camera.playback_url;
      video.load();
    });
  }

  async function loadWithHlsJs(camera, cursor) {
    return new Promise((resolve, reject) => {
      hls = new window.Hls({
        lowLatencyMode: false,
        liveSyncDuration: Math.max(6, 3 * Number(camera.hls_target_duration || 2)),
        backBufferLength: 30
      });
      hls.attachMedia(video);
      hls.on(window.Hls.Events.MEDIA_ATTACHED, () => {
        hls.loadSource(camera.playback_url);
      });
      hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
        applySynchronizedSeek(camera, cursor);
        resolve();
      });
      hls.on(window.Hls.Events.ERROR, (_event, data) => {
        if (data?.fatal) reject(new Error(data.details || 'HLS 播放失败'));
      });
    });
  }

  async function selectCamera(camera, manual = false) {
    if (!camera) return;
    if (manual) userSelectedCamera = true;

    if (camera.status !== 'online') {
      updateActiveMeta(camera);
      setOverlay(camera.name, `${statusLabels[camera.status] || '该机位不可播放'}，请选择其他在线机位。`);
      renderCameras();
      return;
    }

    const cursor = activeCamera?.id === camera.id ? null : getTimelineCursor();
    activeCamera = camera;
    updateActiveMeta(camera);
    renderCameras();
    setOverlay('正在切换机位', '播放器会尽量保持统一直播时间轴。');
    destroyHls();
    video.removeAttribute('src');
    video.load();

    try {
      if (window.Hls && window.Hls.isSupported()) {
        await loadWithHlsJs(camera, cursor);
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        await loadNative(camera, cursor);
      } else {
        throw new Error('当前浏览器不支持 HLS 播放，请使用 Safari，或确认 hls.js 已安装。');
      }
      setOverlay('', '', false);
      await video.play().catch(() => {});
    } catch (error) {
      setOverlay('播放失败', error.message || '请检查直播源和网络连接。');
    }
  }

  async function refresh() {
    try {
      const [nextConfig, cameraPayload] = await Promise.all([
        fetchJson('/api/public/config'),
        fetchJson('/api/public/cameras')
      ]);
      config = nextConfig;
      cameras = cameraPayload.cameras || [];
      liveTitle.textContent = config.live_title || '局域网多机位直播';

      if (activeCamera) {
        activeCamera = cameras.find((camera) => camera.id === activeCamera.id) || activeCamera;
        updateActiveMeta(activeCamera);
      }

      renderCameras();
      const best = findBestCamera();
      if (best && (!activeCamera || (activeCamera.status !== 'online' && !userSelectedCamera))) {
        await selectCamera(best, false);
      } else if (!cameras.some((camera) => camera.status === 'online')) {
        setOverlay('直播暂未开始', config.no_live_message || '当前没有在线机位。');
      }
    } catch (error) {
      setOverlay('状态刷新失败', error.message || '请检查服务器连接。');
      globalStatus.className = 'status-pill status-error';
      globalStatus.textContent = '连接异常';
    }
  }

  video.addEventListener('error', () => {
    setOverlay('播放异常', '播放器无法继续读取当前机位，请尝试刷新状态或选择其他在线机位。');
  });

  refreshButton.addEventListener('click', refresh);

  refresh().finally(() => {
    pollTimer = window.setInterval(refresh, config?.poll_interval_ms || 5000);
  });

  window.addEventListener('beforeunload', () => {
    destroyHls();
    if (pollTimer) window.clearInterval(pollTimer);
  });
})();
