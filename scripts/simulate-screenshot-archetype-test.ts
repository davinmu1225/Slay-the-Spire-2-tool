/**
 * 模擬三種截圖情境下的 OCR 命中 → 流派推薦 % 變化（與 App 相同邏輯）
 * 不依賴實際 PNG：以「遊戲畫面簡體」近似 OCR 的 fixture；若專案根目錄有同名 PNG 可再跑 ocr-smoke。
 *
 * 執行：npx tsx ./scripts/simulate-screenshot-archetype-test.ts
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchOcrPerCellTexts, matchOcrTextToCards } from '../src/utils/ocrMatch';
import { calcArchetypeLiveScores, findCard, normalizeName } from '../src/utils/scoring';
import { ARCHETYPES } from '../src/constants';
import type { CharacterType } from '../src/types';

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..');

/** 與 constants 簡化後流派名一致（斷言用） */
const ARCH_NAME = {
  wall: normalizeName('防禦牆流'),
  strike: normalizeName('打擊流'),
  claw: normalizeName('爪子無限流'),
} as const;

/** 圖 1：鐵甲 2×5 十張（對應螢幕擷取畫面 2026-03-29 174437.png 說明） */
const IRONCLAD_2X5_CELLS = [
  `1\n打击\n攻击\n造成6点伤害。`,
  `2\n痛击\n攻击\n造成8点伤害。给予2层易伤。`,
  `1\n防御\n技能\n获得5点格挡。`,
  `0\n愤怒\n攻击\n造成6点伤害。`,
  `1\n飞剑回旋镖\n攻击\n随机对敌人造成3点伤害3次。`,
  `1\n剑柄打击\n攻击\n造成9点伤害。抽1张牌。`,
  `1\n全身撞击\n攻击\n造成你当前格挡值的伤害。`,
  `1\n熔融之拳\n攻击\n造成10点伤害。将该敌人身上的易伤层数翻倍。消耗。`,
  `1\n闪电霹雳\n攻击\n对所有敌人造成4点伤害，给予1层易伤。`,
  `1\n双重打击\n攻击\n造成5点伤害两次。`,
];

/** 圖 2：單張打擊（175323） */
const SINGLE_STRIKE = `1\n打击\n攻击\n造成6点伤害。`;

/** 圖 3：機器人橫排三張（190740） */
const DEFECT_1X3_CELLS = [
  `1\n迭代\n能力\n每回合你第一次抽到状态牌时，抽2张牌。`,
  `0\n爪击\n攻击\n造成3点伤害。本场战斗中所有爪击卡牌的伤害增加2点。`,
  `0\n内核加速\n技能\n获得[能量][能量]。将一张虚空加入你的弃牌堆。`,
];

function hitsToPicked(hits: { cardName: string }[]): Record<string, number> {
  const p: Record<string, number> = {};
  for (const h of hits) {
    p[h.cardName] = (p[h.cardName] || 0) + 1;
  }
  return p;
}

function printTopArchetypes(char: CharacterType, picked: Record<string, number>, label: string) {
  const rows = calcArchetypeLiveScores(char, picked, 10, 4);
  console.log(`\n── ${label} ──`);
  console.log(`  已選牌鍵（簡體）: ${JSON.stringify(picked)}`);
  rows.slice(0, 6).forEach((a, i) => {
    console.log(`  #${i + 1} ${a.name}  ${a.pct}%  (core ${a.coreHits ?? 0} / sup ${a.supportHits ?? 0} / score ${a.score?.toFixed?.(1) ?? a.score})`);
  });
  return rows;
}

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`[ASSERT FAIL] ${msg}`);
}

function main() {
  console.log('=== 截圖情境模擬：OCR → matchOcr* → calcArchetypeLiveScores ===\n');

  // 1) 鐵甲 2×5：分格比對（與寬圖分卡一致）
  const ironHits = matchOcrPerCellTexts('Ironclad', IRONCLAD_2X5_CELLS);
  console.log(`[174437 類] 鐵甲 2×5 命中 ${ironHits.length} 張:`, ironHits.map((h) => h.cardName).join(', '));

  const pickedIron = hitsToPicked(ironHits);
  const topIron = printTopArchetypes('Ironclad', pickedIron, '鐵甲 2×5 合成牌庫後 · 流派前六');

  const wall = topIron.find((a) => a.name === ARCH_NAME.wall);
  const strikeArch = topIron.find((a) => a.name === ARCH_NAME.strike);
  assert(!!wall && (wall.pct ?? 0) > 0, '防御墙流應因「全身撞击」等 key 有分數');
  assert(!!strikeArch && (strikeArch.pct ?? 0) > 0, '打击流應因剑柄/飞剑等 key 有分數');

  const pctBefore = { ...pickedIron };
  const beforeRows = calcArchetypeLiveScores('Ironclad', pctBefore, 10, 4);
  // 手動再加一張「壁壘」模擬玩家點擊加分
  const barricade = findCard('壁壘', 'Ironclad');
  const barKey = barricade ? barricade.cn : '壁垒';
  const afterPick = { ...pctBefore, [barKey]: 1 };
  const afterRows = calcArchetypeLiveScores('Ironclad', afterPick, 10, 4);
  const wBefore = beforeRows.find((a) => a.name === ARCH_NAME.wall)?.pct ?? 0;
  const wAfter = afterRows.find((a) => a.name === ARCH_NAME.wall)?.pct ?? 0;
  console.log(`\n  [加牌測試] 在 2×5 命中基礎上 +1「壁垒」：防御墙流 ${wBefore}% → ${wAfter}%`);
  assert(wAfter >= wBefore, '補上壁壘後防禦牆流 % 應上升或持平');

  // 2) 單張打擊
  const singleHits = matchOcrTextToCards('Ironclad', SINGLE_STRIKE);
  console.log(`\n[175323 類] 單張命中:`, singleHits.map((h) => h.cardName).join(', ') || '(無)');
  printTopArchetypes('Ironclad', hitsToPicked(singleHits), '僅單張「打擊」畫面');

  // 3) 機器人三張
  const defHits = matchOcrPerCellTexts('Defect', DEFECT_1X3_CELLS);
  console.log(`\n[190740 類] 機器人 1×3 命中 ${defHits.length} 張:`, defHits.map((h) => h.cardName).join(', '));
  const pickedDef = hitsToPicked(defHits);
  const topDef = printTopArchetypes('Defect', pickedDef, '機器人三張後 · 流派前六');
  const claw = topDef.find((a) => a.name === ARCH_NAME.claw);
  assert(!!claw && (claw.pct ?? 0) > 0, '爪子无限流應因「爪击」命中而 >0%');

  // 4) 逐步加滿「爪子無限流」keys（牌庫簡體鍵與 constants 一致）
  const arch = ARCHETYPES.Defect.find((a) => a.name === ARCH_NAME.claw);
  assert(!!arch, '应有爪子无限流');
  const keys = arch!.keys;
  console.log(`\n── 逐步加滿「爪子无限流」keys (${keys.join('、')}) ──`);
  let acc: Record<string, number> = {};
  let prevPct = 0;
  for (const k of keys) {
    const card = findCard(k, 'Defect');
    const name = card ? card.cn : k;
    acc = { ...acc, [name]: 1 };
    const r = calcArchetypeLiveScores('Defect', acc, 10, 4).find((x) => x.name === ARCH_NAME.claw);
    const p = r?.pct ?? 0;
    console.log(`  + ${name} → 爪子无限流 ${p}% (core ${r?.coreHits ?? 0})`);
    assert(p >= prevPct, `每加一張 key 牌，% 應單調不降（${prevPct} → ${p}）`);
    prevPct = p;
  }
  assert(prevPct >= 99, 'keys 全滿時應約 100%（四捨五入容忍）');
  console.log('\n=== 全部斷言通過 ===');

  // 5) 提示本機 PNG
  const names = [
    '螢幕擷取畫面 2026-03-29 174437.png',
    '螢幕擷取畫面 2026-03-29 175323.png',
    '螢幕擷取畫面 2026-03-29 190740.png',
  ];
  console.log('\n── 實檔 PNG（若放在專案根目錄）──');
  for (const n of names) {
    const p = join(root, n);
    console.log(`  ${n}: ${existsSync(p) ? '存在，可再跑 npm run test:ocr' : '未找到（僅跑上方 fixture 模擬）'}`);
  }
}

main();
