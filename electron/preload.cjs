'use strict';

const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('gladmannDesktop', {
  isDesktopApp: true,
  platform: process.platform,
});
