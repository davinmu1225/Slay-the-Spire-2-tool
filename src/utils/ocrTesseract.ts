import { createWorker, PSM } from 'tesseract.js'; // 瀏覽器端 OCR 與頁面分割常數
import { preprocessForOcr } from './ocrPreprocess'; // 放大／反相／二值化，改善遊戲 UI

/** 以簡體為主（遊戲內多數簡中）；保留英文牌名／介面雜項 */
const LANGS = ['chi_sim', 'eng'] as const;

/** 辨識結果是否像失敗（僅符號、無中文等） */
function ocrLooksFailed(text: string): boolean {
  const t = text.replace(/\s+/g, ''); // 去空白
  if (t.length === 0) return true; // 空
  if (/[\u4e00-\u9fff]/.test(text)) return false; // 有中文字視為有效
  if (t.length >= 8 && /[a-zA-Z]{3,}/.test(text)) return false; // 長英文描述保留
  if (/^[=|_\-·.．。…:：]{1,6}$/.test(t)) return true; // 常見雜訊
  return t.length < 3; // 太短
}

/** CJK 字元數量（判斷是否需加強掃描） */
function countCjkChars(text: string): number {
  return (text.match(/[\u4e00-\u9fff]/g) || []).length; // 統計漢字
}

/**
 * 合併多次 OCR 段落：依「去空白小寫」鍵去重，保留較完整讀到的行。
 * 用於多種 PSM／分塊／Gemini 結果併成一份給牌名比對。
 */
export function mergeOcrPassages(parts: string[]): string {
  const seen = new Set<string>(); // 已出現過的內容鍵
  const lines: string[] = []; // 輸出行順序
  for (const block of parts) {
    for (const raw of block.split(/\r?\n/)) {
      const line = raw.trim(); // 單行 trim
      if (line.length < 2) continue; // 太短略過
      const key = line.replace(/\s+/g, '').toLowerCase(); // 去空白後小寫當去重鍵
      if (seen.has(key)) continue; // 重複行
      seen.add(key); // 記錄
      lines.push(line); // 保留
    }
  }
  return lines.join('\n'); // 合併為一段文字
}

/**
 * 單排三張（獎勵／商店常見）：若誤用 2×5 會把畫面切成 10 格 → 亂碼。
 * 與「兩排十張」以**高度**區分：單排裁切通常較矮（約一列卡的高度）。
 */
export async function imageLooksLikeSingleRowThreeCards(dataUrl: string): Promise<boolean> {
  const img = await loadImage(dataUrl); // 載入以量尺寸
  const w = img.naturalWidth || img.width; // 實際寬
  const h = img.naturalHeight || img.height; // 實際高
  if (w < 320 || h < 120) return false; // 太小不猜
  const isTallSingleCard = h >= w * 1.06 && w >= 40 && h >= 72; // 直向單卡
  if (isTallSingleCard) return false; // 不切網格
  const r = w / h; // 寬高比
  // 寬圖且高度不超過約一列卡牌區；兩排十張裁切通常 h 更大（見 wide 下限）
  return r >= 1.75 && r <= 6.0 && h >= 120 && h <= 440; // 上限與 2×5 的 h 下限錯開
}

/**
 * 寬圖、高度像「裁切過的選卡／手牌區」且非直向單卡時，整張 OCR 易橫向串行，應優先 2×5 網格。
 * 全螢幕（例如 h≥1000）不觸發，降低誤判。
 * 兩排十張區域通常比單排三張**更高**（h 至少約兩列卡）。
 */
export async function imageLooksLikeWideMultiCardCrop(dataUrl: string): Promise<boolean> {
  const img = await loadImage(dataUrl); // 載入以量尺寸
  const w = img.naturalWidth || img.width; // 實際寬
  const h = img.naturalHeight || img.height; // 實際高
  const isTallSingleCard = h >= w * 1.06 && w >= 40 && h >= 72; // 與整張單卡 heuristic 一致
  if (isTallSingleCard) return false; // 直向單卡不切網格
  const r = w / h; // 寬高比
  return r >= 1.28 && r <= 2.35 && h >= 450 && h <= 960 && w >= 320; // 兩排五張＋五張典型高度較大
}

/** data URL 載入為 HTMLImageElement */
function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image(); // 建立圖片物件
    img.onload = () => resolve(img); // 載入完成
    img.onerror = () => reject(new Error('圖片載入失敗')); // 載入失敗
    img.src = dataUrl; // 指定來源
  });
}

/** 裁切圖片區域為 PNG data URL（用於牌名橫幅／底部敘述分開辨識） */
function cropToDataUrl(img: HTMLImageElement, sx: number, sy: number, sw: number, sh: number): string {
  const canvas = document.createElement('canvas'); // 離屏畫布
  canvas.width = Math.max(1, sw); // 寬至少 1
  canvas.height = Math.max(1, sh); // 高至少 1
  const ctx = canvas.getContext('2d'); // 2D
  if (!ctx) return ''; // 失敗回空字串
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh); // 裁切繪製
  return canvas.toDataURL('image/png'); // 輸出
}

type TesseractWorker = Awaited<ReturnType<typeof createWorker>>; // worker 型別

/**
 * 單一圖區：預處理＋多管線 fallback；可指定 PSM（牌名橫幅適合 SINGLE_LINE）。
 */
async function recognizeRegionWithFallbacks(
  worker: TesseractWorker,
  sliceDataUrl: string,
  psm: PSM,
): Promise<string> {
  await worker.setParameters({
    tessedit_pageseg_mode: psm, // 依區域選分割模式
    user_defined_dpi: '300', // 解析度假設
    preserve_interword_spaces: '1', // 保留空白
  }); // 套用參數

  const run = async (src: string) => (await worker.recognize(src)).data.text; // 單次辨識

  let text = await run(await preprocessForOcr(sliceDataUrl)); // 深底反相＋Otsu
  if (ocrLooksFailed(text)) {
    const t2 = await run(await preprocessForOcr(sliceDataUrl, { invertForDarkUi: false })); // 淺底橫幅用
    if (!ocrLooksFailed(t2) || t2.trim().length > text.trim().length) text = t2; // 較佳則替換
  }
  if (ocrLooksFailed(text)) {
    const t3 = await run(sliceDataUrl); // 原圖不經二值化
    if (!ocrLooksFailed(t3) || t3.trim().length > text.trim().length) text = t3; // 較佳則替換
  }
  return text; // 此區最佳文字
}

/**
 * 直向單卡：頂部橫幅（牌名）與下半（敘述）分開 OCR，避免整張二值化吃掉淺色牌名區。
 * 網格模式下每格若為直向小卡亦會呼叫此函式。
 */
async function runOcrTallCardSplit(worker: TesseractWorker, img: HTMLImageElement): Promise<string> {
  const w = img.naturalWidth || img.width; // 寬
  const h = img.naturalHeight || img.height; // 高
  const topH = Math.max(32, Math.round(h * 0.32)); // 約上 32%：牌名灰帶
  const botY = Math.round(h * 0.5); // 從約一半以下：略過中央插圖，保留底部敘述
  const botH = h - botY; // 下半高度
  if (botH < 24) return recognizeRegionWithFallbacks(worker, cropToDataUrl(img, 0, 0, w, h), PSM.AUTO); // 太扁則退化成全圖

  const topSlice = cropToDataUrl(img, 0, 0, w, topH); // 頂部裁切
  const botSlice = cropToDataUrl(img, 0, botY, w, botH); // 底部裁切

  let topTxt = await recognizeRegionWithFallbacks(worker, topSlice, PSM.SINGLE_LINE); // 牌名多為單行
  if (ocrLooksFailed(topTxt)) {
    topTxt = await recognizeRegionWithFallbacks(worker, topSlice, PSM.SINGLE_BLOCK); // 再試整塊模式
  }
  const botTxt = await recognizeRegionWithFallbacks(worker, botSlice, PSM.AUTO); // 敘述可能多行

  const parts = [topTxt.trim(), botTxt.trim()].filter(Boolean); // 合併非空
  return parts.join('\n'); // 牌名在上、敘述在下，利於比對
}

/**
 * 2×2 象限掃描：畫面角落／區塊文字與整張 PSM 讀法不同時補洞（任意截圖用）。
 */
async function runOcrTwoByTwoQuadrants(worker: TesseractWorker, img: HTMLImageElement): Promise<string> {
  const w = img.naturalWidth || img.width; // 寬
  const h = img.naturalHeight || img.height; // 高
  const hw = Math.floor(w / 2); // 左半寬
  const hh = Math.floor(h / 2); // 上半高
  if (hw < 20 || hh < 20) return ''; // 太小不切
  const tiles = [
    cropToDataUrl(img, 0, 0, hw, hh), // 左上
    cropToDataUrl(img, hw, 0, w - hw, hh), // 右上
    cropToDataUrl(img, 0, hh, hw, h - hh), // 左下
    cropToDataUrl(img, hw, hh, w - hw, h - hh), // 右下
  ]; // 四象限 data URL
  const chunks: string[] = []; // 各塊文字
  for (const slice of tiles) {
    if (!slice) continue; // 略過空
    chunks.push(await recognizeRegionWithFallbacks(worker, slice, PSM.SINGLE_BLOCK)); // 每象限單塊辨識
  }
  return chunks.join('\n'); // 先簡單串接，再由 merge 去重
}

/**
 * 任意遊戲截圖：多種版面模式各跑一輪後合併；若仍偏空再加 2×2 象限（較慢但覆蓋較廣）。
 */
async function runOcrArbitraryScreenshot(worker: TesseractWorker, dataUrl: string, img: HTMLImageElement): Promise<string> {
  const modes = [PSM.AUTO, PSM.SPARSE_TEXT, PSM.SINGLE_BLOCK] as const; // 自動／稀疏字／單塊
  const passages: string[] = []; // 各模式輸出
  for (const psm of modes) {
    passages.push(await recognizeRegionWithFallbacks(worker, dataUrl, psm)); // 整張多管線
  }
  let merged = mergeOcrPassages(passages); // 去重合併
  const w = img.naturalWidth || img.width; // 寬
  const h = img.naturalHeight || img.height; // 高
  const compactLen = merged.replace(/\s+/g, '').length; // 有效字元量
  const weak =
    countCjkChars(merged) < 8 &&
    compactLen < 24 &&
    !/[a-zA-Z]{10,}/.test(merged); // 中文少且非英文長句則視為偏弱
  if (weak && Math.min(w, h) >= 260) {
    const quad = await runOcrTwoByTwoQuadrants(worker, img); // 補掃四象限
    merged = mergeOcrPassages([merged, quad]); // 再併一次
  }
  return merged; // 給 UI／比對
}

/**
 * 對 data URL 執行 OCR：直向單卡走頂底分切；其餘走「任意截圖」多模式＋可選象限掃描。
 */
export async function runOcrOnDataUrl(dataUrl: string): Promise<string> {
  const img = await loadImage(dataUrl); // 載入以判斷比例
  const w = img.naturalWidth || img.width; // 寬
  const h = img.naturalHeight || img.height; // 高
  const isTallCard = h >= w * 1.06 && w >= 40 && h >= 72; // 近似手機直向單卡

  const worker = await createWorker([...LANGS]); // 建立 worker
  try {
    if (isTallCard) {
      return await runOcrTallCardSplit(worker, img); // 分區讀牌名＋敘述
    }
    return await runOcrArbitraryScreenshot(worker, dataUrl, img); // 任意截圖：多 PSM＋弱則 2×2
  } finally {
    await worker.terminate(); // 釋放
  }
}

export type GridOcrOptions = {
  rows: number; // 列數（垂直幾排）
  cols: number; // 欄數（水平幾張）
};

export type GridOcrResult = {
  cells: string[]; // 每格 OCR 文字（列優先：0-0,0-1,…,1-0,…）
  displayText: string; // 給 textarea 顯示用（含格標記）
};

/**
 * 將圖切成 rows×cols 後逐格 OCR，避免橫向多欄被 Tesseract 讀成一行亂併。
 * 適用殺戮手牌／選卡畫面等規則網格。
 */
export async function runOcrOnDataUrlGrid(dataUrl: string, options: GridOcrOptions): Promise<GridOcrResult> {
  const { rows, cols } = options; // 解構網格
  if (rows < 1 || cols < 1) throw new Error('網格列欄數須至少為 1'); // 參數檢查
  const img = await loadImage(dataUrl); // 等圖載入
  const iw = img.naturalWidth || img.width; // 實際寬（避免 CSS 縮放誤差）
  const ih = img.naturalHeight || img.height; // 實際高
  const cellW = Math.floor(iw / cols); // 單格寬（像素）
  const cellH = Math.floor(ih / rows); // 單格高（像素）
  if (cellW < 8 || cellH < 8) throw new Error('圖片太小無法切格'); // 避免空畫布

  const worker = await createWorker([...LANGS]); // 同一 worker 連跑多格較省
  try {
    const cells: string[] = []; // 收集每格文字
    const displayParts: string[] = []; // 組裝顯示用

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const canvas = document.createElement('canvas'); // 離屏畫布
        canvas.width = cellW; // 與切塊同寬
        canvas.height = cellH; // 與切塊同高
        const ctx = canvas.getContext('2d'); // 2D
        if (!ctx) throw new Error('無法建立 canvas'); // 極少發生
        ctx.drawImage(img, c * cellW, r * cellH, cellW, cellH, 0, 0, cellW, cellH); // 裁切一格
        const slice = canvas.toDataURL('image/png'); // 小格原圖 data URL
        const cellImg = await loadImage(slice); // 載入成 Image 供比例判斷
        const cw = cellImg.naturalWidth || cellImg.width; // 格寬
        const ch = cellImg.naturalHeight || cellImg.height; // 格高
        // 每格多為直向卡牌：與整張單卡相同走「頂橫幅牌名＋底敘述」，避免只二值化整格漏牌名
        const isTallCell = ch >= cw * 1.04 && cw >= 24 && ch >= 40; // 近似直向卡
        const trimmed = (
          isTallCell
            ? await runOcrTallCardSplit(worker, cellImg) // 直向小卡：頂／底分開辨識
            : await recognizeRegionWithFallbacks(worker, slice, PSM.SINGLE_BLOCK) // 扁格：整塊單區
        ).trim(); // 去頭尾空白
        cells.push(trimmed); // 存入陣列
        displayParts.push(`[格 ${r + 1}-${c + 1}]\n${trimmed}`); // 人類可讀分段
      }
    }

    return {
      cells, // 原始格陣列（給比對用）
      displayText: displayParts.join('\n\n'), // 顯示在輸入框
    }; // 回傳
  } finally {
    await worker.terminate(); // 釋放
  }
}
