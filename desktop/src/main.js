'use strict';
/**
 * Electron 主进程：窗口管理 + 更新检测（GitHub + 现有后台版本体系）+ IPC 桥接。
 * 桌面端连接现有公网服务端，复用账号/加密/API；界面与安卓端完全不同。
 */
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const https = require('https');

let mainWindow = null;
const SERVER = 'https://abe7b179aee656a4c.app.workbuddy.host';
const SHARECODE = 'BAER2E7THR';
// GitHub 更新源（桌面端版本检测优先走这里；同时兼容后台 version.json 体系）
const GITHUB_REPO = '189XIAOXUE/VideoSnatcher-Desktop'; // 桌面端专用更新仓库（Release 提供 NSIS 安装包）

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200, height: 820, minWidth: 960, minHeight: 640,
    title: 'VideoSnatcher 桌面版',
    backgroundColor: '#0B1224',
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      enableRemoteModule: false,
      webSecurity: true,
    },
    show: false,
  });
  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    // 启动后异步检查更新（不阻塞界面）
    setTimeout(() => checkUpdate(), 2500);
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

/** HTTPS GET 小工具（返回 JSON 字符串）。 */
function httpsGet(url, headers = {}) {
  return new Promise((resolve, reject) => {
    https.get(url, { headers }, res => {
      let buf = '';
      res.on('data', d => buf += d);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: buf }));
    }).on('error', reject);
  });
}

/** 更新检测：优先 GitHub Releases，失败回退现有后台 version.json（desktop 平台）。 */
async function checkUpdate() {
  const current = app.getVersion();
  let info = null;
  // 1) GitHub Releases（latest）
  try {
    const r = await httpsGet(
      `https://api.github.com/repos/${GITHUB_REPO}/releases/latest`,
      { 'User-Agent': 'VideoSnatcher-Desktop', 'Accept': 'application/vnd.github+json' });
    if (r.status === 200) {
      const rel = JSON.parse(r.body);
      const ver = String(rel.tag_name || '').replace(/^v/i, '');
      // 只认 NSIS 安装包(windows-x64.exe)，排除 portable 免安装版，确保用户下到安装版
      const assets = rel.assets || [];
      const asset = assets.find(a => /windows-x64\.exe$/i.test(a.name))
                 || assets.find(a => /\.exe$/i.test(a.name) && !/portable/i.test(a.name));
      if (ver && asset) info = { latest: ver, url: asset.browser_download_url, notes: rel.body || '', source: 'github' };
    }
  } catch (e) { /* GitHub 不可达，回退后台 */ }

  // 2) 回退：现有后台 version.json 的 desktop 平台（复用安卓同一套检测/推送体系）
  if (!info) {
    try {
      const r = await httpsGet(`${SERVER}/?action=version&platform=desktop&currentVersion=${current}&sharecode=${SHARECODE}`);
      if (r.status === 200) {
        const d = JSON.parse(r.body);
        const ver = String(d.latestVersion || '');
        if (ver && d.fileName) {
          info = {
            latest: ver,
            url: `${SERVER}/api/app/download/desktop?sharecode=${SHARECODE}`,
            notes: d.updateLog || '', source: 'server',
            md5: d.fileMd5 || '', size: d.fileSize || 0,
          };
        }
      }
    } catch (e) { /* 后台不可达，静默 */ }
  }

  if (info && info.latest && info.latest !== current) {
    if (mainWindow) mainWindow.webContents.send('update-available', info);
  } else if (mainWindow) {
    mainWindow.webContents.send('update-none', { current });
  }
}

// ---- IPC ----
ipcMain.handle('app-version', () => app.getVersion());
ipcMain.handle('check-update', () => checkUpdate());
ipcMain.handle('open-external', (e, url) => shell.openExternal(url).then(() => true).catch(() => false));
ipcMain.handle('save-token', async (e, token) => {
  // token 保存在用户数据目录，避免每次登录
  const fs = require('fs');
  const p = path.join(app.getPath('userData'), 'session.json');
  try { fs.writeFileSync(p, JSON.stringify({ token }), 'utf8'); return true; } catch (e) { return false; }
});
ipcMain.handle('load-token', () => {
  const fs = require('fs');
  const p = path.join(app.getPath('userData'), 'session.json');
  try { return JSON.parse(fs.readFileSync(p, 'utf8')).token || ''; } catch (e) { return ''; }
});
ipcMain.handle('clear-token', () => {
  const fs = require('fs');
  const p = path.join(app.getPath('userData'), 'session.json');
  try { fs.unlinkSync(p); } catch (e) {}
  return true;
});
ipcMain.handle('confirm', async (e, { title, message }) => {
  const r = await dialog.showMessageBox(mainWindow, {
    type: 'question', buttons: ['取消', '确定'], title: title || '确认', message: message || '',
  });
  return r.response === 1;
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
