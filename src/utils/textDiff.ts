export interface DiffLine {
  leftLine?: number;
  rightLine?: number;
  text: string;
  type: "add" | "equal" | "remove";
}

export interface DiffResult {
  additions: number;
  deletions: number;
  lines: DiffLine[];
}

const MAX_LCS_CELLS = 200_000;

/**
 * 基于公共前缀/后缀裁剪与 LCS 动态规划计算两段纯文本的行级差异。
 * 对超大文本超过矩阵阈值时平滑降级为前缀+删除+新增+后缀 hunk，避免阻塞 UI。
 */
export function computeLineDiff(
  leftText: string,
  rightText: string,
): DiffResult {
  const left = leftText.replace(/\r\n/g, "\n").split("\n");
  const right = rightText.replace(/\r\n/g, "\n").split("\n");

  let prefixLen = 0;
  const minLen = Math.min(left.length, right.length);
  while (prefixLen < minLen && left[prefixLen] === right[prefixLen]) {
    prefixLen += 1;
  }

  let suffixLen = 0;
  while (
    suffixLen < minLen - prefixLen &&
    left[left.length - 1 - suffixLen] === right[right.length - 1 - suffixLen]
  ) {
    suffixLen += 1;
  }

  const lines: DiffLine[] = [];
  for (let i = 0; i < prefixLen; i += 1) {
    lines.push({
      leftLine: i + 1,
      rightLine: i + 1,
      text: left[i],
      type: "equal",
    });
  }

  const midLeft = left.slice(prefixLen, left.length - suffixLen);
  const midRight = right.slice(prefixLen, right.length - suffixLen);
  let additions = 0;
  let deletions = 0;

  if (midLeft.length * midRight.length <= MAX_LCS_CELLS) {
    const m = midLeft.length;
    const n = midRight.length;
    const dp = new Int32Array((m + 1) * (n + 1));
    const cols = n + 1;

    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midLeft[i] === midRight[j]) {
          dp[i * cols + j] = dp[(i + 1) * cols + (j + 1)] + 1;
        } else {
          const down = dp[(i + 1) * cols + j];
          const rightVal = dp[i * cols + (j + 1)];
          dp[i * cols + j] = down >= rightVal ? down : rightVal;
        }
      }
    }

    let i = 0;
    let j = 0;
    while (i < m && j < n) {
      if (midLeft[i] === midRight[j]) {
        lines.push({
          leftLine: prefixLen + i + 1,
          rightLine: prefixLen + j + 1,
          text: midLeft[i],
          type: "equal",
        });
        i += 1;
        j += 1;
      } else if (dp[(i + 1) * cols + j] >= dp[i * cols + (j + 1)]) {
        lines.push({
          leftLine: prefixLen + i + 1,
          text: midLeft[i],
          type: "remove",
        });
        deletions += 1;
        i += 1;
      } else {
        lines.push({
          rightLine: prefixLen + j + 1,
          text: midRight[j],
          type: "add",
        });
        additions += 1;
        j += 1;
      }
    }

    while (i < m) {
      lines.push({
        leftLine: prefixLen + i + 1,
        text: midLeft[i],
        type: "remove",
      });
      deletions += 1;
      i += 1;
    }

    while (j < n) {
      lines.push({
        rightLine: prefixLen + j + 1,
        text: midRight[j],
        type: "add",
      });
      additions += 1;
      j += 1;
    }
  } else {
    for (let i = 0; i < midLeft.length; i += 1) {
      lines.push({
        leftLine: prefixLen + i + 1,
        text: midLeft[i],
        type: "remove",
      });
      deletions += 1;
    }
    for (let j = 0; j < midRight.length; j += 1) {
      lines.push({
        rightLine: prefixLen + j + 1,
        text: midRight[j],
        type: "add",
      });
      additions += 1;
    }
  }

  for (let s = 0; s < suffixLen; s += 1) {
    const li = left.length - suffixLen + s;
    const ri = right.length - suffixLen + s;
    lines.push({
      leftLine: li + 1,
      rightLine: ri + 1,
      text: left[li],
      type: "equal",
    });
  }

  return { additions, deletions, lines };
}
