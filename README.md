# Live Broadcast LAN

局域网多机位直播推流工具 MVP。当前实现包含：

- 前台观看页：HLS 播放、2 到 4 个机位选择、离线/异常/同步状态提示。
- 后台管理页：单管理员登录、仪表盘、机位增删改、OBS 配置复制、系统设置、7 天日志查看。
- 后端 API：公开接口、后台接口、HLS 代理、媒体服务事件 hook。
- 持久化：默认使用 `data/app-state.json` 保存配置、管理员密码哈希、机位和日志。
- 运维脚本：`scripts/install.sh`、`scripts/start.sh`、`scripts/stop.sh`、`scripts/status.sh`。

## 快速启动

```sh
scripts/install.sh
scripts/start.sh
```

安装脚本会创建初始管理员密码文件：

```text
data/INITIAL_ADMIN_PASSWORD.txt
```

打开后台：

```text
http://127.0.0.1:8080/admin
```

首次登录后请在“系统设置”里修改管理员密码。

## OBS 推流

默认 RTMP 入口：

```text
rtmp://服务器IP:1935/live
```

每个机位的串流密钥在后台“机位管理”中复制。OBS 典型配置：

```text
服务：自定义
服务器：rtmp://服务器IP:1935/live
串流密钥：后台对应机位的流密钥
```

## 媒体服务

浏览器不能直接播放 RTMP，因此本项目把媒体接收与转封装交给成熟媒体服务。仓库提供 `media/mediamtx.yml` 示例配置，`scripts/start.sh` 会在检测到 `mediamtx` 命令时一起启动。

当前后端默认从以下 HLS 源模式代理播放：

```text
http://127.0.0.1:8888/live/{stream_key}/{path}
```

如果你的媒体服务输出路径不同，可在后台“系统设置”修改 HLS 源地址模式。MediaMTX 的 RTMP 与 HLS 配置项参考其官方配置文件：

```text
https://raw.githubusercontent.com/bluenviron/mediamtx/main/mediamtx.yml
```

## 同步切换

MVP 前端不会简单替换播放地址。切换机位时会：

1. 记录当前播放器时间点。
2. 读取目标机位的 `sync_offset_ms`。
3. 在新 HLS 播放窗口可 seek 时对齐到相同时间轴。

更精确的同步需要媒体侧输出统一时间戳。可将每路流同步元数据写入：

```text
data/sync/<stream_key>.json
```

示例：

```json
{
  "sync_status": "synced",
  "sync_offset_ms": 0,
  "timeline_start_ms": 1783075200000,
  "last_segment_time": 1783075206000
}
```

普通 HLS 独立 OBS 推流是否能满足严格同步，是需求文档中列出的核心技术风险，需要在真实 OBS、多机位、同步测试源下验收。

## 常用命令

```sh
scripts/status.sh
scripts/stop.sh
npm run check
npm start
```

如果需要指定监听地址，使用 `BIND_HOST`，不要使用通用的 `HOST`：

```sh
BIND_HOST=0.0.0.0 PORT=8081 scripts/start.sh
```

## 目录

```text
src/server.js                 HTTP 后端、API、HLS 代理、持久化
public/index.html             前台观看页
public/admin.html             后台管理页
public/styles.css             统一浅色工具型界面样式
public/app.js                 前台播放器与机位切换
public/admin.js               后台交互逻辑
media/mediamtx.yml            MediaMTX 示例配置
scripts/*.sh                  安装、启动、停止、状态检测
docs/live-stream-tool-requirements.md 需求基线
```
