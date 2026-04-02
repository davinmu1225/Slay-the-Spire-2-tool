/**
 * 模擬顧問「快速搜尋」邏輯：對鐵甲圖鑑每張牌，用繁體／簡體牌名當關鍵字，
 * 驗證是否能命中（對齊 App 內 normalizeSearchText + 圖鑑補繁體／效果）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const opencc = require('opencc-js');
const toSimplified = opencc.Converter({ from: 'tw', to: 'cn' });

function normalizeSearchText(input) {
  return toSimplified(String(input || ''))
    .trim()
    .toLowerCase();
}

function normalizeName(input) {
  return toSimplified(String(input || '')).trim();
}

const root = path.resolve(import.meta.dirname, '..');
const catalogPath = path.join(root, 'data', 'card_catalog.json');
const catalog = JSON.parse(fs.readFileSync(catalogPath, 'utf8'));
const ironCatalog = catalog.cards.filter((c) => c.character === 'Ironclad');

// 模擬 CARDS 鐵甲牌池 cn（由圖鑑 nameZhCn 對應，與專案常數一致）
const poolCn = new Set(ironCatalog.map((c) => normalizeName(c.nameZhCn)));

const catalogByCanonical = new Map();
for (const row of ironCatalog) {
  catalogByCanonical.set(normalizeName(row.nameZhCn), row);
}

function wouldHit(cardCn, query) {
  const q = normalizeSearchText(query);
  const cat = catalogByCanonical.get(normalizeName(cardCn));
  const cnN = normalizeSearchText(cardCn);
  const twN = cat ? normalizeSearchText(cat.nameZhTw || '') : '';
  const fx = cat
    ? normalizeSearchText(`${cat.effectZhCn || ''} ${cat.effectZhTw || ''}`)
    : '';
  return cnN.includes(q) || (twN && twN.includes(q)) || (fx && fx.includes(q));
}

let failTw = [];
let failCn = [];
for (const row of ironCatalog) {
  const canonical = normalizeName(row.nameZhCn);
  if (!poolCn.has(canonical)) continue;
  if (!wouldHit(row.nameZhCn, row.nameZhTw)) failTw.push(row.slug);
  if (!wouldHit(row.nameZhCn, row.nameZhCn)) failCn.push(row.slug);
}

console.log('Ironclad 圖鑑張數:', ironCatalog.length);
console.log('繁體牌名自搜失敗 slug 數:', failTw.length, failTw.slice(0, 15));
console.log('簡體牌名自搜失敗 slug 數:', failCn.length, failCn.slice(0, 15));
if (failTw.length === 0 && failCn.length === 0) {
  console.log('OK：每張牌用繁／簡全名當關鍵字皆可命中。');
}
