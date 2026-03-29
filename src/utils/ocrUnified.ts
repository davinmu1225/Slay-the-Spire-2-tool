import {
  extractMultiCardStructuredWithGemini,
  extractTextWithGemini,
  isGeminiOcrConfigured,
} from './geminiOcr'; // Gemini 視覺 OCR 與多卡 JSON
import { sanitizeOcrText } from './ocrMatch'; // 去雜訊行、修常見誤字
import {
  extractTextWithRapidOcrProxy,
  isRapidOcrProxyEnabled,
  runRapidOcrOnDataUrlGrid,
} from './rapidOcr'; // 後端 RapidOCR（Python ONNX）
import {
  imageLooksLikeSingleRowThreeCards,
  imageLooksLikeWideMultiCardCrop,
  mergeOcrPassages,
  runOcrOnDataUrl,
  runOcrOnDataUrlGrid,
} from './ocrTesseract'; // 本地 Tesseract、網格與寬圖判斷

/** 整張圖：優先 Rapid（若啟用），失敗則 Tesseract */
async function runLocalFullImageOcr(dataUrl: string): Promise<string> {
  if (isRapidOcrProxyEnabled()) {
    try {
      const t = await extractTextWithRapidOcrProxy(dataUrl); // 後端 RapidOCR
      if (t.trim()) return t.trim(); // 有字即用
    } catch {
      // 後端未開或 Python 缺失時改走 Tesseract
    }
  }
  return runOcrOnDataUrl(dataUrl); // 本機 Tesseract 多策略
}

/** 網格：優先 Rapid 逐格，失敗則 Tesseract 逐格 */
async function runLocalGridOcr(dataUrl: string, rows: number, cols: number) {
  if (isRapidOcrProxyEnabled()) {
    try {
      return await runRapidOcrOnDataUrlGrid(dataUrl, { rows, cols }); // 後端逐格
    } catch {
      // fallback
    }
  }
  return runOcrOnDataUrlGrid(dataUrl, { rows, cols }); // 本機 Tesseract
}

/**
 * 整張截圖：優先 Gemini 抽字，再併入本機讀字（Rapid 或 Tesseract），最後去重成行。
 * 無 API 金鑰時為 Rapid（若啟用）或純 Tesseract。
 */
export async function runUnifiedFullImageOcr(dataUrl: string): Promise<string> {
  const blocks: string[] = []; // 各來源文字塊
  if (isGeminiOcrConfigured()) {
    try {
      const g = await extractTextWithGemini(dataUrl); // 雲端辨識
      if (g.trim()) blocks.push(g.trim()); // 有內容才加入
    } catch {
      // Gemini 失敗時略過，改靠本機
    }
  }
  const local = await runLocalFullImageOcr(dataUrl); // Rapid 或 Tesseract
  if (local.trim()) blocks.push(local.trim()); // 併入本機
  return sanitizeOcrText(mergeOcrPassages(blocks)); // 去重後清 al／修 损→点
}

export { isGeminiOcrConfigured }; // 給 UI 顯示「已啟用雲端 OCR」
export { isRapidOcrProxyEnabled }; // 給 UI 顯示 RapidOCR 後端

/** 一鍵辨識：寬圖＋有 API 時優先 Gemini 自動分卡（與截圖尺寸無關）；否則本機網格 */
export type SmartUnifiedOcrResult =
  | { mode: 'grid'; cells: string[]; displayText: string }
  | { mode: 'full'; displayText: string };

/**
 * 僅依 Gemini 視覺分卡，不切固定像素格；截圖放大縮小、三張或十張皆可。
 */
export async function runUnifiedGeminiVisionCards(dataUrl: string): Promise<GridUnifiedResult> {
  if (!isGeminiOcrConfigured()) {
    throw new Error('此功能需要設定 GEMINI_API_KEY（環境變數）'); // 明確提示
  }
  const { cards } = await extractMultiCardStructuredWithGemini(dataUrl); // 雲端 JSON 分卡
  const cleaned = cards.map((c) => sanitizeOcrText(c)).filter((c) => c.length > 0); // 清雜訊、去空
  const displayText = cleaned.map((t, i) => `[卡 ${i + 1}]\n${t}`).join('\n\n'); // 與網格區塊顯示一致
  return { cells: cleaned, displayText }; // 供 matchOcrPerCellTexts
}

/**
 * 單一入口：有 GEMINI_API_KEY 時**一律先**雲端分卡（不限寬圖／截圖大小）；
 * 無結果或無 API 時改本機（寬圖 2×5 網格，其餘整張合併）。
 */
export async function runUnifiedOneClickOcr(dataUrl: string): Promise<SmartUnifiedOcrResult> {
  if (isGeminiOcrConfigured()) {
    try {
      const { cells, displayText } = await runUnifiedGeminiVisionCards(dataUrl); // 雲端 JSON 分卡
      if (cells.length > 0) {
        return { mode: 'grid', cells, displayText }; // 至少辨識到一張卡
      }
    } catch {
      // API 失敗改走本機
    }
  }
  const row3 = await imageLooksLikeSingleRowThreeCards(dataUrl); // 單排三張（勿誤用 2×5）
  if (row3) {
    const { cells, displayText } = await runUnifiedGrid1x3(dataUrl); // 1×3 網格
    return { mode: 'grid', cells, displayText }; // 分格比對
  }
  const wide = await imageLooksLikeWideMultiCardCrop(dataUrl); // 是否像兩排十張裁切
  if (wide) {
    const { cells, displayText } = await runUnifiedGrid2x5(dataUrl); // 2×5：Rapid 或 Tesseract＋可選 Gemini 補字
    return { mode: 'grid', cells, displayText }; // 分格比對
  }
  const displayText = await runUnifiedFullImageOcr(dataUrl); // 單卡直向／非寬圖大畫面
  return { mode: 'full', displayText }; // 全文比對
}

/** @deprecated 與 runUnifiedOneClickOcr 相同，保留舊名相容 */
export async function runUnifiedSmartOcr(dataUrl: string): Promise<SmartUnifiedOcrResult> {
  return runUnifiedOneClickOcr(dataUrl); // 轉發一鍵管線
}

/** 任意列欄網格結果（與 2×5 同形，方便共用 UI） */
export type GridUnifiedResult = {
  cells: string[]; // 含可選第一格為 Gemini 全圖文字
  displayText: string; // textarea 用
};

/** @deprecated 請改用 GridUnifiedResult */
export type Grid2x5UnifiedResult = GridUnifiedResult;

/**
 * 通用 rows×cols：逐格 Tesseract +（若有金鑰）整圖 Gemini 補牌名／敘述。
 */
export async function runUnifiedGrid(dataUrl: string, rows: number, cols: number): Promise<GridUnifiedResult> {
  const { cells, displayText } = await runLocalGridOcr(dataUrl, rows, cols); // Rapid 或 Tesseract 網格
  if (!isGeminiOcrConfigured()) {
    return { cells, displayText }; // 無金鑰維持原行為
  }
  try {
    const g = await extractTextWithGemini(dataUrl); // 全圖再抽一次
    if (!g.trim()) return { cells, displayText }; // 空則不變
    const mergedCells = [sanitizeOcrText(g.trim()), ...cells.map((c) => sanitizeOcrText(c))]; // 各塊清雜訊
    const mergedDisplay = sanitizeOcrText(`[Gemini 全圖]\n${g.trim()}\n\n${displayText}`); // 顯示區
    return { cells: mergedCells, displayText: mergedDisplay }; // 回傳
  } catch {
    return { cells, displayText }; // API 失敗退回純網格
  }
}

/** 一排三張（選卡／獎勵常見）；勿用 2×5 切格。 */
export async function runUnifiedGrid1x3(dataUrl: string): Promise<GridUnifiedResult> {
  return runUnifiedGrid(dataUrl, 1, 3); // 1 列 3 欄
}

/**
 * 2×5 網格：兩排各五張手牌／大選卡畫面。
 */
export async function runUnifiedGrid2x5(dataUrl: string): Promise<GridUnifiedResult> {
  return runUnifiedGrid(dataUrl, 2, 5); // 2 列 5 欄
}
