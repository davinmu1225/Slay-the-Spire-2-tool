/**
 * 對專案根目錄三張範例 PNG 做 OCR 煙霧測試（Gemini 分卡 + 本機 Tesseract 整張基線）
 * 用法：node ./scripts/ocr-smoke-test.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { GoogleGenAI, createPartFromBase64, createPartFromText, createUserContent } from '@google/genai';
import { createWorker } from 'tesseract.js';

const __dirname = dirname(fileURLToPath(import.meta.url)); // ESM 目錄
const root = join(__dirname, '..'); // 專案根

config({ path: join(root, '.env.local') }); // 載入金鑰
config({ path: join(root, '.env') }); // 後備

const FILES = [
  { id: '2x5-ironclad', file: '螢幕擷取畫面 2026-03-29 174437.png', expectCardsMin: 8, keywords: ['打击', '痛击'] },
  { id: 'single-strike', file: '螢幕擷取畫面 2026-03-29 175323.png', expectCardsMin: 1, keywords: ['打击'] },
  { id: '1x3-defect', file: '螢幕擷取畫面 2026-03-29 190740.png', expectCardsMin: 2, keywords: ['爪击', '迭代'] },
];

const MULTI_CARD_JSON_SCHEMA = {
  type: 'object',
  properties: {
    cards: { type: 'array', items: { type: 'string' } },
  },
  required: ['cards'],
};

const OCR_PROMPT_MULTI = `你是殺戮尖塔風格卡牌遊戲截圖辨識。截圖解析度與裁切範圍每次可能不同。
請自行判斷畫面中有幾張「完整或大致完整」的卡牌，依閱讀順序：由左而右，若有多列則由上而下。
只輸出規定的 JSON，不要 markdown、不要註解。
規則：
- 每張卡一個字串：含左上角費用數字、橫幅牌名、類型標籤（如攻擊/技能/能力）、底部效果全文；保持遊戲內原文語言（多為簡體）。
- 牌內若需換行可在字串內使用換行。
- 能量球圖示可寫成「[能量×2]」或「2能量」。
- 牌名必須是漢字，不要用無意義拉丁字母代替。
- 若畫面中沒有可辨識卡牌，cards 為空陣列。`;

function parseCardsJson(raw) {
  let t = (raw || '').trim();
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

async function geminiMultiCard(apiKey, model, pngPath) {
  const buf = readFileSync(pngPath);
  const base64 = buf.toString('base64');
  const ai = new GoogleGenAI({ apiKey });
  let response;
  try {
    response = await ai.models.generateContent({
      model,
      contents: createUserContent([
        createPartFromText(OCR_PROMPT_MULTI),
        createPartFromBase64(base64, 'image/png'),
      ]),
      config: {
        responseMimeType: 'application/json',
        responseJsonSchema: MULTI_CARD_JSON_SCHEMA,
        temperature: 0.2,
      },
    });
  } catch {
    response = await ai.models.generateContent({
      model,
      contents: createUserContent([
        createPartFromText(`${OCR_PROMPT_MULTI}\n【輸出】僅一個 JSON 物件，鍵名 cards，值為字串陣列。`),
        createPartFromBase64(base64, 'image/png'),
      ]),
      config: {
        responseMimeType: 'application/json',
        temperature: 0.2,
      },
    });
  }
  const text = response.text?.trim() ?? '';
  return parseCardsJson(text);
}

async function tesseractFull(pngPath) {
  // Node 下用單一字串語言包較穩；避免 Windows 上 chi_sim+eng 路徑亂碼
  const worker = await createWorker('chi_sim');
  try {
    const {
      data: { text },
    } = await worker.recognize(pngPath);
    return text.trim();
  } finally {
    await worker.terminate();
  }
}

async function run() {
  const rawKey = process.env.GEMINI_API_KEY;
  const apiKey = rawKey ? String(rawKey).replace(/^["']|["']$/g, '').trim() : '';
  const model = (process.env.GEMINI_OCR_MODEL || 'gemini-2.5-flash').trim(); // 與 geminiOcr 預設一致

  let failed = 0;

  for (const spec of FILES) {
    const pngPath = join(root, spec.file);
    console.log(`\n======== ${spec.id} : ${spec.file} ========`);

    if (!existsSync(pngPath)) {
      console.error(`[ERR] 找不到檔案`);
      failed += 1;
      continue;
    }

    if (apiKey) {
      try {
        const cards = await geminiMultiCard(apiKey, model, pngPath);
        console.log(`[Gemini] cards.length=${cards.length}`);
        cards.forEach((c, i) => {
          const preview = c.length > 160 ? `${c.slice(0, 160)}…` : c;
          console.log(`  [${i + 1}] ${preview.replace(/\n/g, ' ↳ ')}`);
        });
        const blob = cards.join('');
        const okCount = cards.length >= spec.expectCardsMin;
        const okKw = spec.keywords.some((k) => blob.includes(k));
        if (!okCount) {
          console.warn(`  [WARN] 期望至少 ${spec.expectCardsMin} 張，實際 ${cards.length}`);
          failed += 1;
        }
        if (!okKw) {
          console.warn(`  [WARN] 未包含預期關鍵字: ${spec.keywords.join(', ')}`);
          failed += 1;
        }
      } catch (e) {
        console.error(`[Gemini ERROR]`, e instanceof Error ? e.message : e);
        failed += 1;
      }
    } else {
      console.log('[Gemini] 略過（無 GEMINI_API_KEY）');
    }

    try {
      const text = await tesseractFull(pngPath);
      const short = text.length > 500 ? `${text.slice(0, 500)}…` : text;
      console.log(`[Tesseract 整張] len=${text.length}`);
      console.log(short.replace(/\s+/g, ' '));
    } catch (e) {
      console.error('[Tesseract ERROR]', e instanceof Error ? e.message : e);
      failed += 1;
    }
  }

  console.log(`\n=== 結束：${failed ? `有 ${failed} 項未過門檻或錯誤` : 'Gemini 門檻通過'} ===\n`);
  process.exit(failed > 0 ? 1 : 0);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
