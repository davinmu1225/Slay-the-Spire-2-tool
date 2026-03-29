import { resolveCatalogNameKeyForEffects } from './cardNameAliases'; // 內部鍵 → 圖鑑簡體名

/**
 * 依「簡體牌名」解析圖鑑能力（與「卡牌圖鑑」頁同源；優先繁體 effectZhTw）
 */
export type CardEffectMapRow = {
  effectZhTw?: string;
  effectZhCn?: string;
};

export type CatalogEffectRow = {
  nameZhCn?: string;
  effectZhTw?: string;
  effectZhCn?: string;
};

/** 以簡體鍵查 effect_map，再後備 card_catalog 同名簡體列 */
export function resolveCardEffectTraditional(
  cardNameSimplified: string,
  effectMap: Record<string, CardEffectMapRow>,
  catalogCards: CatalogEffectRow[],
): string {
  const k = resolveCatalogNameKeyForEffects(cardNameSimplified.trim());
  const fromMap = effectMap[k];
  if (fromMap?.effectZhTw?.trim()) return fromMap.effectZhTw.trim();
  if (fromMap?.effectZhCn?.trim()) return fromMap.effectZhCn.trim();
  const row = catalogCards.find((c) => (c.nameZhCn || '').trim() === k);
  if (row?.effectZhTw?.trim()) return row.effectZhTw.trim();
  if (row?.effectZhCn?.trim()) return row.effectZhCn.trim();
  return '';
}
