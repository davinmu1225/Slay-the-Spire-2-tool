import fs from 'node:fs/promises';
import path from 'node:path';
import { Converter } from 'opencc-js';

const CATALOG = path.resolve(process.cwd(), 'data', 'card_catalog.json');
const LEGACY_SRC = path.resolve(process.cwd(), 'data', 'sts2tools_cards_zh.json');
const OUT = path.resolve(process.cwd(), 'data', 'card_effect_map_zh_tw.json');

const toTraditional = Converter({ from: 'cn', to: 'tw' });
const toSimplified = Converter({ from: 'tw', to: 'cn' });

function cleanText(input) {
  return String(input || '').replace(/\s+/g, ' ').trim();
}

function normalizeKey(input) {
  return toSimplified(cleanText(input)).toLowerCase();
}

async function main() {
  let cards = [];
  try {
    const raw = await fs.readFile(CATALOG, 'utf8');
    const j = JSON.parse(raw);
    cards = (j.cards || []).map((c) => ({
      cnName: cleanText(c.nameZhCn),
      shortText: cleanText(c.effectZhCn),
      type: cleanText(c.type),
      rarity: cleanText(c.rarity),
      slug: cleanText(c.slug),
      url: cleanText(c.sts2toolsUrl),
      portrait: cleanText(c.portrait),
    }));
    console.log(`Loaded ${cards.length} cards from card_catalog.json`);
  } catch {
    const raw = await fs.readFile(LEGACY_SRC, 'utf8');
    cards = JSON.parse(raw);
    console.log(`Fallback: sts2tools_cards_zh.json (${cards.length} rows)`);
  }

  const map = {};

  for (const card of cards) {
    const cnName = cleanText(card.cnName);
    const shortText = cleanText(card.shortText);
    if (!cnName || !shortText) continue;

    const kCn = normalizeKey(cnName);
    const twName = toTraditional(cnName);
    const kTw = normalizeKey(twName);

    if (map[kCn]) continue;

    const twEffect = toTraditional(shortText);

    const item = {
      nameZhCn: cnName,
      nameZhTw: twName,
      effectZhCn: shortText,
      effectZhTw: twEffect,
      type: cleanText(card.type),
      rarity: cleanText(card.rarity),
      slug: cleanText(card.slug),
      url: cleanText(card.url),
      portrait: cleanText(card.portrait),
    };

    if (!map[kCn]) map[kCn] = item;
    if (!map[kTw]) map[kTw] = item;
  }

  await fs.mkdir(path.dirname(OUT), { recursive: true });
  await fs.writeFile(OUT, JSON.stringify(map, null, 2), 'utf8');
  console.log(`Wrote ${Object.keys(map).length} keys -> ${OUT}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
