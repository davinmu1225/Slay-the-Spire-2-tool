/**
 * 從 sts2tools 官方 API 拉取完整卡牌（目前 566 張），並與既有 card_effect_map_zh_tw.json
 * 以 slug 合併中文名與效果；灰機 wiki 無法自動爬（Cloudflare），改寫入可手動開啟的 wiki 連結欄位。
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { Converter } from 'opencc-js';

const API_URL = 'https://sts2tools.com/api/cards';
const MAP_PATH = path.resolve(process.cwd(), 'data', 'card_effect_map_zh_tw.json');
const CATALOG_OUT = path.resolve(process.cwd(), 'data', 'card_catalog.json');
const WIKI_BASE = 'https://sts2.huijiwiki.com/wiki/';
const WIKI_SEARCH_TEMPLATE =
  'https://sts2.huijiwiki.com/wiki/%E6%A8%A1%E6%9D%BF:%E6%9F%A5%E6%89%BE/%E5%8D%A1%E7%89%8C';

const toTraditional = Converter({ from: 'cn', to: 'tw' });
const toSimplified = Converter({ from: 'tw', to: 'cn' });

function clean(s) {
  return String(s || '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 將 API 內嵌標記轉成可讀純文字（給離線 shortText 後備） */
function stripApiTags(s) {
  return clean(
    String(s || '')
      .replace(/\[gold\]/g, '')
      .replace(/\[\/gold\]/g, '')
      .replace(/\[green\]/g, '')
      .replace(/\[\/green\]/g, '')
      .replace(/\[red\]/g, '')
      .replace(/\[\/red\]/g, ''),
  );
}

function wikiUrlForTitle(titleZhCn) {
  const t = clean(titleZhCn);
  if (!t) return WIKI_SEARCH_TEMPLATE;
  return WIKI_BASE + encodeURIComponent(t);
}

function normalizeKey(input) {
  return toSimplified(clean(input)).toLowerCase();
}

async function main() {
  const res = await fetch(API_URL, { headers: { 'User-Agent': 'Mozilla/5.0 LiupaiSync/1.0' } });
  if (!res.ok) throw new Error(`API ${res.status}`);
  const payload = await res.json();
  const cards = payload.cards || [];
  const mapRaw = await fs.readFile(MAP_PATH, 'utf8');
  const effectMap = JSON.parse(mapRaw);

  const listPath = path.resolve(process.cwd(), 'data', 'sts2tools_cards_zh.json');
  let listRows = [];
  try {
    listRows = JSON.parse(await fs.readFile(listPath, 'utf8'));
  } catch {
    listRows = [];
  }

  const bySlug = new Map();
  for (const r of listRows) {
    const slug = clean(r.slug);
    if (!slug) continue;
    const k = normalizeKey(r.cnName);
    const em = effectMap[k];
    bySlug.set(slug, {
      ...em,
      slug,
      nameZhCn: clean(r.cnName),
      nameZhTw: em?.nameZhTw || toTraditional(clean(r.cnName)),
      effectZhCn: em?.effectZhCn || clean(r.shortText),
      effectZhTw: em?.effectZhTw || toTraditional(em?.effectZhCn || clean(r.shortText)),
      url: clean(r.url),
      portrait: clean(r.portrait),
      hadEffectMapRow: Boolean(em),
    });
  }

  const catalog = [];

  for (const c of cards) {
    const row = bySlug.get(c.slug);
    let nameZhCn = row?.nameZhCn || '';
    let nameZhTw = row?.nameZhTw || '';
    if (!nameZhCn) {
      nameZhCn = c.name;
      nameZhTw = toTraditional(toSimplified(c.name));
    }
    if (!nameZhTw && nameZhCn) nameZhTw = toTraditional(nameZhCn);

    const effectZhCn = row?.effectZhCn || stripApiTags(c.effect);
    const effectZhTw = row?.effectZhTw || toTraditional(effectZhCn);
    const imgSlug = String(c.slug).replace(/-/g, '_');
    const portrait =
      row?.portrait && row.slug === c.slug
        ? row.portrait
        : `https://img.sts2tools.com/sts2tools/images/cards/${imgSlug}.png`;
    const url = row?.url && row.slug === c.slug ? row.url : `https://sts2tools.com/zh/cards/${c.slug}/`;

    const entry = {
      slug: c.slug,
      nameEn: c.name,
      nameUpgradedEn: c.upgraded_name,
      nameZhCn: clean(nameZhCn),
      nameZhTw: clean(nameZhTw),
      character: c.character,
      type: c.type,
      rarity: c.rarity,
      cost: c.cost,
      upgradedCost: c.upgraded_cost,
      effectEn: c.effect,
      upgradeEffectEn: c.upgrade_effect,
      effectZhCn: clean(effectZhCn),
      effectZhTw: clean(effectZhTw),
      portrait,
      sts2toolsUrl: url,
      huijiWikiCardUrl: wikiUrlForTitle(nameZhCn),
      huijiWikiSearchTemplateUrl: WIKI_SEARCH_TEMPLATE,
      mergedFromEffectMap: Boolean(row?.hadEffectMapRow),
    };
    catalog.push(entry);
  }

  catalog.sort((a, b) => a.slug.localeCompare(b.slug));

  await fs.writeFile(
    CATALOG_OUT,
    JSON.stringify(
      {
        total: catalog.length,
        updatedAt: new Date().toISOString(),
        sourceApi: API_URL,
        wikiNote:
          '灰機 wiki 列表頁有 Cloudflare，無法自動爬蟲；卡牌中文名與效果以本地快取＋API 合併，並附 huijiWikiCardUrl 供對照。',
        cards: catalog,
      },
      null,
      2,
    ),
    'utf8',
  );

  const missingSlug = cards.filter((c) => !bySlug.has(c.slug)).map((c) => c.slug);
  console.log(`API total=${payload.total ?? cards.length} wrote catalog=${catalog.length}`);
  console.log(`Effect map slug hit=${cards.length - missingSlug.length} miss=${missingSlug.length}`, missingSlug);
  console.log(`Wrote ${CATALOG_OUT}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
