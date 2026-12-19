import type { FC, ReactNode } from "react";

interface HighlightProps {
  /**
   * 待渲染的纯文本。
   */
  text: string;
  /**
   * 搜索关键词，空串 / 仅空白时直接渲染原文。
   * 默认大小写不敏感子串匹配；当 `isRegex` 为 true 时按不区分大小写正则匹配。
   */
  keyword?: string;
  /**
   * 是否以正则表达式解释 `keyword`（语法无效时降级为纯文本直接返回）。
   */
  isRegex?: boolean;
  /**
   * 透传到外层 `<span>` 的类名（外层不影响布局，仅作为可选样式容器）。
   */
  className?: string;
}

const MAX_REGEX_HIGHLIGHTS = 200;

/**
 * 在 `text` 中把 `keyword` 命中的子串（普通或正则）包成 `<mark>`，
 * 空 keyword 走快路径直接返回原文，零分配。
 */
const Highlight: FC<HighlightProps> = (props) => {
  const { text, keyword, isRegex = false, className } = props;

  const kw = keyword?.trim() ?? "";

  if (!kw) return <span className={className}>{text}</span>;

  if (isRegex) {
    let re: RegExp;
    try {
      re = new RegExp(kw, "gi");
    } catch {
      return <span className={className}>{text}</span>;
    }

    const nodes: ReactNode[] = [];
    let cursor = 0;
    let key = 0;
    let matchCount = 0;

    while (matchCount < MAX_REGEX_HIGHLIGHTS) {
      const match = re.exec(text);
      if (!match) break;

      if (match[0].length === 0) {
        if (re.lastIndex >= text.length) break;
        re.lastIndex += 1;
        continue;
      }

      if (match.index > cursor) {
        nodes.push(text.slice(cursor, match.index));
      }

      nodes.push(
        <mark className="bg-ant-gold-3" key={key++}>
          {match[0]}
        </mark>,
      );

      cursor = match.index + match[0].length;
      matchCount += 1;
    }

    if (nodes.length === 0) {
      return <span className={className}>{text}</span>;
    }

    if (cursor < text.length) {
      nodes.push(text.slice(cursor));
    }

    return <span className={className}>{nodes}</span>;
  }

  const lowerText = text.toLowerCase();
  const lowerKw = kw.toLowerCase();
  const kwLen = lowerKw.length;

  const nodes: ReactNode[] = [];
  let cursor = 0;
  let matchIndex = lowerText.indexOf(lowerKw);
  let key = 0;

  while (matchIndex !== -1) {
    if (matchIndex > cursor) {
      nodes.push(text.slice(cursor, matchIndex));
    }

    nodes.push(
      <mark className="bg-ant-gold-3" key={key++}>
        {text.slice(matchIndex, matchIndex + kwLen)}
      </mark>,
    );

    cursor = matchIndex + kwLen;
    matchIndex = lowerText.indexOf(lowerKw, cursor);
  }

  if (cursor < text.length) {
    nodes.push(text.slice(cursor));
  }

  return <span className={className}>{nodes}</span>;
};

export default Highlight;
