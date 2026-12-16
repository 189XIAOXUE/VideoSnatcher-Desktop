'use strict';
const { ipcRenderer } = require('electron');
const api = require('./api.js');

const $ = id => document.getElementById(id);
let ME = null;
let CAPTCHA = null;      // 登录验证码
let REG_CAPTCHA = null;  // 注册验证码
let currentChatTarget = null;
let CONV_CACHE = [];

function toast(msg) {
  const t = $('toast');
  t.textContent = msg; t.style.display = 'block';
  clearTimeout(t._timer); t._timer = setTimeout(() => t.style.display = 'none', 2600);
}
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

// ---------------- 登录 ----------------
// 验证码加载：带自动重试（服务短暂不可用时自恢复），仍失败则显示可点击重试。
let _capLoading = false;
async function loadCaptcha(retries = 2) {
  if (_capLoading) return;
  _capLoading = true;
  const q = $('lgCapQ');
  if (retries === 2) q.textContent = '验证码加载中…';
  for (let i = 0; i <= retries; i++) {
    try {
      const r = await api.captchaChallenge();
      if (r && r.cid) {
        CAPTCHA = r;
        // type=3 滑块题没有 question，用友好提示代替，避免显示空白/英文
        q.textContent = r.question || r.prompt || r.text || '滑块验证 · 点我换题';
        q.title = '点击更换验证码';
        _capLoading = false;
        return true;
      }
    } catch (e) { /* 网络抖动，重试 */ }
    if (i < retries) await new Promise(res => setTimeout(res, 900 * (i + 1)));
  }
  CAPTCHA = null;
  q.textContent = '验证码加载失败 · 点击重试';
  q.title = '点击重新加载验证码';
  _capLoading = false;
  return false;
}
$('lgCapQ').addEventListener('click', () => loadCaptcha());

// 注册页验证码（与登录独立，避免两处相互覆盖题面）
let _regCapLoading = false;
async function loadRegCaptcha(retries = 2) {
  if (_regCapLoading) return;
  _regCapLoading = true;
  const q = $('rgCapQ');
  if (retries === 2) q.textContent = '验证码加载中…';
  for (let i = 0; i <= retries; i++) {
    try {
      const r = await api.captchaChallenge();
      if (r && r.cid) {
        REG_CAPTCHA = r;
        q.textContent = r.question || r.prompt || r.text || '滑块验证 · 点我换题';
        q.title = '点击更换验证码';
        _regCapLoading = false;
        return true;
      }
    } catch (e) {}
    if (i < retries) await new Promise(res => setTimeout(res, 900 * (i + 1)));
  }
  REG_CAPTCHA = null;
  q.textContent = '验证码加载失败 · 点击重试';
  _regCapLoading = false;
  return false;
}
$('rgCapQ').addEventListener('click', () => loadRegCaptcha());

// 登录 / 注册界面切换
$('toRegister').addEventListener('click', () => {
  $('login').style.display = 'none';
  $('register').style.display = 'flex';
  $('rgErr').textContent = '';
  $('rgCap').value = '';
  loadRegCaptcha();
});
$('toLogin').addEventListener('click', () => {
  $('register').style.display = 'none';
  $('login').style.display = 'flex';
  $('lgErr').textContent = '';
  loadCaptcha();
});

// 注册提交：人机验证 → 桌面环境检测 → 注册（服务端跳过 Android 设备检测）
$('rgBtn').addEventListener('click', async () => {
  const username = $('rgUser').value.trim();
  const nickname = $('rgNick').value.trim();
  const pass = $('rgPass').value, pass2 = $('rgPass2').value;
  const email = $('rgEmail').value.trim(), reason = $('rgReason').value.trim();
  const ans = $('rgCap').value.trim();
  const err = $('rgErr');
  if (!/^[A-Za-z0-9_]{3,32}$/.test(username)) { err.textContent = '用户名需 3-32 位字母/数字/下划线'; return; }
  if (!nickname) { err.textContent = '请填写昵称'; return; }
  if (pass.length < 6) { err.textContent = '密码至少 6 位'; return; }
  if (pass !== pass2) { err.textContent = '两次密码不一致'; return; }
  if (!REG_CAPTCHA || !ans) { err.textContent = '请完成人机验证'; return; }
  $('rgBtn').disabled = true; err.textContent = '校验中…';
  const cv = await api.captchaVerify(REG_CAPTCHA.cid, ans);
  if (!cv || !cv.verify_token) {
    err.textContent = (cv && cv.message) || '人机验证失败，请重试';
    $('rgBtn').disabled = false; loadRegCaptcha(); return;
  }
  err.textContent = '正在检测设备环境…';
  const env = await api.deviceAssess('register');
  if (!env || !env.device_token) {
    err.textContent = (env && env.message) || '设备环境检测失败，请重试';
    $('rgBtn').disabled = false; loadRegCaptcha(); return;
  }
  if (env.allow === false) {
    err.textContent = '设备环境未通过：' + (env.message || '安全风险');
    $('rgBtn').disabled = false; loadRegCaptcha(); return;
  }
  err.textContent = '提交注册…';
  const r = await api.register(username, pass, cv.verify_token, nickname, {
    email, reason, device_token: env.device_token,
  });
  $('rgBtn').disabled = false;
  if (!r || !r.ok) {
    err.textContent = (r && r.message) || '注册失败，请重试'; loadRegCaptcha(); return;
  }
  // 注册成功：待审核账号提示联系管理员；已自动放行则直接带入登录
  const auto = !!r.auto_approve;
  if (auto && r.user) {
    api.setToken(r.token || (r.user && r.user.token) || '');
    await ipcRenderer.invoke('save-token', api.getToken());
    ME = r.user; enterApp();
  } else {
    toast('注册成功，账号待管理员审核后即可登录');
    $('register').style.display = 'none';
    $('login').style.display = 'flex';
    $('lgUser').value = username;
    $('lgErr').textContent = '';
    loadCaptcha();
  }
});

$('lgBtn').addEventListener('click', async () => {
  const u = $('lgUser').value.trim(), p = $('lgPass').value, ans = $('lgCap').value.trim();
  if (!u || !p) { $('lgErr').textContent = '请填写账号和密码'; return; }
  if (!CAPTCHA || !ans) { $('lgErr').textContent = '请完成人机验证'; return; }
  $('lgBtn').disabled = true; $('lgErr').textContent = '登录中…';
  const cv = await api.captchaVerify(CAPTCHA.cid, ans);
  if (!cv || !cv.verify_token) {
    $('lgErr').textContent = (cv && cv.message) || '人机验证失败，请重试';
    $('lgBtn').disabled = false; loadCaptcha(); return;
  }
  // 桌面端环境检测（与 Android 对等：功能不变，仅平台适配）
  $('lgErr').textContent = '正在检测设备环境…';
  const env = await api.deviceAssess('login');
  if (!env || !env.device_token) {
    $('lgErr').textContent = (env && env.message) || '设备环境检测失败，请重试';
    $('lgBtn').disabled = false; loadCaptcha(); return;
  }
  if (env.allow === false) {
    $('lgErr').textContent = '设备环境未通过：' + (env.message || '安全风险');
    $('lgBtn').disabled = false; loadCaptcha(); return;
  }
  const r = await api.login(u, p, cv.verify_token, env.device_token);
  $('lgBtn').disabled = false;
  if (!r || !r.ok) {
    $('lgErr').textContent = (r && r.message) || '登录失败'; loadCaptcha(); return;
  }
  api.setToken(r.token || (r.user && r.user.token) || '');
  await ipcRenderer.invoke('save-token', api.getToken());
  ME = r.user || {};
  enterApp();
});

function enterApp() {
  $('login').style.display = 'none';
  $('app').style.display = 'block';
  $('myName').textContent = ME.nickname || ME.username || '用户';
  $('myRole').textContent = ME.role_label || ME.role || '';
  $('myAvatar').textContent = (ME.nickname || ME.username || 'U').slice(0, 1).toUpperCase();
  const isAdmin = ['admin', 'super_admin', '3', 3].includes(ME.role) || ME.role_level >= 2;
  $('navAdmin').style.display = isAdmin ? 'flex' : 'none';
  navigate('dashboard');
}

$('btnLogout').addEventListener('click', async () => {
  await ipcRenderer.invoke('clear-token');
  api.setToken(''); ME = null;
  $('app').style.display = 'none'; $('login').style.display = 'flex';
  $('lgErr').textContent = ''; loadCaptcha();
});

// ---------------- 导航 ----------------
const TITLES = { dashboard: '概览', chat: '消息', campus: '校园墙', market: '交易区', miniapp: '小程序', admin: '后台管理' };
$('nav').addEventListener('click', e => {
  const item = e.target.closest('.nav-item');
  if (!item) return;
  navigate(item.dataset.page);
});
function navigate(page) {
  document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.page === page));
  document.querySelectorAll('.page').forEach(p => p.classList.toggle('active', p.id === 'page-' + page));
  $('pageTitle').textContent = TITLES[page] || page;
  const loaders = { dashboard: loadDashboard, chat: loadChat, campus: loadCampus, market: loadMarket, miniapp: loadMiniApp, admin: loadAdmin };
  if (loaders[page]) loaders[page]();
}

// ---------------- 小程序平台 ----------------
let MINIAPP_CAT = '全部';
async function loadMiniApp() {
  const el = $('page-miniapp');
  el.innerHTML = '<div class="empty">加载中…</div>';
  const r = await api.miniappList(MINIAPP_CAT === '全部' ? '' : MINIAPP_CAT);
  const items = (r && r.items) || [];
  const cats = ['全部', '工具', '学习', '游戏', '生活', '社交', '其他'];
  el.innerHTML = `
    <div class="page-head"><div><h2>🧩 小程序</h2><div class="desc">发现好用的小程序 · 类微信体验，点开即用</div></div>
      <div class="row"><button class="btn sm ghost" id="maMineBtn">我的提交</button><button class="btn sm ghost" id="maTplBtn">模板规范</button><button class="btn sm" id="maSubmitBtn">＋ 提交小程序</button></div></div>
    <div class="row" style="margin-bottom:16px">${cats.map(c => `<div class="chip ${c === MINIAPP_CAT ? 'on' : ''}" data-macat="${c}">${c}</div>`).join('')}</div>
    <div class="grid c4" id="maGrid">${items.length ? items.map(maCard).join('') : '<div class="empty" style="grid-column:1/-1">暂无已上架的小程序，来提交第一个吧</div>'}</div>`;
  el.querySelectorAll('[data-macat]').forEach(c => c.addEventListener('click', () => { MINIAPP_CAT = c.dataset.macat; loadMiniApp(); }));
  $('maGrid').querySelectorAll('[ma-id]').forEach(card => card.addEventListener('click', () => {
    api.miniappOpen(card.dataset.maId, card.dataset.maName, card.dataset.maEntry || 'index.html');
  }));
  $('maTplBtn').addEventListener('click', () => ipcRenderer.invoke('open-external', api.miniappTemplateUrl()));
  $('maMineBtn').addEventListener('click', showMyMiniApps);
  $('maSubmitBtn').addEventListener('click', submitMiniApp);
}
function maCard(it) {
  const colors = ['#3B6EF6','#12B886','#8B5CF6','#F59E0B','#E6495D','#0EA5E9'];
  const bg = colors[Math.abs(hashStr(it.id)) % colors.length];
  return `<div class="card" ma-id="${esc(it.id)}" ma-name="${esc(it.name)}" ma-entry="${esc(it.entry||'')}" style="cursor:pointer;text-align:center;transition:transform .15s">
    <div style="width:52px;height:52px;margin:0 auto 12px;border-radius:14px;background:${bg};display:flex;align-items:center;justify-content:center;font-size:26px;color:#fff">◈</div>
    <div style="font-weight:700;font-size:14px">${esc(it.name)}</div>
    <div style="color:var(--muted);font-size:11px;margin-top:6px;min-height:30px">${esc(it.desc || it.category || '')}</div>
    <div style="margin-top:8px"><span class="chip" style="pointer-events:none">${esc(it.category || '其他')} · v${esc(it.version || '')}</span></div></div>`;
}
function hashStr(s) { let h = 0; for (let i = 0; i < String(s).length; i++) h = (h * 31 + String(s).charCodeAt(i)) | 0; return h; }
async function showMyMiniApps() {
  const r = await api.miniappMy();
  const items = (r && r.items) || [];
  const label = { pending: '<span style="color:var(--gold)">待审核</span>', approved: '<span style="color:var(--green)">已上架</span>', rejected: '<span style="color:var(--red)">已拒绝</span>' };
  const body = items.length ? items.map(i => {
    const ai = i.ai_opinion ? `<div style="color:var(--purple);font-size:11px">🤖 ${i.ai_opinion.verdict === 'pass' ? 'AI建议通过' : 'AI提示风险'} [${esc(i.ai_opinion.level||'')}] ${esc(i.ai_opinion.reason||'')}</div>` : '';
    return `<div class="item" style="align-items:flex-start;flex-wrap:wrap;gap:8px">
      <div class="meta" style="flex:1;min-width:180px"><div class="t">${esc(i.name)} v${esc(i.version||'')} <span style="color:var(--muted);font-size:11px">第${i.version_seq||1}版</span></div>
      <div class="d">${label[i.status] || esc(i.status)} ${i.onshelf ? '' : '· 已下架'}${i.review_reason ? '<br>审核意见：' + esc(i.review_reason) : ''}${ai}</div></div>
      <div class="row">
        <button class="btn sm" data-my-update="${esc(i.family_id||i.id)}">更新</button>
        <button class="btn sm ghost" data-my-shelf="${esc(i.id)}" data-on="${i.onshelf?'0':'1'}">${i.onshelf?'下架':'上架'}</button>
        <button class="btn sm ghost" data-my-history="${esc(i.family_id||i.id)}">历史</button>
        <button class="btn sm ghost" data-my-console="${esc(i.id)}" data-cname="${esc(i.name)}" data-cpath="${esc(i.console||'console.html')}">控制台</button>
        <button class="btn sm danger" data-my-del="${esc(i.id)}">删除</button>
      </div></div>`;
  }).join('') : '<div class="empty">还没有提交过小程序</div>';
  showModal('我的小程序 · 管理', body, null, null, true);
  // 绑定管理操作
  document.querySelectorAll('[data-my-update]').forEach(b => b.addEventListener('click', async () => {
    const fam = b.dataset.myUpdate;
    const file = await api.miniappPickZip();
    if (!file) return;
    toast('正在上传更新…');
    const res = await api.userMiniappUpdate(file, api.getToken(), fam);
    toast(res && res.ok ? '更新已提交，等待审核' : ((res && res.data && res.data.message) || '更新失败'));
    if (res && res.ok) { $('modal').classList.remove('show'); showMyMiniApps(); }
  }));
  document.querySelectorAll('[data-my-shelf]').forEach(b => b.addEventListener('click', async () => {
    const res = await api.miniappUserShelf(b.dataset.myShelf, b.dataset.on === '1');
    toast(res && res.ok ? '已处理' : ((res && res.message) || '失败'));
    if (res && res.ok) { $('modal').classList.remove('show'); showMyMiniApps(); }
  }));
  document.querySelectorAll('[data-my-history]').forEach(b => b.addEventListener('click', async () => {
    const r = await api.miniappHistory(b.dataset.myHistory);
    const arr = (r && r.items) || [];
    const txt = arr.map(x => `第${x.version_seq||1}版 v${x.version||''} · ${({pending:'待审',approved:'已上架',rejected:'已拒绝'})[x.status]||x.status}${x.is_latest?' · 最新':''}`).join('\n') || '暂无历史';
    showModal('版本历史', `<pre style="white-space:pre-wrap;color:var(--text)">${esc(txt)}</pre>`, null, null, true);
  }));
  document.querySelectorAll('[data-my-console]').forEach(b => b.addEventListener('click', () => {
    showMiniappConsole(b.dataset.myConsole, b.dataset.cname, false, b.dataset.cpath);
  }));
  document.querySelectorAll('[data-my-del]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('删除该程序及其全部历史版本？不可恢复。')) return;
    const res = await api.miniappUserDelete(b.dataset.myDel);
    toast(res && res.ok ? '已删除' : ((res && res.message) || '失败'));
    if (res && res.ok) { $('modal').classList.remove('show'); showMyMiniApps(); }
  }));
}

/** v17.14.0 小程序控制台：打开开发者自己包内的 console 页面（window.VS 管理数据）。
 *  consolePath 未在列表数据时回退 console.html；服务端 console-page 会注入 VS.console 管理 API。 */
async function showMiniappConsole(appId, name, admin, consolePath) {
  try {
    await api.miniappOpen(appId, (name || '小程序') + ' · 控制台', 'index.html', true, consolePath || 'console.html');
  } catch (e) { toast('打开控制台失败：' + (e && e.message || e)); }
}
function submitMiniApp() {
  showModal('提交小程序', `<div style="line-height:1.9;color:var(--sub)">
    <div>请按模板规范打包：<b>manifest.json</b>（name/version/entry）+ 入口 index.html，根目录打 zip。</div>
    <div style="margin-top:8px">提交后由管理员审核，通过后所有用户可见。</div></div>`,
    async () => {
      const file = await api.miniappPickZip();
      if (!file) { toast('已取消'); return false; }
      toast('正在上传…');
      const res = await api.miniappUpload(file, api.getToken());
      if (res.ok) { toast('提交成功，等待审核'); loadMiniApp(); return true; }
      toast('上传失败：' + (res.message || (res.data && res.data.message) || '未知错误'));
      return false;
    }, null);
}

// ---------------- 概览 ----------------
async function loadDashboard() {
  const el = $('page-dashboard');
  el.innerHTML = '<div class="empty">加载中…</div>';
  const [stats, market] = await Promise.all([api.adminStats(), api.marketFeed()]);
  const cards = [
    { v: stats && stats.ok ? (stats.total_users ?? '—') : '—', l: '系统用户数', c: 'var(--blue)' },
    { v: stats && stats.ok ? (stats.pending_users ?? '—') : '—', l: '待审查用户', c: 'var(--gold)' },
    { v: stats && stats.ok ? (stats.pending_appeals ?? '—') : '—', l: '待处理申诉', c: 'var(--red)' },
    { v: market && market.ok ? market.items.length : '—', l: '在售商品', c: 'var(--green)' },
  ];
  el.innerHTML = `
    <div class="page-head"><div><h2>工作台概览</h2><div class="desc">VideoSnatcher 桌面版 · 连接公网服务端</div></div></div>
    <div class="grid c4">${cards.map(c => `<div class="card stat"><div class="v" style="color:${c.c}">${esc(c.v)}</div><div class="l">${c.l}</div></div>`).join('')}</div>
    <div class="grid c2" style="margin-top:18px">
      <div class="card"><h3 style="font-size:15px;margin-bottom:14px">快捷入口</h3>
        <div class="row">
          <button class="btn sm" onclick="navigate('chat')">💬 打开消息</button>
          <button class="btn sm" onclick="navigate('campus')">🏫 校园墙</button>
          <button class="btn sm" onclick="navigate('market')">🛒 交易区</button>
        </div>
      </div>
      <div class="card"><h3 style="font-size:15px;margin-bottom:14px">系统状态</h3>
        <div style="color:var(--sub);font-size:13px;line-height:1.9">
          <div>连接：✅ 公网服务端正常</div>
          <div>传输：AES-256-GCM 加密</div>
          <div>桌面端版本：v1.6.0</div>
        </div>
      </div>
    </div>`;
}

// ---------------- 消息 ----------------
async function loadChat() {
  const el = $('page-chat');
  el.innerHTML = `<div class="chat-layout">
    <div class="conv-list" id="convList"><div class="empty">加载会话…</div></div>
    <div class="chat-win">
      <div class="chat-head" id="chatHead">选择一个会话开始聊天</div>
      <div class="chat-msg" id="chatMsg"><div class="empty">暂无消息</div></div>
      <div class="chat-input"><input id="chatText" placeholder="输入消息，回车发送"><button class="btn sm" id="chatSend">发送</button></div>
    </div>
  </div>`;
  const r = await api.conversations();
  CONV_CACHE = (r && r.conversations) || (r && r.list) || [];
  renderConvs();
  $('chatSend').addEventListener('click', sendChat);
  $('chatText').addEventListener('keydown', e => { if (e.key === 'Enter') sendChat(); });
}
function renderConvs() {
  const box = $('convList');
  if (!box) return;
  if (!CONV_CACHE.length) { box.innerHTML = '<div class="empty">暂无会话</div>'; return; }
  box.innerHTML = CONV_CACHE.map((c, i) => {
    const name = c.nickname || c.username || c.other || c.name || '会话';
    const last = c.last_message || c.preview || c.text || '';
    return `<div class="conv ${currentChatTarget === name ? 'on' : ''}" data-i="${i}"><div class="n">${esc(name)}</div><div class="p">${esc(last)}</div></div>`;
  }).join('');
  box.querySelectorAll('.conv').forEach(el => el.addEventListener('click', () => {
    const c = CONV_CACHE[+el.dataset.i];
    currentChatTarget = c.username || c.other || c.nickname || c.name;
    $('chatHead').textContent = '与 ' + (c.nickname || currentChatTarget) + ' 的对话';
    renderConvs(); loadMessages(currentChatTarget);
  }));
}
async function loadMessages(target) {
  const box = $('chatMsg');
  const r = await api.messages(target);
  const msgs = (r && r.messages) || (r && r.list) || [];
  if (!msgs.length) { box.innerHTML = '<div class="empty">暂无消息</div>'; return; }
  box.innerHTML = msgs.map(m => {
    const mine = m.mine || (m.from && m.from === ME.username);
    return `<div class="msg ${mine ? 'me' : 'other'}">${esc(m.text || m.content || '')}</div>`;
  }).join('');
  box.scrollTop = box.scrollHeight;
}
async function sendChat() {
  const input = $('chatText');
  const text = input.value.trim();
  if (!text || !currentChatTarget) { toast('请选择会话并输入消息'); return; }
  input.value = '';
  const r = await api.sendMessage(currentChatTarget, text);
  if (!r || !r.ok) toast((r && r.message) || '发送失败');
  else loadMessages(currentChatTarget);
}

// ---------------- 校园墙 ----------------
async function loadCampus() {
  const el = $('page-campus');
  el.innerHTML = '<div class="empty">加载中…</div>';
  const r = await api.campusFeed();
  const posts = (r && r.posts) || [];
  el.innerHTML = `
    <div class="page-head"><div><h2>🏫 校园墙</h2><div class="desc">${esc(r && r.config ? r.config.notice : '')}</div></div>
      <button class="btn sm" id="campusPublishBtn">＋ 发布动态</button></div>
    <div id="campusFeed">${posts.length ? posts.map(p => itemCard(p)).join('') : '<div class="empty">暂无动态</div>'}</div>`;
  $('campusPublishBtn').addEventListener('click', () => {
    showModal('发布动态', `<div class="field"><label>内容</label><textarea id="cpText" rows="5" placeholder="分享你的校园生活…"></textarea></div>`,
      async () => {
        const text = $('cpText').value.trim();
        if (!text) { toast('请输入内容'); return false; }
        const r = await api.campusPublish(text);
        toast(r && r.ok ? '发布成功' : ((r && r.message) || '失败'));
        return !!(r && r.ok);
      }, () => loadCampus());
  });
  el.querySelectorAll('[data-like]').forEach(b => b.addEventListener('click', async () => {
    const r = await api.campusLike(b.dataset.like);
    if (r && r.ok) loadCampus();
  }));
}
function itemCard(p) {
  return `<div class="item"><div class="thumb" style="background:linear-gradient(135deg,var(--blue),var(--purple))">📝</div>
    <div class="meta"><div class="t">${esc(p.author_nickname || p.author || '匿名')}</div><div class="d">${esc(p.text || '')}</div></div>
    <button class="btn sm ghost" data-like="${esc(p.id)}">♡ ${p.like_count || 0}</button></div>`;
}

// ---------------- 交易区 ----------------
let MARKET_CAT = '全部';
const CAT_ICON = { '教材书籍': '📚', '数码电子': '💻', '生活用品': '🧴', '票券卡证': '🎫', '服饰美妆': '👕', '其他': '📦' };
async function loadMarket() {
  const el = $('page-market');
  el.innerHTML = '<div class="empty">加载中…</div>';
  const r = await api.marketFeed(MARKET_CAT === '全部' ? '' : MARKET_CAT);
  const items = (r && r.items) || [];
  const cats = ['全部', '教材书籍', '数码电子', '生活用品', '票券卡证', '服饰美妆', '其他'];
  el.innerHTML = `
    <div class="page-head"><div><h2>🛒 校园交易区</h2><div class="desc">发布后 AI 审核，通过自动上架</div></div>
      <div class="row"><button class="btn sm ghost" id="myPostBtn">我的发布</button><button class="btn sm" id="mkPublishBtn">＋ 发布交易</button></div></div>
    <div class="row" style="margin-bottom:16px">${cats.map(c => `<div class="chip ${c === MARKET_CAT ? 'on' : ''}" data-cat="${c}">${c}</div>`).join('')}</div>
    <div id="mkFeed">${items.length ? items.map(mkCard).join('') : '<div class="empty">暂无在售商品</div>'}</div>`;
  el.querySelectorAll('[data-cat]').forEach(c => c.addEventListener('click', () => { MARKET_CAT = c.dataset.cat; loadMarket(); }));
  $('mkPublishBtn').addEventListener('click', showMarketPublish);
  $('myPostBtn').addEventListener('click', showMyMarket);
}
function mkCard(it) {
  const sold = it.status === 'sold';
  return `<div class="item"><div class="thumb" style="background:linear-gradient(135deg,var(--blue),var(--green))">${CAT_ICON[it.category] || '📦'}</div>
    <div class="meta"><div class="t">${esc(it.title)}</div><div class="d">${esc(it.condition || '')} · ${esc(it.author_nickname || '')}</div></div>
    <div class="price">¥ ${it.price}${sold ? ' <span style="color:var(--muted);font-size:11px">已售</span>' : ''}</div></div>`;
}
function showMarketPublish() {
  showModal('发布交易', `
    <div class="field"><label>商品标题</label><input id="mkTitle" placeholder="如：九成新单反相机"></div>
    <div class="field"><label>描述</label><textarea id="mkDesc" rows="3" placeholder="成色、使用情况…"></textarea></div>
    <div class="row"><div class="field" style="flex:1"><label>价格（元）</label><input id="mkPrice" type="number" placeholder="0"></div>
    <div class="field" style="flex:1"><label>成色</label><select id="mkCond" style="width:100%;background:#0E1830;border:1px solid var(--line);border-radius:10px;padding:11px;color:var(--text)"><option>全新</option><option>九成新</option><option>八成新</option><option selected>二手</option></select></div></div>
    <div class="field"><label>分类</label><select id="mkCat" style="width:100%;background:#0E1830;border:1px solid var(--line);border-radius:10px;padding:11px;color:var(--text)">${['教材书籍','数码电子','生活用品','票券卡证','服饰美妆','其他'].map(c=>`<option>${c}</option>`).join('')}</select></div>
    <div class="field"><label>联系方式（选填）</label><input id="mkContact" placeholder="站内私信优先"></div>`,
    async () => {
      const title = $('mkTitle').value.trim(), price = $('mkPrice').value.trim();
      if (!title || !price) { toast('请填写标题和价格'); return false; }
      const r = await api.marketPublish({
        title, desc: $('mkDesc').value.trim(), price: parseInt(price),
        condition: $('mkCond').value, category: $('mkCat').value, contact: $('mkContact').value.trim(), images: [],
      });
      toast(r && r.ok ? '发布成功，可在「我的发布」查看审核进度' : ((r && r.message) || '失败'));
      return !!(r && r.ok);
    }, () => loadMarket());
}
async function showMyMarket() {
  const r = await api.marketMy();
  const items = (r && r.items) || [];
  const label = { reviewing: '审核中', onsale: '在售', manual: '待人工审核', rejected: '未通过', offshell: '已下架', sold: '已售' };
  const body = items.length ? items.map(i => `<div class="item"><div class="meta"><div class="t">${esc(i.title)}</div>
    <div class="d">状态：${label[i.status] || i.status}${i.audit_reason ? ' · ' + esc(i.audit_reason) : ''}</div></div>
    <div class="price">¥ ${i.price}</div></div>`).join('') : '<div class="empty">你还没有发布交易帖</div>';
  showModal('我的发布 · 审核进度', body, null, null, true);
}

// ---------------- 后台管理 ----------------
async function loadAdmin() {
  const el = $('page-admin');
  el.innerHTML = '<div class="empty">加载中…</div>';
  const [stats, market, campuses, miniapps] = await Promise.all([
    api.adminStats(), api.adminMarketList(''), api.adminCampusList(), api.adminMiniappList('')]);
  const maItems = (miniapps && miniapps.items) || [];
  el.innerHTML = `
    <div class="page-head"><div><h2>🛡️ 后台管理</h2><div class="desc">交易区审核 · 小程序审核 · 校区管理 · 数据概览</div></div></div>
    <div class="grid c4">
      <div class="card stat"><div class="v" style="color:var(--gold)">${market && market.ok ? (market.items||[]).filter(i=>i.status==='reviewing'||i.status==='manual').length : '—'}</div><div class="l">交易待审核</div></div>
      <div class="card stat"><div class="v" style="color:var(--purple)">${miniapps && miniapps.counts ? miniapps.counts.pending : '—'}</div><div class="l">小程序待审核</div></div>
      <div class="card stat"><div class="v" style="color:var(--blue)">${campuses && campuses.ok ? (campuses.campuses||[]).length : '—'}</div><div class="l">校区数量</div></div>
      <div class="card stat"><div class="v" style="color:var(--green)">${stats && stats.ok ? (stats.total_users??'—') : '—'}</div><div class="l">系统用户</div></div>
    </div>
    <div class="card" style="margin-top:18px"><div class="row" style="justify-content:space-between;align-items:center;margin-bottom:14px"><h3 style="font-size:15px">🧩 小程序审核</h3>
      <div class="row"><button class="btn sm ghost" id="adminMaConsoleBtn">📊 全局控制台</button><button class="btn sm ghost" id="adminMaAiModeBtn">🤖 AI模式：…</button><button class="btn sm" id="adminMaUploadBtn">＋ 上传（直达上架）</button></div></div>
      <div id="adminMaList">${maItems.length ? maItems.slice(0,20).map(adminMaRow).join('') : '<div class="empty">暂无小程序提交</div>'}</div>
    </div>
    <div class="card" style="margin-top:18px"><h3 style="font-size:15px;margin-bottom:14px">交易区审核</h3>
      <div id="adminMkList">${(market && market.items || []).filter(i=>['reviewing','manual','onsale','offshell'].includes(i.status)).slice(0,20).map(adminMkRow).join('') || '<div class="empty">暂无待处理交易帖</div>'}</div>
    </div>
    <div class="card" style="margin-top:18px">
      <div class="row" style="justify-content:space-between;align-items:center;margin-bottom:14px"><h3 style="font-size:15px">🏫 校区划分</h3>
        <div class="row"><button class="btn sm ghost" id="adminCampusManageBtn">校区与注册范围</button><button class="btn sm ghost" id="adminWallCampusBtn">墙归属校区</button><button class="btn sm" id="adminCampusUsersBtn">用户校区管理</button></div></div>
      <div class="desc" style="color:var(--muted);font-size:12px">认证通过的用户自动接入其校区对应的校园墙，且各校区用户互相隔离。校区墙内可创建多个频道。</div>
    </div>`;
  $('adminMaConsoleBtn').addEventListener('click', async () => {
    const st = await api.adminMiniappConsoleStats();
    const apps = (st && st.apps) || [];
    if (!apps.length) { toast('暂无小程序数据'); return; }
    const body = apps.map(a => `<div class="item" style="justify-content:space-between"><span>程序 <b>${esc(a.app_id)}</b> · 数据${a.keys} · 调用${a.calls}</span><button class="btn sm ghost" data-gc-id="${esc(a.app_id)}">查看</button></div>`).join('');
    showModal('📊 全局控制台 · 小程序数据概览', body, null, null, true);
    document.querySelectorAll('[data-gc-id]').forEach(b => b.addEventListener('click', () => showMiniappConsole(b.dataset.gcId, b.dataset.gcId, true, 'console.html')));
  });
  el.querySelectorAll('[data-ma-console]').forEach(b => b.addEventListener('click', () => {
    showMiniappConsole(b.dataset.id, b.dataset.cname, true, b.dataset.cpath);
  }));
  // AI 审核模式切换
  (async () => {
    const m = await api.adminMiniappAiMode();
    const mode = (m && m.mode) || 'off';
    const btn = $('adminMaAiModeBtn');
    if (btn) { btn.dataset.mode = mode; btn.textContent = '🤖 AI模式：' + (mode === 'auto' ? '自动审核+人工复核' : '仅给意见'); }
  })();
  $('adminMaAiModeBtn').addEventListener('click', async () => {
    const btn = $('adminMaAiModeBtn');
    const next = btn.dataset.mode === 'auto' ? 'off' : 'auto';
    const r = await api.adminMiniappSetAiMode(next);
    toast(r && r.ok ? ('已切换为' + (next === 'auto' ? '自动审核' : '仅辅助')) : '切换失败');
    if (r && r.ok) loadAdmin();
  });
  $('adminMaUploadBtn').addEventListener('click', async () => {
    const file = await api.miniappPickZip();
    if (!file) return;
    toast('正在上传并上架…');
    const r = await api.adminMiniappDirectUpload(file, api.getToken());
    toast(r && r.ok ? '已上传并直接上架' : ((r && r.data && r.data.message) || '上传失败'));
    if (r && r.ok) loadAdmin();
  });
  el.querySelectorAll('[data-ma-source]').forEach(b => b.addEventListener('click', async () => {
    const r = await api.adminMiniappSourceFiles(b.dataset.id);
    const files = (r && r.files) || [];
    const body = files.length ? files.map(f => `<div class="item" style="justify-content:space-between"><span>${esc(f.path)} <span style="color:var(--muted);font-size:11px">${Math.round((f.size||0)/1024)}KB</span></span>${f.preview ? `<button class="btn sm ghost" data-src-file="${esc(f.path)}" data-src-id="${esc(b.dataset.id)}">预览</button>` : ''}</div>`).join('') : '<div class="empty">包内无文件</div>';
    showModal('源码文件 · ' + esc((r && r.name) || ''), body, null, null, true);
    document.querySelectorAll('[data-src-file]').forEach(fb => fb.addEventListener('click', async () => {
      const fr = await api.adminMiniappSourceFile(fb.dataset.srcId, fb.dataset.srcFile);
      const txt = (fr && fr.text) || '';
      showModal('源码：' + fb.dataset.srcFile, `<pre style="white-space:pre-wrap;word-break:break-all;color:var(--text);font-size:12px">${esc(txt)}</pre>`, null, null, true);
    }));
  }));
  el.querySelectorAll('[data-ma-update]').forEach(b => b.addEventListener('click', async () => {
    const file = await api.miniappPickZip();
    if (!file) return;
    toast('正在上传更新…');
    const r = await api.adminMiniappDirectUpload(file, api.getToken(), b.dataset.id);
    toast(r && r.ok ? '已更新并上架新版' : ((r && r.data && r.data.message) || '更新失败'));
    if (r && r.ok) loadAdmin();
  }));
  el.querySelectorAll('[data-ma-approve]').forEach(b => b.addEventListener('click', async () => {
    const r = await api.adminMiniappReview(b.dataset.id, b.dataset.maApprove === '1', '');
    toast(r && r.ok ? '已处理' : ((r && r.message) || '失败')); loadAdmin();
  }));
  el.querySelectorAll('[data-ma-shelf]').forEach(b => b.addEventListener('click', async () => {
    const r = await api.adminMiniappShelf(b.dataset.id, b.dataset.maShelf === '1');
    toast(r && r.ok ? '已处理' : ((r && r.message) || '失败')); loadAdmin();
  }));
  el.querySelectorAll('[data-ma-del]').forEach(b => b.addEventListener('click', async () => {
    const r = await api.adminMiniappDelete(b.dataset.id);
    toast(r && r.ok ? '已删除' : ((r && r.message) || '失败')); loadAdmin();
  }));
  el.querySelectorAll('[data-approve]').forEach(b => b.addEventListener('click', async () => {
    const r = await api.adminMarketReview(b.dataset.id, b.dataset.approve === '1', '');
    toast(r && r.ok ? '已处理' : ((r && r.message) || '失败')); loadAdmin();
  }));
  el.querySelectorAll('[data-shelf]').forEach(b => b.addEventListener('click', async () => {
    const r = await api.adminMarketShelf(b.dataset.id, b.dataset.shelf === '1', '');
    toast(r && r.ok ? '已处理' : ((r && r.message) || '失败')); loadAdmin();
  }));
  $('adminCampusManageBtn').addEventListener('click', showCampusManage);
  $('adminWallCampusBtn').addEventListener('click', showWallCampusBind);
  $('adminCampusUsersBtn').addEventListener('click', () => showCampusUsers(''));
}
// ---- v1.10.0 校区划分：校区与注册范围 ----
async function showCampusManage() {
  const r = await api.adminCampusList();
  const list = (r && r.campuses) || [];
  const body = `<div class="desc" style="color:var(--muted);font-size:12px;margin-bottom:12px">「注册开放」关闭后该校区不再出现在注册/认证下拉，不影响已认证用户。校区名即校园墙名。</div>` +
    (list.length ? list.map(c => `<div class="item" style="flex-wrap:wrap"><div class="meta" style="min-width:160px"><div class="t">${esc(c.name)}</div><div class="d">注册开放：${c.reg_enabled === 0 ? '已关闭' : '开启'} · 启用：${c.enabled === 0 ? '否' : '是'}</div></div>
      <div class="row"><button class="btn sm ghost" data-c-toggle="${esc(c.id)}" data-v="${c.reg_enabled === 0 ? 1 : 0}">${c.reg_enabled === 0 ? '开启注册' : '关闭注册'}</button><button class="btn sm danger" data-c-del="${esc(c.id)}">删除</button></div></div>`).join('') : '<div class="empty">暂无校区</div>') +
    `<div class="row" style="margin-top:14px"><input id="newCampusName" placeholder="新校区名称" style="flex:1"><button class="btn sm" id="addCampusBtn">＋ 添加</button></div>`;
  showModal('校区与注册范围', body, null, null, true);
  document.querySelectorAll('[data-c-toggle]').forEach(b => b.addEventListener('click', async () => {
    const rr = await api.adminCampusUpdate(b.dataset.cToggle, { reg_enabled: b.dataset.v });
    toast(rr && rr.ok ? '已更新' : '失败'); showCampusManage();
  }));
  document.querySelectorAll('[data-c-del]').forEach(b => b.addEventListener('click', async () => {
    if (!confirm('删除该校区？已认证用户的校区归属不受影响。')) return;
    const rr = await api.adminCampusDelete(b.dataset.cDel);
    toast(rr && rr.ok ? '已删除' : '失败'); showCampusManage();
  }));
  $('addCampusBtn').addEventListener('click', async () => {
    const name = $('newCampusName').value.trim();
    if (!name) { toast('请输入校区名称'); return; }
    const rr = await api.adminCampusAdd(name, '');
    toast(rr && rr.ok ? '已添加' : ((rr && rr.message) || '失败'));
    if (rr && rr.ok) showCampusManage();
  });
}
// ---- 墙归属校区 ----
async function showWallCampusBind() {
  const [wr, cr] = await Promise.all([api.adminCampusWalls(), api.adminCampusList()]);
  const walls = (wr && wr.walls) || [], camps = (cr && cr.campuses) || [];
  const opts = '<option value="">（不绑定 / 通用墙）</option>' + camps.map(c => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join('');
  const body = walls.length ? walls.map(w => `<div class="item" style="flex-wrap:wrap"><div class="meta" style="min-width:160px"><div class="t">${esc(w.name)}</div><div class="d">归属：${esc(w.campus_name || '通用（所有校区可见）')}</div></div>
    <div class="row"><select class="wbind" data-w="${esc(w.id)}" style="background:#0E1830;border:1px solid var(--line);border-radius:8px;padding:7px;color:var(--text)">${opts}</select><button class="btn sm" data-wbind="${esc(w.id)}">设置</button></div></div>`).join('') : '<div class="empty">暂无校园墙</div>';
  showModal('墙归属校区', body, null, null, true);
  document.querySelectorAll('[data-wbind]').forEach(b => b.addEventListener('click', async () => {
    const sel = document.querySelector('.wbind[data-w="' + b.dataset.wbind + '"]');
    const cid = sel ? sel.value : '';
    const cname = cid ? (camps.find(c => c.id === cid) || {}).name || '' : '';
    const rr = await api.adminCampusWallSetCampus(b.dataset.wbind, cid, cname);
    toast(rr && rr.ok ? '已设置' : '失败'); if (rr && rr.ok) showWallCampusBind();
  }));
}
// ---- 用户校区管理 ----
async function showCampusUsers(campusId) {
  const [ur, cr] = await Promise.all([api.adminCampusUsers(campusId, ''), api.adminCampusList()]);
  const users = (ur && ur.users) || [], camps = (cr && cr.campuses) || [];
  const cOpts = '<option value="">全部校区</option>' + camps.map(c => `<option value="${esc(c.id)}" ${c.id === campusId ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
  const rows = users.map(u => `<div class="item" style="flex-wrap:wrap"><div class="meta" style="min-width:170px"><div class="t">${esc(u.nickname || u.username)} <span style="color:var(--muted);font-size:11px">${esc(u.username)}</span></div>
    <div class="d">校区：${esc(u.campus_name || '未分配')} · ${u.campus_verified ? '已认证' : '未认证'} · ${u.campus_access ? '已接入墙' : '未接入'}</div></div>
    <div class="row"><select class="ucampus" data-u="${esc(u.username)}" style="background:#0E1830;border:1px solid var(--line);border-radius:8px;padding:7px;color:var(--text)">${camps.map(c => `<option value="${esc(c.id)}" ${c.id === u.campus_id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <button class="btn sm ghost" data-usetcampus="${esc(u.username)}">改校区</button><button class="btn sm ${u.campus_verified ? 'ghost' : 'green'}" data-setverified="${esc(u.username)}" data-v="${u.campus_verified ? 0 : 1}">${u.campus_verified ? '取消认证' : '设认证'}</button></div></div>`).join('');
  const body = `<div class="row" style="margin-bottom:12px"><select id="filterCampus" style="flex:1;background:#0E1830;border:1px solid var(--line);border-radius:8px;padding:9px;color:var(--text)">${cOpts}</select></div>` + (rows || '<div class="empty">该校区暂无用户</div>');
  showModal('用户校区管理', body, null, null, true);
  $('filterCampus').addEventListener('change', e => showCampusUsers(e.target.value));
  document.querySelectorAll('[data-usetcampus]').forEach(b => b.addEventListener('click', async () => {
    const sel = document.querySelector('.ucampus[data-u="' + b.dataset.usetcampus + '"]');
    const rr = await api.adminCampusUserSetCampus(b.dataset.usetcampus, sel ? sel.value : '');
    toast(rr && rr.ok ? '已改校区' : '失败'); if (rr && rr.ok) showCampusUsers(campusId);
  }));
  document.querySelectorAll('[data-setverified]').forEach(b => b.addEventListener('click', async () => {
    const rr = await api.adminCampusUserSetVerified(b.dataset.setverified, b.dataset.v === '1');
    toast(rr && rr.ok ? '已更新认证' : '失败'); if (rr && rr.ok) showCampusUsers(campusId);
  }));
}
function adminMaRow(i) {
  const label = { pending: '待审核', approved: '已上架', rejected: '已拒绝' }[i.status] || i.status;
  const color = i.status === 'approved' ? 'var(--green)' : i.status === 'rejected' ? 'var(--red)' : 'var(--gold)';
  const ai = i.ai_opinion ? `<div style="color:var(--purple);font-size:11px">🤖 ${i.ai_opinion.verdict === 'pass' ? 'AI建议通过' : 'AI提示风险'} [${esc(i.ai_opinion.level||'')}] ${esc(i.ai_opinion.reason||'')}</div>` : '';
  let btns = `<button class="btn sm ghost" data-ma-source="1" data-id="${esc(i.id)}">源码</button><button class="btn sm ghost" data-ma-console="1" data-id="${esc(i.id)}" data-cname="${esc(i.name)}" data-cpath="${esc(i.console||'console.html')}">控制台</button><button class="btn sm ghost" data-ma-update="1" data-id="${esc(i.id)}">更新</button>`;
  if (i.status === 'pending' || i.status === 'rejected')
    btns += `<button class="btn sm green" data-ma-approve="1" data-id="${esc(i.id)}">通过</button><button class="btn sm danger" data-ma-approve="0" data-id="${esc(i.id)}">拒绝</button>`;
  else if (i.status === 'approved')
    btns += `<button class="btn sm ghost" data-ma-shelf="${i.onshelf ? '0' : '1'}" data-id="${esc(i.id)}">${i.onshelf ? '下架' : '上架'}</button>`;
  btns += `<button class="btn sm danger" data-ma-del="1" data-id="${esc(i.id)}">删除</button>`;
  return `<div class="item" style="flex-wrap:wrap"><div class="meta" style="min-width:200px"><div class="t">🧩 ${esc(i.name)} v${esc(i.version||'')} <span class="tag" style="color:${color}">${label}</span> <span style="color:var(--muted);font-size:11px">第${i.version_seq||1}版</span></div>
    <div class="d">${esc(i.category||'')} · ${esc(i.owner||'')}${i.review_reason ? ' · ' + esc(i.review_reason) : ''}</div>${ai}</div><div class="row">${btns}</div></div>`;
}
function adminMkRow(i) {
  const label = { reviewing: '审核中', onsale: '在售', manual: '待人工', offshell: '已下架' }[i.status] || i.status;
  let btns = '';
  if (i.status === 'reviewing' || i.status === 'manual') btns = `<button class="btn sm green" data-approve="1" data-id="${i.id}">通过</button><button class="btn sm danger" data-approve="0" data-id="${i.id}">拒绝</button>`;
  else if (i.status === 'onsale') btns = `<button class="btn sm danger" data-shelf="0" data-id="${i.id}">下架</button>`;
  else if (i.status === 'offshell') btns = `<button class="btn sm green" data-shelf="1" data-id="${i.id}">上架</button>`;
  return `<div class="item"><div class="meta"><div class="t">${esc(i.title)} <span class="tag" style="color:var(--gold)">${label}</span></div>
    <div class="d">¥${i.price} · ${esc(i.author)} · ${esc(i.category||'')}</div></div>${btns}</div>`;
}

// ---------------- 通用弹窗 ----------------
function showModal(title, body, onOk, onDone, readOnly) {
  const box = $('modalBox');
  box.innerHTML = `<h3>${esc(title)}</h3><div>${body}</div>
    <div class="modal-foot">${readOnly ? '<button class="btn" id="mdClose">关闭</button>' : '<button class="btn ghost" id="mdCancel">取消</button><button class="btn" id="mdOk">确定</button>'}</div>`;
  $('modal').classList.add('show');
  const close = () => $('modal').classList.remove('show');
  if (readOnly) { $('mdClose').addEventListener('click', close); return; }
  $('mdCancel').addEventListener('click', close);
  $('mdOk').addEventListener('click', async () => {
    const ok = onOk ? await onOk() : true;
    if (ok) { close(); if (onDone) onDone(); }
  });
}

// ---------------- 更新提示 ----------------
ipcRenderer.on('update-available', (e, info) => {
  const pill = $('updatePill');
  pill.style.display = 'block';
  pill.textContent = `v${info.latest} 可用`;
  pill.onclick = () => showModal('发现新版本', `<div style="line-height:1.8;color:var(--sub)">
    <div>当前版本：v1.6.0</div><div>最新版本：v${esc(info.latest)}</div>
    <div style="margin-top:10px">${esc((info.notes || '').slice(0, 400))}</div></div>`,
    async () => { if (info.url) await ipcRenderer.invoke('open-external', info.url); return true; },
    null);
});
ipcRenderer.on('update-none', () => { $('updatePill').style.display = 'none'; });

// ---------------- 启动 ----------------
(async function init() {
  $('verLabel').textContent = 'v' + await ipcRenderer.invoke('app-version');
  const saved = await ipcRenderer.invoke('load-token');
  if (saved) {
    api.setToken(saved);
    const me = await api.me();
    if (me && me.ok && me.user) { ME = me.user; enterApp(); return; }
    await ipcRenderer.invoke('clear-token');
  }
  loadCaptcha();
})();
