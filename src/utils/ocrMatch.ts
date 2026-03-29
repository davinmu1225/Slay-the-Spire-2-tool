import { CARDS } from '../constants'; // 全卡牌池
import { CharacterType, Tier } from '../types'; // 型別
import { findCard, normalizeName } from './scoring'; // 比對邏輯與簡體正規化（與牌庫繁簡對齊）
import cardEffectMap from '../../data/card_effect_map_zh_tw.json'; // 卡牌效果簡中文（用於牌名漏讀時反查）

type EffectMapRow = { effectZhCn?: string }; // JSON 單列型別

/** 給 UI 或比對前：去掉純雜訊行、修常見誤字（仍保留使用者可見原文時可選用） */
export function sanitizeOcrText(text: string): string {
  const hasCjk = /[\u4e00-\u9fff]/.test(text); // 是否含中文
  const lines = text.split(/\r?\n/); // 分行
  const kept = lines
    .map((l) => l.trim()) // trim
    .filter((t) => {
      if (!t) return false; // 空行
      if (hasCjk && /^[a-z]{1,4}$/i.test(t) && !/\d/.test(t)) return false; // 有中文上下文時丟掉純短拉丁（如 al）
      return true; // 保留
    });
  let s = kept.join('\n'); // 合併
  s = s.replace(/(\d)损(?=伤)/g, '$1点'); // 「6损伤」常為「6点伤」誤辨
  s = s.replace(/翻跃/g, '翻越'); // 牌名「翻越撐擊」常誤辨成「翻跃」
  s = s.replace(/翻越搏击/g, '翻越撑击'); // 「搏」常誤辨，與圖鑑「翻越撑击」對齊
  return s; // 清理後文字
}

/** 畫面類型標籤行（與鐵甲基礎牌「攻擊」同字），多行分卡時勿當牌名做 findCard */
const OCR_UI_TYPE_LINE_EXACT = new Set(
  ['攻击', '技能', '能力', '防御', '力量', '敏捷', '虚无'].map((x) => normalizeName(x)), // 統一簡體鍵
);

function shouldSkipFindCardForLine(line: string, allLines: string[]): boolean {
  const n = normalizeName(line); // 簡體鍵
  if (!OCR_UI_TYPE_LINE_EXACT.has(n)) return false; // 非類型標籤
  if (allLines.length < 4) return false; // 單卡短塊仍允許命中「攻擊」牌
  return true; // 多行區塊內單獨一行的「攻击」視為 UI 類型
}

/** 去掉效果開頭的 Attack1／Skill0 等前綴利於與畫面純描述對齊 */
function stripEffectTypePrefix(effect: string): string {
  return effect.replace(/^\s*(Attack|Skill|Power)\d+\s*/i, '').trim(); // 去類型耗能前綴
}

/**
 * OCR 全文已含某牌「效果簡中文」時補命中（牌名被誤讀成 al 時仍可對應）。
 * 依效果字串長度由長而短，較長者先匹配以降低誤撞短句。
 */
function matchByEffectSnippets(
  char: CharacterType,
  normFull: string,
  seen: Set<string>,
  hits: OcrCardHit[],
): void {
  const map = cardEffectMap as Record<string, EffectMapRow>; // 整包效果
  const pool = CARDS[char] || []; // 當前角色牌池
  const rows: Array<{ cn: string; tier: Tier; body: string }> = []; // 可比的牌與效果體
  for (const c of pool) {
    const key = normalizeName(c.cn); // 簡體鍵
    const row = map[key] ?? map[c.cn]; // 兼容鍵名
    const rawE = row?.effectZhCn; // 簡中效果
    if (!rawE) continue; // 無資料略過
    const rawBody = normalizeName(stripEffectTypePrefix(rawE)).replace(/\s+/g, ''); // 正規化去空白
    const body = rawBody.replace(/[。．.!！?？]+$/g, ''); // 比對時去掉句尾標點（OCR 常無句號）
    if (body.length < 5) continue; // 太短不當特徵
    rows.push({ cn: c.cn, tier: c.tier, body }); // 納入（body 已無尾標點）
  }
  rows.sort((a, b) => b.body.length - a.body.length); // 長效果先比
  const acceptedBodies: string[] = []; // 已接受的效果片段（長者優先）
  for (const { cn, tier, body } of rows) {
    if (seen.has(cn)) continue; // 已有命中
    if (!normFull.includes(body)) continue; // 全文未含此效果
    const subsumed = acceptedBodies.some((longer) => longer.length > body.length && longer.includes(body)); // 已有更長片段涵蓋本段（如投掷匕首涵蓋剑柄前綴）
    if (subsumed) continue; // 略過較短重複（避免「造成9点伤害+抽牌」同時命中剑柄與投掷匕首）
    seen.add(cn); // 標記
    hits.push({ key: cn, cardName: cn, tier, selected: true }); // 補上一張
    acceptedBodies.push(body); // 記錄已採用片段
  }
}

/** 單張 OCR 命中列（供 UI 勾選與合併牌庫） */
export type OcrCardHit = {
  key: string; // React key，等同卡牌簡體名
  cardName: string; // 資料庫標準簡體名（與 pickedCounts 鍵一致）
  tier: Tier; // 牌階
  selected: boolean; // 是否要合併進牌庫
};

/**
 * 單一文字塊內：逐行 findCard + 該塊簡體子字串（長名優先），寫入 seen/hits。
 */
function matchTextBlobToCards(char: CharacterType, blob: string, seen: Set<string>, hits: OcrCardHit[]): void {
  const cleaned = sanitizeOcrText(blob); // 去 al 類雜訊、修 损→点
  const lines = cleaned.split(/\r?\n/).map((l) => l.trim()).filter(Boolean); // 分行並去空白行
  for (const line of lines) {
    if (shouldSkipFindCardForLine(line, lines)) continue; // 多行時略過單獨「攻击」類型行
    const card = findCard(line, char); // 逐行比對
    if (card && !seen.has(card.cn)) {
      seen.add(card.cn); // 記錄已加入
      hits.push({ key: card.cn, cardName: card.cn, tier: card.tier, selected: true }); // 預設勾選
    }
  }

  const pool = CARDS[char] || []; // 該角牌池
  const sorted = [...pool].sort((a, b) => normalizeName(b.cn).length - normalizeName(a.cn).length); // 簡體牌名長的先比，降低誤判
  const normFull = normalizeName(cleaned).replace(/\s+/g, ''); // 清理後全文簡體去空白

  const TWO_CHAR_NAMES_OK = new Set(['中和', '打击', '防御']); // 允許 2 字子字串比對（簡體鍵）

  for (const c of sorted) {
    if (seen.has(c.cn)) continue; // 已從行比對加入
    const cnSim = normalizeName(c.cn).replace(/\s+/g, ''); // 牌庫繁體名轉簡體再比子字串
    if (cnSim.length < 2) continue; // 太短不比
    if (cnSim.length === 2 && !TWO_CHAR_NAMES_OK.has(cnSim) && cnSim !== '攻击') continue; // 2 字僅白名單或下述「攻击」
    if (cnSim === '攻击' && lines.length >= 4) continue; // 多行分卡時「攻击」易為 UI 類型，勿當鐵甲基礎牌
    if (cnSim.length >= 2 && normFull.includes(cnSim)) {
      seen.add(c.cn); // 子字串命中（簡體對簡體）
      hits.push({ key: c.cn, cardName: c.cn, tier: c.tier, selected: true }); // 預設勾選
      continue;
    }
    const enCompact = c.en.replace(/\s+/g, '').toLowerCase(); // 英文牌名去空白小寫
    if (enCompact.length >= 3 && normFull.toLowerCase().includes(enCompact)) {
      seen.add(c.cn); // 英文子字串命中（長度門檻降低雜訊）
      hits.push({ key: c.cn, cardName: c.cn, tier: c.tier, selected: true }); // 預設勾選
    }
  }

  matchByEffectSnippets(char, normFull, seen, hits); // 牌名遺失但描述命中時補牌（如打擊＋造成6点伤害）
}

/**
 * 多格 OCR 結果合併比對（同一張圖切格後每格獨立比對，避免橫向串行）。
 */
export function matchOcrPerCellTexts(char: CharacterType, cells: string[]): OcrCardHit[] {
  const seen = new Set<string>(); // 跨格去重
  const hits: OcrCardHit[] = []; // 結果列
  for (const cell of cells) {
    matchTextBlobToCards(char, cell, seen, hits); // 每格各自比對
  }
  return hits; // 回傳命中清單
}

/**
 * 將 OCR 原始文字對照當前角色卡牌（整張圖一份文字時等同單格）。
 */
export function matchOcrTextToCards(char: CharacterType, rawText: string): OcrCardHit[] {
  return matchOcrPerCellTexts(char, [rawText]); // 與單塊邏輯一致
}
