import { load } from 'cheerio';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const BASE = 'https://sts2tools.com';
const LIST_URL = `${BASE}/zh/cards/`;
const OUT_FILE = path.resolve(process.cwd(), 'data', 'sts2tools_cards_zh.json');
const LIST_HTML_FILE = process.env.STS2TOOLS_LIST_HTML || ''; 
const MAX_CARDS = process.env.MAX_CARDS ? Number(process.env.MAX_CARDS) : 0; 
const OFFLINE_ONLY = process.env.OFFLINE_ONLY === '1';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const execFileAsync = promisify(execFile);

async function fetchText(url) {
  const escaped = url.replace(/'/g, "''");
  const cmd = [
    "$h=@{",
    "'Accept'='text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';",
    "'Accept-Language'='zh-TW,zh;q=0.9,en;q=0.7';",
    "'Cache-Control'='no-cache';",
    "'Pragma'='no-cache';",
    "};",
    `(Invoke-WebRequest -UseBasicParsing -Method GET -Headers $h -UserAgent 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123 Safari/537.36' -Uri '${escaped}').Content`,
  ].join('');
  const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-Command', cmd], {
    maxBuffer: 20 * 1024 * 1024,
    timeout: 30000,
    windowsHide: true,
  });
  return String(stdout);
}

function uniq(arr) {
  return Array.from(new Set(arr));
}

function clean(s) {
  return (s || '').replace(/\s+/g, ' ').trim();
}

function parseCardDetail(html, url) {
  const $ = load(html);

  const title = clean($('h1').first().text()) || clean($('title').text()).split('|')[0];
  const h3 = $('h3').first();
  const cnName = clean(h3.text()) || title;

  const cost = clean($('h3').first().nextAll().first().text()); // 常見版面：h3 後面一個區塊是費用
  const blocks = $('h2, h3, h4, p, div').toArray().map((el) => clean($(el).text())).filter(Boolean);

  const getAfter = (needle) => {
    const idx = blocks.findIndex((t) => t === needle);
    if (idx === -1) return '';
    return blocks.slice(idx + 1, idx + 10).join(' ');
  };

  const baseText =
    getAfter('基础效果') ||
    getAfter('基礎效果') ||
    '';

  const upgradeText =
    getAfter('升级效果') ||
    getAfter('✦升级效果') ||
    getAfter('✦升級效果') ||
    '';

  const tags = blocks.join(' ');
  const char =
    /Ironclad/.test(tags) ? 'Ironclad' :
    /Silent/.test(tags) ? 'Silent' :
    /Defect/.test(tags) ? 'Defect' :
    /Necrobinder/.test(tags) ? 'Necrobinder' :
    /Regent/.test(tags) ? 'Regent' :
    'Colorless';

  const type =
    /Attack/.test(tags) ? 'Attack' :
    /Skill/.test(tags) ? 'Skill' :
    /Power/.test(tags) ? 'Power' :
    /Curse/.test(tags) ? 'Curse' :
    /Status/.test(tags) ? 'Status' :
    '';

  const rarity =
    /Rare|稀有/.test(tags) ? 'Rare' :
    /Uncommon|罕见/.test(tags) ? 'Uncommon' :
    /Common|普通/.test(tags) ? 'Common' :
    /Starter|初始/.test(tags) ? 'Starter' :
    '';

  return {
    url,
    slug: url.split('/').filter(Boolean).slice(-1)[0],
    cnName,
    cost,
    type,
    rarity,
    character: char,
    baseText,
    upgradeText,
    scrapedAt: new Date().toISOString(),
  };
}

function parseCardsFromListHtml(listHtml) {
  const $ = load(listHtml);
  const anchors = $('a[href^="/zh/cards/"][title]').toArray();

  const cards = anchors
    .map((a) => {
      const el = $(a);
      const href = el.attr('href') || '';
      if (!/^\/zh\/cards\/[^/?#]+\/$/.test(href)) return null;
      const slug = href.split('/').filter(Boolean).slice(-1)[0] || '';
      if (!slug || slug === 'cards') return null;

      const cnName = clean(el.attr('title') || '');
      const portrait = el.find('img.portrait').attr('src') || '';
      const border = el.find('img.layer').attr('src') || '';

      const borderName = border.split('/').pop() || '';
      const type =
        /border_attack/i.test(borderName) ? 'Attack' :
        /border_skill/i.test(borderName) ? 'Skill' :
        /border_power/i.test(borderName) ? 'Power' :
        /border_curse/i.test(borderName) ? 'Curse' :
        /border_status/i.test(borderName) ? 'Status' :
        '';

      const rarity =
        /_rare/i.test(borderName) ? 'Rare' :
        /_uncommon/i.test(borderName) ? 'Uncommon' :
        /_common/i.test(borderName) ? 'Common' :
        /_starter/i.test(borderName) ? 'Starter' :
        '';

      const text = clean(el.text()).replace(cnName, '').trim();

      return {
        url: `${BASE}/zh/cards/${slug}/`,
        slug,
        cnName,
        portrait,
        border,
        type,
        rarity,
        shortText: text,
        scrapedAt: new Date().toISOString(),
      };
    })
    .filter(Boolean);

  return uniq(cards.map((c) => JSON.stringify(c))).map((s) => JSON.parse(s));
}

async function main() {
  let listHtml = '';
  if (LIST_HTML_FILE) {
    listHtml = await fs.readFile(LIST_HTML_FILE, 'utf8');
    console.log(`Loaded list html from file: ${LIST_HTML_FILE}`);
  } else {
    try {
      listHtml = await fetchText(LIST_URL);
    } catch (e) {
      console.warn(`List fetch failed, fallback to /cards/ (${e?.message || e})`);
      listHtml = await fetchText(`${BASE}/cards/`);
    }
  }

  const $ = load(listHtml);

  const hrefs = $('a[href^="/zh/cards/"], a[href^="/cards/"]').toArray().map((a) => $(a).attr('href')).filter(Boolean);
  const cardLinks = uniq(
    hrefs
      .filter((h) => h !== '/zh/cards/' && h !== '/cards/' && /^\/(zh\/)?cards\/[^/?#]+\/$/.test(h))
      .map((h) => {
        const slug = h.split('/').filter(Boolean).slice(-1)[0];
        return `${BASE}/zh/cards/${slug}/`;
      })
  );

  const finalLinks = MAX_CARDS > 0 ? cardLinks.slice(0, MAX_CARDS) : cardLinks;
  console.log(`Found ${cardLinks.length} card links${MAX_CARDS > 0 ? `, limit to ${finalLinks.length}` : ''}`);

  if (OFFLINE_ONLY) {
    const listCards = parseCardsFromListHtml(listHtml);
    const limited = MAX_CARDS > 0 ? listCards.slice(0, MAX_CARDS) : listCards;
    await fs.mkdir(path.dirname(OUT_FILE), { recursive: true });
    await fs.writeFile(OUT_FILE, JSON.stringify(limited, null, 2), 'utf8');
    console.log(`Wrote ${limited.length} cards (offline list-only) to ${OUT_FILE}`);
    return;
  }

  const out = [];
  for (let i = 0; i < finalLinks.length; i += 1) {
    const url = finalLinks[i];
    try {
      if (i % 10 === 0) console.log(`Fetch ${i + 1}/${finalLinks.length}: ${url}`);
      let html = '';
      let finalUrl = url;
      try {
        html = await fetchText(url);
      } catch {
        const slug = url.split('/').filter(Boolean).slice(-1)[0];
        finalUrl = `${BASE}/cards/${slug}/`;
        html = await fetchText(finalUrl);
      }

      out.push(parseCardDetail(html, finalUrl));
      if ((i + 1) % 25 === 0) console.log(`Progress ${i + 1}/${finalLinks.length}`);
      await sleep(450 + Math.floor(Math.random() * 250));
    } catch (e) {
      console.warn(`Skip ${url} (${e?.message || e})`);
    }
  }

  await fs.mkdir(path.dirname(OUT_FILE), { recursive: true });
  await fs.writeFile(OUT_FILE, JSON.stringify(out, null, 2), 'utf8');
  console.log(`Wrote ${out.length} cards to ${OUT_FILE}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

