import { Converter } from 'opencc-js';
import { resolveCatalogNameKeyForDisplay } from './cardNameAliases'; // 內部鍵→圖鑑簡體名，再對繁體顯示

const toSimplified = Converter({ from: 'tw', to: 'cn' }); // 牌名鍵與圖鑑 nameZhCn 對齊用

export type CatalogNameRow = { nameZhCn?: string; nameZhTw?: string };

/**
 * 依卡牌圖鑑建立「資料鍵 → 介面顯示繁體牌名」；內部 state／計分仍用原鍵字串。
 */
export function buildCardDisplayResolver(catalog: CatalogNameRow[]) {
  const byCn = new Map<string, string>(); // 簡體鍵 → 顯示名
  const byTw = new Map<string, string>(); // 繁體鍵 → 顯示名

  for (const c of catalog) {
    const cn = (c.nameZhCn || '').trim(); // 圖鑑簡體名
    const tw = (c.nameZhTw || '').trim(); // 圖鑑繁體名
    const display = tw || cn; // 顯示優先繁體
    if (!display) continue;
    if (cn) byCn.set(cn, display); // 簡體索引
    if (tw) byTw.set(tw, display); // 繁體索引
  }

  return (key: string): string => {
    const k = key.trim(); // 來自常數／OCR 的鍵
    if (!k) return k;
    const aliasCn = resolveCatalogNameKeyForDisplay(k); // 攻略／常數與圖鑑譯名不一致時換成圖鑑簡體鍵
    if (aliasCn !== k && byCn.has(aliasCn)) return byCn.get(aliasCn)!; // 別名能對到圖鑑則顯示圖鑑繁體名
    if (byTw.has(k)) return byTw.get(k)!; // 已是圖鑑繁體列
    if (byCn.has(k)) return byCn.get(k)!; // 已是圖鑑簡體列
    const ks = toSimplified(k); // 常數繁體 → 轉簡體再對 nameZhCn
    if (byCn.has(ks)) return byCn.get(ks)!;
    for (const c of catalog) {
      const cn = (c.nameZhCn || '').trim();
      const tw = (c.nameZhTw || '').trim();
      if (cn === k || cn === ks) return tw || cn || k; // 簡體命中
      if (tw === k) return tw || cn || k; // 繁體列完全相等
      if (tw && toSimplified(tw) === ks) return tw || cn || k; // 常數繁體對到該列
    }
    return k; // 圖鑑無收錄：保留原字
  };
}
