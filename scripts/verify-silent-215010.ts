/**
 * 用「螢幕擷取畫面 2026-03-29 215010.png」驗證：Gemini 分卡 + 靜默牌名比對
 * 用法：npx tsx ./scripts/verify-silent-215010.ts
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { GoogleGenAI, createPartFromBase64, createPartFromText, createUserContent } from '@google/genai';
import { matchOcrPerCellTexts } from '../src/utils/ocrMatch';
import { normalizeName } from '../src/utils/scoring';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

config({ path: join(root, '.env.local') });

const PNG = '螢幕擷取畫面 2026-03-29 215010.png';

/** 圖上三張靜默牌：用簡體鍵比對（與 normalizeName 一致） */
const EXPECTED_KEYS = new Set(['翻越撐擊', '投擲匕首', '突然一拳'].map(normalizeName));

const SCHEMA = {
  type: 'object' as const,
  properties: {
    cards: { type: 'array' as const, items: { type: 'string' as const } },
  },
  required: ['cards'],
};

const PROMPT = `你是殺戮尖塔風格卡牌遊戲截圖辨識。截圖解析度與裁切範圍每次可能不同。
請自行判斷畫面中有幾張「完整或大致完整」的卡牌，依閱讀順序：由左而右，若有多列則由上而下。
只輸出規定的 JSON，不要 markdown、不要註解。
規則：
- 每張卡一個字串：含左上角費用數字、橫幅牌名、類型標籤（如攻擊/技能/能力）、底部效果全文；保持遊戲內原文語言（多為簡體）。
- 牌內若需換行可在字串內使用換行。
- 能量球圖示可寫成「[能量×2]」或「2能量」。
- 牌名必須是漢字，不要用無意義拉丁字母代替。
- 若畫面中沒有可辨識卡牌，cards 為空陣列。`;

function parseCards(raw: string): string[] {
  let t = (raw || '').trim();
  const fence = t.match(/^```(?:json)?\s*([\s\S]*?)```$/im);
  if (fence) t = fence[1].trim();
  try {
    const obj = JSON.parse(t) as { cards?: unknown };
    if (!Array.isArray(obj.cards)) return [];
    return obj.cards.filter((x): x is string => typeof x === 'string').map((s) => s.trim());
  } catch {
    return [];
  }
}

async function geminiMultiCard(apiKey: string, model: string, pngPath: string): Promise<string[]> {
  const buf = readFileSync(pngPath);
  const base64 = buf.toString('base64');
  const ai = new GoogleGenAI({ apiKey });
  let response;
  try {
    response = await ai.models.generateContent({
      model,
      contents: createUserContent([
        createPartFromText(PROMPT),
        createPartFromBase64(base64, 'image/png'),
      ]),
      config: {
        responseMimeType: 'application/json',
        responseJsonSchema: SCHEMA,
        temperature: 0.2,
      },
    });
  } catch {
    response = await ai.models.generateContent({
      model,
      contents: createUserContent([
        createPartFromText(`${PROMPT}\n【輸出】僅一個 JSON 物件，鍵名 cards，值為字串陣列。`),
        createPartFromBase64(base64, 'image/png'),
      ]),
      config: {
        responseMimeType: 'application/json',
        temperature: 0.2,
      },
    });
  }
  return parseCards(response.text?.trim() ?? '');
}

async function main() {
  const key = process.env.GEMINI_API_KEY?.replace(/^["']|["']$/g, '')?.trim();
  const model = (process.env.GEMINI_OCR_MODEL || 'gemini-2.5-flash').trim();
  const pngPath = join(root, PNG);

  if (!key) {
    console.error('缺少 GEMINI_API_KEY，無法跑雲端分卡測試');
    process.exit(1);
  }
  if (!existsSync(pngPath)) {
    console.error('找不到檔案:', pngPath);
    process.exit(1);
  }

  const cells = await geminiMultiCard(key, model, pngPath);
  console.log(`[Gemini] 分卡數: ${cells.length}\n`);
  cells.forEach((c, i) => {
    const p = c.length > 200 ? `${c.slice(0, 200)}…` : c;
    console.log(`--- 卡 ${i + 1} ---\n${p}\n`);
  });

  const hits = matchOcrPerCellTexts('Silent', cells);
  const names = hits.map((h) => h.cardName);
  console.log('[比對命中] ', names.join('、') || '（無）');

  const gotKeys = new Set(names.map(normalizeName));
  const missing = [...EXPECTED_KEYS].filter((k) => !gotKeys.has(k));
  const extra = [...gotKeys].filter((k) => !EXPECTED_KEYS.has(k));

  if (missing.length === 0 && extra.length === 0 && gotKeys.size === 3) {
    console.log('\n✓ 通過：三張皆命中且無多餘。');
    process.exit(0);
  }
  console.error('\n✗ 未通過');
  if (missing.length) console.error('  缺（簡體鍵）:', missing.join('、'));
  if (extra.length) console.error('  多（簡體鍵）:', extra.join('、'));
  if (gotKeys.size !== 3) console.error(`  命中數 ${gotKeys.size}，預期 3`);
  process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
