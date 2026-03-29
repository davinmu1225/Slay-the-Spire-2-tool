/**
 * 對四張 STS 截圖比對：RapidOCR（Python ONNX）vs Tesseract（chi_sim）
 * 用法：node ./scripts/benchmark-ocr-rapid-vs-tess.mjs
 * 需：pip install rapidocr-onnxruntime
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorker } from 'tesseract.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');

const FILES = [
  {
    id: '2x5-ironclad',
    file: '螢幕擷取畫面 2026-03-29 174437.png',
    // 簡中介面：憤怒牌名常本地化為「飛劍回旋鏢」等，故用「飞剑」代「愤怒」驗牌名區
    keywords: ['打击', '痛击', '防御', '飞剑', '剑柄', '全身', '熔融', '闪电', '双重'],
  },
  { id: 'single-strike', file: '螢幕擷取畫面 2026-03-29 175323.png', keywords: ['打击', '造成6点伤害'] },
  { id: '1x3-defect', file: '螢幕擷取畫面 2026-03-29 190740.png', keywords: ['迭代', '爪击', '内核'] },
  { id: '1x3-silent', file: '螢幕擷取畫面 2026-03-29 215010.png', keywords: ['翻越', '投掷', '突然'] },
];

function rapidOcrText(pngPath) {
  const script = join(__dirname, 'rapid_ocr_dump.py');
  const res = spawnSync('python', [script, pngPath], { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 });
  if (res.status !== 0) {
    throw new Error((res.stderr || res.stdout || 'rapidocr failed').trim());
  }
  const j = JSON.parse(res.stdout.trim());
  return j.text || '';
}

async function tesseractText(pngPath) {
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

/** 比對時去掉空白，因 Tesseract 常輸出「打 击」這類斷字 */
function normalizeForKeyword(s) {
  return s.replace(/\s+/g, '');
}

function score(text, keywords) {
  const flat = normalizeForKeyword(text);
  const hits = keywords.filter((k) => flat.includes(normalizeForKeyword(k)));
  return { hit: hits.length, total: keywords.length, hits, cjk: (text.match(/[\u4e00-\u9fff]/g) || []).length };
}

async function main() {
  console.log('=== OCR 比對：RapidOCR (Python) vs Tesseract chi_sim ===\n');
  for (const spec of FILES) {
    const abs = join(root, spec.file);
    if (!existsSync(abs)) {
      console.log(`[SKIP] 找不到 ${spec.file}`);
      continue;
    }
    let rapid = '';
    try {
      rapid = rapidOcrText(abs);
    } catch (e) {
      rapid = `[RapidOCR 錯誤] ${e instanceof Error ? e.message : e}`;
    }
    const tess = await tesseractText(abs);
    const sr = typeof rapid === 'string' && !rapid.startsWith('[') ? score(rapid, spec.keywords) : { hit: 0, total: spec.keywords.length, hits: [], cjk: 0 };
    const st = score(tess, spec.keywords);

    console.log(`--- ${spec.id} (${spec.file}) ---`);
    console.log(`關鍵字命中 RapidOCR: ${sr.hit}/${sr.total} ${sr.hits.length ? '[' + sr.hits.join(',') + ']' : ''}  簡中漢字約 ${sr.cjk} 字`);
    console.log(`關鍵字命中 Tesseract: ${st.hit}/${st.total} ${st.hits.length ? '[' + st.hits.join(',') + ']' : ''}  簡中漢字約 ${st.cjk} 字`);
    console.log('\n[RapidOCR 全文前 800 字]\n' + (rapid.length > 800 ? rapid.slice(0, 800) + '…' : rapid));
    console.log('\n[Tesseract 全文前 800 字]\n' + (tess.length > 800 ? tess.slice(0, 800) + '…' : tess));
    console.log('\n');
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
