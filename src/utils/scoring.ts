import { Card, CharacterType, ScoredArchetype, ScoringResult, DeckCard, Tier } from '../types';
import { CARDS, ARCHETYPES, TIER_SCORE } from '../constants';
import { Converter } from 'opencc-js';

const toSimplified = Converter({ from: 'tw', to: 'cn' });

const TIER_MULT: Record<Tier, number> = { // 不同等級的卡牌加分倍率（用於即時流派推薦） 
  S: 1.35, // S 牌權重最高 
  A: 1.2, // A 牌權重偏高 
  B: 1.05, // B 牌略高於基準 
  C: 0.9, // C 牌略低 
  D: 0.75, // D 牌最低 
  '?': 1, // 未知牌先當基準 
}; // 倍率表結束 

/** 簡體正規化：資料庫牌名多為繁體、遊戲 OCR 多為簡體，比對前兩邊都先轉成簡體 */
export function normalizeName(input: string): string {
  return toSimplified(input).trim();
}

export function findCard(name: string, char: CharacterType): Card | null {
  if (!char || !name) return null;
  const normalized = normalizeName(name); // OCR／使用者輸入轉簡體
  const q = normalized.toLowerCase();
  const pool = CARDS[char] || [];
  const sim = (cn: string) => normalizeName(cn); // 牌庫中文轉簡體再比

  // 1. 精確：簡體中文或英文
  let found = pool.find((c) => sim(c.cn) === normalized || c.en.toLowerCase() === q);
  if (found) return found;

  // 2. 子字串：長 OCR 行內含牌名，或短片段為牌名一部分
  found = pool.find(
    (c) =>
      sim(c.cn).includes(normalized) ||
      normalized.includes(sim(c.cn)) ||
      c.en.toLowerCase().includes(q),
  );
  if (found) return found;

  return null;
}

export function calcArchScores(deck: DeckCard[], char: CharacterType): ScoredArchetype[] {
  const archs = ARCHETYPES[char] || [];
  const pool = CARDS[char] || [];
  
  const deckCN = deck.map((c) => {
    const normalized = normalizeName(c.name);
    const found = pool.find(
      (p) => normalizeName(p.cn) === normalized || p.en.toLowerCase() === normalized.toLowerCase(),
    );
    return found ? found.cn : normalized;
  });

  return archs.map(a => {
    const hits = a.keys.filter(k => deckCN.includes(k)).length;
    return {
      ...a,
      pct: Math.round((hits / a.keys.length) * 100),
      hits,
      missing: a.keys.filter(k => !deckCN.includes(k))
    };
  }).sort((a, b) => b.pct - a.pct);
}

export function calcArchetypeLiveScores(
  char: CharacterType,
  pickedCounts: Record<string, number>,
  coreWeight = 10,
  supportWeight = 4
): ScoredArchetype[] {
  const archetypes = ARCHETYPES[char] || [];
  const normalizedPicked = Object.entries(pickedCounts).reduce<Record<string, { count: number; tier: Tier }>>((acc, [name, count]) => {
    if (count <= 0) return acc;
    const normalized = normalizeName(name);
    const found = findCard(normalized, char);
    const canonical = found ? found.cn : normalized;
    const tier = found ? found.tier : '?';
    const prev = acc[canonical];
    acc[canonical] = { count: (prev?.count || 0) + count, tier: prev?.tier || tier };
    return acc;
  }, {});

  return archetypes
    .map((arch) => {
      const keySet = new Set(arch.keys);
      const coreCards = arch.keys.slice(0, 5);
      const coreSet = new Set(coreCards);

      let score = 0;
      let coreHits = 0;
      let supportHits = 0;

      for (const [cardName, picked] of Object.entries(normalizedPicked)) {
        if (!keySet.has(cardName)) continue;
        const tierMult = TIER_MULT[picked.tier] ?? 1; // 依卡牌等級給不同加分倍率 
        if (coreSet.has(cardName)) {
          score += coreWeight * tierMult * picked.count;
          coreHits += picked.count;
        } else {
          score += supportWeight * tierMult * picked.count;
          supportHits += picked.count;
        }
      }

      const maxScore = coreCards.length * coreWeight + Math.max(arch.keys.length - coreCards.length, 0) * supportWeight;
      const pct = maxScore > 0 ? Math.min(100, Math.round((score / maxScore) * 100)) : 0;
      const missing = arch.keys.filter((k) => !normalizedPicked[k]);

      return {
        ...arch,
        pct,
        hits: coreHits + supportHits,
        missing,
        score,
        coreHits,
        supportHits,
      };
    })
    .sort((a, b) => (b.pct - a.pct) || ((b.coreHits || 0) - (a.coreHits || 0)) || (b.hits - a.hits));
}

export function scoreCard(cardName: string, deck: DeckCard[], char: CharacterType): ScoringResult {
  const card = findCard(cardName, char);
  const tierScore = card ? TIER_SCORE[card.tier] || 45 : 45;
  const tier = card ? card.tier : '?';
  const archScores = calcArchScores(deck, char);
  const totalStrength = archScores.reduce((s, a) => s + a.pct, 0);
  const isEarly = totalStrength < 25;

  let archetypeFit = 0;
  let matchedArchs: string[] = [];

  if (card && card.archs && card.archs.length > 0) {
    card.archs.forEach(aName => {
      const found = archScores.find(a => a.name === aName);
      if (found && found.pct > archetypeFit) archetypeFit = found.pct;
    });
    matchedArchs = card.archs.filter(a => archScores.find(as => as.name === a && as.pct > 0));
  } else {
    const top2 = archScores.slice(0, 2);
    archetypeFit = top2.length ? Math.round(top2.reduce((s, a) => s + a.pct, 0) / top2.length) : 50;
    matchedArchs = [];
  }

  let score: number;
  if (isEarly) {
    score = tierScore;
  } else {
    score = Math.round(tierScore * (0.4 + 0.6 * archetypeFit / 100));
  }

  const pivotArch = card && card.archs ? card.archs.find(a => {
    const as = archScores.find(x => x.name === a);
    return as && as.pct === 0 && (ARCHETYPES[char] || []).find(x => x.name === a && x.tier === 'S');
  }) : null;

  const isPivot = !!pivotArch && tier === 'S';
  if (isPivot) score = Math.max(score, 60);

  return {
    score,
    tier,
    card,
    archetypeFit,
    matchedArchs,
    isEarly,
    isPivot,
    pivotArch: pivotArch || null,
    tierScore
  };
}

export function genReason(res: ScoringResult, cardName: string, char: CharacterType, deck: DeckCard[]): string {
  const { tier, card, archetypeFit, matchedArchs, isEarly, isPivot, pivotArch } = res;
  if (!card) return `未在資料庫中找到「${cardName}」，以 C Tier 估算。`;
  
  const archScores = calcArchScores(deck, char);
  const topArch = archScores[0];

  if (isPivot && pivotArch) return `${tier} Tier 強力牌 · 開啟【${pivotArch}】流派的機會，若走此方向潛力極高`;
  if (isEarly && tier === 'S') return `遊戲早期首選 · ${tier} Tier 高價值牌，適合任何流派方向`;
  if (isEarly && tier === 'A') return `早期優質牌 · ${tier} Tier，為牌組建立穩定基礎`;
  if (matchedArchs.length > 0 && archetypeFit >= 60) return `強化【${matchedArchs[0]}】流派 (契合度 ${archetypeFit}%) · ${tier} Tier 核心牌`;
  if (matchedArchs.length > 0 && archetypeFit > 0) return `符合【${matchedArchs[0]}】方向 (契合度 ${archetypeFit}%) · ${tier} Tier`;
  if (tier === 'S' || tier === 'A') return `${tier} Tier 通用強牌 · 適合當前牌組方向`;
  if (topArch && topArch.pct > 30) return `${tier} Tier · 與當前【${topArch.name}】流派關聯較低`;
  return `${tier} Tier · 通用牌`;
}
