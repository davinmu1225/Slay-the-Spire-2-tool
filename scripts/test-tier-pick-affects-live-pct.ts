/**
 * 驗證「加牌與牌表」± 與 pickedCounts 是否驅動「流派推薦」%（與 App 相同 calcArchetypeLiveScores）
 *
 * 執行：npx tsx ./scripts/test-tier-pick-affects-live-pct.ts
 */
import { calcArchetypeLiveScores } from '../src/utils/scoring';
import { ARCHETYPES } from '../src/constants';
import type { CharacterType } from '../src/types';

const char: CharacterType = 'Ironclad';

/** 與 App 相同：流派名已簡體化 */
const 排氣引擎名 = ARCHETYPES.Ironclad[0]?.name ?? '';

/** 取流派當前 % */
function pct(archetypeName: string, picked: Record<string, number>) {
  const rows = calcArchetypeLiveScores(char, picked, 10, 4);
  const row = rows.find((r) => r.name === archetypeName);
  return row?.pct ?? -1;
}

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(msg);
}

let failed = 0;
function check(name: string, cond: boolean, detail: string) {
  if (!cond) {
    console.error(`FAIL: ${name} — ${detail}`);
    failed++;
  } else {
    console.log(`OK: ${name}`);
  }
}

// 簡體鍵須與 constants 簡化後 ARCHETYPES/牌名一致（與 UI 加牌後相同）
const 排氣 = 排氣引擎名;
const 腐化 = '腐化';

if (!排氣) {
  console.error('找不到鐵甲第一個流派名稱');
  process.exit(1);
}
console.log('使用流派名（簡體）：', JSON.stringify(排氣));

const p0: Record<string, number> = {};
const p1 = { [腐化]: 1 };
const p2 = { [腐化]: 2 };

const pct0 = pct(排氣, p0);
const pct1 = pct(排氣, p1);
const pct2 = pct(排氣, p2);

console.log('排氣引擎 %：空牌庫=', pct0, ' 腐化×1=', pct1, ' 腐化×2=', pct2);

check('加 1 張腐化後 % 高於空牌庫', pct1 > pct0, `expected pct1>pct0, got ${pct1} vs ${pct0}`);
check('再加 1 張腐化（×2）% 不變低', pct2 >= pct1, `expected pct2>=pct1, got ${pct2} vs ${pct1}`);
check('減回空牌庫與初始一致', pct(排氣, {}) === pct0, 'empty should match');

// 減法路徑：模擬 handlePickCount 先 +1 再 -1
let sim: Record<string, number> = {};
sim = { ...sim, [腐化]: (sim[腐化] || 0) + 1 };
const afterPlus = pct(排氣, sim);
const c = (sim[腐化] || 0) - 1;
if (c <= 0) delete sim[腐化];
else sim[腐化] = c;
const afterMinus = pct(排氣, sim);
check('+1 再 -1 回到空牌庫 %', afterMinus === pct0, `expected ${pct0}, got ${afterMinus}`);

// 無關牌（若不在該流派 keys 內）不應拉高排氣引擎 — 用「憤怒」等常見卡名（簡體）
const 憤怒 = '憤怒';
const pAnger = { [憤怒]: 3 };
const pctAngerOnly = pct(排氣, pAnger);
check('僅憤怒多張時排氣%可與空牌相同或略異（憤怒不在排氣 keys 則應相同）', pctAngerOnly === pct0, `expected ${pct0}, got ${pctAngerOnly}`);

if (failed > 0) {
  console.error(`\n共 ${failed} 項失敗`);
  process.exit(1);
}
console.log('\n全部通過：加牌與牌表之 ± 會經 pickedCounts → calcArchetypeLiveScores 改變流派 %。');
