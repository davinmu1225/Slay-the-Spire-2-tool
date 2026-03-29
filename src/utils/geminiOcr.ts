import {
  GoogleGenAI,
  createPartFromBase64,
  createPartFromText,
  createUserContent,
} from '@google/genai'; // 瀏覽器 bundle 會走 web 版

/** 從 Vite 注入的環境變數讀金鑰 */
function getGeminiApiKey(): string | undefined {
  const k = typeof process !== 'undefined' ? process.env.GEMINI_API_KEY : undefined; // 打包時字串化
  return k && String(k).trim() ? String(k).trim() : undefined; // 空字串視為未設定
}

/** 是否已設定 Gemini（可啟用雲端 OCR）：本機金鑰或後端代理其一即可 */
export function isGeminiOcrConfigured(): boolean {
  return !!getGeminiApiKey() || useGeminiProxy();
}

/** OCR 用模型（可在 .env.local 設 GEMINI_OCR_MODEL） */
function getGeminiOcrModel(): string {
  const m =
    typeof process !== 'undefined' && process.env.GEMINI_OCR_MODEL
      ? String(process.env.GEMINI_OCR_MODEL).trim()
      : ''; // 讀自 define
  return m || 'gemini-2.5-flash'; // 預設 Flash（2.0 已對新金鑰停用，見官方模型表）
}

/** 公開部署時改走後端代理，瀏覽器不含 GEMINI_API_KEY */
function useGeminiProxy(): boolean {
  return import.meta.env.VITE_GEMINI_USE_PROXY === 'true';
}

/** 代理根網址；空字串＝與前端同源 /api（npm run start:proxy 同埠） */
function getGeminiProxyBaseUrl(): string {
  return (import.meta.env.VITE_GEMINI_PROXY_URL || '').trim().replace(/\/$/, '');
}

/** POST 至自有伺服器，由伺服器持金鑰呼叫 Gemini */
async function geminiProxyPost<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const base = getGeminiProxyBaseUrl();
  const url = `${base}${path}`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const sec = (import.meta.env.VITE_GEMINI_PROXY_SECRET || '').trim();
  if (sec) headers['x-gemini-proxy-secret'] = sec;
  const r = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!r.ok) {
    const t = await r.text();
    throw new Error(`Gemini 辨識服務錯誤（${r.status}）：${t.slice(0, 240)}`);
  }
  return r.json() as Promise<T>;
}

/** 載入 data URL 為 Image */
function loadImageFromDataUrl(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image(); // 圖片
    img.onload = () => resolve(img); // 完成
    img.onerror = () => reject(new Error('圖片載入失敗')); // 失敗
    img.src = dataUrl; // 觸發
  });
}

/**
 * 過大截圖縮邊後轉 JPEG，降低 token 與請求體積（仍保留辨識度）。
 */
async function shrinkImageDataUrlForApi(dataUrl: string, maxSide = 1920): Promise<{ mimeType: string; base64: string }> {
  const m = dataUrl.match(/^data:([^;]+);base64,(.+)$/); // 解析 data URL
  if (!m) throw new Error('圖片格式需為 data URL'); // 不支援
  const img = await loadImageFromDataUrl(dataUrl); // 載入
  const w = img.naturalWidth || img.width; // 寬
  const h = img.naturalHeight || img.height; // 高
  if (Math.max(w, h) <= maxSide) {
    return { mimeType: m[1].split(';')[0] || 'image/png', base64: m[2] }; // 不需縮放
  }
  const scale = maxSide / Math.max(w, h); // 縮放比例
  const nw = Math.round(w * scale); // 新寬
  const nh = Math.round(h * scale); // 新高
  const canvas = document.createElement('canvas'); // 畫布
  canvas.width = nw; // 寬
  canvas.height = nh; // 高
  const ctx = canvas.getContext('2d'); // 2D
  if (!ctx) throw new Error('無法建立 canvas'); // 失敗
  ctx.imageSmoothingEnabled = true; // 平滑
  ctx.imageSmoothingQuality = 'high'; // 品質
  ctx.drawImage(img, 0, 0, nw, nh); // 繪製
  const jpeg = canvas.toDataURL('image/jpeg', 0.88); // JPEG 壓縮
  const m2 = jpeg.match(/^data:([^;]+);base64,(.+)$/); // 再解析
  if (!m2) throw new Error('輸出 JPEG 失敗'); // 異常
  return { mimeType: 'image/jpeg', base64: m2[2] }; // 回傳
}

/** 單圖：強調頂部牌名橫幅與字形精確（避免 点→损） */
const OCR_PROMPT_SINGLE = `你是遊戲畫面 OCR。只輸出圖中「所有可閱讀文字」，保持原語言（簡體／繁體／英文），不要翻譯。
【極重要】畫面最上方若有橫幅、緞帶、色條上的卡牌標題／牌名（通常 2～4 個字），必須輸出，這類文字最容易被漏讀。
左上角費用數字、中間「攻擊／技能」等類型標籤、底部效果說明都要輸出。
辨識時對細小字形要精確：例如簡體「点」不要誤成「损」；數字與標點照實抄寫。
牌名橫幅上的字必須輸出成**漢字**；不要以無意義的拉丁字母（如 al）代替中文牌名。
依由上而下、由左而右分行輸出；不要解釋、不要 markdown、不要加引號。
若完全沒有文字只輸出一行：NONE。`; // 單圖提示

/** 直向卡牌：雙圖（全圖 + 頂部裁切）強制模型看牌名區 */
const OCR_PROMPT_TALL_TWO_IMAGES = `你會收到兩張圖，是同一張「直向遊戲卡牌」截圖：
圖1＝完整卡牌；圖2＝僅裁切畫面「最上方約 40%」的區域（含牌名橫幅／緞帶與左上角費用寶石）。
請合併辨識，輸出圖中所有可讀文字，順序建議：牌名（橫幅上）→ 費用數字 → 類型標籤 → 其餘（含底部說明）。
【絕對不可遺漏】圖2裡橫幅上的卡牌名稱；那是使用者最需要的一行。
字形要精確：簡體「点」勿讀成「损」；不要翻譯、不要 markdown、不要解釋。
若完全沒有文字只輸出：NONE。`; // 雙圖提示

/**
 * 裁切原圖頂部比例後再縮圖，讓牌名橫幅在 API 裡像素夠大。
 */
async function cropTopThenShrinkForApi(
  dataUrl: string,
  ratio = 0.42,
  maxSide = 1920,
): Promise<{ mimeType: string; base64: string }> {
  const img = await loadImageFromDataUrl(dataUrl); // 原圖
  const w = img.naturalWidth || img.width; // 寬
  const h = img.naturalHeight || img.height; // 高
  const topH = Math.max(28, Math.round(h * ratio)); // 頂部高度
  const canvas = document.createElement('canvas'); // 裁切用
  canvas.width = w; // 全寬
  canvas.height = topH; // 僅上緣
  const ctx = canvas.getContext('2d'); // 2D
  if (!ctx) throw new Error('無法建立 canvas'); // 失敗
  ctx.drawImage(img, 0, 0, w, topH, 0, 0, w, topH); // 複製頂部
  const topDataUrl = canvas.toDataURL('image/png'); // PNG 保留橫幅邊緣
  return shrinkImageDataUrlForApi(topDataUrl, maxSide); // 再縮邊符合 API
}

/**
 * 使用 Gemini 多模態從截圖抽出純文字（需 GEMINI_API_KEY）。
 * 直向單卡會同一請求送「全圖 + 頂部裁切」雙圖，降低漏讀牌名。
 */
export async function extractTextWithGemini(dataUrl: string): Promise<string> {
  if (useGeminiProxy()) {
    const img = await loadImageFromDataUrl(dataUrl);
    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    const isTallCard = h >= w * 1.04 && w >= 32 && h >= 64;
    if (isTallCard) {
      const full = await shrinkImageDataUrlForApi(dataUrl);
      const top = await cropTopThenShrinkForApi(dataUrl, 0.42);
      const data = await geminiProxyPost<{ text?: string }>('/api/gemini/extract-text', {
        mode: 'tall',
        full: { mimeType: full.mimeType, base64: full.base64 },
        top: { mimeType: top.mimeType, base64: top.base64 },
      });
      const raw = (data.text || '').trim();
      if (!raw || raw === 'NONE') return '';
      return raw;
    }
    const { mimeType, base64 } = await shrinkImageDataUrlForApi(dataUrl);
    const data = await geminiProxyPost<{ text?: string }>('/api/gemini/extract-text', {
      mode: 'single',
      mimeType,
      base64,
    });
    const raw = (data.text || '').trim();
    if (!raw || raw === 'NONE') return '';
    return raw;
  }

  const apiKey = getGeminiApiKey(); // 取金鑰
  if (!apiKey) throw new Error('未設定 GEMINI_API_KEY'); // 無法呼叫
  const ai = new GoogleGenAI({ apiKey }); // 建立客戶端
  const model = getGeminiOcrModel(); // 模型 id

  const img = await loadImageFromDataUrl(dataUrl); // 判斷比例
  const w = img.naturalWidth || img.width; // 寬
  const h = img.naturalHeight || img.height; // 高
  const isTallCard = h >= w * 1.04 && w >= 32 && h >= 64; // 與本機直向單卡 heuristic 對齊

  let response; // API 回應
  if (isTallCard) {
    const full = await shrinkImageDataUrlForApi(dataUrl); // 全圖縮圖
    const top = await cropTopThenShrinkForApi(dataUrl, 0.42); // 頂部裁切再縮圖
    response = await ai.models.generateContent({
      model, // 模型
      contents: createUserContent([
        createPartFromText(OCR_PROMPT_TALL_TWO_IMAGES), // 雙圖指令放前
        createPartFromBase64(full.base64, full.mimeType), // 圖1 全卡
        createPartFromBase64(top.base64, top.mimeType), // 圖2 頂部放大語意
      ]),
    }); // 單次請求兩張圖
  } else {
    const { mimeType, base64 } = await shrinkImageDataUrlForApi(dataUrl); // 單圖縮圖
    response = await ai.models.generateContent({
      model, // 模型
      contents: createUserContent([
        createPartFromBase64(base64, mimeType), // 圖
        createPartFromText(OCR_PROMPT_SINGLE), // 單圖指令
      ]),
    }); // 單圖
  }

  const raw = response.text?.trim() ?? ''; // 模型回覆
  if (!raw || raw === 'NONE') return ''; // 無字或標記無字
  return raw; // 給下游合併／比對
}

/** 多卡 JSON 輸出 schema（與 API 約定 cards 字串陣列） */
const MULTI_CARD_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    cards: {
      type: 'array',
      items: { type: 'string' },
      description: 'Each string is all readable text on one game card (cost, name, type, effect). Newlines allowed inside a string.', // 每張牌一段字串
    },
  },
  required: ['cards'],
} as const;

/** 多卡分卡辨識：不依賴固定像素切格，截圖縮放無妨 */
const OCR_PROMPT_MULTI_CARD_JSON = `你是殺戮尖塔風格卡牌遊戲截圖辨識。截圖解析度與裁切範圍每次可能不同。
請自行判斷畫面中有幾張「完整或大致完整」的卡牌，依閱讀順序：由左而右，若有多列則由上而下。
只輸出規定的 JSON，不要 markdown、不要註解。
規則：
- 每張卡一個字串：含左上角費用數字、橫幅牌名、類型標籤（如攻擊/技能/能力）、底部效果全文；保持遊戲內原文語言（多為簡體）。
- 牌內若需換行可在字串內使用換行。
- 能量球圖示可寫成「[能量×2]」或「2能量」。
- 牌名必須是漢字，不要用無意義拉丁字母代替。
- 若畫面中沒有可辨識卡牌，cards 為空陣列。`; // 多卡結構化提示

/**
 * 從回覆文字解析 ```json 包圍或純 JSON 的 { cards: string[] }
 */
function parseMultiCardJsonResponse(raw: string): string[] {
  let t = raw.trim(); // 去空白
  const fence = t.match(/^```(?:json)?\s*([\s\S]*?)```$/im); // 允許 markdown 围栏
  if (fence) t = fence[1].trim(); // 取围栏内
  try {
    const obj = JSON.parse(t) as { cards?: unknown }; // 解析
    if (!Array.isArray(obj.cards)) return []; // 缺欄
    return obj.cards.filter((x): x is string => typeof x === 'string').map((s) => s.trim()); // 只保留字串
  } catch {
    return []; // 解析失敗
  }
}

export type GeminiMultiCardExtractResult = {
  cards: string[]; // 每張牌一段文字
};

/**
 * 用 Gemini 視覺自動分卡並抽字（**不依賴** 1×3／2×5 像素切格），適合截圖大小不固定。
 * 需 GEMINI_API_KEY；建議與 responseJsonSchema 一併使用以穩定輸出。
 */
export async function extractMultiCardStructuredWithGemini(dataUrl: string): Promise<GeminiMultiCardExtractResult> {
  if (useGeminiProxy()) {
    const { mimeType, base64 } = await shrinkImageDataUrlForApi(dataUrl);
    const data = await geminiProxyPost<{ cards?: string[] }>('/api/gemini/multicard', { mimeType, base64 });
    return { cards: Array.isArray(data.cards) ? data.cards : [] };
  }

  const apiKey = getGeminiApiKey(); // 取金鑰
  if (!apiKey) throw new Error('未設定 GEMINI_API_KEY'); // 無法呼叫
  const ai = new GoogleGenAI({ apiKey }); // 客戶端
  const model = getGeminiOcrModel(); // 模型
  const { mimeType, base64 } = await shrinkImageDataUrlForApi(dataUrl); // 縮圖減 token
  const userParts = [
    createPartFromText(OCR_PROMPT_MULTI_CARD_JSON), // 指令在前
    createPartFromBase64(base64, mimeType), // 圖
  ]; // 共用內容

  let response; // 第一次或重試回應
  try {
    response = await ai.models.generateContent({
      model, // 模型
      contents: createUserContent(userParts),
      config: {
        responseMimeType: 'application/json', // 強制 JSON
        responseJsonSchema: MULTI_CARD_RESPONSE_JSON_SCHEMA, // 結構化（部分模型不支援則重試）
        temperature: 0.2, // 略降隨機利於 OCR
      },
    }); // 優先走 schema
  } catch {
    response = await ai.models.generateContent({
      model, // 模型
      contents: createUserContent([
        createPartFromText(`${OCR_PROMPT_MULTI_CARD_JSON}\n【輸出】僅一個 JSON 物件，鍵名 cards，值為字串陣列。`), // 無 schema 時加嚴
        createPartFromBase64(base64, mimeType), // 圖
      ]),
      config: {
        responseMimeType: 'application/json', // 仍要 JSON
        temperature: 0.2, // 略降隨機
      },
    }); // 後備請求
  }

  const raw = response.text?.trim() ?? ''; // 模型回覆
  const cards = parseMultiCardJsonResponse(raw); // 解析 cards
  return { cards }; // 回傳
}
