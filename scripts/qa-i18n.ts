import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { CompareResponse } from '../src/lib/analyze';
import { auditAndFixI18nTree, PlaceholderDiff } from '../src/lib/i18nBatch';

export interface I18nQaEntry {
  key: string;
  source: string;
  target: string;
  result: CompareResponse;
  placeholderDiff?: PlaceholderDiff;
  suggestedFix?: string | null;
  fixed?: boolean;
}

export interface I18nQaReport {
  sourceFile: string;
  targetFile: string;
  targetLanguage: string;
  totalMatchedKeys: number;
  checkedKeys: number;
  averageScore: number | null;
  flaggedCount: number;
  placeholderErrors: number;
  missingKeys: string[];
  extraKeys: string[];
  fixedCount: number;
  fixedTarget?: unknown;
  entries: I18nQaEntry[];
}

export function flattenTranslations(
  obj: Record<string, unknown>,
  prefix: string = ''
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      out[fullKey] = value;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      Object.assign(out, flattenTranslations(value as Record<string, unknown>, fullKey));
    }
  }
  return out;
}

export async function runI18nQa(options: {
  sourceFile: string;
  targetFile: string;
  targetLanguage?: string;
  limit?: number;
  concurrency?: number;
  autoFix?: boolean;
}): Promise<I18nQaReport> {
  const targetLanguage = options.targetLanguage || 'en';
  const sourceJson = JSON.parse(fs.readFileSync(options.sourceFile, 'utf8').replace(/^\uFEFF/, ''));
  const targetJson = JSON.parse(fs.readFileSync(options.targetFile, 'utf8').replace(/^\uFEFF/, ''));

  const batch = await auditAndFixI18nTree({
    source: sourceJson,
    target: targetJson,
    targetLanguage,
    autoFix: Boolean(options.autoFix),
    limit: options.limit ?? 50,
    concurrency: options.concurrency ?? 3,
  });

  const entries: I18nQaEntry[] = batch.entries.map(e => ({
    key: e.key,
    source: e.source,
    target: e.target,
    result: {
      source: e.source,
      target: e.target,
      score: e.score,
      verdict: e.verdict,
      issues: e.issues,
      mode: e.mode,
    },
    placeholderDiff: e.placeholder_diff,
    suggestedFix: e.suggested_fix,
    fixed: e.fixed,
  }));

  return {
    sourceFile: options.sourceFile,
    targetFile: options.targetFile,
    targetLanguage,
    totalMatchedKeys: batch.summary.matched_keys,
    checkedKeys: batch.summary.checked_keys,
    averageScore: batch.summary.average_score,
    flaggedCount: batch.summary.flagged_keys,
    placeholderErrors: batch.summary.placeholder_errors,
    missingKeys: batch.summary.missing_keys,
    extraKeys: batch.summary.extra_keys,
    fixedCount: batch.summary.fixed_keys,
    fixedTarget: batch.fixed_target,
    entries,
  };
}

export function formatMarkdownSummary(report: I18nQaReport): string {
  const lines: string[] = [
    '## 🌐 LostInTranslation i18n Cultural QA',
    '',
    `- **Source:** \`${path.basename(report.sourceFile)}\``,
    `- **Target:** \`${path.basename(report.targetFile)}\` (\`${report.targetLanguage}\`)`,
    `- **Checked:** ${report.checkedKeys}/${report.totalMatchedKeys} keys | **Flagged:** ${report.flaggedCount} | **Placeholder errors:** ${report.placeholderErrors} | **Fixed:** ${report.fixedCount} | **Average Score:** ${report.averageScore ?? 'N/A'}/100`,
    '',
    '| Key | Score | Mode | Verdict | Suggested Alternative |',
    '| :--- | :---: | :---: | :--- | :--- |',
  ];

  for (const entry of report.entries) {
    const score = entry.result.score === null ? 'N/A' : `${entry.result.score}/100`;
    const icon = entry.fixed ? '🛠️' : entry.result.issues.length > 0 ? '⚠️' : '✅';
    const alt = entry.result.issues.length > 0
      ? entry.result.issues.map(i => `\`${i.fragment}\` → ${i.alternative}`).join('<br>')
      : '—';
    lines.push(`| ${icon} \`${entry.key}\` | ${score} | \`${entry.result.mode}\` | ${entry.result.verdict} | ${alt} |`);
  }

  return lines.join('\n') + '\n';
}

function parseCliArgs(argv: string[]) {
  const positional: string[] = [];
  let targetLanguage = 'en';
  let limit = 50;
  let minScore: number | null = null;
  let jsonOutput = false;
  let markdownPath: string | null = null;
  let autoFix = false;
  let outFile: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--lang' && argv[i + 1]) {
      targetLanguage = argv[++i];
    } else if (arg === '--limit' && argv[i + 1]) {
      limit = Number(argv[++i]) || 50;
    } else if (arg === '--min-score' && argv[i + 1]) {
      minScore = Number(argv[++i]);
    } else if (arg === '--markdown' && argv[i + 1]) {
      markdownPath = argv[++i];
    } else if (arg === '--out' && argv[i + 1]) {
      outFile = argv[++i];
      autoFix = true;
    } else if (arg === '--fix') {
      autoFix = true;
    } else if (arg === '--json') {
      jsonOutput = true;
    } else if (!arg.startsWith('--')) {
      positional.push(arg);
    }
  }

  return {
    sourceFile: positional[0],
    targetFile: positional[1],
    targetLanguage,
    limit,
    minScore,
    jsonOutput,
    markdownPath,
    autoFix,
    outFile,
  };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (!args.sourceFile || !args.targetFile) {
    console.error(
      'Usage: npm run qa:i18n -- <source.json> <target.json> [--lang en] [--limit 50] [--min-score 70] [--fix] [--out fixed.json] [--markdown summary.md] [--json]'
    );
    process.exit(2);
  }

  const report = await runI18nQa({
    sourceFile: path.resolve(args.sourceFile),
    targetFile: path.resolve(args.targetFile),
    targetLanguage: args.targetLanguage,
    limit: args.limit,
    autoFix: args.autoFix,
  });

  if (args.outFile && report.fixedTarget !== undefined) {
    const resolvedOut = path.resolve(args.outFile);
    fs.mkdirSync(path.dirname(resolvedOut), { recursive: true });
    fs.writeFileSync(resolvedOut, JSON.stringify(report.fixedTarget, null, 2) + '\n', 'utf8');
  }

  if (args.jsonOutput) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`\nLostInTranslation i18n Cultural QA`);
    console.log(`Source: ${report.sourceFile}`);
    console.log(`Target: ${report.targetFile} (${report.targetLanguage})`);
    console.log(
      `Checked: ${report.checkedKeys}/${report.totalMatchedKeys} keys | Flagged: ${report.flaggedCount} | Placeholders: ${report.placeholderErrors} | Fixed: ${report.fixedCount} | Avg Score: ${report.averageScore ?? 'N/A'}\n`
    );

    for (const entry of report.entries) {
      const scoreLabel = entry.result.score === null ? 'N/A' : `${entry.result.score}/100`;
      const marker = entry.fixed ? '[FIX] ' : entry.result.issues.length > 0 ? '[WARN]' : '[OK]  ';
      console.log(`${marker} ${entry.key} (${scoreLabel}, ${entry.result.mode}) — ${entry.result.verdict}`);
      for (const issue of entry.result.issues) {
        console.log(`       • [${issue.severity.toUpperCase()}] "${issue.fragment}": ${issue.short}`);
        console.log(`         Suggested: ${issue.alternative}`);
      }
      if (entry.fixed && entry.suggestedFix) {
        console.log(`         Applied fix -> "${entry.suggestedFix}"`);
      }
    }
    if (args.outFile) {
      console.log(`\nTree-preserving fixed JSON written to: ${path.resolve(args.outFile)}`);
    }
    console.log('');
  }

  if (args.markdownPath) {
    fs.appendFileSync(args.markdownPath, formatMarkdownSummary(report), 'utf8');
  }

  if (args.minScore !== null && report.averageScore !== null && report.averageScore < args.minScore) {
    console.error(`Average score ${report.averageScore} is below --min-score ${args.minScore}`);
    process.exit(1);
  }
}

const isDirectRun = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectRun) {
  main().catch(err => {
    console.error('qa:i18n failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
