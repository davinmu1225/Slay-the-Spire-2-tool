/**
 * 卡牌「模板／圖像比對」：以縮小灰階 + 歸一化互相關（NCC）估計與哪張牌圖最像。
 * 適合：畫面已切出單卡區域（或固定網格一格），與預先準備的立繪／裁切小圖比對。
 * 限制：光照／縮放／特效與 OCR 不同，需維護模板；大量候選時較慢，建議先依職業／費用縮小候選集。
 */

export type TemplateCandidate = {
  id: string; // 例如 card slug 或自訂鍵
  /** 立繪或裁切 PNG 的 URL（同源、public、或 sts2tools 等需 CORS 允許） */
  src: string;
};

export type TemplateMatchResult = {
  bestId: string | null; // 最高分模板 id，低於門檻則 null
  score: number; // 0～1 近似相關係數（內部 NCC 映射）
  scores: Record<string, number>; // 各 id 分數（除錯用）
};

const DEFAULT_COMPARE_W = 48; // 比對寬 // 像素
const DEFAULT_COMPARE_H = 72; // 比對高（固定框，兩圖皆拉伸至此再比）// 與寬成牌面比例

/** 載入 data URL 或 http(s) 為 Image */
function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image(); // 建立圖片
    img.crossOrigin = 'anonymous'; // 嘗試跨域讀像素（伺服器需 CORS）
    img.onload = () => resolve(img); // 完成
    img.onerror = () => reject(new Error(`圖片載入失敗: ${src.slice(0, 80)}`)); // 失敗
    img.src = src; // 觸發載入
  });
}

/** 將 Image 畫到指定寬高，取得 ImageData（RGBA） */
function drawToImageData(img: HTMLImageElement, w: number, h: number): ImageData {
  const canvas = document.createElement('canvas'); // 離屏
  canvas.width = w; // 寬
  canvas.height = h; // 高
  const ctx = canvas.getContext('2d'); // 2D
  if (!ctx) throw new Error('無法取得 canvas 2d'); // 極少
  ctx.imageSmoothingEnabled = true; // 平滑縮放
  ctx.imageSmoothingQuality = 'low'; // 比對用低品質即可
  ctx.drawImage(img, 0, 0, w, h); // 繪製
  return ctx.getImageData(0, 0, w, h); // 讀像素
}

/** RGBA → 灰階 Float32Array [0,1] */
function rgbaToGray01(data: ImageData): Float32Array {
  const { data: d, width, height } = data; // 像素
  const n = width * height; // 像素數
  const g = new Float32Array(n); // 輸出
  for (let i = 0, p = 0; i < n; i += 1, p += 4) {
    g[i] = (0.299 * d[p] + 0.587 * d[p + 1] + 0.114 * d[p + 2]) / 255; // 標準加權
  }
  return g; // 灰階
}

/** 零均值單位變異：ZNCC 用 */
function zeroMeanUnitVar(a: Float32Array): { z: Float32Array; mean: number; invStd: number } {
  let mean = 0; // 平均
  for (let i = 0; i < a.length; i += 1) mean += a[i]; // 加總
  mean /= a.length; // 均值
  let v = 0; // 變異數
  const z = new Float32Array(a.length); // 零均值
  for (let i = 0; i < a.length; i += 1) {
    const t = a[i] - mean; // 離差
    z[i] = t; // 存
    v += t * t; // 平方和
  }
  const std = Math.sqrt(v / Math.max(1, a.length - 1)) || 1e-6; // 標準差防 0
  const invStd = 1 / std; // 反標準差
  for (let i = 0; i < z.length; i += 1) z[i] *= invStd; // 單位化
  return { z, mean, invStd }; // 回傳（mean/invStd 除錯用）
}

/** 兩張同長度零均值單位向量之內積即 NCC，落在約 [-1,1] */
function normalizedCrossCorrelation(za: Float32Array, zb: Float32Array): number {
  if (za.length !== zb.length) return -1; // 長度不同無法比
  let s = 0; // 內積
  for (let i = 0; i < za.length; i += 1) s += za[i] * zb[i]; // 逐點
  return s; // 相關係數
}

/** 將圖拉伸到固定寬高（比對用，與模板同尺寸） */
function stretchToBox(img: HTMLImageElement, tw: number, th: number): ImageData {
  const w = Math.max(8, tw); // 寬
  const h = Math.max(8, th); // 高
  return drawToImageData(img, w, h); // 直接拉伸
}

/**
 * 單一裁切區與單一模板比對分數（0～1：NCC 映射）
 */
export async function compareCropToTemplate(
  cropDataUrl: string,
  templateSrc: string,
  compareW = DEFAULT_COMPARE_W,
  compareH = DEFAULT_COMPARE_H,
): Promise<number> {
  const [cropImg, tplImg] = await Promise.all([loadImage(cropDataUrl), loadImage(templateSrc)]); // 並行載入
  const cData = stretchToBox(cropImg, compareW, compareH); // 裁切→固定框
  const tData = stretchToBox(tplImg, compareW, compareH); // 模板→同框
  const cropGray = rgbaToGray01(cData); // 灰階
  const tplGray = rgbaToGray01(tData); // 灰階
  const za = zeroMeanUnitVar(cropGray).z; // 標準化
  const zb = zeroMeanUnitVar(tplGray).z; // 標準化
  const ncc = normalizedCrossCorrelation(za, zb); // NCC
  return (ncc + 1) / 2; // 映射到 [0,1]
}

/**
 * 裁切區對多張候選模板取最佳匹配。
 * @param minScore 門檻，低於則 bestId 為 null（建議 0.55～0.75 依實測調）
 */
export async function matchBestTemplate(
  cropDataUrl: string,
  candidates: TemplateCandidate[],
  options?: { compareW?: number; compareH?: number; minScore?: number },
): Promise<TemplateMatchResult> {
  const compareW = options?.compareW ?? DEFAULT_COMPARE_W; // 比對寬
  const compareH = options?.compareH ?? DEFAULT_COMPARE_H; // 比對高
  const minScore = options?.minScore ?? 0.55; // 預設門檻
  const scores: Record<string, number> = {}; // 分數表
  let bestId: string | null = null; // 最佳 id
  let best = -1; // 最佳分
  for (const c of candidates) {
    try {
      const s = await compareCropToTemplate(cropDataUrl, c.src, compareW, compareH); // 逐一比對
      scores[c.id] = s; // 記錄
      if (s > best) {
        best = s; // 更新最佳
        bestId = c.id; // 更新 id
      }
    } catch {
      scores[c.id] = -1; // 載入失敗
    }
  }
  if (bestId !== null && best < minScore) bestId = null; // 門檻過濾
  return { bestId, score: best, scores }; // 回傳
}

/**
 * 從整張截圖 data URL 依「像素矩形」裁切出一格再比對（方便與網格 OCR 同座標）。
 */
export async function cropDataUrlToRegion(
  fullDataUrl: string,
  rect: { x: number; y: number; w: number; h: number },
): Promise<string> {
  const img = await loadImage(fullDataUrl); // 大圖
  const canvas = document.createElement('canvas'); // 離屏
  canvas.width = Math.max(1, Math.floor(rect.w)); // 寬
  canvas.height = Math.max(1, Math.floor(rect.h)); // 高
  const ctx = canvas.getContext('2d'); // 2D
  if (!ctx) throw new Error('無法取得畫布'); // 失敗
  ctx.drawImage(
    img,
    rect.x,
    rect.y,
    rect.w,
    rect.h,
    0,
    0,
    canvas.width,
    canvas.height,
  ); // 裁切
  return canvas.toDataURL('image/png'); // data URL
}

/**
 * 從圖鑑列建候選（用 sts2tools portrait；需目標站允許 CORS，否則改放 public 本機圖）
 */
export function catalogRowsToTemplateCandidates(
  rows: ReadonlyArray<{ slug: string; portrait?: string }>,
): TemplateCandidate[] {
  const out: TemplateCandidate[] = []; // 輸出
  for (const r of rows) {
    const src = (r.portrait || '').trim(); // 網址
    if (!src) continue; // 無圖略過
    out.push({ id: r.slug, src }); // slug 當 id
  }
  return out; // 候選列表
}
