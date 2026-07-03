import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT_DIR, 'data'));
const STREAM_DIR = path.join(DATA_DIR, 'streams');
const SYNC_DIR = path.join(DATA_DIR, 'sync');
const STATE_PATH = path.join(DATA_DIR, 'app-state.json');
const INITIAL_PASSWORD_PATH = path.join(DATA_DIR, 'INITIAL_ADMIN_PASSWORD.txt');
const PORT = Number(process.env.PORT || process.env.HTTP_PORT || 8080);
const HOST = process.env.BIND_HOST || '0.0.0.0';
const SESSION_COOKIE = 'lb_admin';
const JSON_LIMIT_BYTES = 1_000_000;
const STATUS_STALE_MS = Number(process.env.STATUS_STALE_MS || 45_000);
const ORIGIN_TIMEOUT_MS = Number(process.env.HLS_ORIGIN_TIMEOUT_MS || 700);

let state;
const viewerSeen = new Map();

function nowIso() {
  return new Date().toISOString();
}

function randomToken(bytes = 24) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function randomStreamKey(prefix) {
  return `${prefix}-${randomToken(8).toLowerCase()}`;
}

function hashPassword(password, salt = randomToken(16)) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  const [scheme, salt, expected] = String(storedHash || '').split(':');
  if (scheme !== 'scrypt' || !salt || !expected) return false;
  const actual = crypto.scryptSync(password, salt, 64);
  const expectedBuffer = Buffer.from(expected, 'hex');
  return expectedBuffer.length === actual.length && crypto.timingSafeEqual(actual, expectedBuffer);
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function slugify(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[^\w\s-]/g, '')
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 48);
}

async function ensureDirs() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(STREAM_DIR, { recursive: true });
  await fs.mkdir(SYNC_DIR, { recursive: true });
  await fs.mkdir(path.join(DATA_DIR, 'logs'), { recursive: true });
}

function defaultCameras() {
  const createdAt = nowIso();
  return [
    {
      id: 'main-camera',
      name: '主机位',
      stream_key: randomStreamKey('main-camera'),
      enabled: true,
      visible: true,
      sort_order: 1,
      is_default: true,
      allowed_source_ip: '',
      current_source_ip: '',
      status: 'waiting',
      sync_status: 'unknown',
      sync_offset_ms: null,
      note: '默认主画面',
      created_at: createdAt,
      updated_at: createdAt
    },
    {
      id: 'side-camera',
      name: '侧机位',
      stream_key: randomStreamKey('side-camera'),
      enabled: true,
      visible: true,
      sort_order: 2,
      is_default: false,
      allowed_source_ip: '',
      current_source_ip: '',
      status: 'waiting',
      sync_status: 'unknown',
      sync_offset_ms: null,
      note: '观众或舞台侧面',
      created_at: createdAt,
      updated_at: createdAt
    },
    {
      id: 'slides',
      name: 'PPT 机位',
      stream_key: randomStreamKey('slides'),
      enabled: true,
      visible: true,
      sort_order: 3,
      is_default: false,
      allowed_source_ip: '',
      current_source_ip: '',
      status: 'waiting',
      sync_status: 'unknown',
      sync_offset_ms: null,
      note: '讲稿、演示或屏幕采集',
      created_at: createdAt,
      updated_at: createdAt
    }
  ];
}

async function createInitialState() {
  const generatedPassword = process.env.ADMIN_PASSWORD || randomToken(12);
  const createdAt = nowIso();
  const initialState = {
    version: 1,
    settings: {
      live_title: '局域网多机位直播',
      no_live_message: '直播暂未开始，请稍后等待自动恢复。',
      public_port: PORT,
      http_port: PORT,
      rtmp_port: 1935,
      hls_segment_duration: 2,
      log_retention_days: 7,
      show_offline_cameras: true,
      allow_unrestricted_obs_sources: true,
      display_ip: '',
      hls_origin_pattern: 'http://127.0.0.1:8888/live/{stream_key}/{path}',
      media_hook_token: randomToken(24),
      session_secret: randomToken(32)
    },
    admin: {
      username: process.env.ADMIN_USERNAME || 'admin',
      password_hash: hashPassword(generatedPassword),
      created_at: createdAt,
      updated_at: createdAt
    },
    cameras: defaultCameras(),
    stream_sessions: [],
    sessions: [],
    logs: [
      {
        id: randomToken(10),
        time: createdAt,
        level: 'info',
        module: 'system',
        summary: '系统首次初始化完成',
        detail: '已创建默认机位和管理员账号。'
      }
    ]
  };

  if (!process.env.ADMIN_PASSWORD) {
    const content = [
      'Live Broadcast LAN 初始后台账号',
      `用户名: ${initialState.admin.username}`,
      `密码: ${generatedPassword}`,
      '',
      '首次登录后请在后台系统设置中修改密码。',
      '该文件由 scripts/install.sh 或首次启动生成，请妥善保存后删除。'
    ].join('\n');
    await fs.writeFile(INITIAL_PASSWORD_PATH, content, { mode: 0o600 });
  }

  await saveState(initialState);
  return initialState;
}

async function loadState() {
  await ensureDirs();
  if (!existsSync(STATE_PATH)) {
    return createInitialState();
  }
  const parsed = JSON.parse(await fs.readFile(STATE_PATH, 'utf8'));
  migrateState(parsed);
  await cleanupLogs(parsed);
  return parsed;
}

function migrateState(target) {
  target.version ||= 1;
  target.settings ||= {};
  target.settings.public_port ||= PORT;
  target.settings.http_port ||= PORT;
  target.settings.rtmp_port ||= 1935;
  target.settings.hls_segment_duration ||= 2;
  target.settings.log_retention_days ||= 7;
  target.settings.hls_origin_pattern ||= 'http://127.0.0.1:8888/live/{stream_key}/{path}';
  target.settings.media_hook_token ||= randomToken(24);
  target.settings.session_secret ||= randomToken(32);
  target.cameras ||= [];
  target.stream_sessions ||= [];
  target.sessions ||= [];
  target.logs ||= [];
}

async function saveState(nextState = state) {
  await ensureDirs();
  const tempPath = `${STATE_PATH}.${process.pid}.${Date.now()}.${randomToken(4)}.tmp`;
  await fs.writeFile(tempPath, JSON.stringify(nextState, null, 2));
  await fs.rename(tempPath, STATE_PATH);
}

function appendLog(level, module, summary, detail = '') {
  state.logs.unshift({
    id: randomToken(10),
    time: nowIso(),
    level,
    module,
    summary,
    detail
  });
  if (state.logs.length > 1000) state.logs.length = 1000;
}

async function cleanupLogs(target = state) {
  const days = Number(target.settings?.log_retention_days || 7);
  const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
  target.logs = (target.logs || []).filter((entry) => Date.parse(entry.time) >= cutoff);
}

function getClientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) return String(forwarded).split(',')[0].trim();
  return req.socket.remoteAddress?.replace(/^::ffff:/, '') || 'unknown';
}

function markViewer(req) {
  const ip = getClientIp(req);
  viewerSeen.set(ip, Date.now());
}

function getViewerCount() {
  const cutoff = Date.now() - 30_000;
  for (const [ip, seenAt] of viewerSeen.entries()) {
    if (seenAt < cutoff) viewerSeen.delete(ip);
  }
  return viewerSeen.size;
}

function getLanIps() {
  const result = [];
  for (const details of Object.values(os.networkInterfaces())) {
    for (const item of details || []) {
      if (item.family === 'IPv4' && !item.internal) result.push(item.address);
    }
  }
  return result;
}

function getDisplayIp() {
  return state.settings.display_ip || getLanIps()[0] || '127.0.0.1';
}

function buildAddress(pathname = '') {
  const ip = getDisplayIp();
  return `http://${ip}:${state.settings.http_port || PORT}${pathname}`;
}

function buildRtmpUrl() {
  return `rtmp://${getDisplayIp()}:${state.settings.rtmp_port || 1935}/live`;
}

function sortedCameras() {
  return [...state.cameras].sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
}

function publicCamera(camera) {
  return {
    id: camera.id,
    name: camera.name,
    enabled: Boolean(camera.enabled),
    visible: Boolean(camera.visible),
    sort_order: Number(camera.sort_order),
    is_default: Boolean(camera.is_default),
    status: camera.status,
    sync_status: camera.sync_status,
    sync_offset_ms: camera.sync_offset_ms,
    timeline_start_ms: camera.timeline_start_ms || null,
    last_segment_time: camera.last_segment_time || null,
    playback_url: `/streams/${encodeURIComponent(camera.id)}/index.m3u8`,
    note: camera.note || ''
  };
}

function adminCamera(camera) {
  return {
    ...publicCamera(camera),
    stream_key: camera.stream_key,
    allowed_source_ip: camera.allowed_source_ip || '',
    current_source_ip: camera.current_source_ip || '',
    video_codec: camera.video_codec || '',
    audio_codec: camera.audio_codec || '',
    resolution: camera.resolution || '',
    fps: camera.fps || '',
    bitrate: camera.bitrate || '',
    started_at: camera.started_at || null,
    last_error: camera.last_error || '',
    created_at: camera.created_at,
    updated_at: camera.updated_at
  };
}

function cameraStreamDir(camera) {
  return path.join(STREAM_DIR, camera.stream_key);
}

function localStreamPath(camera, relativePath) {
  const root = cameraStreamDir(camera);
  const candidate = path.resolve(root, relativePath);
  if (!candidate.startsWith(root)) return null;
  return candidate;
}

function getContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const types = {
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.m3u8': 'application/vnd.apple.mpegurl; charset=utf-8',
    '.ts': 'video/mp2t',
    '.m4s': 'video/iso.segment',
    '.mp4': 'video/mp4',
    '.map': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml'
  };
  return types[ext] || 'application/octet-stream';
}

async function readRawBody(req) {
  let total = 0;
  const chunks = [];
  for await (const chunk of req) {
    total += chunk.length;
    if (total > JSON_LIMIT_BYTES) {
      const error = new Error('Payload too large');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJsonBody(req) {
  const raw = (await readRawBody(req)).trim();
  return raw ? JSON.parse(raw) : {};
}

async function readFormBody(req) {
  const raw = await readRawBody(req);
  const params = new URLSearchParams(raw);
  return Object.fromEntries(params.entries());
}

function sendJson(res, statusCode, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    ...headers
  });
  res.end(body);
}

function sendText(res, statusCode, body, headers = {}) {
  res.writeHead(statusCode, {
    'content-type': 'text/plain; charset=utf-8',
    ...headers
  });
  res.end(body);
}

function redirect(res, location, headers = {}) {
  res.writeHead(303, {
    location,
    'cache-control': 'no-store',
    ...headers
  });
  res.end();
}

function parseCookies(req) {
  const cookies = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key) cookies[key] = decodeURIComponent(rest.join('=') || '');
  }
  return cookies;
}

function getSession(req) {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const tokenHash = sha256(token);
  const now = Date.now();
  const session = state.sessions.find((item) => item.token_hash === tokenHash && Date.parse(item.expires_at) > now);
  return session || null;
}

function requireAdmin(req, res) {
  const session = getSession(req);
  if (!session) {
    sendJson(res, 401, { error: '未登录或会话已过期' });
    return null;
  }
  session.last_seen_at = nowIso();
  return session;
}

function cookieHeader(token, maxAgeSeconds) {
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
}

async function loginAdmin(req, username, password) {
  const ok = username === state.admin.username && verifyPassword(String(password || ''), state.admin.password_hash);
  if (!ok) {
    appendLog('warn', 'auth', '后台登录失败', `来源 IP: ${getClientIp(req)}`);
    await saveState();
    return { ok: false };
  }

  const token = randomToken(32);
  const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
  state.sessions.push({
    id: randomToken(10),
    token_hash: sha256(token),
    created_at: nowIso(),
    last_seen_at: nowIso(),
    expires_at: expiresAt
  });
  appendLog('info', 'auth', '后台登录成功', `来源 IP: ${getClientIp(req)}`);
  await saveState();
  return { ok: true, token, expiresAt };
}

function buildOriginUrl(camera, relativePath, search = '') {
  const pattern = state.settings.hls_origin_pattern || 'http://127.0.0.1:8888/live/{stream_key}/{path}';
  const originUrl = pattern
    .replaceAll('{stream_key}', encodeURIComponent(camera.stream_key))
    .replaceAll('{camera_id}', encodeURIComponent(camera.id))
    .replaceAll('{path}', relativePath.split('/').map(encodeURIComponent).join('/'));
  return `${originUrl}${search || ''}`;
}

async function fetchText(url, timeoutMs = ORIGIN_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    if (!response.ok) return null;
    return await response.text();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBinary(url, timeoutMs = 5000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal, cache: 'no-store' });
    if (!response.ok) return { ok: false, status: response.status };
    return {
      ok: true,
      status: response.status,
      contentType: response.headers.get('content-type') || '',
      buffer: Buffer.from(await response.arrayBuffer())
    };
  } catch (error) {
    return { ok: false, status: 502, error };
  } finally {
    clearTimeout(timer);
  }
}

function parseManifest(text) {
  const lines = String(text || '').split(/\r?\n/);
  const targetDuration = Number((lines.find((line) => line.startsWith('#EXT-X-TARGETDURATION:')) || '').split(':')[1]) || null;
  const sequence = Number((lines.find((line) => line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) || '').split(':')[1]) || null;
  const programDateLine = lines.find((line) => line.startsWith('#EXT-X-PROGRAM-DATE-TIME:'));
  const programDateMs = programDateLine ? Date.parse(programDateLine.replace('#EXT-X-PROGRAM-DATE-TIME:', '').trim()) : null;
  return {
    target_duration: targetDuration,
    media_sequence: Number.isFinite(sequence) ? sequence : null,
    program_date_time_ms: Number.isFinite(programDateMs) ? programDateMs : null,
    has_program_date_time: Number.isFinite(programDateMs)
  };
}

async function readSyncSidecar(camera) {
  const filePath = path.join(SYNC_DIR, `${camera.stream_key}.json`);
  if (!existsSync(filePath)) return null;
  try {
    return JSON.parse(await fs.readFile(filePath, 'utf8'));
  } catch {
    return null;
  }
}

async function inspectCamera(camera) {
  if (!camera.enabled) {
    return { online: false, status: 'disabled', sync_status: 'unknown' };
  }

  const localManifest = localStreamPath(camera, 'index.m3u8');
  let manifestText = null;
  let source = '';

  if (localManifest && existsSync(localManifest)) {
    const stat = statSync(localManifest);
    if (Date.now() - stat.mtimeMs <= STATUS_STALE_MS) {
      manifestText = await fs.readFile(localManifest, 'utf8');
      source = 'local';
    }
  }

  if (!manifestText) {
    manifestText = await fetchText(buildOriginUrl(camera, 'index.m3u8'));
    source = manifestText ? 'origin' : '';
  }

  if (!manifestText) {
    const status = camera.status === 'online' ? 'offline' : (camera.status || 'waiting');
    return { online: false, status, sync_status: status === 'offline' ? 'unknown' : camera.sync_status || 'unknown' };
  }

  const manifest = parseManifest(manifestText);
  const sidecar = await readSyncSidecar(camera);
  const syncStatus = sidecar?.sync_status || (manifest.has_program_date_time ? 'synced' : 'warning');
  return {
    online: true,
    status: 'online',
    source,
    sync_status: syncStatus,
    sync_offset_ms: Number.isFinite(Number(sidecar?.sync_offset_ms)) ? Number(sidecar.sync_offset_ms) : 0,
    timeline_start_ms: Number(sidecar?.timeline_start_ms) || manifest.program_date_time_ms || null,
    last_segment_time: Number(sidecar?.last_segment_time) || manifest.program_date_time_ms || null,
    hls_target_duration: manifest.target_duration
  };
}

async function refreshRuntimeState() {
  let changed = false;
  for (const camera of state.cameras) {
    const previous = camera.status;
    const previousSync = camera.sync_status;
    const health = await inspectCamera(camera);
    Object.assign(camera, {
      status: health.status,
      sync_status: health.sync_status,
      sync_offset_ms: health.sync_offset_ms ?? camera.sync_offset_ms ?? null,
      timeline_start_ms: health.timeline_start_ms ?? camera.timeline_start_ms ?? null,
      last_segment_time: health.last_segment_time ?? camera.last_segment_time ?? null,
      hls_target_duration: health.hls_target_duration ?? camera.hls_target_duration ?? state.settings.hls_segment_duration
    });

    if (previous !== camera.status) {
      appendLog(
        camera.status === 'online' ? 'info' : 'warn',
        'stream',
        `${camera.name} 状态变为 ${camera.status}`,
        `机位 ${camera.id} 的播放源状态从 ${previous || 'unknown'} 变为 ${camera.status}。`
      );
      changed = true;
    } else if (previousSync !== camera.sync_status) {
      changed = true;
    }
  }

  const onlineCameras = state.cameras.filter((camera) => camera.enabled && camera.visible && camera.status === 'online');
  if (onlineCameras.length === 1 && onlineCameras[0].sync_status !== 'single') {
    onlineCameras[0].sync_status = 'single';
    onlineCameras[0].sync_offset_ms = 0;
    changed = true;
  }

  if (changed) {
    await cleanupLogs();
    await saveState();
  }
}

async function getSystemStats() {
  let totalMem = 0;
  let freeMem = 0;
  let loadAverage = [];
  let hostUptime = null;
  try {
    totalMem = os.totalmem();
    freeMem = os.freemem();
  } catch {
    totalMem = 0;
    freeMem = 0;
  }
  try {
    loadAverage = os.loadavg();
  } catch {
    loadAverage = [];
  }
  try {
    hostUptime = Math.round(os.uptime());
  } catch {
    hostUptime = null;
  }
  let disk = null;
  try {
    const stat = await fs.statfs(DATA_DIR);
    disk = {
      total_bytes: Number(stat.blocks) * Number(stat.bsize),
      free_bytes: Number(stat.bavail) * Number(stat.bsize)
    };
  } catch {
    disk = null;
  }
  return {
    uptime_seconds: Math.round(process.uptime()),
    host_uptime_seconds: hostUptime,
    load_average: loadAverage,
    memory: {
      total_bytes: totalMem,
      free_bytes: freeMem,
      used_ratio: totalMem ? (totalMem - freeMem) / totalMem : 0
    },
    disk
  };
}

async function handlePublicApi(req, res, url) {
  markViewer(req);
  await refreshRuntimeState();

  if (req.method === 'GET' && url.pathname === '/api/public/config') {
    const cameras = sortedCameras().filter((camera) => camera.visible && camera.enabled);
    const defaultCamera = cameras.find((camera) => camera.is_default) || cameras.find((camera) => camera.status === 'online') || cameras[0] || null;
    return sendJson(res, 200, {
      live_title: state.settings.live_title,
      no_live_message: state.settings.no_live_message,
      default_camera_id: defaultCamera?.id || null,
      poll_interval_ms: 5000
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/public/cameras') {
    const showOffline = Boolean(state.settings.show_offline_cameras);
    const cameras = sortedCameras()
      .filter((camera) => camera.enabled && camera.visible)
      .filter((camera) => showOffline || camera.status === 'online')
      .map(publicCamera);
    return sendJson(res, 200, { cameras });
  }

  const statusMatch = url.pathname.match(/^\/api\/public\/cameras\/([^/]+)\/status$/);
  if (req.method === 'GET' && statusMatch) {
    const camera = state.cameras.find((item) => item.id === decodeURIComponent(statusMatch[1]));
    if (!camera || !camera.enabled || !camera.visible) return sendJson(res, 404, { error: '机位不存在' });
    return sendJson(res, 200, { camera: publicCamera(camera) });
  }

  return false;
}

async function handleAdminApi(req, res, url) {
  if (req.method === 'POST' && url.pathname === '/api/admin/login') {
    const body = await readJsonBody(req);
    const result = await loginAdmin(req, body.username, body.password);
    if (!result.ok) {
      return sendJson(res, 401, { error: '用户名或密码错误' });
    }

    return sendJson(res, 200, { ok: true, expires_at: result.expiresAt }, { 'set-cookie': cookieHeader(result.token, 8 * 60 * 60) });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/logout') {
    const session = getSession(req);
    if (session) {
      state.sessions = state.sessions.filter((item) => item.id !== session.id);
      await saveState();
    }
    return sendJson(res, 200, { ok: true }, { 'set-cookie': cookieHeader('', 0) });
  }

  const session = requireAdmin(req, res);
  if (!session) return true;

  if (req.method === 'GET' && url.pathname === '/api/admin/me') {
    return sendJson(res, 200, { username: state.admin.username, expires_at: session.expires_at });
  }

  await refreshRuntimeState();

  if (req.method === 'GET' && url.pathname === '/api/admin/dashboard') {
    const stats = await getSystemStats();
    const cameras = sortedCameras().map(adminCamera);
    const recentErrors = state.logs.filter((entry) => ['warn', 'error'].includes(entry.level)).slice(0, 5);
    return sendJson(res, 200, {
      addresses: {
        public_url: buildAddress('/'),
        admin_url: buildAddress('/admin'),
        rtmp_url: buildRtmpUrl(),
        hls_origin_pattern: state.settings.hls_origin_pattern
      },
      network_ips: getLanIps(),
      metrics: {
        online_cameras: cameras.filter((camera) => camera.status === 'online').length,
        configured_cameras: cameras.length,
        viewer_count: getViewerCount()
      },
      stats,
      cameras,
      recent_errors: recentErrors
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/cameras') {
    return sendJson(res, 200, {
      rtmp_url: buildRtmpUrl(),
      cameras: sortedCameras().map(adminCamera)
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/admin/cameras') {
    if (state.cameras.length >= 4) return sendJson(res, 400, { error: 'MVP 最多支持 4 个机位' });
    const body = await readJsonBody(req);
    const id = slugify(body.id || body.name) || `camera-${randomToken(4)}`;
    if (state.cameras.some((item) => item.id === id)) return sendJson(res, 409, { error: '机位 ID 已存在' });
    const createdAt = nowIso();
    const camera = {
      id,
      name: String(body.name || '新机位').trim(),
      stream_key: body.stream_key ? String(body.stream_key).trim() : randomStreamKey(id),
      enabled: body.enabled !== false,
      visible: body.visible !== false,
      sort_order: Number(body.sort_order || state.cameras.length + 1),
      is_default: Boolean(body.is_default),
      allowed_source_ip: String(body.allowed_source_ip || '').trim(),
      current_source_ip: '',
      status: 'waiting',
      sync_status: 'unknown',
      sync_offset_ms: null,
      note: String(body.note || '').trim(),
      created_at: createdAt,
      updated_at: createdAt
    };
    if (camera.is_default) state.cameras.forEach((item) => { item.is_default = false; });
    state.cameras.push(camera);
    appendLog('info', 'config', `新增机位 ${camera.name}`, `机位 ID: ${camera.id}`);
    await saveState();
    return sendJson(res, 201, { camera: adminCamera(camera) });
  }

  const cameraMatch = url.pathname.match(/^\/api\/admin\/cameras\/([^/]+)(?:\/(regenerate-key))?$/);
  if (cameraMatch) {
    const camera = state.cameras.find((item) => item.id === decodeURIComponent(cameraMatch[1]));
    if (!camera) return sendJson(res, 404, { error: '机位不存在' });

    if (req.method === 'PUT' && !cameraMatch[2]) {
      const body = await readJsonBody(req);
      const allowed = ['name', 'stream_key', 'enabled', 'visible', 'sort_order', 'is_default', 'allowed_source_ip', 'note'];
      for (const key of allowed) {
        if (!(key in body)) continue;
        if (['enabled', 'visible', 'is_default'].includes(key)) camera[key] = Boolean(body[key]);
        else if (key === 'sort_order') camera[key] = Number(body[key]);
        else camera[key] = String(body[key] ?? '').trim();
      }
      if (!camera.name) return sendJson(res, 400, { error: '机位名称不能为空' });
      if (!camera.stream_key) camera.stream_key = randomStreamKey(camera.id);
      if (camera.is_default) state.cameras.forEach((item) => { if (item.id !== camera.id) item.is_default = false; });
      camera.updated_at = nowIso();
      appendLog('info', 'config', `更新机位 ${camera.name}`, `机位 ID: ${camera.id}`);
      await saveState();
      return sendJson(res, 200, { camera: adminCamera(camera) });
    }

    if (req.method === 'DELETE' && !cameraMatch[2]) {
      state.cameras = state.cameras.filter((item) => item.id !== camera.id);
      appendLog('warn', 'config', `删除机位 ${camera.name}`, `机位 ID: ${camera.id}`);
      await saveState();
      return sendJson(res, 200, { ok: true });
    }

    if (req.method === 'POST' && cameraMatch[2] === 'regenerate-key') {
      camera.stream_key = randomStreamKey(camera.id);
      camera.updated_at = nowIso();
      appendLog('warn', 'config', `重新生成 ${camera.name} 的流密钥`, `机位 ID: ${camera.id}`);
      await saveState();
      return sendJson(res, 200, { camera: adminCamera(camera) });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/streams') {
    return sendJson(res, 200, {
      streams: sortedCameras().map(adminCamera),
      sessions: state.stream_sessions.slice(0, 100)
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/sync-status') {
    return sendJson(res, 200, {
      cameras: sortedCameras().map((camera) => ({
        id: camera.id,
        name: camera.name,
        status: camera.status,
        sync_status: camera.sync_status,
        sync_offset_ms: camera.sync_offset_ms,
        last_segment_time: camera.last_segment_time,
        hls_target_duration: camera.hls_target_duration || state.settings.hls_segment_duration
      }))
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/logs') {
    const pageSize = Math.min(Number(url.searchParams.get('limit') || 100), 300);
    return sendJson(res, 200, { logs: state.logs.slice(0, pageSize) });
  }

  if (req.method === 'GET' && url.pathname === '/api/admin/settings') {
    return sendJson(res, 200, {
      settings: state.settings,
      username: state.admin.username,
      network_ips: getLanIps()
    });
  }

  if (req.method === 'PUT' && url.pathname === '/api/admin/settings') {
    const body = await readJsonBody(req);
    const settings = body.settings || body;
    const editable = [
      'live_title',
      'no_live_message',
      'public_port',
      'http_port',
      'rtmp_port',
      'hls_segment_duration',
      'show_offline_cameras',
      'allow_unrestricted_obs_sources',
      'display_ip',
      'hls_origin_pattern'
    ];
    for (const key of editable) {
      if (!(key in settings)) continue;
      if (['show_offline_cameras', 'allow_unrestricted_obs_sources'].includes(key)) {
        state.settings[key] = Boolean(settings[key]);
      } else if (['public_port', 'http_port', 'rtmp_port', 'hls_segment_duration'].includes(key)) {
        state.settings[key] = Number(settings[key]);
      } else {
        state.settings[key] = String(settings[key] ?? '').trim();
      }
    }
    state.settings.log_retention_days = 7;
    if (settings.admin_new_password) {
      const nextPassword = String(settings.admin_new_password);
      if (nextPassword.length < 10) return sendJson(res, 400, { error: '管理员新密码至少 10 位' });
      state.admin.password_hash = hashPassword(nextPassword);
      state.admin.updated_at = nowIso();
      appendLog('warn', 'auth', '管理员密码已修改', `来源 IP: ${getClientIp(req)}`);
    }
    appendLog('info', 'config', '更新系统设置', '部分端口配置需要重启服务后生效。');
    await cleanupLogs();
    await saveState();
    return sendJson(res, 200, { settings: state.settings });
  }

  return false;
}

async function handleAdminForm(req, res, url) {
  if (req.method !== 'POST' || url.pathname !== '/admin/login') return false;
  const body = await readFormBody(req);
  const result = await loginAdmin(req, body.username, body.password);
  if (!result.ok) {
    return redirect(res, '/admin?login_error=1');
  }
  return redirect(res, '/admin', { 'set-cookie': cookieHeader(result.token, 8 * 60 * 60) });
}

async function handleInternalApi(req, res, url) {
  if (req.method !== 'POST' || url.pathname !== '/api/internal/streams/event') return false;
  const token = req.headers['x-media-hook-token'];
  if (!token || token !== state.settings.media_hook_token) {
    return sendJson(res, 401, { error: 'media hook token invalid' });
  }
  const body = await readJsonBody(req);
  const streamKey = String(body.stream_key || '').trim();
  const camera = state.cameras.find((item) => item.stream_key === streamKey);
  if (!camera) return sendJson(res, 404, { error: 'camera not found' });

  const sourceIp = String(body.source_ip || getClientIp(req)).trim();
  const allowedSource = String(camera.allowed_source_ip || '').trim();
  if (allowedSource && sourceIp !== allowedSource) {
    camera.status = 'push_error';
    camera.current_source_ip = sourceIp;
    camera.last_error = `来源 IP ${sourceIp} 不在允许列表`;
    appendLog('error', 'stream', `${camera.name} 推流来源 IP 不匹配`, camera.last_error);
    await saveState();
    return sendJson(res, 403, { error: camera.last_error });
  }

  const event = String(body.event || 'ready');
  camera.current_source_ip = sourceIp;
  camera.status = event === 'not_ready' || event === 'ended' ? 'offline' : 'online';
  camera.video_codec = body.video_codec || camera.video_codec || '';
  camera.audio_codec = body.audio_codec || camera.audio_codec || '';
  camera.resolution = body.resolution || camera.resolution || '';
  camera.fps = body.fps || camera.fps || '';
  camera.bitrate = body.bitrate || camera.bitrate || '';
  if (camera.status === 'online' && !camera.started_at) camera.started_at = nowIso();
  if (camera.status !== 'online') camera.started_at = null;
  camera.updated_at = nowIso();
  state.stream_sessions.unshift({
    id: randomToken(10),
    camera_id: camera.id,
    event,
    source_ip: sourceIp,
    time: nowIso(),
    video_codec: camera.video_codec,
    audio_codec: camera.audio_codec,
    resolution: camera.resolution,
    fps: camera.fps,
    bitrate: camera.bitrate,
    sync_status: camera.sync_status,
    error_message: camera.last_error || ''
  });
  state.stream_sessions.length = Math.min(state.stream_sessions.length, 300);
  appendLog(event === 'ready' ? 'info' : 'warn', 'stream', `${camera.name} 推流事件: ${event}`, `来源 IP: ${sourceIp}`);
  await saveState();
  return sendJson(res, 200, { camera: adminCamera(camera) });
}

async function handleStream(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const match = url.pathname.match(/^\/streams\/([^/]+)\/(.+)$/);
  if (!match) return false;
  markViewer(req);

  const camera = state.cameras.find((item) => item.id === decodeURIComponent(match[1]));
  if (!camera || !camera.enabled || !camera.visible) return sendText(res, 404, 'camera not found');
  const relativePath = decodeURIComponent(match[2]);
  const localPath = localStreamPath(camera, relativePath);

  if (localPath && existsSync(localPath)) {
    res.writeHead(200, {
      'content-type': getContentType(localPath),
      'cache-control': relativePath.endsWith('.m3u8') ? 'no-store' : 'public, max-age=4'
    });
    if (req.method === 'HEAD') return res.end();
    return createReadStream(localPath).pipe(res);
  }

  const origin = buildOriginUrl(camera, relativePath, url.search);
  const proxied = await fetchBinary(origin);
  if (!proxied.ok) return sendText(res, proxied.status === 404 ? 404 : 502, 'stream unavailable');
  res.writeHead(200, {
    'content-type': proxied.contentType || getContentType(relativePath),
    'cache-control': relativePath.endsWith('.m3u8') ? 'no-store' : 'public, max-age=4'
  });
  if (req.method === 'HEAD') return res.end();
  return res.end(proxied.buffer);
}

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  let pathname = decodeURIComponent(url.pathname);
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/admin' || pathname === '/admin/') pathname = '/admin.html';
  if (pathname === '/vendor/hls.min.js') {
    const vendorPath = path.join(ROOT_DIR, 'node_modules', 'hls.js', 'dist', 'hls.min.js');
    if (!existsSync(vendorPath)) return sendText(res, 404, 'hls.js is not installed. Run scripts/install.sh first.');
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400' });
    if (req.method === 'HEAD') return res.end();
    return createReadStream(vendorPath).pipe(res);
  }

  const filePath = path.resolve(PUBLIC_DIR, `.${pathname}`);
  if (!filePath.startsWith(PUBLIC_DIR) || !existsSync(filePath) || statSync(filePath).isDirectory()) return false;
  res.writeHead(200, {
    'content-type': getContentType(filePath),
    'cache-control': filePath.endsWith('.html') || filePath.endsWith('.js') || filePath.endsWith('.css')
      ? 'no-store'
      : 'public, max-age=600'
  });
  if (req.method === 'HEAD') return res.end();
  return createReadStream(filePath).pipe(res);
}

async function handleRequest(req, res) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);

  if (url.pathname === '/admin/login') {
    const handled = await handleAdminForm(req, res, url);
    if (handled !== false) return;
  }

  if (url.pathname.startsWith('/api/public/')) {
    const handled = await handlePublicApi(req, res, url);
    if (handled !== false) return;
  }

  if (url.pathname.startsWith('/api/admin/')) {
    const handled = await handleAdminApi(req, res, url);
    if (handled !== false) return;
  }

  if (url.pathname.startsWith('/api/internal/')) {
    const handled = await handleInternalApi(req, res, url);
    if (handled !== false) return;
  }

  if (url.pathname.startsWith('/streams/')) {
    const handled = await handleStream(req, res, url);
    if (handled !== false) return;
  }

  const staticHandled = await serveStatic(req, res, url);
  if (staticHandled !== false) return;

  sendJson(res, 404, { error: 'Not found' });
}

state = await loadState();

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch(async (error) => {
    const status = error.statusCode || 500;
    console.error(error);
    if (state) {
      appendLog('error', 'server', '请求处理失败', error.stack || error.message);
      await saveState().catch(() => {});
    }
    sendJson(res, status, { error: status === 500 ? '服务器内部错误' : error.message });
  });
});

server.listen(PORT, HOST, () => {
  console.log(`Live Broadcast LAN listening on http://${HOST}:${PORT}`);
  console.log(`Admin console: http://127.0.0.1:${PORT}/admin`);
  if (existsSync(INITIAL_PASSWORD_PATH)) {
    console.log(`Initial admin password file: ${INITIAL_PASSWORD_PATH}`);
  }
});
