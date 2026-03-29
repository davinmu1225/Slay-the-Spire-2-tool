
export type Tier = 'S' | 'A' | 'B' | 'C' | 'D' | '?';

export interface Card {
  en: string;
  cn: string;
  tier: Tier;
  archs: string[];
}

export interface Archetype {
  name: string;
  tier: Tier;
  keys: string[];
}

export interface DeckCard {
  name: string;
  isStarter: boolean;
}

export interface ScoredArchetype extends Archetype {
  pct: number;
  hits: number;
  missing: string[];
  score?: number;
  coreHits?: number;
  supportHits?: number;
}

export interface ScoringResult {
  score: number;
  tier: Tier;
  card: Card | null;
  archetypeFit: number;
  matchedArchs: string[];
  isEarly: boolean;
  isPivot: boolean;
  pivotArch: string | null;
  tierScore: number;
}

export type CharacterType = 'Ironclad' | 'Silent' | 'Regent' | 'Necrobinder' | 'Defect' | 'Colorless';
export type ViewType = 'advisor' | 'library';

export interface ArchetypeCoreCard {
  card: string;
  tier: Tier;
  reason: string;
  /** 手動覆寫圖鑑能力（簡體鍵）；通常留空，由卡牌圖鑑 JSON 自動帶入 */
  effectOverride?: string;
}

export interface ArchetypeGuide {
  archetype: string;
  playstyle: string;
  buildPlan: string;
  /** 實戰要點：能量、刪牌、遺物與操作習慣 */
  practicalTips?: string;
  /** 弱點、怕的敵人型、何時該轉軸 */
  matchupNotes?: string;
  coreCards: ArchetypeCoreCard[];
  supportCards: string[];
  updatedAt?: string;
}

/** 桌面擷取來源（Electron 選擇器用） */
export type DesktopSourceInfo = {
  id: string;
  name: string;
  thumbnailDataUrl: string;
};

/** preload 暴露給前端的 API */
export type LiupaiElectronAPI = {
  getDesktopSources: () => Promise<DesktopSourceInfo[]>;
  openImageFile: () => Promise<string | null>;
};

declare global {
  interface Window {
    liupaiElectron?: LiupaiElectronAPI;
  }
}
