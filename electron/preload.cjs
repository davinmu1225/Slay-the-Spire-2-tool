const { contextBridge, ipcRenderer } = require("electron"); // 預載腳本：安全橋接主程序能力

contextBridge.exposeInMainWorld("liupaiElectron", {
  getDesktopSources: () => ipcRenderer.invoke("get-desktop-sources"), // 取得可擷取的視窗／螢幕清單
  openImageFile: () => ipcRenderer.invoke("open-image-file"), // 開啟檔案選擇並回傳 data URL
}); // 暴露給渲染程序的 API 結束
