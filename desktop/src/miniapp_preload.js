'use strict';
/* 小程序运行窗口 preload：注入原生桥 VSBridge，供 SDK 的 VS.toast 调用 */
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('VSBridge', {
  toast: (msg) => console.log('[VS] ' + msg)
});
