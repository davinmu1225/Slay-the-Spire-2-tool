/**
 * 遊戲卡牌／UI 常為「小圖 + 深底亮字 + 裝飾邊框」，直接餵 Tesseract 易只剩雜訊（如 =）。
 * 此模組先放大、灰階、必要時反相、對比拉伸、Otsu 二值化，再給 OCR。
 */

/** 載入 data URL 為 Image */
function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image(); // 圖片物件
    img.onload = () => resolve(img); // 成功
    img.onerror = () => reject(new Error('圖片載入失敗')); // 失敗
    img.src = dataUrl; // 觸發載入
  });
}

/** Otsu 自動閾值（二值化） */
function otsuThreshold(hist: number[], total: number): number {
  let sum = 0; // 灰階加權和
  for (let i = 0; i < 256; i += 1) sum += i * hist[i]; // 累加
  let sumB = 0; // 背景加權和
  let wB = 0; // 背景像素數
  let maxVar = 0; // 最大類間變異
  let threshold = 0; // 最佳閾值
  for (let t = 0; t < 256; t += 1) {
    wB += hist[t]; // 累積左側
    if (wB === 0) continue; // 略過空
    const wF = total - wB; // 前景權重
    if (wF === 0) break; // 結束
    sumB += t * hist[t]; // 背景和
    const mB = sumB / wB; // 背景平均
    const mF = (sum - sumB) / wF; // 前景平均
    const between = wB * wF * (mB - mF) * (mB - mF); // 類間變異
    if (between >= maxVar) {
      maxVar = between; // 更新最大
      threshold = t; // 記錄閾值
    }
  }
  return threshold; // 回傳
}

export type PreprocessOptions = {
  minSide?: number; // 最短邊目標像素
  invertForDarkUi?: boolean; // 是否依平均亮度做深底反相（關掉可試第二條管線）
};

/**
 * 將截圖轉成適合中文 OCR 的黑白圖（data URL）。
 */
export async function preprocessForOcr(dataUrl: string, options?: PreprocessOptions): Promise<string> {
  const minSide = options?.minSide ?? 960; // 單張小卡預設拉高短邊
  const allowInvert = options?.invertForDarkUi !== false; // 預設允許深底反相
  const img = await loadImage(dataUrl); // 原始圖
  const short = Math.min(img.width, img.height); // 短邊
  const scale = Math.min(4, Math.max(1, minSide / short)); // 最多放大 4 倍，小圖強制放大
  const w = Math.round(img.width * scale); // 輸出寬
  const h = Math.round(img.height * scale); // 輸出高
  const canvas = document.createElement('canvas'); // 畫布
  canvas.width = w; // 寬
  canvas.height = h; // 高
  const ctx = canvas.getContext('2d', { willReadFrequently: true }); // 2D，允許重複讀像素
  if (!ctx) return dataUrl; // 失敗則退回原圖
  ctx.imageSmoothingEnabled = true; // 平滑放大
  ctx.imageSmoothingQuality = 'high'; // 高品質
  ctx.drawImage(img, 0, 0, w, h); // 繪製縮放
  const imageData = ctx.getImageData(0, 0, w, h); // 像素
  const d = imageData.data; // RGBA
  const n = w * h; // 像素數
  const gray = new Float64Array(n); // 灰階暫存

  let sumL = 0; // 亮度總和
  for (let i = 0, p = 0; p < n; i += 4, p += 1) {
    const L = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; // ITU 亮度
    gray[p] = L; // 存入
    sumL += L; // 累加平均用
  }
  const meanL = sumL / n; // 平均亮度
  const darkUi = allowInvert && meanL < 130; // 偏暗視為深底亮字（略寬鬆以涵蓋紅框卡）
  for (let p = 0; p < n; p += 1) {
    gray[p] = darkUi ? 255 - gray[p] : gray[p]; // 深底則反相 → 近似黑字白底
  }

  let gmin = 255; // 最小灰階
  let gmax = 0; // 最大灰階
  for (let p = 0; p < n; p += 1) {
    if (gray[p] < gmin) gmin = gray[p]; // 更新 min
    if (gray[p] > gmax) gmax = gray[p]; // 更新 max
  }
  const range = gmax - gmin || 1; // 避免除零
  const stretched = new Uint8Array(n); // 拉伸後 0–255
  for (let p = 0; p < n; p += 1) {
    stretched[p] = Math.round(((gray[p] - gmin) / range) * 255); // 線性拉伸
  }

  const hist = new Array(256).fill(0) as number[]; // 直方圖
  for (let p = 0; p < n; p += 1) hist[stretched[p]] += 1; // 統計
  const T = otsuThreshold(hist, n); // Otsu 閾值

  for (let i = 0, p = 0; p < n; i += 4, p += 1) {
    const bw = stretched[p] > T ? 255 : 0; // 二值
    d[i] = bw; // R
    d[i + 1] = bw; // G
    d[i + 2] = bw; // B
    d[i + 3] = 255; // A
  }
  ctx.putImageData(imageData, 0, 0); // 寫回
  return canvas.toDataURL('image/png'); // 給 Tesseract 的 PNG
}
