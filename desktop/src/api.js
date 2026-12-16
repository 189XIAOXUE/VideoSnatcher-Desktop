'use strict';
/**
 * 渲染进程 API 客户端：连接现有公网服务端，复用 AES-256-GCM 传输加密。
 * 所有请求自动附加 sharecode，处理加密响应，token 持久化由主进程管理。
 */
const { sealJson, unsealJson } = require('./crypto.js');

const SERVER = 'https://abe7b179aee656a4c.app.workbuddy.host';
const SHARECODE = 'BAER2E7THR';
const APP_VERSION = '1.6.0';
let TOKEN = '';

function setToken(t) { TOKEN = t || ''; }
function getToken() { return TOKEN; }

function withCode(path) {
  return SERVER + path + (path.includes('?') ? '&' : '?') + 'sharecode=' + SHARECODE;
}

/** 统一请求。method=GET/POST，body 为对象（自动加密）。 */
async function request(method, path, body, opts = {}) {
  const url = withCode(path);
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'Accept': 'application/json',
    'X-Enc': '1',
    'X-App-Version': APP_VERSION,
    'X-Request-Id': 'vs-desktop-api',
  };
  if (TOKEN) headers['X-Auth-Token'] = TOKEN;
  // 桌面客户端标识：服务端据此在注册时跳过 Android 设备环境检测（安全级别同桌面登录）
  headers['X-Client'] = 'desktop';
  if (opts.headers) Object.assign(headers, opts.headers);
  const init = { method, headers };
  if (method === 'POST') {
    init.body = JSON.stringify(sealJson(body || {}));
  }
  let res, text;
  try {
    res = await fetch(url, init);
    text = await res.text();
  } catch (e) {
    return { ok: false, message: '网络错误：' + e.message };
  }
  let data;
  try {
    const json = JSON.parse(text);
    data = (res.headers.get('X-Enc-Response') === '1' && json.__enc) ? unsealJson(json) : json;
  } catch (e) {
    return { ok: false, message: '响应解析失败', raw: text.slice(0, 200) };
  }
  if (!res.ok && data && !data.message) data.message = 'HTTP ' + res.status;
  return data || { ok: false, message: '空响应' };
}

const { ipcRenderer } = require('electron');

const api = {
  setToken, getToken, request,
  get: (p, o) => request('GET', p, null, o),
  post: (p, b, o) => request('POST', p, b, o),
  // 触发主进程采集桌面环境信号并换取 device_token（purpose: register/login）
  deviceAssess: (purpose) => ipcRenderer.invoke('device-assess', purpose),

  // 认证（桌面端专用通道：人机验证 + 密码，跳过 Android 设备检测）
  captchaChallenge: () => request('GET', '/api/captcha/challenge'),
  captchaVerify: (cid, answer) => request('POST', '/api/captcha/verify', { cid, answer }),
  login: (username, password, verifyToken, deviceToken) =>
    request('POST', '/api/auth/login/desktop', {
      username, password, verify_token: verifyToken || '',
      device_token: deviceToken || '', device: 'Windows Desktop',
    }),
  me: () => request('GET', '/api/auth/me'),
  // 桌面端专用注册：人机验证 + 密码 + 昵称，服务端跳过 Android 设备检测
  register: (username, password, verifyToken, nickname, extra) =>
    request('POST', '/api/auth/register', Object.assign({
      username, password, verify_token: verifyToken || '',
      nickname: nickname || username, client: 'desktop',
      agreement_version: 'desktop-1.6', terms: true,
    }, extra || {})),

  // 聊天
  conversations: () => request('GET', '/api/chat/conversations'),
  messages: (target, before) => request('GET', '/api/chat/messages?username=' + encodeURIComponent(target) + (before ? '&before=' + before : '')),
  sendMessage: (target, text) => request('POST', '/api/chat/send', { username: target, text }),
  officialMessages: () => request('GET', '/api/chat/messages?username=' + encodeURIComponent('互聊官方')),

  // 校园墙 + 交易区
  campusFeed: (wall, channel) => request('GET', '/api/campus/feed' + (wall ? '?wall=' + encodeURIComponent(wall) : '') + (channel ? '&channel=' + encodeURIComponent(channel) : '')),
  campusWalls: () => request('GET', '/api/campus/walls'),
  campusPublish: (text, images, wall, channel) => request('POST', '/api/campus/publish', { text, images: images || [], wall: wall || '', channel: channel || '' }),
  campusLike: (postId, wall, channel) => request('POST', '/api/campus/like', { id: postId, wall: wall || '', channel: channel || '' }),

  marketFeed: (category) => request('GET', '/api/campus/market/feed' + (category ? '?category=' + encodeURIComponent(category) : '')),
  marketMy: () => request('GET', '/api/campus/market/my'),
  marketPublish: (data) => request('POST', '/api/campus/market/publish', data),
  marketSold: (id, sold) => request('POST', '/api/campus/market/sold', { id, sold: sold ? '1' : '0' }),

  // 小程序平台
  miniappList: (category) => request('GET', '/api/miniapp/list' + (category ? '?category=' + encodeURIComponent(category) : '')),
  miniappMy: () => request('GET', '/api/miniapp/my'),
  miniappTemplateUrl: () => SERVER + '/api/miniapp/template?sharecode=' + SHARECODE,
  miniappPickZip: () => ipcRenderer.invoke('pick-miniapp-zip'),
  miniappOpen: (id, name, entry, consoleMode, consolePath) => ipcRenderer.invoke('open-miniapp', { id, name, entry, token: api.getToken(), consoleMode, consolePath }),
  miniappUpload: (file, token, endpoint, extra) => ipcRenderer.invoke('upload-miniapp', { file, token, endpoint, extra }),
  adminMiniappDirectUpload: (file, token, updateOf) => ipcRenderer.invoke('upload-miniapp', { file, token, endpoint: '/api/admin/miniapp/submit-direct', extra: updateOf ? { update_of: updateOf } : undefined }),
  userMiniappUpdate: (file, token, updateOf) => ipcRenderer.invoke('upload-miniapp', { file, token, endpoint: '/api/miniapp/update', extra: { update_of: updateOf } }),
  miniappHistory: (familyId) => request('GET', '/api/miniapp/history?family_id=' + encodeURIComponent(familyId)),
  miniappUserShelf: (id, on) => request('POST', '/api/miniapp/shelf', { id, on: on ? '1' : '0' }),
  miniappUserDelete: (id) => request('POST', '/api/miniapp/delete', { id, whole_chain: '1' }),
  adminMiniappSourceFiles: (id) => request('GET', '/api/admin/miniapp/source/files?id=' + encodeURIComponent(id)),
  adminMiniappSourceFile: (id, path) => request('GET', '/api/admin/miniapp/source/file?id=' + encodeURIComponent(id) + '&path=' + encodeURIComponent(path)),
  adminMiniappAiMode: () => request('GET', '/api/admin/miniapp/ai-mode'),
  adminMiniappSetAiMode: (mode) => request('POST', '/api/admin/miniapp/ai-mode', { mode }),
  // 小程序后端控制台
  miniappConsoleData: (appId) => request('GET', '/api/miniapp/console/data?app_id=' + encodeURIComponent(appId)),
  miniappConsoleLogs: (appId) => request('GET', '/api/miniapp/console/logs?app_id=' + encodeURIComponent(appId)),
  miniappConsoleSet: (appId, key, value) => request('POST', '/api/miniapp/console/data/set', { app_id: appId, key, value, scope: 'global' }),
  miniappConsoleDel: (appId, key) => request('POST', '/api/miniapp/console/data/del', { app_id: appId, key, scope: 'global' }),
  adminMiniappConsoleStats: () => request('GET', '/api/admin/miniapp/console/stats'),
  adminMiniappConsoleData: (appId) => request('GET', '/api/admin/miniapp/console/data?app_id=' + encodeURIComponent(appId)),
  adminMiniappConsoleLogs: (appId) => request('GET', '/api/admin/miniapp/console/logs?app_id=' + encodeURIComponent(appId)),
  adminMiniappDomains: (id, domains) => request('POST', '/api/admin/miniapp/domains', { id, domains }),
  adminMiniappReview: (id, approve, reason) => request('POST', '/api/admin/miniapp/review', { id, approve: approve ? '1' : '0', reason: reason || '' }),
  adminMiniappShelf: (id, on) => request('POST', '/api/admin/miniapp/shelf', { id, on: on ? '1' : '0' }),
  adminMiniappDelete: (id) => request('POST', '/api/admin/miniapp/delete', { id }),

  // 后台
  adminStats: () => request('GET', '/api/admin/stats'),
  adminMarketList: (status) => request('GET', '/api/admin/campus/market/list' + (status ? '?status=' + status : '')),
  adminMarketReview: (id, approve, reason) => request('POST', '/api/admin/campus/market/review', { id, approve: approve ? '1' : '0', reason: reason || '' }),
  adminMarketShelf: (id, on, reason) => request('POST', '/api/admin/campus/market/shelf', { id, on: on ? '1' : '0', reason: reason || '' }),
  adminCampusList: () => request('GET', '/api/admin/campus/list'),
  // v1.10.0 校区划分（墙绑定校区 / 注册范围 / 用户校区管理）
  adminCampusAdd: (name, note) => request('POST', '/api/admin/campus/add', { name, note: note || '' }),
  adminCampusUpdate: (id, data) => request('POST', '/api/admin/campus/update', Object.assign({ id }, data)),
  adminCampusDelete: (id) => request('POST', '/api/admin/campus/delete', { id }),
  adminCampusWalls: () => request('GET', '/api/admin/campus/walls'),
  adminCampusWallCreate: (name, notice, campusId, campusName) => request('POST', '/api/admin/campus/wall/create', { name, notice: notice || '', campus_id: campusId || '', campus_name: campusName || '' }),
  adminCampusWallSetCampus: (wall, campusId, campusName) => request('POST', '/api/admin/campus/wall/campus', { wall, campus_id: campusId || '', campus_name: campusName || '' }),
  adminCampusUsers: (campusId, keyword) => request('GET', '/api/admin/campus/users' + (campusId ? '?campus_id=' + encodeURIComponent(campusId) : '') + (keyword ? (campusId ? '&' : '?') + 'keyword=' + encodeURIComponent(keyword) : '')),
  adminCampusUserSetCampus: (username, campusId) => request('POST', '/api/admin/campus/user/campus', { username, campus_id: campusId || '' }),
  adminCampusUserSetVerified: (username, verified) => request('POST', '/api/admin/campus/user/verified', { username, verified: verified ? '1' : '0' }),
  adminRosterList: () => request('GET', '/api/admin/campus/roster'),
  adminVerifyList: (status) => request('GET', '/api/admin/campus/verify/list' + (status ? '?status=' + status : '')),
  adminGrantCatalog: () => request('GET', '/api/admin/grant/catalog'),
};

module.exports = api;
