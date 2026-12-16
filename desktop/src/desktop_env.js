'use strict';
/**
 * 桌面端设备环境信号采集器（主进程专用）。
 * 采集 OS/CPU/内存/屏幕/网络/调试器等桌面信号，映射到服务端 device_security_service
 * 既有的风险 key（debugger/multi_app/proxy/emulator/inject...），与 Android 采集器分开，
 * 但产出同样结构的 signals，交给同一套 assess 引擎评估。
 */
const os = require('os');
const crypto = require('crypto');

function sha(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }

/**
 * @param {object} opts { screen: {width,height,scaleFactor}, singleInstanceLock:boolean }
 * @returns {object} signals
 */
function collect(opts = {}) {
  const cpus = os.cpus() || [];
  const model = cpus.length ? cpus[0].model : 'unknown';
  const totalMem = Math.round(os.totalmem() / 1024 / 1024 / 1024); // GB

  // MAC 地址（取第一个非内部 IPv4 网卡），做哈希，不落明文
  let mac = '';
  const ifs = os.networkInterfaces() || {};
  outer:
  for (const name of Object.keys(ifs)) {
    for (const it of (ifs[name] || [])) {
      if (it && !it.internal && it.mac && it.mac !== '00:00:00:00:00:00') {
        mac = it.mac; break outer;
      }
    }
  }

  const screen = opts.screen || {};
  // 指纹：CPU 型号 + 核数 + 内存 + 屏幕 + 平台 + MAC（全部哈希）
  const fpRaw = [model, cpus.length, totalMem, screen.width || 0, screen.height || 0,
                 screen.scaleFactor || 1, os.platform(), os.arch(), mac].join('|');
  const fingerprint = sha(fpRaw);

  // 调试器附加：Node/Chromium 以 --inspect/--remote-debugging-port 启动
  const execArgs = (process.execArgv || []).join(' ') + ' ' + (process.argv || []).join(' ');
  const debuggerAttached = /--inspect|--remote-debugging-port|--debug-brk/i.test(execArgs);

  // 代理：环境变量设置了 HTTP/HTTPS/ALL 代理
  const proxyEnv = process.env.HTTP_PROXY || process.env.HTTPS_PROXY ||
                   process.env.http_proxy || process.env.https_proxy || process.env.ALL_PROXY || '';

  // 多开：单实例锁未拿到（第二实例启动）
  const multiInstance = opts.singleInstanceLock === false;

  // 沙箱/虚拟化粗判：内存异常小或 CPU 核数异常（弱信号，仅记录）
  const sandboxLike = totalMem < 1 || cpus.length < 1;

  return {
    platform: 'desktop',
    os: os.platform(),            // win32 / linux / darwin
    os_release: os.release(),
    arch: os.arch(),
    cpu_model: model,
    cpu_cores: cpus.length,
    memory_gb: totalMem,
    screen_w: screen.width || 0,
    screen_h: screen.height || 0,
    scale_factor: screen.scaleFactor || 1,
    timezone: (Intl.DateTimeFormat().resolvedOptions().timeZone) || '',
    language: (os.locale ? os.locale() : (process.env.LANG || '')),
    fingerprint,

    // —— 映射到服务端既有风险 key（布尔）——
    debugger: debuggerAttached ? true : false,  // 中危：调试器附加
    multi_app: multiInstance ? true : false,    // 高危：多开实例
    proxy: proxyEnv ? true : false,             // 中危：代理环境
    // 桌面端不适用或暂无可靠检测手段的信号，显式 false（避免默认值误判）
    root: false,
    hook: false,
    emulator: false,
    inject: false,
    repack: false,
    mock_location: false,
    unlock: false,
    risk_app: false,
    abnormal_rom: false,
    developer_mode: false,
    vpn: false,
    sandbox_like: sandboxLike ? true : false,   // 弱信号，未纳入服务端高危 key
  };
}

module.exports = { collect };
