'use strict';

const { app, BrowserWindow, dialog, Menu } = require('electron');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

let mainWindow = null;
let serverProc = null;
let serverPort = 3450;

function findFreePort(preferred) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', () => {
      const fallback = net.createServer();
      fallback.unref();
      fallback.listen(0, '127.0.0.1', () => {
        const addr = fallback.address();
        const port = typeof addr === 'object' && addr ? addr.port : preferred + 1;
        fallback.close(() => resolve(port));
      });
    });
    srv.listen(preferred, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : preferred;
      srv.close(() => resolve(port));
    });
  });
}

function waitForServer(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const probe = () => {
      const req = http.get(`http://127.0.0.1:${port}/api/health`, (res) => {
        res.resume();
        if (res.statusCode && res.statusCode < 500) {
          resolve();
        } else if (Date.now() < deadline) {
          setTimeout(probe, 250);
        } else {
          reject(new Error(`Server responded with HTTP ${res.statusCode}`));
        }
      });
      req.on('error', () => {
        if (Date.now() < deadline) {
          setTimeout(probe, 250);
        } else {
          reject(new Error('Timed out waiting for Gladmann HMS backend service.'));
        }
      });
    };
    probe();
  });
}

function startBackendServer(port) {
  const appRoot = app.getAppPath();
  const bundledServer = path.join(appRoot, 'dist-server', 'server.mjs');
  const distDir = path.join(appRoot, 'dist');
  const dataDir = path.join(app.getPath('userData'), 'gladmann-data');
  fs.mkdirSync(dataDir, { recursive: true });

  if (!fs.existsSync(bundledServer)) {
    throw new Error(
      `Missing bundled desktop server at ${bundledServer}. Run "npm run build && npm run build:server" before launching or packaging.`
    );
  }

  serverProc = spawn(process.execPath, [bundledServer], {
    cwd: appRoot,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      GLADMANN_DATA_DIR: dataDir,
      GLADMANN_DIST_DIR: distDir,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  serverProc.stdout.on('data', (chunk) => {
    process.stdout.write(`[HMS Backend] ${chunk}`);
  });
  serverProc.stderr.on('data', (chunk) => {
    process.stderr.write(`[HMS Backend ERR] ${chunk}`);
  });
}

function createWindow(port) {
  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 700,
    title: 'Gladmann Hotel Management System',
    backgroundColor: '#0B192C',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  mainWindow.once('ready-to-show', () => {
    if (mainWindow) {
      mainWindow.show();
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  mainWindow.loadURL(`http://127.0.0.1:${port}/`);
}

function stopBackendServer() {
  if (serverProc && !serverProc.killed) {
    try {
      serverProc.kill('SIGTERM');
    } catch {
      // ignore termination race
    }
    serverProc = null;
  }
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    try {
      serverPort = await findFreePort(3450);
      startBackendServer(serverPort);
      await waitForServer(serverPort);
      createWindow(serverPort);
    } catch (err) {
      dialog.showErrorBox(
        'Gladmann Hotel HMS — Startup Failure',
        err instanceof Error ? err.message : String(err)
      );
      stopBackendServer();
      app.quit();
    }
  });

  app.on('before-quit', () => {
    stopBackendServer();
  });

  app.on('window-all-closed', () => {
    stopBackendServer();
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
