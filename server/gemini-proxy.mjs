/**
 * 生產用：靜態檔 + Gemini 代理（金鑰僅在伺服器 process.env）
 * 用法：npm run build && npm run start:proxy
 * 環境變數：GEMINI_API_KEY（必填）、GEMINI_OCR_MODEL、GEMINI_PROXY_SECRET（選填，與前端 x-gemini-proxy-secret 對齊）
 * RapidOCR：需本機 pip install rapidocr-onnxruntime，並設 VITE_USE_RAPIDOCR_PROXY=true（前端）
 */
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { config } from 'dotenv';
import express from 'express';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, createPartFromBase64, createPartFromText, createUserContent } from '@google/genai';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

config({ path: join(root, '.env.local') });
config({ path: join(root, '.env') });

const MULTI_CARD_RESPONSE_JSON_SCHEMA = {
  type: 'object',
  properties: {
    cards: { type: 'array', items: { type: 'string' } },
  },
  required: ['cards'],
};

const OCR_PROMPT_MULTI_CARD_JSON = `你是殺戮尖塔風格卡牌遊戲截圖辨識。截圖解析度與裁切範圍每次可能不同。
請自行判斷畫面中有幾張「完整或大致完整」的卡牌，依閱讀順序：由左而右，若有多列則由上而下。
只輸出規定的 JSON，不要 markdown、不要註解。
規則：
- 每張卡一個字串：含左上角費用數字、橫幅牌名、類型標籤（如攻擊/技能/能力）、底部效果全文；保持遊戲內原文語言（多為簡體）。
- 牌內若需換行可在字串內使用換行。
- 能量球圖示可寫成「[能量×2]」或「2能量」。
- 牌名必須是漢字，不要用無意義拉丁字母代替。
- 若畫面中沒有可辨識卡牌，cards 為空陣列。`;

const OCR_PROMPT_SINGLE = `你是遊戲畫面 OCR。只輸出圖中「所有可閱讀文字」，保持原語言（簡體／繁體／英文），不要翻譯。
【極重要】畫面最上方若有橫幅、緞帶、色條上的卡牌標題／牌名（通常 2～4 個字），必須輸出，這類文字最容易被漏讀。
左上角費用數字、中間「攻擊／技能」等類型標籤、底部效果說明都要輸出。
辨識時對細小字形要精確：例如簡體「点」不要誤成「损」；數字與標點照實抄寫。
牌名橫幅上的字必須輸出成**漢字**；不要以無意義的拉丁字母（如 al）代替中文牌名。
依由上而下、由左而右分行輸出；不要解釋、不要 markdown、不要加引號。
若完全沒有文字只輸出一行：NONE。`;

const OCR_PROMPT_TALL_TWO_IMAGES = `你會收到兩張圖，是同一張「直向遊戲卡牌」截圖：
圖1＝完整卡牌；圖2＝僅裁切畫面「最上方約 40%」的區域（含牌名橫幅／緞帶與左上角費用寶石）。
請合併辨識，輸出圖中所有可讀文字，順序建議：牌名（橫幅上）→ 費用數字 → 類型標籤 → 其餘（含底部說明）。
【絕對不可遺漏】圖2裡橫幅上的卡牌名稱；那是使用者最需要的一行。
字形要精確：簡體「点」勿讀成「损」；不要翻譯、不要 markdown、不要解釋。
若完全沒有文字只輸出：NONE。`;

function parseMultiCardJsonResponse(raw) {
  let t = raw.trim();
  const fence = t.match(/^```(?:json)?\s*([\s\S]*?)```$/im);
  if (fence) t = fence[1].trim();
  try {
    const obj = JSON.parse(t);
    if (!Array.isArray(obj.cards)) return [];
    return obj.cards.filter((x) => typeof x === 'string').map((s) => s.trim());
  } catch {
    return [];
  }
}

function getModel() {
  return (process.env.GEMINI_OCR_MODEL || 'gemini-2.5-flash').trim();
}

function getSecret() {
  return (process.env.GEMINI_PROXY_SECRET || '').trim();
}

function checkSecret(req, res) {
  const need = getSecret();
  if (!need) return true;
  const got = String(req.headers['x-gemini-proxy-secret'] || '').trim();
  if (got !== need) {
    res.status(403).json({ error: 'proxy secret 不符' });
    return false;
  }
  return true;
}

const app = express();
app.use(express.json({ limit: '50mb' }));

app.use((req, res, next) => {
  const origin = process.env.GEMINI_PROXY_CORS_ORIGIN || '*';
  res.setHeader('Access-Control-Allow-Origin', origin);
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-gemini-proxy-secret');
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.post('/api/gemini/multicard', async (req, res) => {
  if (!checkSecret(req, res)) return;
  const key = (process.env.GEMINI_API_KEY || '').replace(/^["']|["']$/g, '').trim();
  if (!key) return res.status(500).json({ error: '伺服器未設定 GEMINI_API_KEY' });
  const { mimeType, base64 } = req.body || {};
  if (!mimeType || !base64) return res.status(400).json({ error: '需要 mimeType、base64' });

  const ai = new GoogleGenAI({ apiKey: key });
  const model = getModel();
  const userParts = [createPartFromText(OCR_PROMPT_MULTI_CARD_JSON), createPartFromBase64(base64, mimeType)];

  try {
    let response = await ai.models.generateContent({
      model,
      contents: createUserContent(userParts),
      config: {
        responseMimeType: 'application/json',
        responseJsonSchema: MULTI_CARD_RESPONSE_JSON_SCHEMA,
        temperature: 0.2,
      },
    });
    let raw = response.text?.trim() ?? '';
    let cards = parseMultiCardJsonResponse(raw);
    if (cards.length === 0 && raw) {
      response = await ai.models.generateContent({
        model,
        contents: createUserContent([
          createPartFromText(`${OCR_PROMPT_MULTI_CARD_JSON}\n【輸出】僅一個 JSON 物件，鍵名 cards，值為字串陣列。`),
          createPartFromBase64(base64, mimeType),
        ]),
        config: { responseMimeType: 'application/json', temperature: 0.2 },
      });
      raw = response.text?.trim() ?? '';
      cards = parseMultiCardJsonResponse(raw);
    }
    return res.json({ cards });
  } catch (e) {
    return res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

app.post('/api/gemini/extract-text', async (req, res) => {
  if (!checkSecret(req, res)) return;
  const key = (process.env.GEMINI_API_KEY || '').replace(/^["']|["']$/g, '').trim();
  if (!key) return res.status(500).json({ error: '伺服器未設定 GEMINI_API_KEY' });
  const body = req.body || {};
  const ai = new GoogleGenAI({ apiKey: key });
  const model = getModel();

  try {
    let response;
    if (body.mode === 'tall' && body.full && body.top) {
      response = await ai.models.generateContent({
        model,
        contents: createUserContent([
          createPartFromText(OCR_PROMPT_TALL_TWO_IMAGES),
          createPartFromBase64(body.full.base64, body.full.mimeType),
          createPartFromBase64(body.top.base64, body.top.mimeType),
        ]),
      });
    } else if (body.mode === 'single' && body.mimeType && body.base64) {
      response = await ai.models.generateContent({
        model,
        contents: createUserContent([
          createPartFromBase64(body.base64, body.mimeType),
          createPartFromText(OCR_PROMPT_SINGLE),
        ]),
      });
    } else {
      return res.status(400).json({ error: '需要 mode=tall|single 與對應欄位' });
    }
    const raw = response.text?.trim() ?? '';
    return res.json({ text: !raw || raw === 'NONE' ? '' : raw });
  } catch (e) {
    return res.status(500).json({ error: e instanceof Error ? e.message : String(e) });
  }
});

/** 是否開放 /api/rapid-ocr（預設開；設 ENABLE_RAPIDOCR_API=false 可關） */
function isRapidOcrApiEnabled() {
  const v = String(process.env.ENABLE_RAPIDOCR_API ?? 'true')
    .trim()
    .toLowerCase(); // 正規化
  return v !== '0' && v !== 'false' && v !== 'no'; // 關閉字樣
}

/** 呼叫 Python rapid_ocr_dump.py，回傳 stdout 字串 */
function runPythonRapid(scriptPath, imagePath) {
  const attempts = [
    ['python', [scriptPath, imagePath]], // Windows / 常見
    ['py', ['-3', scriptPath, imagePath]], // Windows py launcher
  ]; // 兩種啟動方式
  let lastErr = ''; // 最後錯誤訊息
  for (const [cmd, args] of attempts) {
    const r = spawnSync(cmd, args, {
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
      windowsHide: true,
    }); // 同步執行
    if (r.status === 0 && r.stdout) return r.stdout; // 成功
    lastErr = r.stderr || (r.error && r.error.message) || `exit ${r.status}`; // 記錄失敗原因
  }
  throw new Error(`Python RapidOCR 失敗: ${String(lastErr).slice(0, 500)}`); // 丟給 HTTP 500
}

app.post('/api/rapid-ocr', (req, res) => {
  if (!checkSecret(req, res)) return; // 與 Gemini 代理同一套 secret
  if (!isRapidOcrApiEnabled()) {
    return res.status(503).json({ error: 'RapidOCR API 已停用（ENABLE_RAPIDOCR_API）' }); // 關閉時
  }
  const { mimeType, base64 } = req.body || {}; // 與 Gemini 代理相同 body 形狀
  if (!mimeType || !base64) return res.status(400).json({ error: '需要 mimeType、base64' }); // 參數檢查
  const scriptPath = join(root, 'scripts', 'rapid_ocr_dump.py'); // Python 腳本
  if (!existsSync(scriptPath)) {
    return res.status(500).json({ error: '找不到 scripts/rapid_ocr_dump.py' }); // 專案缺檔
  }
  let buf; // 圖片 buffer
  try {
    buf = Buffer.from(String(base64), 'base64'); // 解 base64
  } catch {
    return res.status(400).json({ error: 'base64 無效' }); // 解碼失敗
  }
  const ext = String(mimeType).includes('png') ? 'png' : 'jpg'; // 副檔名（RapidOCR 可吃 jpg/png）
  const tmpPath = join(tmpdir(), `rapid-${randomBytes(8).toString('hex')}.${ext}`); // 暫存檔
  try {
    writeFileSync(tmpPath, buf); // 寫入暫存
    const out = runPythonRapid(scriptPath, tmpPath); // 跑 OCR
    const j = JSON.parse(out.trim()); // 解析 JSON 行
    return res.json({ text: typeof j.text === 'string' ? j.text : '' }); // 回傳文字
  } catch (e) {
    return res.status(500).json({ error: e instanceof Error ? e.message : String(e) }); // 錯誤內容
  } finally {
    try {
      unlinkSync(tmpPath); // 刪暫存
    } catch {
      // 略過刪除失敗
    }
  }
});

const dist = join(root, 'dist');
app.use(express.static(dist));
app.get('*', (req, res) => {
  if (req.path.startsWith('/api')) return res.status(404).send('Not found');
  res.sendFile(join(dist, 'index.html'));
});

const port = Number(process.env.PORT || 8787);
app.listen(port, () => {
  console.log(`[gemini-proxy] http://localhost:${port}`);
  console.log(`[gemini-proxy] 靜態: ${dist}`);
  console.log(`[gemini-proxy] GEMINI_PROXY_SECRET: ${getSecret() ? '已啟用' : '未設（任何人可打 API，建議生產設）'}`);
  console.log(
    `[gemini-proxy] RapidOCR /api/rapid-ocr: ${isRapidOcrApiEnabled() ? '已開放（需本機 python + rapidocr-onnxruntime）' : '已停用'}`,
  ); // Rapid 狀態
});
