'use strict';
/**
 * Electron 主进程：窗口管理 + 更新检测（GitHub + 现有后台版本体系）+ IPC 桥接。
 * 桌面端连接现有公网服务端，复用账号/加密/API；界面与安卓端完全不同。
 */
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, screen, nativeTheme } = require('electron');
const path = require('path');
const https = require('https');
const desktopEnv = require('./desktop_env.js');
const { sealJson, unsealJson } = require('./crypto.js');

let mainWindow = null;
const SERVER = 'https://abe7b179aee656a4c.app.workbuddy.host';
const SHARECODE = 'BAER2E7THR';
// GitHub 更新源（桌面端版本检测优先走这里；同时兼容后台 version.json 体系）
const GITHUB_REPO = '189XIAOXUE/VideoSnatcher-Desktop'; // 桌面端更新源：GitHub Releases（与发版脚本一致）

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200, height: 820, minWidth: 960, minHeight: 640,
    title: 'VideoSnatcher 桌面版',
    backgroundColor: '#0B1224',
    icon: path.join(__dirname, 'icon.ico'),   // v1.6.1 专属应用图标
    autoHideMenuBar: true,                    // 隐藏系统菜单栏（File/Edit/View…）
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
      enableRemoteModule: false,
      webSecurity: true,
    },
    show: false,
  });
  mainWindow.setMenuBarVisibility(false);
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

/** HTTPS POST（请求体 AES 加密，响应按需解密）。 */
function httpsPostJson(url, obj, headers = {}) {
  return new Promise((resolve, reject) => {
    const body = Buffer.from(JSON.stringify(sealJson(obj || {})));
    const h = Object.assign({
      'Content-Type': 'application/json',
      'X-Enc': '1', 'X-Client': 'desktop',
      'Content-Length': body.length,
    }, headers);
    const req = https.request(url, { method: 'POST', headers: h }, res => {
      let buf = '';
      res.on('data', d => buf += d);
      res.on('end', () => {
        let data = null;
        try {
          const j = JSON.parse(buf);
          data = (res.headers['x-enc-response'] === '1' && j.__enc) ? unsealJson(j) : j;
        } catch (e) { data = { ok: false, message: '响应解析失败' }; }
        resolve({ status: res.statusCode, headers: res.headers, data });
      });
    });
    req.on('error', reject);
    req.write(body); req.end();
  });
}

/** 桌面端设备环境检测：采集桌面信号 → 调用服务端 assess/desktop → 返回 device_token。 */
async function deviceAssess(purpose) {
  const primary = screen.getPrimaryDisplay();
  const signals = desktopEnv.collect({
    screen: primary ? {
      width: primary.bounds.width, height: primary.bounds.height,
      scaleFactor: primary.scaleFactor,
    } : {},
  });
  const url = SERVER + '/api/device/security/assess/desktop?sharecode=' + SHARECODE;
  const r = await httpsPostJson(url, {
    signals, purpose: purpose || 'register',
    terms: ['user_agreement', 'privacy_policy'],
  });
  const d = r.data || {};
  return {
    ok: !!(d.ok && d.device_token),
    allow: !!d.allow,
    device_token: d.device_token || '',
    level: d.level || '', score: d.score || 0,
    message: d.message || '', missing_terms: d.missing_terms || [],
  };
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
      const asset = (rel.assets || []).find(a => /windows.*\.exe$/i.test(a.name) || /\.exe$/i.test(a.name));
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
          // 优先使用后台配置的直链（如 GitHub Release exe），否则回退服务端下载接口
          let url = d.downloadUrl || `${SERVER}/api/app/download/desktop?sharecode=${SHARECODE}`;
          if (url && url.indexOf('/') === 0) url = SERVER + url; // 相对路径补全域名
          info = {
            latest: ver,
            url,
            notes: d.updateLog || '', source: 'server',
            md5: d.fileMd5 || '', sha256: d.fileSha256 || '', size: d.fileSize || 0,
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
// 桌面端设备环境检测（与 Android 分开采集、同一引擎评估）
ipcMain.handle('device-assess', async (e, purpose) => {
  try { return await deviceAssess(purpose); }
  catch (err) { return { ok: false, allow: false, device_token: '', message: '环境检测失败：' + err.message }; }
});

// v17.16.0 小程序 VSBridge 轻量 IPC：toast 与窗口级深色模式
ipcMain.on('miniapp-toast', (e, msg) => {
  console.log('[VS] ' + msg);
});
ipcMain.on('miniapp-set-theme', (e, mode) => {
  try {
    if (mode === 'dark') nativeTheme.themeSource = 'dark';
    else if (mode === 'light') nativeTheme.themeSource = 'light';
    else nativeTheme.themeSource = 'system';
  } catch (err) { /* 老版本 Electron 不支持 themeSource 时忽略 */ }
});

// 打开小程序独立窗口（类微信小程序容器）
ipcMain.handle('open-miniapp', async (e, { id, name, entry, token, consoleMode, consolePath }) => {
  let url;
  if (consoleMode) {
    // v17.14.0 控制台：打开开发者自己包内的 console 页面，带平台令牌
    url = SERVER + '/api/miniapp/console-page/' + id + '/' + (consolePath || 'console.html') + '?sharecode=' + SHARECODE;
    if (token) url += '&token=' + encodeURIComponent(token);
  } else {
    url = SERVER + '/api/miniapp/run/' + id + '/' + (entry || 'index.html') + '?sharecode=' + SHARECODE;
    if (token) url += '&vs_token=' + encodeURIComponent(token);
  }
  const win = new BrowserWindow({
    width: 480, height: 760, title: name || '小程序',
    backgroundColor: '#0E1730',
    autoHideMenuBar: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, preload: path.join(__dirname, 'miniapp_preload.js') },
  });
  win.setMenuBarVisibility(false);
  win.loadURL(url);
  return true;
});

// 选择小程序 zip 文件
ipcMain.handle('pick-miniapp-zip', async () => {
  const r = await dialog.showOpenDialog(mainWindow, {
    title: '选择小程序 zip 包',
    filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    properties: ['openFile'],
  });
  return r.canceled ? '' : r.filePaths[0];
});

// 上传小程序 zip（multipart，明文走 HTTPS；token 由渲染进程传入）
// endpoint 可选：默认用户提交 /api/miniapp/submit；管理员后台直达上架传 /api/admin/miniapp/submit-direct
ipcMain.handle('upload-miniapp', async (e, { file, token, endpoint, extra }) => {
  const fs = require('fs');
  return new Promise((resolve) => {
    try {
      const buf = fs.readFileSync(file);
      const boundary = '----vsmini' + Date.now();
      const extraParts = [];
      if (extra && typeof extra === 'object') {
        for (const k of Object.keys(extra)) {
          if (extra[k] === undefined || extra[k] === null) continue;
          extraParts.push(Buffer.from(
            '--' + boundary + '\r\nContent-Disposition: form-data; name="' + k + '"\r\n\r\n' +
            String(extra[k]) + '\r\n'));
        }
      }
      const head = Buffer.concat([
        ...extraParts,
        Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="file"; filename="miniapp.zip"\r\n' +
        'Content-Type: application/zip\r\n\r\n')]);
      const tail = Buffer.from('\r\n--' + boundary + '--\r\n');
      const body = Buffer.concat([head, buf, tail]);
      const ep = (typeof endpoint === 'string' && endpoint.indexOf('/api/') === 0)
        ? endpoint : '/api/miniapp/submit';
      const url = SERVER + ep + '?sharecode=' + SHARECODE;
      const req = https.request(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'multipart/form-data; boundary=' + boundary,
          'Content-Length': body.length,
          'X-Auth-Token': token || '',
          'X-App-Version': app.getVersion(),
        },
      }, res => {
        let out = ''; res.on('data', d => out += d); res.on('end', () => {
          let data = null;
          try { const j = JSON.parse(out); data = (res.headers['x-enc-response'] === '1' && j.__enc) ? unsealJson(j) : j; }
          catch (err) { data = { ok: false, message: '响应解析失败' }; }
          resolve({ ok: res.statusCode === 200 && !!(data && data.id), data });
        });
      });
      req.on('error', err => resolve({ ok: false, message: err.message }));
      req.write(body); req.end();
    } catch (err) { resolve({ ok: false, message: err.message }); }
  });
});

// 彻底移除 Electron 默认英文菜单（File/Edit/View/Window/Help）
Menu.setApplicationMenu(null);

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
