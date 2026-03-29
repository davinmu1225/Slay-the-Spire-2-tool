import { Converter } from 'opencc-js';

/** constants 載入時已轉簡體；介面顯示前轉回繁體（攻略／流派名／理由等） */
const cnToTw = Converter({ from: 'cn', to: 'tw' });

export function toTraditionalZh(text: string): string {
  if (!text) return text;
  return cnToTw(text);
}
