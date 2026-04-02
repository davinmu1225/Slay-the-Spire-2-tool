import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'; // React hooks：OCR 流程用 ref/effect
import { ChevronDown, ChevronRight, Info, Layers, Search, Sparkles } from 'lucide-react';
import { Converter } from 'opencc-js';
import { CharacterType, DesktopSourceInfo, ScoringResult, Tier, ViewType } from './types'; // 含 Electron 擷取型別
import { ARCHETYPE_GUIDES, CARDS, STARTERS } from './constants';
import { calcArchetypeLiveScores, normalizeName } from './utils/scoring';
import { matchOcrPerCellTexts, matchOcrTextToCards, type OcrCardHit } from './utils/ocrMatch'; // OCR 對牌表（整張／分格）
import { isGeminiOcrConfigured, isRapidOcrProxyEnabled, runUnifiedOneClickOcr } from './utils/ocrUnified'; // 單一圖片識別管線
import { resolveCardEffectTraditional } from './utils/cardEffectLookup'; // 圖鑑能力（繁中優先，與卡牌圖鑑同源）
import { findGuideForArchetype } from './utils/guideLookup'; // 流派名對齊攻略列
import { GuideTextWithCardLinks } from './components/GuideTextWithCardLinks'; // 攻略內文牌名可點開圖鑑
import { buildCardDisplayResolver } from './utils/cardDisplayName'; // 資料鍵 → 介面繁體牌名
import { toTraditionalZh } from './utils/toTraditionalZh'; // 攻略／流派文案：簡體資料轉繁體顯示
import cardCatalogJson from '../data/card_catalog.json'; // 圖鑑全卡（slug 唯一）
import { CARD_CHARACTER_ZH, CARD_RARITY_ZH, CARD_TYPE_ZH, zhLabel } from './uiLabels'; // 圖鑑英文欄位 → 介面繁體
import cardEffectMap from '../data/card_effect_map_zh_tw.json';

const TIER_COLORS: Record<Tier, string> = {
  S: 'border-rose-400/45 text-rose-100/95 bg-rose-500/15 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]',
  A: 'border-violet-400/40 text-violet-100/90 bg-violet-500/12 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]',
  B: 'border-teal-400/35 text-teal-50/90 bg-teal-500/12 shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]',
  C: 'border-white/12 text-[var(--tm)] bg-white/[0.04]',
  D: 'border-white/10 text-[var(--td)] bg-white/[0.03]',
  '?': 'border-white/10 text-[var(--td)] bg-white/[0.03]',
};

/** localStorage：新手引導條是否關閉 */
const LS_ONBOARDING_DISMISSED = 'liupai-onboarding-dismissed';
/** localStorage：使用說明是否收合（'1' = 已收合） */
const LS_GUIDE_COLLAPSED = 'liupai-guide-collapsed';
/** localStorage：已存檔的牌庫快照（可跨關頁隔天恢復） */
const LS_SAVED_DECK_V1 = 'liupai-saved-deck-v1';

/** 牌庫存檔結構：保留職業與當前模擬牌庫張數 */
type SavedDeckSnapshotV1 = {
  v: 1;
  savedAt: number;
  char: CharacterType;
  pickedCounts: Record<string, number>;
  manualDeck: string;
};

/** 讀取 localStorage 的存檔快照（容錯：失敗就回傳 null） */
function getSavedDeckSnapshotV1(): SavedDeckSnapshotV1 | null {
  if (typeof window === 'undefined') return null; // 伺服器渲染保護
  try {
    const raw = localStorage.getItem(LS_SAVED_DECK_V1);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedDeckSnapshotV1> | null;
    if (!parsed || parsed.v !== 1) return null;
    const validChars: CharacterType[] = ['Ironclad', 'Silent', 'Regent', 'Necrobinder', 'Defect', 'Colorless']; // 合法職業白名單
    if (!parsed.char || !validChars.includes(parsed.char as CharacterType)) return null; // 防止讀到非法字串
    if (!parsed.pickedCounts || typeof parsed.pickedCounts !== 'object') return null;

    // 清理掉非 number 的值，並剔除 0 或負數，避免 UI/計算異常
    const cleanedPickedCounts: Record<string, number> = {};
    for (const [k, v] of Object.entries(parsed.pickedCounts as Record<string, unknown>)) {
      if (typeof v === 'number' && v > 0) cleanedPickedCounts[k] = v;
    }
    const cleanedManualDeck = typeof parsed.manualDeck === 'string' ? parsed.manualDeck : '';

    const savedAt = typeof parsed.savedAt === 'number' ? parsed.savedAt : Date.now();
    return {
      v: 1,
      savedAt,
      char: parsed.char as CharacterType,
      pickedCounts: cleanedPickedCounts,
      manualDeck: cleanedManualDeck,
    };
  } catch {
    return null; // 隱私模式、資料被改壞等狀況下不影響使用
  }
}

const CHARACTER_OPTIONS: Array<{ id: CharacterType; icon: string; label: string; blurb: string }> = [
  { id: 'Ironclad', icon: '🛡', label: '鐵甲', blurb: '力量、防禦、消耗' },
  { id: 'Silent', icon: '🗡', label: '靜默', blurb: '棄牌、毒、敏捷' },
  { id: 'Regent', icon: '👑', label: '王攝', blurb: '星能、光輝、爆發' },
  { id: 'Necrobinder', icon: '💀', label: '死靈', blurb: '災厄、靈魂、召喚' },
  { id: 'Defect', icon: '🤖', label: '機械', blurb: '電球、冰、爪擊' },
];

/** 圖鑑職業篩選：含全部與無色 */
type LibraryCharFilter = 'ALL' | CharacterType;

const LIBRARY_CHARACTER_FILTERS: Array<{ id: LibraryCharFilter; icon: string; label: string }> = [
  { id: 'ALL', icon: '📋', label: '全部' },
  ...CHARACTER_OPTIONS,
  { id: 'Colorless', icon: '⚪', label: '無色' },
];

/** 單張圖鑑列（來自 card_catalog.json） */
type CatalogCardRow = (typeof cardCatalogJson.cards)[number];

const toSimplified = Converter({ from: 'tw', to: 'cn' });

function normalizeSearchText(input: string): string {
  return toSimplified(input).trim().toLowerCase();
}

type CardEffectItem = {
  effectZhTw?: string;
  effectZhCn?: string;
};

/** 攻略牌名浮層：簡體鍵＋點擊處螢幕座標（錨點） */
type GuideCardPreviewState = {
  cardKey: string;
  anchor: { left: number; top: number; width: number; height: number; bottom: number };
};

/** 浮在錨點上方；上方空間不足則改下方，水平置中並避免貼邊 */
function guidePopoverPosition(anchor: GuideCardPreviewState['anchor']): React.CSSProperties {
  const cx = anchor.left + anchor.width / 2;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const estPopoverH = 220;
  const gap = 8;
  const spaceAbove = anchor.top;
  const spaceBelow = vh - anchor.bottom;
  const placeAbove = spaceAbove >= estPopoverH || spaceAbove > spaceBelow;

  const maxW = Math.min(384, vw - 16);
  const halfW = maxW / 2;
  const leftPx = Math.min(Math.max(cx, halfW + 8), vw - halfW - 8);

  return {
    position: 'fixed',
    left: leftPx,
    zIndex: 102,
    maxWidth: 'min(24rem, calc(100vw - 1rem))',
    ...(placeAbove
      ? { top: anchor.top, transform: `translate(-50%, calc(-100% - ${gap}px))` }
      : { top: anchor.bottom, transform: `translate(-50%, ${gap}px)` }),
  };
}

export default function App() {
  /** 初次載入：若你之前按過「存檔」，就直接把牌庫恢復回來 */
  const initialSavedDeck = getSavedDeckSnapshotV1(); // 讀 localStorage 一次（純計算，非 hook）
  /** 初次載入：顯示「已存檔」時間用 */
  const initialSavedAt = initialSavedDeck?.savedAt ?? null; // 只要存在就顯示

  const [view, setView] = useState<ViewType>('advisor');
  const [char, setChar] = useState<CharacterType | ''>(initialSavedDeck?.char ?? '');
  const [libraryCharFilter, setLibraryCharFilter] = useState<LibraryCharFilter>('ALL'); // 圖鑑預設全職業
  const [librarySearch, setLibrarySearch] = useState(''); // 圖鑑關鍵字（繁簡皆會正規成簡體比對）
  const [pickedCounts, setPickedCounts] = useState<Record<string, number>>(initialSavedDeck?.pickedCounts ?? {});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [guidesByChar, setGuidesByChar] = useState(ARCHETYPE_GUIDES);

  const [manualDeck, setManualDeck] = useState<string>(initialSavedDeck?.manualDeck ?? '');
  const [quickSearch, setQuickSearch] = useState('');
  const [tierFilter, setTierFilter] = useState<Tier | 'ALL'>('S');
  const [savedDeckAt, setSavedDeckAt] = useState<number | null>(initialSavedAt);
  const [saveNotice, setSaveNotice] = useState<string | null>(null); // 存檔成功後短暫顯示

  /** 新手頂部引導條（可「知道了」關閉並寫入 localStorage） */
  const [showOnboarding, setShowOnboarding] = useState(() => {
    if (typeof window === 'undefined') return true;
    try {
      return localStorage.getItem(LS_ONBOARDING_DISMISSED) !== '1';
    } catch {
      return true;
    }
  });
  /** 使用說明 details 是否展開（與 localStorage 同步） */
  const [guideDetailsOpen, setGuideDetailsOpen] = useState(() => {
    if (typeof window === 'undefined') return true;
    try {
      return localStorage.getItem(LS_GUIDE_COLLAPSED) !== '1';
    } catch {
      return true;
    }
  });

  const isElectron = typeof window !== 'undefined' && !!window.liupaiElectron; // 是否跑在 Electron（有 preload API）
  const [ocrImageDataUrl, setOcrImageDataUrl] = useState<string | null>(null); // 當前待辨識圖（data URL）
  const [ocrRawText, setOcrRawText] = useState(''); // OCR 原始文字（顯示／手改）
  const [ocrCellTexts, setOcrCellTexts] = useState<string[] | null>(null); // 非 null 時依「分格」比對，避免橫向串行
  const [ocrHits, setOcrHits] = useState<OcrCardHit[]>([]); // 對牌表命中列
  const [ocrBusy, setOcrBusy] = useState(false); // OCR 執行中
  const [ocrError, setOcrError] = useState<string | null>(null); // 錯誤訊息
  /** 合併／覆寫牌庫前快照，供「還原」誤操作 */
  const [ocrDeckUndoSnapshot, setOcrDeckUndoSnapshot] = useState<Record<string, number> | null>(null);
  const pickedCountsRef = useRef(pickedCounts); // 與 pickedCounts 同步，合併前取快照用
  pickedCountsRef.current = pickedCounts; // 每輪渲染更新
  const prevCharForOcrRef = useRef<CharacterType | ''>(''); // 換角時不重用最後勾選狀態
  const [sourcePickerOpen, setSourcePickerOpen] = useState(false); // 視窗選擇器開關
  const [desktopSources, setDesktopSources] = useState<DesktopSourceInfo[]>([]); // 可擷取來源清單
  const fileInputRef = useRef<HTMLInputElement | null>(null); // 隱藏檔案輸入（瀏覽器／後備）

  /** 截圖讀牌面板顯示開關：預設隱藏，避免資訊一開始就塞太多 */
  const [ocrPanelShown, setOcrPanelShown] = useState(false);

  /** 攻略段落內點牌名後，浮層預覽圖鑑能力（含錨點） */
  const [guideCardPreview, setGuideCardPreview] = useState<GuideCardPreviewState | null>(null);
  const guidePopoverRef = useRef<HTMLDivElement | null>(null);

  /** 點牌名：記錄鍵與按鈕位置，供浮層對齊 */
  const openGuideCardPreview = useCallback((cardKey: string, anchorRect: DOMRectReadOnly) => {
    setGuideCardPreview({
      cardKey,
      anchor: {
        left: anchorRect.left,
        top: anchorRect.top,
        width: anchorRect.width,
        height: anchorRect.height,
        bottom: anchorRect.bottom,
      },
    });
  }, []);

  const guides = char ? guidesByChar[char] ?? [] : [];
  const allCardsForChar = char ? CARDS[char] ?? [] : [];
  const cardEffectByName = cardEffectMap as Record<string, CardEffectItem>;
  const geminiOcrOn = useMemo(() => isGeminiOcrConfigured(), []); // 建置時注入的金鑰是否存在（雲端 OCR）
  const rapidOcrOn = useMemo(() => isRapidOcrProxyEnabled(), []); // 後端 RapidOCR（start:proxy + Python）

  const catalogAllCards = cardCatalogJson.cards as CatalogCardRow[]; // 圖鑑母體（API 同步筆數）

  /** 流派顧問內牌名顯示：對齊「卡牌圖鑑」繁體；內部 pickedCounts 等仍用原鍵 */
  const displayCardNameZh = useMemo(() => buildCardDisplayResolver(catalogAllCards), [catalogAllCards]);

  /** 核心牌牌名（簡體鍵）→ 圖鑑能力（繁中優先，與「卡牌圖鑑」同源） */
  const coreCardEffectText = useCallback(
    (cardNameSimplified: string, override?: string) => {
      const o = (override || '').trim();
      if (o) return o;
      return resolveCardEffectTraditional(cardNameSimplified, cardEffectByName, catalogAllCards);
    },
    [cardEffectByName, catalogAllCards],
  );

  const filteredLibraryCards = useMemo(() => {
    const q = normalizeSearchText(librarySearch); // 搜尋字轉簡體小寫，繁體輸入可對到簡中欄位
    return catalogAllCards.filter((c) => {
      if (libraryCharFilter !== 'ALL' && c.character !== libraryCharFilter) return false; // 職業篩選
      if (!q) return true; // 空搜尋：全顯示（仍受職業篩選）
      const blob = [
        c.nameZhCn,
        c.nameZhTw,
        c.nameEn,
        c.slug,
        c.character,
        c.type,
        c.rarity,
        c.effectZhCn,
        c.effectZhTw,
      ]
        .map((x) => normalizeSearchText(String(x ?? '')))
        .join('\n'); // 可搜牌名／英文／slug／職業類型稀有／效果內文
      return blob.includes(q); // 子字串命中
    });
  }, [catalogAllCards, libraryCharFilter, librarySearch]);

  const liveScores = useMemo(() => {
    if (!char) return [];
    const weighted = calcArchetypeLiveScores(char, pickedCounts, 10, 4);
    return weighted;
  }, [char, pickedCounts]);

  const searchEntries = useMemo(() => {
    if (!char) return [];
    const entries: Array<{
      card: string;
      archetype: string;
      kind: 'core' | 'support';
      reason?: string;
      effectOverride?: string;
      key: string;
    }> = [];
    for (const arch of liveScores) {
      const guide = findGuideForArchetype(guides, arch.name);
      if (!guide) continue;
      for (const core of guide.coreCards) {
        entries.push({
          card: core.card,
          archetype: arch.name,
          kind: 'core',
          reason: core.reason,
          effectOverride: core.effectOverride,
          key: `${arch.name}-core-${core.card}`,
        });
      }
      for (const card of guide.supportCards) {
        entries.push({
          card,
          archetype: arch.name,
          kind: 'support',
          key: `${arch.name}-support-${card}`,
        });
      }
    }
    return entries;
  }, [char, guides, liveScores]);

  const cardTierMap = useMemo(() => {
    const m = new Map<string, Tier>();
    for (const c of allCardsForChar) {
      if (!m.has(c.cn)) m.set(c.cn, c.tier);
    }
    return m;
  }, [allCardsForChar]);

  /** 用於在攻略全文辨識可點擊牌名（當前職業牌庫內所有簡體鍵） */
  const guideLinkCardNames = useMemo(
    () => (char ? [...new Set((CARDS[char] || []).map((c) => c.cn))] : []),
    [char],
  );

  const tierEntries = useMemo(() => {
    const dedup = new Map<
      string,
      {
        card: string;
        tier: Tier;
        archetypes: string[];
        reason: string;
        kind: 'core' | 'support';
        effectOverride?: string;
      }
    >();
    for (const arch of liveScores) {
      const guide = findGuideForArchetype(guides, arch.name);
      if (!guide) continue;
      for (const core of guide.coreCards) {
        const tier = cardTierMap.get(core.card) || core.tier;
        const key = `core-${core.card}`;
        if (!dedup.has(key)) {
          dedup.set(key, {
            card: core.card,
            tier,
            archetypes: [arch.name],
            reason: core.reason,
            kind: 'core',
            effectOverride: core.effectOverride,
          });
        } else {
          const row = dedup.get(key)!;
          row.archetypes.push(arch.name);
          if (!row.effectOverride && core.effectOverride) row.effectOverride = core.effectOverride;
        }
      }
      for (const s of guide.supportCards) {
        const tier = cardTierMap.get(s) || 'C';
        const key = `support-${s}`;
        if (!dedup.has(key)) {
          dedup.set(key, { card: s, tier, archetypes: [arch.name], reason: '輔助加分卡，可加速成型。', kind: 'support' });
        } else {
          dedup.get(key)!.archetypes.push(arch.name);
        }
      }
    }
    const arr = Array.from(dedup.values()).sort((a, b) => {
      const order: Record<Tier, number> = { S: 0, A: 1, B: 2, C: 3, D: 4, '?': 5 };
      return order[a.tier] - order[b.tier] || a.card.localeCompare(b.card, 'zh-Hans');
    });
    return tierFilter === 'ALL' ? arr : arr.filter((x) => x.tier === tierFilter);
  }, [cardTierMap, guides, liveScores, tierFilter]);

  /** 快速搜尋：流派指南內牌優先，其餘可命中職業「全卡評級表」（如痛擊）避免以為沒收錄 */
  type QuickMatchRow =
    | {
        matchFrom: 'guide';
        card: string;
        archetype: string;
        kind: 'core' | 'support';
        reason?: string;
        effectOverride?: string;
        key: string;
      }
    | { matchFrom: 'catalog'; card: string; tier: Tier; key: string };

  const quickMatches = useMemo((): QuickMatchRow[] => {
    const q = normalizeSearchText(quickSearch);
    if (!q || !char) return [];
    const inGuide = new Set(searchEntries.map((e) => e.card)); // 已在指南表內的牌（不重複出全卡列）
    const guideRows: QuickMatchRow[] = searchEntries
      .filter((e) => {
        const card = normalizeSearchText(e.card);
        const archetype = normalizeSearchText(e.archetype);
        return card.includes(q) || archetype.includes(q);
      })
      .map((e) => ({
        matchFrom: 'guide' as const,
        card: e.card,
        archetype: e.archetype,
        kind: e.kind,
        reason: e.reason,
        effectOverride: e.effectOverride,
        key: e.key,
      }));
    const catalogRows: Extract<QuickMatchRow, { matchFrom: 'catalog' }>[] = [];
    const catalogByCanonical = new Map<string, CatalogCardRow>(); // 簡體鍵對應圖鑑列（補繁體名與效果搜尋）
    for (const row of catalogAllCards) {
      if (row.character !== char) continue;
      catalogByCanonical.set(normalizeName(row.nameZhCn), row); // 與 scoring 同規則
    }
    for (const c of allCardsForChar) {
      if (inGuide.has(c.cn)) continue; // 指南已列出的改由 guideRows 顯示
      const cat = catalogByCanonical.get(normalizeName(c.cn)); // 同職業圖鑑列
      const cnN = normalizeSearchText(c.cn);
      const enN = normalizeSearchText(c.en);
      const twN = cat ? normalizeSearchText(cat.nameZhTw || '') : ''; // 繁體牌名（游民等站與簡中並列時可命中）
      const fx = cat
        ? normalizeSearchText(`${cat.effectZhCn || ''} ${cat.effectZhTw || ''}`)
        : ''; // 效果關鍵字
      const hit =
        cnN.includes(q) || enN.includes(q) || (twN && twN.includes(q)) || (fx && fx.includes(q)); // 四路比對
      if (!hit) continue;
      catalogRows.push({ matchFrom: 'catalog', card: c.cn, tier: c.tier, key: `catalog-${c.cn}` });
    }
    catalogRows.sort((a, b) => {
      const order: Record<Tier, number> = { S: 0, A: 1, B: 2, C: 3, D: 4, '?': 5 };
      return order[a.tier] - order[b.tier] || a.card.localeCompare(b.card, 'zh-Hans');
    });
    return [...guideRows, ...catalogRows].slice(0, 12);
  }, [quickSearch, searchEntries, allCardsForChar, char, catalogAllCards]);

  /** 本輪模擬牌庫總張數（含重複），給使用者即時回饋 */
  const pickedDeckTotalCount = useMemo(
    () =>
      (Object.values(pickedCounts) as number[]).reduce((sum, n) => sum + n, 0),
    [pickedCounts],
  );

  const applyDeckText = () => {
    if (!char || !manualDeck.trim()) return;
    const lines = manualDeck.split('\n').map((x) => x.trim()).filter(Boolean);
    const next: Record<string, number> = {};
    lines.forEach((name) => {
      next[name] = (next[name] || 0) + 1;
    });
    setPickedCounts(next);
  };

  const handlePickCount = (cardName: string, delta: number) => {
    setPickedCounts((prev) => {
      const next = { ...prev };
      const count = (next[cardName] || 0) + delta;
      if (count <= 0) delete next[cardName];
      else next[cardName] = count;
      return next;
    });
  };

  const togglePickedCard = (cardName: string) => {
    setPickedCounts((prev) => {
      const next = { ...prev };
      if (next[cardName]) delete next[cardName];
      else next[cardName] = 1;
      return next;
    });
  };

  const clearRun = () => {
    setPickedCounts({});
    setManualDeck('');
  };

  /** 刪除指定牌（把張數歸零） */
  const deletePickedCard = useCallback((cardName: string) => {
    setPickedCounts((prev) => {
      const next = { ...prev }; // 複製再刪，避免直接改動 state 物件
      delete next[cardName];
      return next;
    });
  }, []);

  /** 把目前職業 + 牌庫快照寫入 localStorage（對應你說的「存檔」） */
  const saveCurrentDeckSnapshot = useCallback(() => {
    if (!char) return; // 沒選職業就不存
    const snapshot: SavedDeckSnapshotV1 = {
      v: 1,
      savedAt: Date.now(),
      char,
      pickedCounts,
      manualDeck,
    };
    try {
      localStorage.setItem(LS_SAVED_DECK_V1, JSON.stringify(snapshot));
      setSavedDeckAt(snapshot.savedAt);
      setSaveNotice('已存檔：隔天重開會自動恢復你選的牌');
      window.setTimeout(() => setSaveNotice(null), 2500);
    } catch {
      setSaveNotice('存檔失敗：可能是瀏覽器限制 localStorage');
      window.setTimeout(() => setSaveNotice(null), 2500);
    }
  }, [char, manualDeck, pickedCounts]);

  /** 清除本地已存檔快照（你要「不要隔天恢復」就用這個） */
  const clearSavedDeckSnapshot = useCallback(() => {
    try {
      localStorage.removeItem(LS_SAVED_DECK_V1);
    } catch {
      /* 忽略 */
    }
    setSavedDeckAt(null);
    setSaveNotice('已清除已存檔快照');
    window.setTimeout(() => setSaveNotice(null), 1500);
  }, []);

  /** 目前已選牌清單（用於畫面展示 + 刪除） */
  const pickedCardEntries = useMemo(() => {
    const entries = Object.entries(pickedCounts).filter(
      (entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > 0,
    ); // 用型別守衛確保二值是 number
    return entries.sort((a, b) => a[0].localeCompare(b[0], 'zh-Hans')); // 用鍵值排序，穩定
  }, [pickedCounts]);

  /** 關閉新手引導並記住，避免每次進站都出現 */
  const dismissOnboarding = useCallback(() => {
    setShowOnboarding(false);
    try {
      localStorage.setItem(LS_ONBOARDING_DISMISSED, '1');
    } catch {
      /* 忽略私密模式等 */
    }
  }, []);

  /** 攻略牌名浮層：Esc 關閉 */
  useEffect(() => {
    if (!guideCardPreview) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setGuideCardPreview(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [guideCardPreview]);

  /** 浮層：點外面／頁面捲動／縮放時關閉；捲動浮層內文不關 */
  useEffect(() => {
    if (!guideCardPreview) return;
    const close = () => setGuideCardPreview(null);
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (guidePopoverRef.current?.contains(t)) return;
      if ((e.target as HTMLElement).closest?.('[data-guide-card-trigger="1"]')) return;
      close();
    };
    const onScrollCapture = (e: Event) => {
      const sc = e.target as Node;
      if (guidePopoverRef.current?.contains(sc)) return;
      close();
    };
    document.addEventListener('scroll', onScrollCapture, true);
    window.addEventListener('resize', close);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('scroll', onScrollCapture, true);
      window.removeEventListener('resize', close);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [guideCardPreview]);

  /** 將桌面來源一幀轉成 PNG data URL（Electron getUserMedia） */
  const captureDesktopToDataUrl = useCallback(async (sourceId: string) => {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      // Electron 桌面擷取需使用 chromeMediaSource 約束
      video: {
        // @ts-expect-error mandatory 為 Electron 擴充欄位
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: sourceId,
          maxWidth: 3840,
          maxHeight: 2160,
          maxFrameRate: 5,
        },
      },
    });
    const video = document.createElement('video'); // 隱藏 video 取幀
    video.srcObject = stream; // 綁定媒體流
    video.muted = true; // 靜音避免自動播放限制
    await video.play(); // 開始播放
    await new Promise((r) => setTimeout(r, 200)); // 稍等解碼避免黑幀
    const canvas = document.createElement('canvas'); // 離屏畫布
    canvas.width = video.videoWidth || 1280; // 寬度後備
    canvas.height = video.videoHeight || 720; // 高度後備
    const ctx = canvas.getContext('2d'); // 2D 上下文
    if (!ctx) throw new Error('無法建立 canvas 2d'); // 極少發生
    ctx.drawImage(video, 0, 0); // 畫入目前幀
    stream.getTracks().forEach((t) => t.stop()); // 停止擷取釋放資源
    video.srcObject = null; // 解除引用
    return canvas.toDataURL('image/png'); // 回傳圖片
  }, []);

  /** 開啟來源清單並顯示選擇器 */
  const openDesktopPicker = useCallback(async () => {
    if (!window.liupaiElectron) return; // 非 Electron 直接略過
    setOcrError(null); // 清錯誤
    try {
      const list = await window.liupaiElectron.getDesktopSources(); // 向主程序要清單
      setDesktopSources(list); // 存入狀態
      setSourcePickerOpen(true); // 顯示彈層
    } catch (e) {
      setOcrError(e instanceof Error ? e.message : String(e)); // 顯示失敗原因
    }
  }, []);

  /** 使用者選定來源後擷取一幀 */
  const onPickDesktopSource = useCallback(
    async (id: string) => {
      setSourcePickerOpen(false); // 關閉選擇器
      setOcrError(null); // 清錯誤
      try {
        const url = await captureDesktopToDataUrl(id); // 擷取
        setOcrImageDataUrl(url); // 顯示預覽
        setOcrRawText(''); // 清空舊 OCR
        setOcrCellTexts(null); // 清空分格狀態
        setOcrHits([]); // 清空命中
      } catch (e) {
        setOcrError(e instanceof Error ? e.message : String(e)); // 黑畫面或權限失敗
      }
    },
    [captureDesktopToDataUrl],
  );

  /** 由主程序開檔選圖（Electron） */
  const openFileFromDisk = useCallback(async () => {
    if (!window.liupaiElectron) return; // 瀏覽器後備用檔案 input
    setOcrError(null); // 清錯誤
    try {
      const dataUrl = await window.liupaiElectron.openImageFile(); // 開檔
      if (!dataUrl) return; // 取消
      setOcrImageDataUrl(dataUrl); // 預覽
      setOcrRawText(''); // 清空舊 OCR
      setOcrCellTexts(null); // 清空分格狀態
      setOcrHits([]); // 清空命中
    } catch (e) {
      setOcrError(e instanceof Error ? e.message : String(e)); // 讀檔失敗
    }
  }, []);

  /** 本機檔案選擇 onChange（非 Electron 或後備） */
  const onLocalFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; // 取第一個檔
    if (!f || !f.type.startsWith('image/')) return; // 只要圖片
    const reader = new FileReader(); // 讀成 data URL
    reader.onload = () => {
      const r = reader.result; // 讀取結果
      if (typeof r === 'string') {
        setOcrImageDataUrl(r); // 設定預覽
        setOcrRawText(''); // 清空舊 OCR
        setOcrCellTexts(null); // 清空分格狀態
        setOcrHits([]); // 清空命中
      }
    };
    reader.readAsDataURL(f); // 開始讀
    e.target.value = ''; // 允許重選同一檔
  }, []);

  /** 自動：單排三張→1×3；兩排十張寬圖→2×5；其餘整張（避免誤用 2×5 切亂格） */
  /** 圖片識別：雲端分卡（若有 API）→ 否則本機網格／整張 */
  const runOcr = useCallback(async () => {
    if (!char || !ocrImageDataUrl) return; // 需有角色與圖
    setOcrBusy(true); // 鎖定按鈕
    setOcrError(null); // 清錯誤
    try {
      const res = await runUnifiedOneClickOcr(ocrImageDataUrl); // 單一管線
      if (res.mode === 'grid') {
        setOcrCellTexts(res.cells); // 分格比對
        setOcrRawText(res.displayText); // 含 [卡 n] 或網格
      } else {
        setOcrCellTexts(null); // 全文比對
        setOcrRawText(res.displayText); // 整段 OCR
      }
    } catch (e) {
      setOcrError(e instanceof Error ? e.message : String(e)); // OCR 失敗
    } finally {
      setOcrBusy(false); // 解除鎖定
    }
  }, [char, ocrImageDataUrl]);

  /** 職業／原文／分格狀態變更時重算命中（保留使用者已勾選／取消勾選，避免手改文字就重置） */
  useEffect(() => {
    if (!char) {
      setOcrHits([]); // 無角：清空
      prevCharForOcrRef.current = ''; // 重置角追蹤
      return; // 結束
    }
    const charChanged = prevCharForOcrRef.current !== char; // 是否換角
    prevCharForOcrRef.current = char; // 更新追蹤
    if (ocrCellTexts && ocrCellTexts.length > 0) {
      setOcrHits((prev) => {
        const prevSel = charChanged ? new Map<string, boolean>() : new Map(prev.map((h) => [h.cardName, h.selected])); // 換角不繼承勾選
        const newHits = matchOcrPerCellTexts(char, ocrCellTexts); // 分格比對
        return newHits.map((h) => ({
          ...h,
          selected: prevSel.has(h.cardName) ? (prevSel.get(h.cardName) as boolean) : h.selected, // 沿用勾選
        })); // 合併結果
      });
      return; // 不再用整段原文
    }
    if (!ocrRawText.trim()) {
      setOcrHits([]); // 無文字：清空
      return; // 結束
    }
    setOcrHits((prev) => {
      const prevSel = charChanged ? new Map<string, boolean>() : new Map(prev.map((h) => [h.cardName, h.selected])); // 換角不繼承
      const newHits = matchOcrTextToCards(char, ocrRawText); // 全文比對
      return newHits.map((h) => ({
        ...h,
        selected: prevSel.has(h.cardName) ? (prevSel.get(h.cardName) as boolean) : h.selected, // 沿用勾選
      })); // 合併結果
    });
  }, [char, ocrRawText, ocrCellTexts]);

  /** 顧問頁啟用時支援 Ctrl+V 貼圖 */
  useEffect(() => {
    if (view !== 'advisor') return; // 只在顧問頁
    const onPaste = (ev: ClipboardEvent) => {
      const items = ev.clipboardData?.items; // 剪貼簿項目
      if (!items) return; // 無資料
      for (let i = 0; i < items.length; i += 1) {
        const it = items[i]; // 單一項目
        if (it.type.startsWith('image/')) {
          const file = it.getAsFile(); // 轉成檔案物件
          if (!file) continue; // 略過
          const reader = new FileReader(); // 讀 data URL
          reader.onload = () => {
            const r = reader.result; // 結果
            if (typeof r === 'string') {
              setOcrImageDataUrl(r); // 設定圖
              setOcrRawText(''); // 清空舊 OCR
              setOcrCellTexts(null); // 清空分格狀態
              setOcrHits([]); // 清空命中
            }
          };
          reader.readAsDataURL(file); // 讀取
          ev.preventDefault(); // 避免貼到別處
          break; // 只處理第一張圖
        }
      }
    };
    window.addEventListener('paste', onPaste); // 註冊
    return () => window.removeEventListener('paste', onPaste); // 清除
  }, [view]);

  const toggleOcrHit = useCallback((key: string) => {
    setOcrHits((prev) => prev.map((h) => (h.key === key ? { ...h, selected: !h.selected } : h))); // 切換勾選
  }, []);

  const mergeOcrIntoDeck = useCallback(() => {
    if (!char) return; // 需有角色
    setOcrDeckUndoSnapshot({ ...pickedCountsRef.current }); // 合併前牌庫快照（還原用）
    setPickedCounts((prev) => {
      const next = { ...prev }; // 複製舊牌庫
      ocrHits.filter((h) => h.selected).forEach((h) => {
        next[h.cardName] = (next[h.cardName] || 0) + 1; // 勾選者各 +1
      });
      return next; // 回傳新牌庫
    });
  }, [char, ocrHits]);

  const replaceDeckWithOcr = useCallback(() => {
    if (!char) return; // 需有角色
    setOcrDeckUndoSnapshot({ ...pickedCountsRef.current }); // 覆寫前快照
    const next: Record<string, number> = {}; // 新牌庫
    ocrHits.filter((h) => h.selected).forEach((h) => {
      next[h.cardName] = (next[h.cardName] || 0) + 1; // 同名累加（通常 1）
    });
    setPickedCounts(next); // 覆寫
  }, [char, ocrHits]);

  /** 還原到上次「合併入牌庫／覆寫牌庫」之前 */
  const undoOcrDeckApply = useCallback(() => {
    if (!ocrDeckUndoSnapshot) return; // 無快照
    setPickedCounts({ ...ocrDeckUndoSnapshot }); // 還原
    setOcrDeckUndoSnapshot(null); // 清快照（避免連續還原誤用）
  }, [ocrDeckUndoSnapshot]);

  const clearOcrPanel = useCallback(() => {
    setOcrImageDataUrl(null); // 清圖
    setOcrRawText(''); // 清文字
    setOcrCellTexts(null); // 清分格
    setOcrHits([]); // 清命中
    setOcrError(null); // 清錯誤
    setOcrDeckUndoSnapshot(null); // 清還原快照（辨識區清空視為新回合）
  }, []);

  /** 換職業時清掉 OCR 牌庫還原快照（避免還原到別角） */
  useEffect(() => {
    setOcrDeckUndoSnapshot(null); // 重置
  }, [char]);

  /** 攻略牌預覽浮層用：避免在 JSX 重複呼叫圖鑑解析 */
  const guidePreviewTier = guideCardPreview ? cardTierMap.get(guideCardPreview.cardKey) : undefined;
  const guidePreviewEffectText = guideCardPreview ? coreCardEffectText(guideCardPreview.cardKey) : '';

  /** 浮層 fixed 座標（依錨點即時計算） */
  const guidePopoverStyle = useMemo(
    () => (guideCardPreview ? guidePopoverPosition(guideCardPreview.anchor) : undefined),
    [guideCardPreview],
  );

  return (
    <div className="min-h-screen flex flex-col selection:bg-[var(--gold)]/25 selection:text-[var(--tx)]">
      <header className="app-header">
        <p className="text-xs font-semibold uppercase tracking-[0.35em] text-[var(--gold)]/75 mb-2 font-sans">Slay the Spire II</p>
        <h1 className="font-cinzel text-4xl sm:text-5xl font-bold tracking-[0.1em] app-title-gradient px-2">
          殺戮尖塔2 流派顧問
        </h1>
        <p className="text-[var(--tm)] text-base sm:text-lg mt-3 max-w-2xl mx-auto leading-relaxed font-medium space-y-1">
          <span className="block">本頁是<strong className="text-[var(--tx)]">線上模擬</strong>：不連遊戲、不改存檔。</span>
          <span className="block text-[var(--td)] text-base font-normal">
            照三步：選職業 → 加牌到模擬牌庫 → 左側看哪個流派最吻合；點流派列可讀攻略。
          </span>
        </p>
      </header>

      <div className="app-toolbar">
        <div className="app-segmented">
          <button
            type="button"
            onClick={() => setView('advisor')}
            className={`rounded-[10px] px-5 py-2.5 text-base font-medium min-h-[44px] transition-all duration-200 ${
              view === 'advisor'
                ? 'bg-[rgba(201,167,92,0.22)] text-[var(--gold-bright)] shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]'
                : 'text-[var(--tm)] hover:bg-white/[0.06] hover:text-[var(--tx)]'
            }`}
          >
            流派顧問
          </button>
          <button
            type="button"
            onClick={() => setView('library')}
            className={`rounded-[10px] px-5 py-2.5 text-base font-medium min-h-[44px] transition-all duration-200 ${
              view === 'library'
                ? 'bg-[rgba(201,167,92,0.22)] text-[var(--gold-bright)] shadow-[inset_0_1px_0_rgba(255,255,255,0.1)]'
                : 'text-[var(--tm)] hover:bg-white/[0.06] hover:text-[var(--tx)]'
            }`}
          >
            卡牌圖鑑
          </button>
        </div>
        <button
          type="button"
          onClick={clearRun}
          className="app-btn-ghost app-btn-danger text-base min-h-[44px] px-4"
          title="只清空本頁的模擬牌庫與輸入，不影響遊戲本體"
        >
          重置本輪
        </button>
      </div>
      {view === 'advisor' ? (
        <p className="max-w-7xl mx-auto w-full px-4 sm:px-6 pb-1 text-center text-xs text-[var(--td)]">
          與遊戲無連線；頂部「重置本輪」僅重設此網頁。
        </p>
      ) : null}

      <main className="max-w-7xl mx-auto w-full p-4 sm:p-6 flex-1">
        {view === 'advisor' ? (
          <div className="space-y-3">
            {showOnboarding ? (
              <section
                className="app-panel p-4 sm:p-5 border-[var(--gold)]/35 bg-[linear-gradient(145deg,rgba(201,167,92,0.12),rgba(18,21,28,0.92))] shadow-[0_8px_32px_rgba(0,0,0,0.35)]"
                aria-label="新手引導"
              >
                <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                  <div className="min-w-0 space-y-3">
                    <div className="flex items-center gap-2 text-[var(--gold)] font-cinzel text-lg tracking-wide">
                      <Sparkles className="w-5 h-5 shrink-0" aria-hidden />
                      第一次用？照這三步
                    </div>
                    <ol className="list-decimal pl-5 space-y-2 text-[var(--tm)] text-base leading-relaxed">
                      <li>
                        <strong className="text-[var(--tx)]">選職業</strong>（跟你在遊戲裡玩的角色一致即可）。
                      </li>
                      <li>
                        <strong className="text-[var(--tx)]">加牌</strong>：窄螢幕請先<strong className="text-[var(--tx)]">往下滑</strong>到「加牌與牌表」，用搜尋或{' '}
                        <span className="font-mono text-[var(--gold)]">+</span>；寬螢幕在右欄。
                      </li>
                      <li>
                        <strong className="text-[var(--tx)]">看左側％</strong>：數字代表「目前模擬牌庫有多貼近該流派」，點列可展開攻略。
                      </li>
                    </ol>
                    <p className="text-sm text-[var(--td)] border-l-2 border-[var(--teal)]/40 pl-3">
                      「截圖讀牌」在頁面下方、預設收合——不熟時可先略過；辨識準度依設定與圖片而定。
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={dismissOnboarding}
                    className="shrink-0 rounded-xl border border-[var(--gold)]/50 bg-[rgba(201,167,92,0.12)] px-4 py-2.5 text-sm font-medium text-[var(--gold-bright)] min-h-[44px] hover:bg-[rgba(201,167,92,0.2)] transition-colors self-start lg:self-center"
                  >
                    知道了，收起
                  </button>
                </div>
              </section>
            ) : null}

            <section className="app-panel p-2.5 sm:p-3">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3 mb-2">
                <span className="font-cinzel text-sm text-[var(--gold)] tracking-wider">選職業</span>
                <span className="text-xs text-[var(--td)] sm:text-right">不確定就選你開局那位；下方小字是粗略風格提示。</span>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                {CHARACTER_OPTIONS.map((item) => (
                  <button
                    key={item.id}
                    onClick={() => {
                      setChar(item.id);
                      setExpanded({});
                      setPickedCounts({});
                      setManualDeck(STARTERS[item.id].map((x) => x.n).join('\n'));
                    }}
                    className={`px-3 py-2 sm:px-4 sm:py-2.5 text-base rounded-xl border text-left flex items-start gap-2 font-medium min-h-[44px] transition-all duration-200 max-w-[11rem] sm:max-w-none ${
                      char === item.id
                        ? 'border-[var(--gold)] text-[var(--gold-bright)] bg-[rgba(201,167,92,0.14)] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)] ring-1 ring-[var(--gold)]/25'
                        : 'border-white/[0.1] text-[var(--tm)] hover:border-[var(--gold)]/45 hover:bg-white/[0.04]'
                    }`}
                  >
                    <span className="text-xl leading-none shrink-0 pt-0.5" aria-hidden>
                      {item.icon}
                    </span>
                    <span className="flex min-w-0 flex-col items-start gap-0.5">
                      <span className="text-[var(--tx)] leading-tight">{item.label}</span>
                      <span className="text-[11px] sm:text-xs font-normal text-[var(--td)] leading-snug">{item.blurb}</span>
                    </span>
                  </button>
                ))}
              </div>
            </section>

            <details
              className="app-panel p-3 sm:p-4 border border-[var(--gold)]/25 bg-[rgba(201,167,92,0.05)]"
              open={guideDetailsOpen}
              onToggle={(e) => {
                const el = e.currentTarget;
                setGuideDetailsOpen(el.open);
                try {
                  localStorage.setItem(LS_GUIDE_COLLAPSED, el.open ? '0' : '1');
                } catch {
                  /* 忽略 */
                }
              }}
            >
              <summary className="cursor-pointer list-none flex items-center gap-2 text-base text-[var(--gold)] font-cinzel tracking-wider [&::-webkit-details-marker]:hidden">
                <Info className="w-3.5 h-3.5 shrink-0 opacity-80" aria-hidden />
                使用說明（完整版）
                <span className="text-xs text-[var(--tm)] font-normal font-sans tracking-normal">
                  {guideDetailsOpen ? '（點標題可收合）' : '（點此展開）'}
                </span>
              </summary>
              <div className="mt-2 text-base text-[var(--tm)] space-y-2.5 leading-relaxed">
                <p className="text-[var(--td)]">
                  <span className="text-[var(--gold)]">這頁在幹嘛：</span>
                  不用先搞懂自己「算哪個流派」也能先逛資料；選卡當下可以一邊對照、一邊把牌加進模擬牌庫，看左側流派排序怎麼變。
                </p>
                <div>
                  <span className="text-[var(--gold)]">還不熟流派時，可以先這樣用</span>
                  <ul className="list-disc pl-5 mt-1 space-y-0.5">
                    <li>先選職業，展開「流派推薦」任一排：看攻略摘要、核心牌與流派說明。</li>
                    <li>右側「全部流派核心卡牌」用評級鈕（S/A/B…）縮小範圍，快速掃有哪些高優先卡與它們在哪些流派出現。</li>
                    <li>同一張牌若同時掛多個流派，可從「所屬流派」與下方說明判斷你比較想走哪一邊。</li>
                  </ul>
                </div>
                <div>
                  <span className="text-[var(--gold)]">選卡／拿卡時當參考</span>
                  <ul className="list-disc pl-5 mt-1 space-y-0.5">
                    <li>右欄上方搜尋：輸入牌名或流派關鍵字，點結果即幫該牌 +1（含未列入指南的「全卡」列，標示為全卡），左側百分比會立刻重算。</li>
                    <li>左欄點流派列展開 →「核心卡牌」可逐張點選模擬拿牌（再點一次取消）。</li>
                    <li>
                      想比「拿 A 還是 B 比較值」：兩張都在右欄列表裡並排看——
                      <span className="text-[var(--tx)]">評級標籤</span>（S 通常較關鍵）、
                      <span className="text-[var(--tx)]">核心／加分</span>
                      、「圖鑑能力」與「流派說明」，一眼對照哪張更貼你想走的路。
                    </li>
                  </ul>
                </div>
                <div>
                  <span className="text-[var(--gold)]">排序怎麼讀與其他</span>
                  <ul className="list-disc pl-5 mt-1 space-y-0.5">
                    <li>百分比與名次會隨你勾的牌變動：往上擠、百分比變高，代表以你目前牌庫來說那條流派愈吻合。</li>
                    <li>微調張數用右欄每張卡旁的 <span className="font-mono text-sm">− / +</span>；整輪重來按頂部「重置本輪」。</li>
                    <li>截圖讀牌（頁面下方可收合）：貼圖辨識後勾牌合併／覆寫牌庫；誤操作可用還原或「牌庫 −1」。</li>
                  </ul>
                </div>
                <div className="pt-2 border-t border-[var(--bdr)] flex flex-wrap gap-2 items-center">
                  <button
                    type="button"
                    onClick={() => {
                      try {
                        localStorage.removeItem(LS_ONBOARDING_DISMISSED);
                      } catch {
                        /* 忽略 */
                      }
                      setShowOnboarding(true);
                    }}
                    className="text-sm px-3 py-1.5 rounded-lg border border-[var(--bdr)] text-[var(--tm)] hover:border-[var(--gold)]/45 hover:text-[var(--tx)] transition-colors"
                  >
                    再次顯示上方「新手三步」
                  </button>
                </div>
              </div>
            </details> {/* 使用說明：瀏覽／選卡／比牌價值 */}

            <section className="app-panel p-4 sm:p-5">
              {!char ? (
                <div className="rounded-2xl border border-dashed border-[var(--gold)]/25 bg-[rgba(201,167,92,0.04)] px-4 py-10 text-center space-y-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]">
                  <div className="inline-flex items-center gap-2 text-[var(--gold)] font-cinzel text-sm tracking-wider">
                    <Sparkles className="w-4 h-4" aria-hidden />
                    請先選一個職業
                  </div>
                  <p className="text-sm text-[var(--tm)] max-w-md mx-auto">
                    選好後會出現兩欄：手機上<strong className="text-[var(--tx)]">請先往下滑</strong>加牌，再看流派％。不必先懂名詞。
                  </p>
                  <div className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-sm text-[var(--td)]">
                    <span>① 選職業</span>
                    <span className="text-[var(--bdr)]">→</span>
                    <span>② 加牌（手機在下方區塊）</span>
                    <span className="text-[var(--bdr)]">→</span>
                    <span>③ 看流派％</span>
                  </div>
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="app-stat-sticky flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.12] bg-[rgba(8,9,13,0.88)] backdrop-blur-md px-4 py-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ring-1 ring-white/[0.04]">
                    <div className="flex items-center gap-2 min-w-0">
                      <Layers className="w-5 h-5 text-[var(--gold)] shrink-0" aria-hidden />
                      <span className="text-sm text-[var(--tm)] font-medium">本輪模擬牌庫</span>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap justify-end">
                      <span
                        className={`font-cinzel text-lg tabular-nums font-semibold ${
                          pickedDeckTotalCount > 0 ? 'text-[var(--gold)]' : 'text-[var(--td)]'
                        }`}
                      >
                        {pickedDeckTotalCount} 張
                      </span>
                      <button
                        type="button"
                        onClick={saveCurrentDeckSnapshot}
                        disabled={!char}
                        className="px-3 py-2 text-sm font-medium border border-[var(--bdr)] rounded-lg bg-black/20 hover:border-[var(--gold)] hover:bg-[var(--gold)]/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        title="把目前職業與選牌存到本機，隔天重開可自動恢復"
                      >
                        存檔
                      </button>
                      {savedDeckAt ? (
                        <button
                          type="button"
                          onClick={clearSavedDeckSnapshot}
                          className="px-3 py-2 text-sm font-medium border border-[var(--bdr)] rounded-lg bg-black/20 hover:border-[var(--rl)] hover:bg-[rgba(255,77,79,0.10)] transition-colors"
                          title="清除已存檔快照（隔天重開就不會再自動恢復）"
                        >
                          清除已存檔
                        </button>
                      ) : null}
                    </div>
                  </div>

                  {saveNotice ? (
                    <div className="text-sm text-[var(--gold)] border border-[var(--gold)]/30 bg-[rgba(201,167,92,0.08)] rounded-lg px-3 py-2">
                      {saveNotice}
                    </div>
                  ) : null}

                  <div className="text-xs text-[var(--td)] leading-relaxed border border-white/[0.06] bg-[rgba(0,0,0,0.15)] rounded-lg px-3 py-2">
                    <span className="text-[var(--gold)] font-medium">存檔怎麼用：</span>
                    你在「選職業 + 加牌」到一半後按下 <span className="text-[var(--tx)] font-medium">存檔</span>，隔天重開同一個頁面（同一個瀏覽器）就會自動恢復職業與牌庫。
                    你中途有刪除/再加牌想要更新隔天內容，請再按一次 <span className="text-[var(--tx)] font-medium">存檔</span>。
                    {savedDeckAt ? (
                      <span className="block mt-1">
                        目前偵測到上次存檔時間：<span className="text-[var(--tm)]">{new Date(savedDeckAt).toLocaleString()}</span>
                      </span>
                    ) : null}
                  </div>

                  {pickedDeckTotalCount > 0 ? (
                    <div className="app-panel-muted rounded-xl p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-cinzel text-base text-[var(--gold)] tracking-wider">目前已選牌（可刪除）</h3>
                        <button
                          type="button"
                          onClick={() => setPickedCounts({})}
                          className="text-sm px-3 py-2 border border-[var(--bdr)] rounded-lg bg-black/15 hover:border-[var(--rl)] hover:text-[var(--rl)] transition-colors"
                          title="清空這次模擬牌庫（不影響已存檔快照）"
                        >
                          清空本輪
                        </button>
                      </div>
                      <div className="mt-3 flex flex-wrap gap-2">
                        {pickedCardEntries.map(([cardName, count]) => (
                          <div
                            key={cardName}
                            className="flex items-center gap-2 px-3 py-2 border border-[var(--bdr)] rounded-lg bg-black/20 hover:border-[var(--gold)]/35 transition-colors"
                          >
                            <span className="text-sm text-[var(--tx)]">{displayCardNameZh(cardName)}</span>
                            <span className="text-xs px-2 py-0.5 rounded border border-[var(--gold)]/25 text-[var(--tm)] bg-[rgba(201,167,92,0.08)]">
                              {count} 張
                            </span>
                            <button
                              type="button"
                              onClick={() => deletePickedCard(cardName)}
                              className="text-xs px-2 py-1 rounded border border-[var(--bdr)] text-[var(--td)] hover:border-[var(--rl)] hover:text-[var(--rl)] transition-colors"
                              title="刪除此牌（把張數歸零）"
                            >
                              刪除
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {pickedDeckTotalCount === 0 ? (
                    <div className="rounded-xl border border-[var(--teal)]/30 bg-[rgba(110,184,168,0.08)] px-4 py-3 text-sm text-[var(--tm)] leading-relaxed">
                      <span className="font-medium text-[var(--teal)]">下一步：</span>
                      先到<strong className="text-[var(--tx)]">下方「加牌與牌表」</strong>
                      （手機已自動排在較上方）用搜尋或 + 加幾張牌，左側百分比才會明顯變化。％不是「強度評分」，是
                      <strong className="text-[var(--tx)]">吻合度</strong>。
                    </div>
                  ) : null}

                  <div className="grid grid-cols-1 xl:grid-cols-[1fr_1fr] gap-4 xl:gap-6">
                  {/* 流派推薦區塊：只用「青綠」做區分（避免顏色種類過多） */}
                  <div className="app-workspace-col app-workspace-col--a order-2 xl:order-1 p-3 sm:p-4 min-w-0 border border-[var(--teal)]/25 bg-[rgba(110,184,168,0.05)] rounded-xl">
                    <div className="mb-3 space-y-1">
                      <h2 className="font-cinzel text-base text-[var(--gold)] tracking-wider flex items-center gap-2">
                        <span className="flex h-7 w-7 items-center justify-center rounded-md bg-[var(--gold)]/15 text-xs font-sans text-[var(--gold)]">2</span>
                        流派推薦（即時排序）
                      </h2>
                      <p className="text-sm text-[var(--tm)] leading-snug pl-9 sm:pl-9">依你加的牌計算；點任一排展開攻略與核心牌。</p>
                    </div>
                    <div className="space-y-2">
                      {liveScores.map((arch, idx) => {
                        const isOpen = !!expanded[arch.name];
                        const guideForArch = findGuideForArchetype(guides, arch.name);
                        return (
                          <div
                            key={arch.name}
                            className={`rounded-xl border transition-all duration-200 ${
                              isOpen
                                ? 'border-[var(--gold)]/45 bg-[rgba(201,167,92,0.08)] shadow-lg shadow-black/25 ring-1 ring-[var(--gold)]/20'
                                : 'border-white/[0.08] bg-[rgba(18,21,28,0.55)] hover:border-[var(--gold)]/35 hover:shadow-md hover:shadow-black/20'
                            }`}
                          >
                            <button
                              className="w-full px-3 py-3 flex items-center justify-between text-left min-h-[52px] transition-colors"
                              onClick={() => {
                                setExpanded((prev) => ({ ...prev, [arch.name]: !prev[arch.name] }));
                              }}
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className={`text-sm px-2 py-0.5 rounded border font-cinzel ${idx === 0 ? 'border-[var(--gold)] text-[var(--gold)]' : 'border-[var(--bdr)] text-[var(--td)]'}`}>#{idx + 1}</span>
                                  <div className="text-base font-medium text-[var(--tx)] truncate">{toTraditionalZh(arch.name)}</div>
                                </div>
                                <div className="mt-1 grid grid-cols-2 gap-x-3 text-sm text-[var(--tm)]">
                                  <span>核心命中：{arch.coreHits ?? 0}</span>
                                  <span>輔助命中：{arch.supportHits ?? 0}</span>
                                </div>
                              </div>
                              <div className="flex items-center gap-2 pl-2">
                                <span className="text-[var(--gold)] font-cinzel text-lg min-w-[52px] text-right tabular-nums">{arch.pct}%</span>
                                {isOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                              </div>
                            </button>
                            <div className="px-3 pb-2">
                                  <div className="h-1.5 rounded bg-black/20 overflow-hidden">
                                <div className="h-full bg-gradient-to-r from-[var(--teal)] to-[var(--gold)]" style={{ width: `${arch.pct}%` }} />
                              </div>
                            </div>
                            {isOpen && (
                              <div className="px-3 pb-3 text-sm text-[var(--tm)] border-t border-[var(--bdr)] pt-2 space-y-2">
                                <div className="app-inset">
                                  <span className="text-[var(--gold)] font-cinzel tracking-wide text-sm">怎麼玩</span>
                                  <div className="mt-1 leading-relaxed">
                                    <GuideTextWithCardLinks
                                      simplifiedText={guideForArch?.playstyle || '待補充'}
                                      cardNameKeys={guideLinkCardNames}
                                      displayCardNameZh={displayCardNameZh}
                                      toTraditionalZh={toTraditionalZh}
                                      onPreviewCard={openGuideCardPreview}
                                    />
                                  </div>
                                </div>
                                <div className="app-inset">
                                  <span className="text-[var(--gold)] font-cinzel tracking-wide text-sm">怎麼構成</span>
                                  <div className="mt-1 leading-relaxed">
                                    <GuideTextWithCardLinks
                                      simplifiedText={guideForArch?.buildPlan || '待補充'}
                                      cardNameKeys={guideLinkCardNames}
                                      displayCardNameZh={displayCardNameZh}
                                      toTraditionalZh={toTraditionalZh}
                                      onPreviewCard={openGuideCardPreview}
                                    />
                                  </div>
                                </div>
                                {guideForArch?.practicalTips && (
                                  <div className="app-inset">
                                    <span className="text-[var(--gold)] font-cinzel tracking-wide text-sm">實戰要點</span>
                                    <div className="mt-1 leading-relaxed text-base">
                                      <GuideTextWithCardLinks
                                        simplifiedText={guideForArch.practicalTips}
                                        cardNameKeys={guideLinkCardNames}
                                        displayCardNameZh={displayCardNameZh}
                                        toTraditionalZh={toTraditionalZh}
                                        onPreviewCard={openGuideCardPreview}
                                      />
                                    </div>
                                  </div>
                                )}
                                {guideForArch?.matchupNotes && (
                                  <div className="app-inset">
                                    <span className="text-[var(--gold)] font-cinzel tracking-wide text-sm">弱點與環境</span>
                                    <div className="mt-1 leading-relaxed text-base">
                                      <GuideTextWithCardLinks
                                        simplifiedText={guideForArch.matchupNotes}
                                        cardNameKeys={guideLinkCardNames}
                                        displayCardNameZh={displayCardNameZh}
                                        toTraditionalZh={toTraditionalZh}
                                        onPreviewCard={openGuideCardPreview}
                                      />
                                    </div>
                                  </div>
                                )}
                                <details className="app-inset">
                                  <summary className="cursor-pointer text-sm text-[var(--gold)] font-cinzel tracking-wide">核心卡牌（含圖鑑能力）</summary>
                                  <div className="mt-2 space-y-2">
                                    {(guideForArch?.coreCards || []).map((core) => {
                                      const eff = coreCardEffectText(core.card, core.effectOverride);
                                      const effShow = core.effectOverride?.trim() ? toTraditionalZh(eff) : eff; // 覆寫為簡體時轉繁；圖鑑原文已是繁體
                                      return (
                                        <div
                                          key={`${arch.name}-core-${core.card}`}
                                          className="rounded-lg border border-white/[0.07] bg-black/30 p-2"
                                        >
                                          <div className="flex flex-wrap items-center gap-2">
                                            <button
                                              type="button"
                                              onClick={() => togglePickedCard(core.card)}
                                              className={`text-base px-3 py-1.5 border rounded transition-colors font-medium min-h-[40px] ${
                                                pickedCounts[core.card]
                                                  ? 'border-[var(--gold)] bg-[var(--gold)]/15 text-[var(--gold)]'
                                                  : 'border-[var(--bdr)] hover:border-[var(--gold)] text-[var(--tx)]'
                                              }`}
                                            >
                                              {displayCardNameZh(core.card)}
                                            </button>
                                            <span
                                              className={`text-xs px-1.5 py-0.5 rounded border font-cinzel ${TIER_COLORS[core.tier]}`}
                                            >
                                              {core.tier}
                                            </span>
                                          </div>
                                          {eff ? (
                                            <p className="mt-1.5 text-sm text-[var(--tm)] leading-snug border-l-2 border-[var(--teal)]/50 pl-2">
                                              {effShow}
                                            </p>
                                          ) : (
                                            <p className="mt-1.5 text-sm text-[var(--tm)]/70 italic">（尚無圖鑑能力，請至「卡牌圖鑑」搜尋）</p>
                                          )}
                                          <p className="mt-1.5 text-sm text-[var(--td)] leading-relaxed">{toTraditionalZh(core.reason)}</p>
                                        </div>
                                      );
                                    })}
                                  </div>
                                </details>
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* 加牌與牌表區塊：只用「金色」做區分（避免顏色種類過多） */}
                  <div className="app-workspace-col app-workspace-col--b app-play-col-sticky order-1 xl:order-2 p-3 sm:p-4 min-w-0 border border-[var(--gold)]/25 bg-[rgba(201,167,92,0.05)] rounded-xl">
                    <div className="mb-3 space-y-1.5">
                      <h2 className="font-cinzel text-base text-[var(--gold)] tracking-wider flex flex-wrap items-center gap-2">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-[var(--teal)]/15 text-xs font-sans text-[var(--teal)]">1</span>
                        加牌與牌表
                      </h2>
                      <p className="text-sm text-[var(--tm)] leading-snug sm:pl-9">
                        <strong className="text-[var(--tx)]">先從這裡加牌。</strong>
                        列表是指南內的「核心／加分」；搜尋可補其他職業牌（標「全卡」）。點搜尋結果或{' '}
                        <span className="font-mono text-[var(--gold)]">+</span> 即可。
                      </p>
                    </div>
                    <div className="relative z-10 mb-3">
                      <Search
                        className="pointer-events-none absolute left-3.5 top-1/2 z-10 h-5 w-5 -translate-y-1/2 text-[var(--tm)] opacity-85"
                        aria-hidden
                      />
                      <input
                        type="text"
                        value={quickSearch}
                        onChange={(e) => setQuickSearch(e.target.value)}
                        placeholder="搜尋牌名、英文或流派關鍵字…"
                        autoComplete="off"
                        className="app-input"
                      />
                      {quickMatches.length > 0 && (
                        <div className="absolute left-0 right-0 top-full z-30 mt-1 w-full border border-[var(--bdr)] rounded-lg bg-[var(--bg-p)]/95 backdrop-blur-md shadow-xl max-h-72 overflow-auto ring-1 ring-black/40">
                          {quickMatches.map((m) => {
                            if (m.matchFrom === 'catalog') {
                              const qEff = coreCardEffectText(m.card, undefined);
                              return (
                                <button
                                  key={m.key}
                                  type="button"
                                  onClick={() => {
                                    handlePickCount(m.card, 1);
                                    setQuickSearch('');
                                  }}
                                  className="w-full text-left px-3 py-2 border-b last:border-b-0 border-[var(--bdr)] hover:bg-[var(--gold)]/10 transition-colors"
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span className="text-sm text-[var(--tx)] min-w-0">{displayCardNameZh(m.card)}</span>
                                    <div className="flex items-center gap-1 shrink-0">
                                      <span className={`text-xs px-1.5 py-0.5 rounded border font-cinzel ${TIER_COLORS[m.tier]}`}>{m.tier}</span>
                                      <span className="text-xs px-1.5 py-0.5 rounded border border-[var(--purple)] text-[#ffd6bf] bg-[rgba(255,122,89,0.13)]">
                                        全卡
                                      </span>
                                    </div>
                                  </div>
                                  {qEff ? (
                                    <div className="text-sm text-[var(--tm)] mt-1 leading-snug line-clamp-2 border-l-2 border-[var(--teal)]/40 pl-2">
                                      圖鑑能力：{qEff}
                                    </div>
                                  ) : null}
                                  <div className="text-sm text-[var(--tm)] mt-1">
                                    未列入上方流派指南的「核心／加分」表，仍會依卡牌評級影響流派排序；點擊即 +1。
                                  </div>
                                </button>
                              );
                            }
                            const qEff = coreCardEffectText(m.card, m.effectOverride);
                            const qEffShow = m.effectOverride?.trim() ? toTraditionalZh(qEff) : qEff; // 圖鑑能力：覆寫簡體才轉繁
                            return (
                              <button
                                key={m.key}
                                type="button"
                                onClick={() => {
                                  handlePickCount(m.card, 1);
                                  setQuickSearch('');
                                }}
                                className="w-full text-left px-3 py-2 border-b last:border-b-0 border-[var(--bdr)] hover:bg-[var(--gold)]/10 transition-colors"
                              >
                                <div className="flex items-center justify-between">
                                  <span className="text-sm text-[var(--tx)]">{displayCardNameZh(m.card)}</span>
                                  <span
                                    className={`text-xs px-1.5 py-0.5 rounded border ${m.kind === 'core' ? 'border-[var(--gold)] text-[var(--gold)]' : 'border-[var(--teal)] text-[var(--teal)]'}`}
                                  >
                                    {m.kind === 'core' ? '核心' : '加分'}
                                  </span>
                                </div>
                                {qEff ? (
                                  <div className="text-sm text-[var(--tm)] mt-1 leading-snug line-clamp-2 border-l-2 border-[var(--teal)]/40 pl-2">
                                    圖鑑能力：{qEffShow}
                                  </div>
                                ) : null}
                                <div className="text-base text-[var(--tm)] mt-0.5">
                                  流派：{toTraditionalZh(m.archetype)}
                                  {m.reason ? ` · ${toTraditionalZh(m.reason)}` : ''}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                    <details className="mb-3 rounded-md border border-[var(--bdr)]/50 bg-black/15 px-2.5 py-1.5 text-xs text-[var(--tm)]">
                      <summary className="cursor-pointer list-none flex items-center gap-1.5 [&::-webkit-details-marker]:hidden text-[var(--td)] hover:text-[var(--tm)]">
                        <Info className="w-3 h-3 shrink-0 opacity-90" aria-hidden />
                        搜尋包含哪些牌？
                      </summary>
                      <p className="mt-2 text-xs leading-relaxed text-[var(--td)] pl-0.5 border-l-2 border-[var(--gold)]/30 pl-2">
                        牌表區僅顯示指南內「核心／加分」；搜尋則可補上未列入指南的職業全卡（標「全卡」）。兩者點了都會加分並影響左側排序。
                      </p>
                    </details>
                    <div className="mb-1.5 text-xs font-cinzel tracking-wider text-[var(--td)]">依評級篩選下方牌表</div>
                    <div className="flex gap-1.5 mb-3 flex-wrap">
                      {(['S', 'A', 'B', 'C', 'ALL'] as Array<Tier | 'ALL'>).map((t) => (
                        <button
                          key={t}
                          onClick={() => setTierFilter(t)}
                          className={`px-3 py-2 min-h-[40px] rounded-lg border text-sm font-cinzel transition-colors ${
                            tierFilter === t ? 'border-[var(--gold)] text-[var(--gold)] bg-[var(--gold)]/10' : 'border-[var(--bdr)] text-[var(--tm)] hover:border-[var(--gold)]/40 hover:bg-[var(--gold)]/8'
                          }`}
                        >
                          {t === 'ALL' ? '全部' : `${t} 級`}
                        </button>
                      ))}
                    </div>
                    {guides.length > 0 ? (
                      <div className="max-h-[min(78vh,42rem)] overflow-auto pr-1 scroll-smooth">
                        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
                          {tierEntries.map((entry) => {
                            const count = pickedCounts[entry.card] || 0;
                            const catalogEff = coreCardEffectText(entry.card, entry.effectOverride);
                            const catalogEffShow = entry.effectOverride?.trim() ? toTraditionalZh(catalogEff) : catalogEff; // 覆寫簡體才轉繁
                            return (
                              <div
                                key={`${entry.kind}-${entry.card}`}
                                className="app-panel-muted p-2.5 transition-all duration-200 hover:border-[var(--gold)]/35 hover:shadow-lg hover:shadow-black/30"
                              >
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <div className="text-sm font-semibold text-[var(--tx)] truncate">{displayCardNameZh(entry.card)}</div>
                                    <div className="mt-1 flex items-center gap-1.5">
                                      <span className={`inline-block text-xs px-1.5 rounded border ${TIER_COLORS[entry.tier]}`}>{entry.tier}</span>
                                      <span
                                        className={`inline-block text-xs px-1.5 rounded border ${entry.kind === 'core' ? 'border-[var(--gold)] text-[var(--gold)]' : 'border-[var(--teal)] text-[var(--teal)]'}`}
                                      >
                                        {entry.kind === 'core' ? '核心' : '加分'}
                                      </span>
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-1 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => handlePickCount(entry.card, -1)}
                                      className="w-11 h-11 min-w-[2.75rem] min-h-[2.75rem] text-lg font-medium border border-[var(--bdr)] rounded-lg bg-black/20 backdrop-blur hover:border-[var(--gold)] hover:bg-[var(--gold)]/10 transition-colors"
                                    >
                                      -
                                    </button>
                                    <span className="min-w-8 text-center text-lg tabular-nums font-medium">{count}</span>
                                    <button
                                      type="button"
                                      onClick={() => handlePickCount(entry.card, 1)}
                                      className="w-11 h-11 min-w-[2.75rem] min-h-[2.75rem] text-lg font-medium border border-[var(--bdr)] rounded-lg bg-black/20 backdrop-blur hover:border-[var(--gold)] hover:bg-[var(--gold)]/10 transition-colors"
                                    >
                                      +
                                    </button>
                                  </div>
                                </div>
                                {catalogEff ? (
                                  <div className="mt-2 text-sm leading-relaxed text-[var(--tm)] border-l-2 border-[var(--teal)]/50 pl-2">
                                    <span className="text-[var(--gold)] font-cinzel text-xs tracking-wide">圖鑑能力</span>
                                    <div className="mt-0.5">{catalogEffShow}</div>
                                  </div>
                                ) : (
                                  <div className="mt-2 text-sm text-[var(--tm)]/70 italic">圖鑑能力：（暫無，請至「卡牌圖鑑」搜牌名）</div>
                                )}
                                <div className="mt-2 text-sm leading-relaxed text-[var(--td)]">
                                  <span className="text-[var(--gold)] font-cinzel text-xs tracking-wide">流派說明</span>
                                  <div className="mt-0.5">{toTraditionalZh(entry.reason)}</div>
                                </div>
                                <div
                                  className="mt-1 text-base text-[var(--td)] truncate"
                                  title={entry.archetypes.map((a) => toTraditionalZh(a)).join(' / ')}
                                >
                                  所屬流派：{entry.archetypes.map((a) => toTraditionalZh(a)).join(' / ')}
                                </div>
                              </div>
                            );
                          })}
                          {tierEntries.length === 0 ? (
                            <div className="text-sm text-[var(--td)] col-span-full py-4 text-center rounded-lg border border-dashed border-[var(--bdr)] bg-black/15">
                              此評級沒有指南牌，可改點「全部」或改用上方搜尋找全卡。
                            </div>
                          ) : null}
                        </div>
                      </div>
                    ) : (
                      <div className="text-sm text-[var(--td)]">此職業尚無流派資料。</div>
                    )}
                  </div>

                  {/* 截圖讀牌：預設隱藏，只在你想用 OCR 時才展開，減少一開始資訊量 */}
                  {ocrPanelShown ? (
                    <details
                      className="app-panel col-span-1 xl:col-span-2 overflow-hidden p-0 shadow-lg group"
                      defaultOpen={false}
                    >
                    <summary className="cursor-pointer list-none border-b border-white/[0.06] bg-[rgba(0,0,0,0.2)] p-3 [&::-webkit-details-marker]:hidden flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="flex items-center gap-2 flex-wrap min-w-0">
                        <ChevronDown className="w-4 h-4 shrink-0 text-[var(--gold)] transition-transform group-open:rotate-180" aria-hidden />
                        <h2 className="font-cinzel text-base text-[var(--gold)] tracking-wider">截圖讀牌</h2>
                        {geminiOcrOn ? (
                          <span className="text-xs px-1.5 py-0.5 rounded border border-[var(--teal)] text-[var(--teal)] bg-[var(--teal)]/10">
                            雲端讀圖
                          </span>
                        ) : rapidOcrOn ? (
                          <span className="text-xs px-1.5 py-0.5 rounded border border-[var(--purple)] text-[#ffd6bf] bg-[rgba(255,122,89,0.13)]">
                            本機進階辨識
                          </span>
                        ) : (
                          <span className="text-xs px-1.5 py-0.5 rounded border border-[var(--bdr)] text-[var(--td)] bg-black/20">
                            瀏覽器辨識
                          </span>
                        )}
                      </div>
                      <span className="text-sm text-[var(--tm)] sm:text-right shrink-0">點標題列可收合</span>
                    </summary>
                    <div className="space-y-3 px-3 pb-4 pt-0">
                      <div className="text-sm text-[var(--td)] leading-relaxed space-y-2">
                        <p className="text-[var(--tm)]">
                          把遊戲畫面截下來，工具會試著認出畫面裡的牌名；你再勾選要算進牌庫的牌，按「合併」或「覆寫」即可影響上面的流派推薦。
                        </p>
                        <p>
                          <span className="text-[var(--gold)]">怎麼用：</span>
                          先選職業 → 貼上截圖（<kbd className="px-1 rounded bg-black/40 border border-[var(--bdr)] text-sm">Ctrl</kbd>+
                          <kbd className="px-1 rounded bg-black/40 border border-[var(--bdr)] text-sm">V</kbd>
                          ）或按「選擇圖片」→ 按「圖片識別」→ 勾牌 → 合併進牌庫。
                        </p>
                        {geminiOcrOn ? (
                          <p>
                            <span className="text-[var(--gold)]">目前：</span>
                            使用雲端讀圖，會自動分卡、讀字，各種截圖大小通常都行；若連線失敗會改用最陽春的瀏覽器辨識。
                          </p>
                        ) : rapidOcrOn ? (
                          <p>
                            <span className="text-[var(--gold)]">目前：</span>
                            使用本機較強的辨識（需你已在電腦上開著搭配用的程式）；失敗時會改用最陽春的瀏覽器辨識。
                          </p>
                        ) : (
                          <p>
                            <span className="text-[var(--gold)]">目前：</span>
                            只用瀏覽器內建辨識，不必連網、不必設定，但複雜畫面可能較容易錯字；可手改上方辨識結果再勾選。若想更準，需由開發者替你開啟雲端或進階辨識。
                          </p>
                        )}
                      </div>
                      {!char ? (
                        <div className="text-[var(--td)] text-sm italic">請先選職業，辨識結果才會對應「卡牌圖鑑」牌名（資料為簡體鍵）。</div>
                      ) : (
                        <>
                          <div className="flex flex-wrap gap-2 items-center">
                            {isElectron ? (
                              <button
                                type="button"
                                onClick={openDesktopPicker}
                                className="px-3 py-1.5 text-sm border border-[var(--bdr)] rounded-lg bg-black/20 hover:border-[var(--gold)] hover:bg-[var(--gold)]/10 transition-colors"
                              >
                                擷取遊戲視窗
                              </button>
                            ) : null}
                            <button
                              type="button"
                              onClick={() => (isElectron ? openFileFromDisk() : fileInputRef.current?.click())}
                              className="px-3 py-1.5 text-sm border border-[var(--bdr)] rounded-lg bg-black/20 hover:border-[var(--gold)] hover:bg-[var(--gold)]/10 transition-colors"
                            >
                              {isElectron ? '選擇圖片檔' : '選擇本機圖片'}
                            </button>
                            <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={onLocalFileChange} />
                            <button
                              type="button"
                              disabled={!ocrImageDataUrl || ocrBusy}
                              onClick={runOcr}
                              className="px-4 py-2 text-sm font-medium border-2 border-[var(--gold)] rounded-lg bg-[var(--gold)]/20 text-[var(--gold)] disabled:opacity-40 disabled:cursor-not-allowed hover:bg-[var(--gold)]/30 transition-colors shadow-sm"
                              title="已設定雲端辨識時會先自動分卡；否則以本機寬圖切格或整張辨識"
                            >
                              {ocrBusy ? '辨識中…' : '圖片識別'}
                            </button>
                            <button
                              type="button"
                              onClick={clearOcrPanel}
                              className="px-3 py-1.5 text-sm border border-[var(--bdr)] rounded-lg bg-black/20 hover:border-[var(--rl)] transition-colors"
                            >
                              清空本次辨識
                            </button>
                          </div>
                          {ocrError ? <div className="text-sm text-[var(--rl)]">錯誤：{ocrError}</div> : null}
                          {ocrImageDataUrl ? (
                            <div className="flex flex-col md:flex-row gap-3">
                              <div className="shrink-0">
                                <div className="text-sm text-[var(--tm)] mb-1">預覽</div>
                                <img src={ocrImageDataUrl} alt="辨識預覽圖" className="max-w-full md:max-w-sm max-h-48 object-contain border border-[var(--bdr)] rounded-lg bg-black/40" />
                              </div>
                              <div className="flex-1 min-w-0">
                                <div className="text-sm text-[var(--tm)] mb-1">辨識原文（可手動修正後自動重對牌表）</div>
                                <textarea
                                  value={ocrRawText}
                                  onChange={(e) => {
                                    setOcrRawText(e.target.value); // 更新顯示文字
                                    setOcrCellTexts(null); // 手改後改回「全文比對」模式
                                  }}
                                  rows={6}
                                  className="w-full bg-black/35 border border-[var(--bdr)] rounded-lg px-2 py-1.5 text-sm text-[var(--tx)] outline-none focus:ring-2 focus:ring-[var(--gold)]/30 font-mono"
                                  placeholder="按「圖片識別」後文字會出現在這裡，也可手改…"
                                />
                              </div>
                            </div>
                          ) : null}
                          {ocrHits.length > 0 ? (
                            <div>
                              <div className="text-sm text-[var(--gold)] font-cinzel mb-2">
                                畫面中辨識到的卡牌（勾選後合併入牌庫；手改上方文字時會保留勾選狀態）
                              </div>
                              <ul className="flex flex-wrap gap-2 mb-3">
                                {ocrHits.map((h) => (
                                  <li key={h.key} className="flex flex-wrap items-center gap-1.5">
                                    <label className="flex items-center gap-2 cursor-pointer border border-[var(--bdr)] rounded-lg px-2 py-1 bg-black/20 hover:border-[var(--gold)]/50">
                                      <input type="checkbox" checked={h.selected} onChange={() => toggleOcrHit(h.key)} />
                                      <span className="text-sm text-[var(--tx)]">{displayCardNameZh(h.cardName)}</span>
                                      <span className={`text-xs px-1 rounded border ${TIER_COLORS[h.tier]}`}>{h.tier}</span>
                                    </label>
                                    {(pickedCounts[h.cardName] || 0) > 0 ? (
                                      <button
                                        type="button"
                                        onClick={() => handlePickCount(h.cardName, -1)}
                                        className="text-xs px-1.5 py-0.5 rounded border border-[var(--bdr)] text-[var(--tm)] hover:border-[var(--rl)] hover:text-[var(--rl)]"
                                        title="下方牌庫已加過此牌時，可減一張（誤加補救）"
                                      >
                                        牌庫 −1
                                      </button>
                                    ) : null}
                                  </li>
                                ))}
                              </ul>
                              <div className="flex flex-wrap gap-2 items-center">
                                <button
                                  type="button"
                                  onClick={mergeOcrIntoDeck}
                                  className="px-3 py-1.5 text-sm border border-[var(--teal)] rounded-lg bg-[var(--teal)]/10 hover:bg-[var(--teal)]/20 transition-colors"
                                >
                                  合併入當前牌庫（勾選各 +1）
                                </button>
                                <button
                                  type="button"
                                  onClick={replaceDeckWithOcr}
                                  className="px-3 py-1.5 text-sm border border-[var(--rl)] rounded-lg bg-[var(--rl)]/10 hover:bg-[var(--rl)]/20 transition-colors"
                                >
                                  覆寫牌庫（僅保留勾選牌）
                                </button>
                                {ocrDeckUndoSnapshot ? (
                                  <button
                                    type="button"
                                    onClick={undoOcrDeckApply}
                                    className="px-3 py-1.5 text-sm border border-[var(--gold)] rounded-lg bg-[var(--gold)]/10 hover:bg-[var(--gold)]/20 transition-colors"
                                    title="還原到按下合併／覆寫之前的牌庫"
                                  >
                                    還原上次合併／覆寫
                                  </button>
                                ) : null}
                              </div>
                            </div>
                          ) : ocrRawText.trim() ? (
                            <div className="text-sm text-[var(--td)] italic">未對應到「卡牌圖鑑」中的牌名，請確認截圖含牌名或手改上方文字。</div>
                          ) : null}
                        </>
                      )}
                    </div>
                    </details>
                  ) : (
                    <div className="app-panel col-span-1 xl:col-span-2 p-0 shadow-lg overflow-hidden bg-[rgba(201,167,92,0.05)] border border-[var(--gold)]/25">
                      <button
                        type="button"
                        onClick={() => setOcrPanelShown(true)}
                        className="w-full px-3 py-2.5 flex items-center justify-between gap-3 hover:bg-[rgba(201,167,92,0.08)] transition-colors"
                        title="展開截圖讀牌（進階）"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <ChevronRight className="w-4 h-4 shrink-0 text-[var(--gold)]" aria-hidden />
                          <span className="font-cinzel text-sm text-[var(--gold)] tracking-wider truncate">進階：截圖讀牌</span>
                        </span>
                        {geminiOcrOn ? (
                          <span className="text-xs px-1.5 py-0.5 rounded border border-[var(--teal)] text-[var(--teal)] bg-[var(--teal)]/10 shrink-0">
                            雲端讀圖
                          </span>
                        ) : rapidOcrOn ? (
                          <span className="text-xs px-1.5 py-0.5 rounded border border-[var(--gold)] text-[var(--gold-bright)] bg-[rgba(201,167,92,0.10)] shrink-0">
                            本機進階辨識
                          </span>
                        ) : (
                          <span className="text-xs px-1.5 py-0.5 rounded border border-[var(--bdr)] text-[var(--td)] bg-black/20 shrink-0">
                            瀏覽器辨識
                          </span>
                        )}
                      </button>
                    </div>
                  )}
                </div>
                </div>
              )}
            </section>
          </div>
        ) : (
          <section className="app-panel space-y-4 p-4 sm:p-6">
            <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-2">
              <div>
                <h2 className="font-cinzel text-base text-[var(--gold)] tracking-wider">卡牌圖鑑</h2>
                <p className="text-sm text-[var(--td)] mt-1">
                  預設顯示全部 {catalogAllCards.length} 張；「圖鑑能力」與流派顧問內顯示同源。搜尋會先將輸入正規化為簡體字再比對（繁體牌名亦可命中）。
                </p>
              </div>
              <div className="text-sm text-[var(--tm)]">
                目前顯示 <span className="text-[var(--gold)]">{filteredLibraryCards.length}</span> 張
              </div>
            </div>

            <div className="flex flex-col gap-2">
              <label className="text-sm text-[var(--tm)] tracking-wider">搜尋</label>
              <input
                type="search"
                value={librarySearch}
                onChange={(e) => setLibrarySearch(e.target.value)}
                placeholder="繁體或簡體牌名、英文牌名、圖鑑能力關鍵字…"
                className="w-full max-w-xl bg-black/35 border border-[var(--bdr)] rounded-lg px-3 py-2.5 text-base text-[var(--tx)] outline-none focus:ring-2 focus:ring-[var(--gold)]/30"
              />
            </div>

            <div className="flex flex-wrap gap-1.5 items-center">
              <span className="text-sm text-[var(--tm)] mr-1">職業</span>
              {LIBRARY_CHARACTER_FILTERS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setLibraryCharFilter(item.id)}
                  className={`px-3 py-2 text-sm rounded-lg border min-h-[40px] transition-colors ${
                    libraryCharFilter === item.id
                      ? 'border-[var(--gold)] text-[var(--gold)] bg-[var(--gold)]/15'
                      : 'border-[var(--bdr)] text-[var(--tm)] hover:border-[var(--gold)]/50'
                  }`}
                >
                  <span className="mr-1">{item.icon}</span>
                  {item.label}
                </button>
              ))}
            </div>

            {filteredLibraryCards.length === 0 ? (
              <div className="text-sm text-[var(--td)] italic py-6 text-center">沒有符合條件的卡牌，請改關鍵字或選「全部」職業。</div>
            ) : (
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2 max-h-[min(70vh,900px)] overflow-y-auto pr-1">
                {filteredLibraryCards.map((card) => {
                  const effect =
                    card.effectZhTw || card.effectZhCn || cardEffectByName[normalizeSearchText(card.nameZhCn)]?.effectZhTw || '（暫無效果）'; // 優先圖鑑內嵌繁中
                  return (
                    <div key={card.slug} className="app-panel-muted flex flex-col gap-1 rounded-lg p-2">
                      <div className="text-sm font-medium text-[var(--tx)]">{card.nameZhTw || card.nameZhCn}</div>
                      <div className="text-sm text-[var(--td)] italic truncate" title={card.nameEn}>
                        {card.nameEn}
                      </div>
                      <div className="flex flex-wrap gap-1">
                        <span className="text-xs px-1 rounded border border-[var(--bdr)] text-[var(--tm)]">{zhLabel(CARD_CHARACTER_ZH, card.character)}</span>
                        <span className="text-xs px-1 rounded border border-[var(--bdr)] text-[var(--tm)]">{zhLabel(CARD_TYPE_ZH, card.type)}</span>
                        <span className="text-xs px-1 rounded border border-[var(--purple)]/40 text-[var(--tm)]">{zhLabel(CARD_RARITY_ZH, card.rarity)}</span>
                        <span className="text-xs px-1 rounded border border-[var(--teal)]/40 text-[var(--tm)]">
                          {card.cost}
                          {typeof card.upgradedCost === 'number' ? `→${card.upgradedCost}` : ''}
                        </span>
                      </div>
                      <div className="mt-1 text-sm text-[var(--tm)] leading-relaxed line-clamp-4">圖鑑能力：{effect}</div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </main>

      {/* 攻略內點牌名：浮在文字上方／附近，無全螢幕遮罩 */}
      {guideCardPreview && guidePopoverStyle ? (
        <div
          ref={guidePopoverRef}
          style={guidePopoverStyle}
          role="region"
          aria-label="牌圖鑑預覽"
          className="app-panel max-h-[min(50vh,16rem)] overflow-auto rounded-lg border border-[var(--gold)]/40 bg-[rgba(12,14,20,0.97)] backdrop-blur-md px-3 py-2.5 text-left shadow-[0_12px_40px_rgba(0,0,0,0.55)] pointer-events-auto"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-base font-semibold text-[var(--tx)] leading-snug">{displayCardNameZh(guideCardPreview.cardKey)}</div>
              {guidePreviewTier ? (
                <span className={`inline-block mt-1 text-xs px-1.5 rounded border ${TIER_COLORS[guidePreviewTier]}`}>
                  {guidePreviewTier}
                </span>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => setGuideCardPreview(null)}
              className="shrink-0 text-xs px-1.5 py-0.5 rounded border border-[var(--bdr)] text-[var(--td)] hover:border-[var(--gold)] hover:text-[var(--tm)]"
              aria-label="關閉預覽"
            >
              ×
            </button>
          </div>
          <div className="mt-2 text-sm leading-relaxed text-[var(--tm)] border-t border-[var(--bdr)]/60 pt-2">
            <span className="text-[var(--gold)] font-cinzel text-[10px] tracking-wide">圖鑑能力</span>
            {guidePreviewEffectText ? (
              <div className="mt-0.5">{guidePreviewEffectText}</div>
            ) : (
              <div className="mt-0.5 italic text-[var(--td)]">（暫無，請至「卡牌圖鑑」搜牌名）</div>
            )}
          </div>
        </div>
      ) : null}

      {sourcePickerOpen ? (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-[#050508]/85 p-4 backdrop-blur-md"
          role="dialog"
          aria-modal="true"
          aria-label="選擇要擷取的視窗或螢幕"
        >
          <div className="app-panel flex max-h-[85vh] w-full max-w-4xl flex-col overflow-hidden shadow-2xl">
            <div className="px-3 py-2 border-b border-[var(--bdr)] flex justify-between items-center">
              <span className="text-sm text-[var(--gold)] font-cinzel">選擇擷取來源</span>
              <button
                type="button"
                onClick={() => setSourcePickerOpen(false)}
                className="text-sm px-2 py-1 border border-[var(--bdr)] rounded hover:border-[var(--gold)]"
              >
                關閉
              </button>
            </div>
            <div className="p-3 overflow-auto grid grid-cols-2 sm:grid-cols-3 gap-3">
              {desktopSources.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onPickDesktopSource(s.id)}
                  className="text-left border border-[var(--bdr)] rounded-lg overflow-hidden hover:border-[var(--gold)] bg-black/25 transition-colors"
                >
                  <img src={s.thumbnailDataUrl} alt="" className="w-full h-28 object-cover opacity-90" />
                  <div className="px-2 py-1 text-sm text-[var(--tm)] line-clamp-2">{s.name}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      <footer className="mt-auto border-t border-white/[0.06] bg-[rgba(8,9,13,0.6)] py-6 text-center text-sm tracking-wide text-[var(--td)] backdrop-blur-sm">
        非官方社群工具 · 卡牌資料保留原始表
      </footer>
    </div>
  );
}
