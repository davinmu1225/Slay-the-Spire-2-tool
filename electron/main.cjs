const { app, BrowserWindow, ipcMain, desktopCapturer, dialog, session } = require("electron"); // Electron 主程序模組
const path = require("path"); // 路徑處理
const fs = require("fs"); // 讀取圖片檔用

/** @param {import('electron').BrowserWindow | null} win */
function createWindow() {
  const win = new BrowserWindow({
    width: 1280, // 視窗寬
    height: 820, // 視窗高
    minWidth: 960, // 最小寬
    minHeight: 640, // 最小高
    autoHideMenuBar: true, // 隱藏選單列
    webPreferences: {
      contextIsolation: true, // 隔離上下文
      nodeIntegration: false, // 渲染程序不使用 Node
      preload: path.join(__dirname, "preload.cjs"), // 預載腳本路徑
    },
  });

  if (!app.isPackaged) {
    win.loadURL("http://localhost:3000"); // 開發模式載入 Vite 開發伺服器
  } else {
    win.loadFile(path.join(__dirname, "..", "dist", "index.html")); // 正式打包載入靜態檔
  }
  return win; // 回傳視窗實例
}

app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    if (permission === "media" || permission === "display-capture") {
      callback(true); // 允許畫面擷取與媒體權限
    } else {
      callback(false); // 其餘權限拒絕
    }
  });

  ipcMain.handle("get-desktop-sources", async () => {
    const sources = await desktopCapturer.getSources({
      types: ["window", "screen"], // 視窗與整個螢幕
      thumbnailSize: { width: 320, height: 180 }, // 縮圖供選擇器顯示
    });
    return sources.map((s) => ({
      id: s.id, // getUserMedia 用的 source id
      name: s.name, // 顯示名稱
      thumbnailDataUrl: s.thumbnail.toDataURL(), // 縮圖 data URL
    }));
  });

  ipcMain.handle("open-image-file", async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender); // 附加到發送端視窗的對話框
    const r = await dialog.showOpenDialog(win || undefined, {
      filters: [{ name: "圖片", extensions: ["png", "jpg", "jpeg", "webp", "bmp"] }], // 圖片副檔名
      properties: ["openFile"], // 單檔
    });
    if (r.canceled || !r.filePaths[0]) return null; // 使用者取消
    const fp = r.filePaths[0]; // 選定路徑
    const ext = path.extname(fp).toLowerCase(); // 副檔名小寫
    const mime =
      ext === ".png"
        ? "image/png"
        : ext === ".jpg" || ext === ".jpeg"
          ? "image/jpeg"
          : ext === ".webp"
            ? "image/webp"
            : "image/png"; // 預設當 png
    const buf = fs.readFileSync(fp); // 讀入二進位
    return `data:${mime};base64,${buf.toString("base64")}`; // 回傳 data URL 給前端 OCR
  });

  createWindow(); // 建立主視窗

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow(); // macOS 點 dock 時重建視窗
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit(); // Windows/Linux 關閉全部視窗則退出
  }
});
