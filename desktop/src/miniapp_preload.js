'use strict';
/* 小程序运行窗口 preload：注入原生桥 VSBridge，供 SDK 的 VS.toast / VS.render / VS.perf / VS.net 调用。
 * v17.16.0：新增 invoke(method, argsJson) 统一入口，返回 JSON 字符串。
 * Electron 侧仅处理需要主进程/窗口的能力（如窗口级深色模式），其余由 SDK Web 降级实现。
 * 注意：preload 运行在隔离上下文，无法直接访问页面 document；DOM 类操作一律交给 SDK。
 */
const { contextBridge, ipcRenderer } = require('electron');

// 渲染配置状态
const state = { quality: 'auto', targetFps: 60, platform: 'desktop' };

function ok(extra) {
  return JSON.stringify(Object.assign({ ok: true }, extra || {}));
}
function err(msg) {
  return JSON.stringify({ ok: false, error: String(msg) });
}

const bridge = {
  // v17.13.0 保留：老 SDK 的 toast 走这里
  toast: (msg) => {
    try { ipcRenderer.send('miniapp-toast', String(msg)); } catch (e) { /* noop */ }
  },

  // v17.16.0 统一入口：method -> JSON string
  invoke: (method, argsJson) => {
    let a = {};
    try { a = JSON.parse(argsJson || '{}'); } catch (e) { a = {}; }
    try {
      switch (method) {
        case 'render.setQuality':
          state.quality = a.level || 'auto';
          return ok({ level: state.quality, platform: 'desktop' });
        case 'render.getQuality':
          return ok({ level: state.quality });
        case 'render.setHardwareAcceleration':
          // Electron 浏览器窗口硬件加速由主进程 app 级开关控制，运行时仅回报
          return ok({ enabled: a.enabled !== false, note: 'desktop 由 GPU 进程管理' });
        case 'render.setFrameRate':
          state.targetFps = Number(a.fps) || 60;
          return ok({ fps: state.targetFps, note: 'desktop 跟随显示器刷新率' });
        case 'render.capabilities':
          return ok({
            dpr: (typeof window !== 'undefined' && window.devicePixelRatio) || 1,
            webview: 'electron',
            platform: 'desktop',
            native: true,
            quality: state.quality,
            engineVersion: 'VS-Render/1.0-desktop'
          });
        case 'render.preload':
        case 'render.prerender':
          return ok({ handledBy: 'web' }); // <link rel=preload> 由 SDK 注入
        case 'render.setDarkMode':
          // 通过 IPC 通知主进程切换 BrowserWindow 主题源（若主进程实现该 handler）
          try { ipcRenderer.send('miniapp-set-theme', a.mode || 'auto'); } catch (e) { /* noop */ }
          return ok({ mode: a.mode || 'auto' });
        case 'render.setTextScale':
          return ok({ scale: a.scale || 1, note: 'desktop 由 SDK 调整根字号' });
        case 'perf.metrics':
        case 'perf.monitor':
        case 'perf.report':
        case 'net.connect':
          // 由 SDK / 服务端处理，桌面侧确认透传
          return ok({ passthrough: true, method });
        default:
          return err('unknown method: ' + method);
      }
    } catch (e) {
      return err(e && e.message ? e.message : String(e));
    }
  }
};

contextBridge.exposeInMainWorld('VSBridge', bridge);
