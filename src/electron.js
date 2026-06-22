import {
  app,
  BrowserWindow,
  clipboard,
  Menu,
  nativeImage,
  screen,
  shell,
  Tray,
} from "electron";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { copyImageToClipboard } from "./clipboard.js";
import { findLanAddress } from "./network.js";
import { findAvailablePort } from "./port.js";
import { createPhotoServer } from "./server.js";

let photoServer;
let qrWindow;
let tray;

const preferredPort = Number(process.env.PORT ?? 3939);
const currentDirectory = path.dirname(fileURLToPath(import.meta.url));
const runtimeUserDataPath = path.join(
  os.tmpdir(),
  "photo2clipboard-electron-profile",
);

app.commandLine.appendSwitch("password-store", "basic");
app.commandLine.appendSwitch("use-mock-keychain");
app.setPath("userData", runtimeUserDataPath);

function createTrayIcon() {
  const image = nativeImage.createFromPath(
    path.join(currentDirectory, "assets", "tray-icon.png"),
  );
  image.setTemplateImage(false);
  return image;
}

function createQrWindow() {
  qrWindow = new BrowserWindow({
    width: 430,
    height: 670,
    show: false,
    skipTaskbar: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    title: "Photo2Clipboard",
    backgroundColor: "#f1f4ed",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      partition: "photo2clipboard-memory",
      sandbox: true,
    },
  });

  qrWindow.removeMenu();
  qrWindow.on("close", (event) => {
    if (!app.isQuitting) {
      event.preventDefault();
      qrWindow.hide();
    }
  });
}

function positionQrWindow() {
  const trayBounds = tray.getBounds();
  const windowBounds = qrWindow.getBounds();
  const display = screen.getDisplayNearestPoint({
    x: Math.round(trayBounds.x),
    y: Math.round(trayBounds.y),
  });
  const workArea = display.workArea;

  const centeredX =
    trayBounds.x + trayBounds.width / 2 - windowBounds.width / 2;
  const x = Math.round(
    Math.min(
      Math.max(centeredX, workArea.x + 12),
      workArea.x + workArea.width - windowBounds.width - 12,
    ),
  );
  const belowTrayY = trayBounds.y + trayBounds.height + 8;
  const y = Math.round(
    Math.min(
      Math.max(belowTrayY, workArea.y + 8),
      workArea.y + workArea.height - windowBounds.height - 12,
    ),
  );

  qrWindow.setPosition(x, y, false);
}

async function ensureServer() {
  if (photoServer?.server?.listening) {
    return;
  }

  if (photoServer) {
    try {
      await photoServer.close();
    } catch (error) {
      console.error("Failed to close stale server:", error);
    }
    photoServer = undefined;
  }

  await startServer();
}

function loadQrContent() {
  return qrWindow.loadURL(`http://localhost:${photoServer.port}`);
}

async function showQrWindow() {
  try {
    await ensureServer();
  } catch (error) {
    console.error("Failed to start server for QR window:", error);
    return;
  }

  if (!qrWindow) {
    createQrWindow();
  }

  // Always reload so a stale error page (e.g. after the server stopped
  // responding) is replaced instead of being shown again.
  try {
    await loadQrContent();
  } catch (error) {
    console.error("Failed to load QR window content:", error);
  }

  positionQrWindow();
  qrWindow.show();
  qrWindow.focus();
}

async function toggleQrWindow() {
  if (qrWindow?.isVisible()) {
    qrWindow.hide();
    return;
  }

  await showQrWindow();
}

function buildTrayMenu() {
  return Menu.buildFromTemplate([
    {
      label: "QRコードを表示",
      click: showQrWindow,
    },
    {
      label: "スマホ用URLをコピー",
      click: () => {
        clipboard.writeText(photoServer.captureUrl);
      },
    },
    {
      label: "ブラウザで開く",
      click: () => {
        shell.openExternal(`http://localhost:${photoServer.port}`);
      },
    },
    { type: "separator" },
    {
      label: "終了",
      click: () => {
        app.isQuitting = true;
        app.quit();
      },
    },
  ]);
}

async function startServer() {
  const port = await findAvailablePort(preferredPort);
  const publicHost = process.env.PHOTO2CLIPBOARD_HOST ?? findLanAddress();

  photoServer = await createPhotoServer({
    clipboardWriter: copyImageToClipboard,
    publicHost,
    port,
  });
  await photoServer.listen();
}

async function main() {
  await startServer();

  app.dock?.hide();

  tray = new Tray(createTrayIcon());
  tray.setToolTip("Photo2Clipboard");
  tray.on("click", toggleQrWindow);
  tray.on("right-click", () => {
    tray.popUpContextMenu(buildTrayMenu());
  });
}

app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.quit();
});

app.on("activate", showQrWindow);

app.on("before-quit", async () => {
  app.isQuitting = true;
  if (photoServer) {
    await photoServer.close();
  }
});

app.on("window-all-closed", () => {
  // Keep the menu bar app alive after the QR window is closed.
});
