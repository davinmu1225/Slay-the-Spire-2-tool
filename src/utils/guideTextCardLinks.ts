/** 攻略段落拆成「純文字」與「牌名（簡體鍵）」片段，供可點擊查圖鑑 */

export type GuideTextSegment = { type: 'text'; value: string } | { type: 'card'; value: string };

/** 在 pos 位置找最長匹配的牌名（cardNames 需已去重） */
function findLongestCardAt(text: string, pos: number, sortedLongToShort: string[]): string | null {
  let best: string | null = null;
  for (const name of sortedLongToShort) {
    if (text.startsWith(name, pos) && (!best || name.length > best.length)) {
      best = name;
    }
  }
  return best;
}

function mergeAdjacentText(segs: GuideTextSegment[]): GuideTextSegment[] {
  const out: GuideTextSegment[] = [];
  for (const s of segs) {
    const last = out[out.length - 1];
    if (s.type === 'text' && last?.type === 'text') {
      last.value += s.value;
    } else {
      out.push(s.type === 'text' ? { type: 'text', value: s.value } : { type: 'card', value: s.value });
    }
  }
  return out;
}

/**
 * 將攻略內文（簡體）依職業牌庫牌名切分；長牌名優先，避免「打擊」吃掉「完美打擊」前綴。
 */
export function splitGuideTextByCardNames(text: string, cardNames: string[]): GuideTextSegment[] {
  if (!text) return [];
  const sorted = [...new Set(cardNames.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (sorted.length === 0) return [{ type: 'text', value: text }];

  const result: GuideTextSegment[] = [];
  let pos = 0;
  while (pos < text.length) {
    const match = findLongestCardAt(text, pos, sorted);
    if (match) {
      result.push({ type: 'card', value: match });
      pos += match.length;
      continue;
    }
    let nextIdx = -1;
    for (let i = pos + 1; i < text.length; i++) {
      if (findLongestCardAt(text, i, sorted)) {
        nextIdx = i;
        break;
      }
    }
    if (nextIdx < 0) {
      result.push({ type: 'text', value: text.slice(pos) });
      break;
    }
    result.push({ type: 'text', value: text.slice(pos, nextIdx) });
    pos = nextIdx;
  }
  return mergeAdjacentText(result);
}
