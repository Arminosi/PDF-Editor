export interface TextDiffSegment {
  kind: 'equal' | 'insert' | 'delete';
  text: string;
}

export interface PageTextDiffResult {
  pageNumber: number;
  hasChanges: boolean;
  addedWords: number;
  removedWords: number;
  segments: TextDiffSegment[];
}

export interface VisualDiffMetrics {
  width: number;
  height: number;
  diffPixels: number;
  totalPixels: number;
  diffRatio: number;
  data: Uint8ClampedArray;
}

function tokenizeText(input: string): string[] {
  if (!input) return [];
  // Split into CJK single characters, words, or whitespace runs for clean bilingual diffing
  return input.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]|[^\s\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]+|\s+/gu) ?? [];
}

/**
 * Computes a bounded LCS diff between two strings (word & CJK character aware).
 * Falls back to line-based comparison when inputs are very large to keep UI snappy.
 */
export function diffPageTexts(leftText: string, rightText: string): Omit<PageTextDiffResult, 'pageNumber'> {
  if (leftText === rightText) {
    return {
      hasChanges: false,
      addedWords: 0,
      removedWords: 0,
      segments: leftText ? [{ kind: 'equal', text: leftText }] : [],
    };
  }

  let a = tokenizeText(leftText);
  let b = tokenizeText(rightText);

  // Fallback to line tokens if token count would exceed fast LCS memory budget
  if (a.length * b.length > 400_000) {
    a = leftText.split(/(\n)/);
    b = rightText.split(/(\n)/);
  }
  if (a.length * b.length > 400_000) {
    return {
      hasChanges: true,
      addedWords: b.filter(t => t.trim()).length,
      removedWords: a.filter(t => t.trim()).length,
      segments: [
        ...(leftText ? [{ kind: 'delete' as const, text: leftText }] : []),
        ...(rightText ? [{ kind: 'insert' as const, text: rightText }] : []),
      ],
    };
  }

  const m = a.length;
  const n = b.length;
  const dp = new Uint32Array((m + 1) * (n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) {
        dp[i * (n + 1) + j] = dp[(i + 1) * (n + 1) + (j + 1)] + 1;
      } else {
        const down = dp[(i + 1) * (n + 1) + j];
        const right = dp[i * (n + 1) + (j + 1)];
        dp[i * (n + 1) + j] = down >= right ? down : right;
      }
    }
  }

  const raw: TextDiffSegment[] = [];
  let i = 0, j = 0;
  let addedWords = 0, removedWords = 0;

  const push = (kind: TextDiffSegment['kind'], text: string) => {
    const last = raw[raw.length - 1];
    if (last && last.kind === kind) last.text += text;
    else raw.push({ kind, text });
  };

  while (i < m && j < n) {
    if (a[i] === b[j]) {
      push('equal', a[i]);
      i++; j++;
    } else if (dp[(i + 1) * (n + 1) + j] >= dp[i * (n + 1) + (j + 1)]) {
      push('delete', a[i]);
      if (a[i].trim()) removedWords++;
      i++;
    } else {
      push('insert', b[j]);
      if (b[j].trim()) addedWords++;
      j++;
    }
  }
  while (i < m) {
    push('delete', a[i]);
    if (a[i].trim()) removedWords++;
    i++;
  }
  while (j < n) {
    push('insert', b[j]);
    if (b[j].trim()) addedWords++;
    j++;
  }

  return {
    hasChanges: addedWords > 0 || removedWords > 0 || raw.some(seg => seg.kind !== 'equal'),
    addedWords,
    removedWords,
    segments: raw,
  };
}

/**
 * Computes a visual pixel diff RGBA buffer between two rendered page buffers.
 * - Unchanged pixels are rendered softly faded grayscale.
 * - Pixels darker only in Left (removed) are highlighted red.
 * - Pixels darker only in Right (added) are highlighted blue/teal.
 * - Pixels changed in both are highlighted amber/purple.
 */
export function computeVisualDiff(
  leftData: Uint8ClampedArray,
  leftWidth: number,
  leftHeight: number,
  rightData: Uint8ClampedArray,
  rightWidth: number,
  rightHeight: number,
  threshold = 24,
): VisualDiffMetrics {
  const width = Math.max(leftWidth, rightWidth);
  const height = Math.max(leftHeight, rightHeight);
  const out = new Uint8ClampedArray(width * height * 4);
  let diffPixels = 0;
  const totalPixels = width * height;

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const outIdx = (y * width + x) * 4;
      const inLeft = x < leftWidth && y < leftHeight;
      const inRight = x < rightWidth && y < rightHeight;

      const lIdx = inLeft ? (y * leftWidth + x) * 4 : -1;
      const rIdx = inRight ? (y * rightWidth + x) * 4 : -1;

      const lr = inLeft ? leftData[lIdx] : 255;
      const lg = inLeft ? leftData[lIdx + 1] : 255;
      const lb = inLeft ? leftData[lIdx + 2] : 255;

      const rr = inRight ? rightData[rIdx] : 255;
      const rg = inRight ? rightData[rIdx + 1] : 255;
      const rb = inRight ? rightData[rIdx + 2] : 255;

      const delta = Math.abs(lr - rr) + Math.abs(lg - rg) + Math.abs(lb - rb);
      if (delta <= threshold) {
        const lum = Math.round(0.299 * lr + 0.587 * lg + 0.114 * lb);
        const soft = Math.min(255, Math.round(255 - (255 - lum) * 0.35));
        out[outIdx] = soft;
        out[outIdx + 1] = soft;
        out[outIdx + 2] = soft;
        out[outIdx + 3] = 255;
      } else {
        diffPixels++;
        const lLum = 0.299 * lr + 0.587 * lg + 0.114 * lb;
        const rLum = 0.299 * rr + 0.587 * rg + 0.114 * rb;
        if (lLum < rLum - 12) {
          // Present in Left, removed in Right -> Red
          out[outIdx] = 229;
          out[outIdx + 1] = 62;
          out[outIdx + 2] = 62;
          out[outIdx + 3] = 255;
        } else if (rLum < lLum - 12) {
          // Added in Right -> Blue
          out[outIdx] = 24;
          out[outIdx + 1] = 132;
          out[outIdx + 2] = 235;
          out[outIdx + 3] = 255;
        } else {
          // Modified color/content -> Amber
          out[outIdx] = 217;
          out[outIdx + 1] = 119;
          out[outIdx + 2] = 6;
          out[outIdx + 3] = 255;
        }
      }
    }
  }

  return {
    width,
    height,
    diffPixels,
    totalPixels,
    diffRatio: totalPixels > 0 ? diffPixels / totalPixels : 0,
    data: out,
  };
}
