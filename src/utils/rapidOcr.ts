/**
 * 透過 start:proxy 的 /api/rapid-ocr 呼叫本機 Python RapidOCR（與 Tesseract 二擇一為「本機讀字」主力）
 */
import type { GridOcrOptions, GridOcrResult } from './ocrTesseract'; // 與網格 OCR 結果型別一致

/** 是否啟用後端 RapidOCR（須 Vite 建置時設為 true，且伺服器已裝 Python rapidocr-onnxruntime） */
export function isRapidOcrProxyEnabled(): boolean {
  return import.meta.env.VITE_USE_RAPIDOCR_PROXY === 'true'; // 與 .env 同步
}

/** 與 gemini 代理同源；空字串表示與前端同源 */
function getProxyBaseUrl(): string {
  return (import.meta.env.VITE_GEMINI_PROXY_URL || '').trim().replace(/\/$/, ''); // 去掉結尾斜線
}

/** POST /api/rapid-ocr */
async function rapidOcrPost(body: { mimeType: string; base64: string }): Promise<{ text: string }> {
  const base = getProxyBaseUrl(); // 代理根
  const url = `${base}/api/rapid-ocr`; // 固定路徑
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }; // JSON
  const sec = (import.meta.env.VITE_GEMINI_PROXY_SECRET || '').trim(); // 與 Gemini 代理共用密鑰
  if (sec) headers['x-gemini-proxy-secret'] = sec; // 有設才帶
  const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) }); // 送出
  if (!r.ok) {
    const t = await r.text(); // 錯誤本文
    throw new Error(`RapidOCR 辨識服務錯誤（${r.status}）：${t.slice(0, 240)}`); // 丟給上層 fallback
  }
  return r.json() as Promise<{ text: string }>; // 解析 JSON
}

/** 單張 data URL → 後端辨識 → 合併行文字 */
export async function extractTextWithRapidOcrProxy(dataUrl: string): Promise<string> {
  const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/); // 拆 data URL
  if (!m) throw new Error('需為 data URL'); // 不支援 blob url
  const mimeType = m[1].split(';')[0] || 'image/png'; // 純 mime
  const base64 = m[2]; // base64 本體
  const j = await rapidOcrPost({ mimeType, base64 }); // 請求後端
  return (j.text || '').trim(); // 回傳字串
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image(); // 建立圖片
    img.onload = () => resolve(img); // 成功
    img.onerror = () => reject(new Error('圖片載入失敗')); // 失敗
    img.src = dataUrl; // 觸發載入
  });
}

/**
 * 與 runOcrOnDataUrlGrid 相同切格邏輯，每格改送 RapidOCR（後端）
 */
export async function runRapidOcrOnDataUrlGrid(dataUrl: string, options: GridOcrOptions): Promise<GridOcrResult> {
  const { rows, cols } = options; // 解構
  if (rows < 1 || cols < 1) throw new Error('網格列欄數須至少為 1'); // 參數檢查
  const img = await loadImage(dataUrl); // 載入大圖
  const iw = img.naturalWidth || img.width; // 寬
  const ih = img.naturalHeight || img.height; // 高
  const cellW = Math.floor(iw / cols); // 單格寬
  const cellH = Math.floor(ih / rows); // 單格高
  if (cellW < 8 || cellH < 8) throw new Error('圖片太小無法切格'); // 防呆

  const tasks: Promise<string>[] = []; // 每格 Promise
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < cols; c += 1) {
      const canvas = document.createElement('canvas'); // 離屏
      canvas.width = cellW; // 格寬
      canvas.height = cellH; // 格高
      const ctx = canvas.getContext('2d'); // 2D
      if (!ctx) throw new Error('無法建立 canvas'); // 極少
      ctx.drawImage(img, c * cellW, r * cellH, cellW, cellH, 0, 0, cellW, cellH); // 裁切
      const slice = canvas.toDataURL('image/png'); // PNG 給後端
      tasks.push(extractTextWithRapidOcrProxy(slice)); // 併發請求
    }
  }
  const rawCells = await Promise.all(tasks); // 等全部格完成
  const cells = rawCells.map((t) => t.trim()); // trim 每格
  const displayParts = cells.map((trimmed, i) => {
    const r = Math.floor(i / cols); // 列索引
    const cc = i % cols; // 欄索引
    return `[格 ${r + 1}-${cc + 1}]\n${trimmed}`; // 與 Tesseract 顯示格式一致
  });
  return {
    cells, // 供比對
    displayText: displayParts.join('\n\n'), // textarea
  };
}
