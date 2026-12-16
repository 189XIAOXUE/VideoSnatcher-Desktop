# VideoSnatcher Desktop

VideoSnatcher Windows 桌面客户端（Electron），连接现有公网服务端，复用账号体系与 AES-256-GCM 加密传输。界面为桌面专属工作台风格，与安卓端不同。

## 功能
- 登录（桌面专用通道 `/api/auth/login/desktop`，人机验证 + 密码校验）
- 消息（单聊 / 群聊 / 互聊官方）
- 校园墙、交易区（发布 / 浏览 / 我的进度）
- 后台管理（超管）

## 自动构建与更新
- `.github/workflows/build-desktop.yml` 在 `windows-latest` 上用 electron-builder 构建 NSIS 安装包
- 推送 `v*` tag 触发 Release 发布（仅 NSIS `.exe` + SHA256SUMS）
- 客户端启动后从本仓库 Releases 检测更新并提示下载

## 本地开发
```
cd desktop
npm install
npm start
```
