import { Converter } from 'opencc-js'; // 與 scoring 相同之 tw→cn，避免循環依賴 scoring

const toSimplified = Converter({ from: 'tw', to: 'cn' }); // 牌名正規化用

function normalizeNameLocal(input: string): string {
  return toSimplified(input).trim(); // 簡體＋ trim
}

/**
 * 常數／攻略內牌名鍵 → 卡牌圖鑑 `nameZhCn`（簡體）對應鍵。
 * 圖鑑與本專案譯名不一致時，查效果前經此映射再進 effect_map／catalog。
 */
const CARD_NAME_ALIAS_TO_CATALOG_ZHCN: Record<string, string> = {
  一二连拳: '连环拳',
  独门绝技: '专长',
  精心布局: '计划妥当',
  催化剂: '咕嘟冒泡',
  全力一搏: '万物一心',
  骨骼打击: '碎骨',
};

/** 將內部牌名鍵轉成圖鑑查詢用簡體鍵 */
export function resolveCatalogNameKeyForEffects(cardNameSimplified: string): string {
  const k = normalizeNameLocal(cardNameSimplified); // 先統一成簡體鍵
  return CARD_NAME_ALIAS_TO_CATALOG_ZHCN[k] ?? k; // 有別名則換成圖鑑鍵
}

/** 介面顯示牌名：內部鍵若可映射到圖鑑簡體名，優先用圖鑑列之繁體 */
export function resolveCatalogNameKeyForDisplay(cardNameKey: string): string {
  return CARD_NAME_ALIAS_TO_CATALOG_ZHCN[normalizeNameLocal(cardNameKey)] ?? cardNameKey; // 供 display resolver 二階查詢
}
