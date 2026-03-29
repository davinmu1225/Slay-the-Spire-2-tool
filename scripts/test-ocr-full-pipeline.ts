/**
 * 三張範例 PNG：Gemini 分卡（與 ocr-smoke 同管線）+ Tesseract 整張 → matchOcr* → calcArchetypeLiveScores
 * 不依賴瀏覽器 canvas（避免 geminiOcr 的 shrinkImage 在 Node 失效）。
 *
 * 執行：npx tsx ./scripts/test-ocr-full-pipeline.ts
 * 需 .env.local 內 GEMINI_API_KEY 才跑雲端分卡；否則僅 Tesseract。
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';
import { GoogleGenAI, createPartFromBase64, createPartFromText, createUserContent } from '@google/genai';
import { createWorker } from 'tesseract.js';
import { matchOcrPerCellTexts, matchOcrTextToCards } from '../src/utils/ocrMatch';
import { calcArchetypeLiveScores } from '../src/utils/scoring';
import type { CharacterType } from '../src/types';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

config({ path: join(root, '.env.local') });
config({ path: join(root, '.env') });

const CASES: Array<{
  id: string;
  file: string;
  char: CharacterType;
  expectCardsMin: number;
  keywords: string[];
}> = [
  { id: '2x5-ironclad', file: '螢幕擷取畫面 2026-03-29 174437.png', char: 'Ironclad', expectCardsMin: 8, keywords: ['打击', '痛击'] },
  { id: 'single-strike', file: '螢幕擷取畫面 2026-03-29 175323.png', char: 'Ironclad', expectCardsMin: 1, keywords: ['打击'] },
  { id: '1x3-defect', file: '螢幕擷取畫面 2026-03-29 190740.png', char: 'Defect', expectCardsMin: 2, keywords: ['爪击', '迭代'] },
];

const MULTI_CARD_JSON_SCHEMA = {
  type: 'object',
  properties: { cards: { type: 'array', items: { type: 'string' } } },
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

function parseCardsJson(raw: string): string[] {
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
      contents: createUserContent([createPartFromText(OCR_PROMPT_MULTI), createPartFromBase64(base64, 'image/png')]),
      config: { responseMimeType: 'application/json', responseJsonSchema: MULTI_CARD_JSON_SCHEMA, temperature: 0.2 },
    });
  } catch {
    response = await ai.models.generateContent({
      model,
      contents: createUserContent([
        createPartFromText(`${OCR_PROMPT_MULTI}\n【輸出】僅一個 JSON 物件，鍵名 cards，值為字串陣列。`),
        createPartFromBase64(base64, 'image/png'),
      ]),
      config: { responseMimeType: 'application/json', temperature: 0.2 },
    });
  }
  return parseCardsJson(response.text?.trim() ?? '');
}

async function tesseractFull(pngPath: string): Promise<string> {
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

function hitsToPicked(hits: { cardName: string }[]): Record<string, number> {
  const p: Record<string, number> = {};
  for (const h of hits) p[h.cardName] = (p[h.cardName] || 0) + 1;
  return p;
}

function printScores(char: CharacterType, picked: Record<string, number>, title: string) {
  const rows = calcArchetypeLiveScores(char, picked, 10, 4);
  console.log(`  ${title}`);
  console.log(`  命中牌（簡體鍵）: ${Object.keys(picked).join(', ') || '（無）'}`);
  rows.slice(0, 6).forEach((a, i) => {
    console.log(`    #${i + 1} ${a.name}  ${a.pct}%`);
  });
}

async function main() {
  const rawKey = process.env.GEMINI_API_KEY;
  const apiKey = rawKey ? String(rawKey).replace(/^["']|["']$/g, '').trim() : '';
  const model = (process.env.GEMINI_OCR_MODEL || 'gemini-2.5-flash').trim();

  console.log('=== OCR 全管線測試（Gemini 分卡 + Tesseract 整張 → 流派 %）===\n');
  if (!apiKey) console.warn('[提示] 未設定 GEMINI_API_KEY，僅執行 Tesseract 整張比對。\n');

  let exitCode = 0;

  for (const spec of CASES) {
    const pngPath = join(root, spec.file);
    console.log(`\n${'='.repeat(60)}\n${spec.id} ｜ ${spec.char} ｜ ${spec.file}\n${'='.repeat(60)}`);

    if (!existsSync(pngPath)) {
      console.error(`[ERR] 找不到檔案: ${pngPath}`);
      exitCode = 1;
      continue;
    }

    if (apiKey) {
      try {
        const cards = await geminiMultiCard(apiKey, model, pngPath);
        console.log(`\n[Gemini 分卡] ${cards.length} 張`);
        const hits = matchOcrPerCellTexts(spec.char, cards);
        console.log(`  比對命中: ${hits.map((h) => h.cardName).join(', ') || '（無）'}`);
        const blob = cards.join('');
        if (cards.length < spec.expectCardsMin) {
          console.warn(`  [WARN] 期望至少 ${spec.expectCardsMin} 張`);
          exitCode = 1;
        }
        if (!spec.keywords.some((k) => blob.includes(k))) {
          console.warn(`  [WARN] 未含關鍵字: ${spec.keywords.join(', ')}`);
          exitCode = 1;
        }
        printScores(spec.char, hitsToPicked(hits), '[流派推薦 · Gemini 細胞]');
      } catch (e) {
        console.error('[Gemini ERROR]', e instanceof Error ? e.message : e);
        exitCode = 1;
      }
    }

    try {
      const text = await tesseractFull(pngPath);
      console.log(`\n[Tesseract 整張] 字元數 ${text.length}`);
      const hitsT = matchOcrTextToCards(spec.char, text);
      console.log(`  比對命中: ${hitsT.map((h) => h.cardName).join(', ') || '（無）'}`);
      printScores(spec.char, hitsToPicked(hitsT), '[流派推薦 · Tesseract 整張]');
    } catch (e) {
      console.error('[Tesseract ERROR]', e instanceof Error ? e.message : e);
      exitCode = 1;
    }
  }

  console.log(`\n=== 結束（exit ${exitCode}）===`);
  process.exit(exitCode);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
