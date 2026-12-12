# Fly Family 官网

这是独立的静态站点，不需要构建 Electron 或运行 VoxLoom。站点使用原生 HTML、CSS 和 JavaScript，不依赖外部字体或 CDN。

- [首页](http://30.21.200.104:27183/) 主推 Flybots，Prism 和 KnowLoom 目前提供产品预览。
- [Flybots](http://30.21.200.104:27183/flybots/) 包含 A2A 操作说明、快速提问、视频和下载。
- `public/media/` 中的截图使用虚构对话。演示二维码仅含说明文字，不包含密钥。手机端仍在测试中。
- Flybots 与 Prism 使用现有图标。Fly Family 和 KnowLoom 使用站点自带的 SVG 标识。

## 本地预览

在仓库根目录运行以下命令，然后打开 [本地首页](http://127.0.0.1:42837/)。

```sh
python3 -m http.server --bind 127.0.0.1 --directory website/public 42837
```

安装包只存放在服务器，不进入 Git。本地预览不提供下载。视频播放器使用 MP4 和中文 WebVTT 字幕，直接从共享章节播放需要支持 HTTP Range 的服务。

## 内网发布

从仓库根目录运行 `bash website/deploy.sh`。脚本通过当前用户的 SSH 登录，用 rsync 在 `~/apps/fly-family/releases/` 下创建新版本。它会检查下载文件、验证 Nginx 配置，然后切换相对符号链接 `current`，并从服务器读取首页与发布文件比对。

站点使用非特权 Nginx 镜像，容器名为 `fly-family-web`，以只读方式挂载站点目录。容器直接监听内网地址 `30.21.200.104:27183`，重启策略是 `unless-stopped`。服务器没有为本站配置域名或 TLS。

## 更新下载

将核对过的安装包和对应的 `.sha256` 上传到服务器 `~/apps/fly-family/downloads/`。使用独立版本文件名，避免覆盖已发布的安装包。在该目录执行 `sha256sum -c 文件名.sha256`。校验通过后，更新 `public/flybots/index.html` 的链接、版本、大小和平台信息。平台命名规则变化时，同步修改 `nginx.conf` 中的下载路径匹配规则。

本次 Mac 版使用 `release/1cc1b05/` 下的 0.1.5 ZIP，Linux 版使用 `release/0.1.6/` 下的 Ubuntu 20.04 和 CentOS 7 包。网站发布不会更新 Linux 客户端的自动更新渠道。

## 回退

在服务器的 `~/apps/fly-family` 目录中，先确认目标版本已成功上线过，并以实际版本目录替换下面的 `VERSION`。

```sh
test -s releases/VERSION/public/index.html &&
  docker exec fly-family-web nginx -t -c /site/releases/VERSION/nginx.conf &&
  ln -s releases/VERSION .rollback-current &&
  mv -Tf .rollback-current current &&
  docker exec fly-family-web nginx -s reload -c /site/current/nginx.conf
```
