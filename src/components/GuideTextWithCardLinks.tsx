import React, { useMemo } from 'react';
import { splitGuideTextByCardNames } from '../utils/guideTextCardLinks'; // 段落拆段

type Props = {
  /** 攻略原文（簡體，與常數／牌庫鍵一致） */
  simplifiedText: string;
  /** 當前職業牌庫內所有牌名簡體鍵，用於在文中辨識可點擊詞 */
  cardNameKeys: string[];
  /** 簡體鍵 → 介面繁體牌名 */
  displayCardNameZh: (key: string) => string;
  /** 簡體 → 介面繁體（一般敘述句） */
  toTraditionalZh: (s: string) => string;
  /** 使用者點文中牌名時開啟預覽（帶錨點，浮在文字旁） */
  onPreviewCard: (cardKeySimplified: string, anchorRect: DOMRectReadOnly) => void;
};

/**
 * 攻略段落：文中出現的牌名可點，交由父層開小視窗顯示圖鑑能力。
 */
export function GuideTextWithCardLinks({
  simplifiedText,
  cardNameKeys,
  displayCardNameZh,
  toTraditionalZh,
  onPreviewCard,
}: Props) {
  const segments = useMemo(
    () => splitGuideTextByCardNames(simplifiedText, cardNameKeys),
    [simplifiedText, cardNameKeys],
  );

  return (
    <span className="guide-rich-text">
      {segments.map((seg, i) =>
        seg.type === 'card' ? (
          <button
            key={`${i}-${seg.value}`}
            type="button"
            data-guide-card-trigger="1"
            onClick={(e) => onPreviewCard(seg.value, e.currentTarget.getBoundingClientRect())}
            title="點擊查看圖鑑能力"
            className="guide-card-name-btn inline align-baseline text-[var(--gold)] underline decoration-[var(--gold)]/45 decoration-dotted underline-offset-[3px] hover:decoration-solid hover:bg-[var(--gold)]/12 rounded px-0.5 -mx-0.5 transition-colors cursor-pointer"
          >
            {displayCardNameZh(seg.value)}
          </button>
        ) : (
          <span key={`${i}-t`}>{toTraditionalZh(seg.value)}</span>
        ),
      )}
    </span>
  );
}
