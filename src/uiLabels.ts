/** 圖鑑 JSON 英文枚舉 → 介面繁體標籤（無對照時保留原文） */

export const CARD_CHARACTER_ZH: Record<string, string> = {
  Ironclad: '鐵甲',
  Silent: '靜默',
  Defect: '機械',
  Regent: '王攝',
  Necrobinder: '死靈',
  Colorless: '無色',
  Neutral: '中立',
};

export const CARD_TYPE_ZH: Record<string, string> = {
  Attack: '攻擊',
  Skill: '技能',
  Power: '能力',
  Curse: '詛咒',
  Quest: '任務',
  Status: '狀態',
};

export const CARD_RARITY_ZH: Record<string, string> = {
  Common: '普通',
  Uncommon: '非普通',
  Rare: '稀有',
  Basic: '基本',
  Curse: '詛咒',
  Event: '事件',
  Status: '狀態',
  Ancient: '遠古',
  Quest: '任務',
  Token: '衍生物',
};

export function zhLabel(map: Record<string, string>, key: string): string {
  return map[key] ?? key;
}
