import { compareTranslation, CompareIssue, CompareResponse, LlmCallOptions } from './analyze';
import { getAppConfig } from './config';
import { ExecutionMode } from './geminiClient';

export type PathSegment = string | number;

export interface LeafNode {
  path: PathSegment[];
  key: string;
  value: string;
}

export interface PlaceholderDiff {
  missing: string[];
  extra: string[];
  source_placeholders: string[];
  target_placeholders: string[];
}

export interface I18nBatchEntry {
  key: string;
  path: PathSegment[];
  source: string;
  target: string;
  score: number | null;
  verdict: string;
  mode: ExecutionMode;
  issues: CompareIssue[];
  placeholder_diff: PlaceholderDiff;
  suggested_fix: string | null;
  fixed: boolean;
  fix_skipped_reason?: string;
}

export interface I18nBatchSummary {
  total_source_keys: number;
  total_target_keys: number;
  matched_keys: number;
  checked_keys: number;
  missing_keys: string[];
  extra_keys: string[];
  flagged_keys: number;
  placeholder_errors: number;
  fixed_keys: number;
  average_score: number | null;
}

export interface I18nBatchResult {
  mode: ExecutionMode;
  target_language: string;
  auto_fix: boolean;
  summary: I18nBatchSummary;
  entries: I18nBatchEntry[];
  fixed_target: unknown;
}

export interface I18nBatchOptions {
  source: unknown;
  target: unknown;
  targetLanguage?: string;
  autoFix?: boolean;
  limit?: number;
  concurrency?: number;
  llmOptions?: LlmCallOptions;
}

// Matches common i18n placeholders: {{var}}, {var}, %{var}, %s/%d/%1$s, $1, and inline tags <b> / </b> / <1>
const PLACEHOLDER_REGEX =
  /\{\{\s*[^}]+\s*\}\}|\{[a-zA-Z0-9_.-]+(?:,\s*[^}]+)?\}|%\{[a-zA-Z0-9_.-]+\}|%(?:\d+\$)?[-+#0 ]*(?:\d+|\*)?(?:\.(?:\d+|\*))?[hlL]?[diuoxXfFeEgGaAcspn%]|\$\d+|<\/?[a-zA-Z0-9]+(?:\s+[^>]*)?\/?>/g;

export function extractPlaceholders(text: string): string[] {
  if (!text) return [];
  const matches = text.match(PLACEHOLDER_REGEX) || [];
  // Ignore escaped literal %% in printf strings
  return matches.filter(m => m !== '%%').map(m => m.trim());
}

export function comparePlaceholders(source: string, target: string): PlaceholderDiff {
  const srcList = extractPlaceholders(source);
  const tgtList = extractPlaceholders(target);

  const countMap = (items: string[]) => {
    const map = new Map<string, number>();
    for (const item of items) {
      map.set(item, (map.get(item) || 0) + 1);
    }
    return map;
  };

  const srcCounts = countMap(srcList);
  const tgtCounts = countMap(tgtList);

  const missing: string[] = [];
  for (const [token, count] of srcCounts.entries()) {
    const diff = count - (tgtCounts.get(token) || 0);
    for (let i = 0; i < diff; i++) missing.push(token);
  }

  const extra: string[] = [];
  for (const [token, count] of tgtCounts.entries()) {
    const diff = count - (srcCounts.get(token) || 0);
    for (let i = 0; i < diff; i++) extra.push(token);
  }

  return {
    missing,
    extra,
    source_placeholders: srcList,
    target_placeholders: tgtList,
  };
}

export function formatPathKey(segments: PathSegment[]): string {
  return segments.reduce<string>((acc, seg) => {
    if (typeof seg === 'number') {
      return `${acc}[${seg}]`;
    }
    return acc ? `${acc}.${seg}` : seg;
  }, '');
}

export function collectStringLeaves(node: unknown, currentPath: PathSegment[] = []): LeafNode[] {
  if (typeof node === 'string') {
    return [{ path: currentPath, key: formatPathKey(currentPath), value: node }];
  }
  if (Array.isArray(node)) {
    const leaves: LeafNode[] = [];
    for (let i = 0; i < node.length; i++) {
      leaves.push(...collectStringLeaves(node[i], [...currentPath, i]));
    }
    return leaves;
  }
  if (node && typeof node === 'object') {
    const leaves: LeafNode[] = [];
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      leaves.push(...collectStringLeaves(v, [...currentPath, k]));
    }
    return leaves;
  }
  return [];
}

export function getAtPath(root: unknown, segments: PathSegment[]): unknown {
  let cursor: any = root;
  for (const seg of segments) {
    if (cursor === null || cursor === undefined) return undefined;
    cursor = cursor[seg];
  }
  return cursor;
}

export function setAtPath(root: unknown, segments: PathSegment[], value: unknown): void {
  if (segments.length === 0) return;
  let cursor: any = root;
  for (let i = 0; i < segments.length - 1; i++) {
    const seg = segments[i];
    if (cursor === null || cursor === undefined) return;
    cursor = cursor[seg];
  }
  if (cursor !== null && cursor !== undefined) {
    cursor[segments[segments.length - 1]] = value;
  }
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}

function pickPrimaryAlternative(alternative: string): string {
  const firstOption = alternative.split(/\s+\/\s+/)[0]?.trim() || alternative.trim();
  return firstOption.replace(/\s*\(polite\)\s*$/i, '').trim();
}

function buildSafeFix(
  source: string,
  target: string,
  issues: CompareIssue[]
): { fix: string | null; skippedReason?: string } {
  if (issues.length === 0) return { fix: null };

  const primaryIssue = issues[0];
  if (!primaryIssue.alternative || !primaryIssue.alternative.trim()) {
    return { fix: null, skippedReason: 'no_alternative_provided' };
  }

  let candidate = pickPrimaryAlternative(primaryIssue.alternative);
  const srcPlaceholders = extractPlaceholders(source);

  // If the source contains placeholders that the generic alternative omitted,
  // try preserving surrounding template text from target or bail out safely.
  if (srcPlaceholders.length > 0) {
    const candidateDiff = comparePlaceholders(source, candidate);
    if (candidateDiff.missing.length > 0 || candidateDiff.extra.length > 0) {
      // Attempt targeted replacement inside target when target already preserves placeholders
      const targetDiff = comparePlaceholders(source, target);
      if (targetDiff.missing.length === 0 && targetDiff.extra.length === 0) {
        // Strip placeholders from target to see if remaining text can be safely swapped
        const strippedTarget = target.replace(PLACEHOLDER_REGEX, '').trim();
        if (strippedTarget.length > 0 && target.includes(strippedTarget)) {
          const spliced = target.replace(strippedTarget, candidate);
          const splicedDiff = comparePlaceholders(source, spliced);
          if (splicedDiff.missing.length === 0 && splicedDiff.extra.length === 0) {
            candidate = spliced;
          } else {
            return { fix: null, skippedReason: 'placeholder_guard' };
          }
        } else {
          return { fix: null, skippedReason: 'placeholder_guard' };
        }
      } else {
        return { fix: null, skippedReason: 'placeholder_guard' };
      }
    }
  }

  if (candidate === target) {
    return { fix: null };
  }
  return { fix: candidate };
}

export async function auditAndFixI18nTree(options: I18nBatchOptions): Promise<I18nBatchResult> {
  const targetLanguage = options.targetLanguage?.trim() || getAppConfig().defaultTargetLanguage;
  const autoFix = Boolean(options.autoFix);
  const limit = Math.max(1, Math.min(options.limit ?? 100, 500));
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 4, 10));

  const sourceLeaves = collectStringLeaves(options.source);
  const targetLeaves = collectStringLeaves(options.target);

  const sourceByKey = new Map<string, LeafNode>(sourceLeaves.map(l => [l.key, l]));
  const targetByKey = new Map<string, LeafNode>(targetLeaves.map(l => [l.key, l]));

  const missingKeys: string[] = [];
  const matchedLeaves: Array<{ src: LeafNode; tgt: LeafNode }> = [];

  for (const src of sourceLeaves) {
    const tgt = targetByKey.get(src.key);
    if (!tgt || tgt.value.trim().length === 0) {
      missingKeys.push(src.key);
    } else if (src.value.trim().length > 0) {
      matchedLeaves.push({ src, tgt });
    }
  }

  const extraKeys = targetLeaves.filter(t => !sourceByKey.has(t.key)).map(t => t.key);
  const toCheck = matchedLeaves.slice(0, limit);

  const fixedTree = deepClone(options.target);
  const entries: I18nBatchEntry[] = [];
  let anyLive = false;

  for (let i = 0; i < toCheck.length; i += concurrency) {
    const batch = toCheck.slice(i, i + concurrency);
    const batchEntries = await Promise.all(
      batch.map(async ({ src, tgt }) => {
        const cmp: CompareResponse = await compareTranslation(
          src.value,
          tgt.value,
          targetLanguage,
          options.llmOptions
        );
        if (cmp.mode === 'live') anyLive = true;

        const placeholderDiff = comparePlaceholders(src.value, tgt.value);
        const hasPlaceholderMismatch =
          placeholderDiff.missing.length > 0 || placeholderDiff.extra.length > 0;

        const issues: CompareIssue[] = [...cmp.issues];
        let score = cmp.score;
        let verdict = cmp.verdict;

        if (hasPlaceholderMismatch) {
          const details: string[] = [];
          if (placeholderDiff.missing.length > 0) {
            details.push(`missing: ${placeholderDiff.missing.join(', ')}`);
          }
          if (placeholderDiff.extra.length > 0) {
            details.push(`unexpected: ${placeholderDiff.extra.join(', ')}`);
          }
          issues.push({
            fragment: placeholderDiff.missing[0] || placeholderDiff.extra[0] || 'placeholder',
            short: `Placeholder mismatch (${details.join('; ')})`,
            explanation: 'Translation alters or drops runtime interpolation placeholders/tags from the source string, which can break UI formatting.',
            alternative: tgt.value,
            severity: 'high',
          });
          score = score === null ? 65 : Math.max(0, score - 35);
          verdict = score < 50 ? 'Critical meaning loss' : 'Significant meaning loss';
        }

        // Only consider semantic issues (not placeholder-only issues) for text auto-fix
        const semanticIssues = cmp.issues;
        const { fix, skippedReason } = buildSafeFix(src.value, tgt.value, semanticIssues);
        let fixed = false;

        if (autoFix && fix) {
          setAtPath(fixedTree, tgt.path, fix);
          fixed = true;
        }

        return {
          key: src.key,
          path: src.path,
          source: src.value,
          target: tgt.value,
          score,
          verdict,
          mode: cmp.mode,
          issues,
          placeholder_diff: placeholderDiff,
          suggested_fix: fix,
          fixed,
          ...(skippedReason ? { fix_skipped_reason: skippedReason } : {}),
        };
      })
    );
    entries.push(...batchEntries);
  }

  const scored = entries.filter(e => typeof e.score === 'number');
  const averageScore =
    scored.length > 0
      ? Math.round(scored.reduce((sum, e) => sum + (e.score as number), 0) / scored.length)
      : null;

  const flaggedKeys = entries.filter(e => e.issues.length > 0).length;
  const placeholderErrors = entries.filter(
    e => e.placeholder_diff.missing.length > 0 || e.placeholder_diff.extra.length > 0
  ).length;
  const fixedKeys = entries.filter(e => e.fixed).length;

  return {
    mode: anyLive ? 'live' : 'mock',
    target_language: targetLanguage,
    auto_fix: autoFix,
    summary: {
      total_source_keys: sourceLeaves.length,
      total_target_keys: targetLeaves.length,
      matched_keys: matchedLeaves.length,
      checked_keys: entries.length,
      missing_keys: missingKeys,
      extra_keys: extraKeys,
      flagged_keys: flaggedKeys,
      placeholder_errors: placeholderErrors,
      fixed_keys: fixedKeys,
      average_score: averageScore,
    },
    entries,
    fixed_target: fixedTree,
  };
}
