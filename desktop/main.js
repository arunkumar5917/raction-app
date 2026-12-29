"use strict";
const { app, BrowserWindow, Menu, dialog, shell } = require("electron");
const path = require("node:path");
const { startServer } = require("./server");

const APP_NAME = "Ration Store";
app.setName(APP_NAME);

let mainWindow = null;
let backend = null;
let quitting = false;

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(bootstrap).catch(handleStartupError);

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0 && backend) createWindow();
  });

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("before-quit", () => {
    quitting = true;
    if (backend) {
      backend.close();
      backend = null;
    }
  });
}

async function bootstrap() {
  const dataDir =
    process.env.RATION_DATA_DIR || path.join(app.getPath("userData"), "data");
  const port = Number.parseInt(process.env.RATION_PORT || "8000", 10);
  const host = process.env.RATION_HOST || "127.0.0.1";

  backend = await startServer({
    webRoot: app.getAppPath(),
    dataDir,
    port: Number.isFinite(port) ? port : 8000,
    host,
    version: app.getVersion(),
  });

  console.log(`Ration Store desktop backend: ${backend.url}`);
  console.log(`SQLite database: ${backend.dbPath}`);

  buildMenu();
  createWindow();
}

function handleStartupError(error) {
  console.error(error);
  dialog.showErrorBox(
    "Ration Store could not start",
    `The local database or server could not be started.\n\n${error?.message || error}`,
  );
  app.quit();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 620,
    title: APP_NAME,
    backgroundColor: "#f4f7f5",
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.once("ready-to-show", () => {
    if (mainWindow) mainWindow.show();
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  const appOrigin = backend.url;
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    return { action: "deny" };
  });
  mainWindow.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(appOrigin)) {
      event.preventDefault();
      if (/^https?:\/\//i.test(url)) shell.openExternal(url).catch(() => {});
    }
  });
  mainWindow.webContents.on("will-attach-webview", (event) => event.preventDefault());

  mainWindow.loadURL(appOrigin).catch((error) => {
    if (!quitting) handleStartupError(error);
  });
}

function buildMenu() {
  const isMac = process.platform === "darwin";
  const template = [
    ...(isMac
      ? [
          {
            label: APP_NAME,
            submenu: [
              { label: `About ${APP_NAME}`, click: showAbout },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          },
        ]
      : []),
    {
      label: "File",
      submenu: [
        { label: "Export Backup (in app)", click: () => runInApp("backupBtn") },
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "togglefullscreen" },
        ...(app.isPackaged ? [] : [{ role: "toggleDevTools" }]),
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [{ label: `About ${APP_NAME}`, click: showAbout }],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function runInApp(elementId) {
  if (!mainWindow) return;
  mainWindow.webContents
    .executeJavaScript(`document.getElementById(${JSON.stringify(elementId)})?.click()`)
    .catch(() => {});
}

function showAbout() {
  const details = [
    `${APP_NAME} ${app.getVersion()}`,
    "Stock Management System — Desktop",
    "",
    "Works fully offline. All data is saved in a local SQLite database:",
    backend ? backend.dbPath : "",
    "",
    "Use Export Backup regularly to keep an extra copy of your data.",
  ].join("\n");
  dialog.showMessageBox(mainWindow, {
    type: "info",
    title: `About ${APP_NAME}`,
    message: APP_NAME,
    detail: details,
    buttons: ["OK"],
  });
}
