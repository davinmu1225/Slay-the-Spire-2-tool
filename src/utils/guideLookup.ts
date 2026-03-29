import { normalizeName } from './scoring'; // 流派名與攻略 archetype 比對用
import type { ArchetypeGuide } from '../types';

/** 依流派名找攻略；先精確再正規化比對，避免隱性字元／簡繁不一致導致「待補充」 */
export function findGuideForArchetype(guides: ArchetypeGuide[], archName: string): ArchetypeGuide | undefined {
  const direct = guides.find((g) => g.archetype === archName);
  if (direct) return direct;
  const n = normalizeName(archName);
  return guides.find((g) => normalizeName(g.archetype) === n);
}
