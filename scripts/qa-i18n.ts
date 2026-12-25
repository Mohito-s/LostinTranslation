import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { pathToFileURL } from 'url';
import { compareTranslation, CompareResponse } from '../src/lib/analyze';

export interface I18nQaEntry {
  key: string;
  source: string;
  target: string;
  result: CompareResponse;
}

export interface I18nQaReport {
  sourceFile: string;
  targetFile: string;
  targetLanguage: string;
  totalMatchedKeys: number;
  checkedKeys: number;
  averageScore: number | null;
  flaggedCount: number;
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
}): Promise<I18nQaReport> {
  const targetLanguage = options.targetLanguage || 'en';
  const limit = options.limit ?? 50;
  const concurrency = Math.max(1, options.concurrency ?? 3);

  const sourceJson = JSON.parse(fs.readFileSync(options.sourceFile, 'utf8').replace(/^\uFEFF/, ''));
  const targetJson = JSON.parse(fs.readFileSync(options.targetFile, 'utf8').replace(/^\uFEFF/, ''));

  const flatSource = flattenTranslations(sourceJson);
  const flatTarget = flattenTranslations(targetJson);

  const matchedKeys = Object.keys(flatSource).filter(
    k => typeof flatTarget[k] === 'string' && flatSource[k].trim().length > 0 && flatTarget[k].trim().length > 0
  );

  const keysToCheck = matchedKeys.slice(0, limit);
  const entries: I18nQaEntry[] = [];

  for (let i = 0; i < keysToCheck.length; i += concurrency) {
    const batch = keysToCheck.slice(i, i + concurrency);
    const batchResults = await Promise.all(
      batch.map(async key => {
        const source = flatSource[key];
        const target = flatTarget[key];
        const result = await compareTranslation(source, target, targetLanguage);
        return { key, source, target, result };
      })
    );
    entries.push(...batchResults);
  }

  const scored = entries.filter(e => typeof e.result.score === 'number');
  const averageScore = scored.length > 0
    ? Math.round(scored.reduce((sum, e) => sum + (e.result.score as number), 0) / scored.length)
    : null;

  const flaggedCount = entries.filter(e => e.result.issues.length > 0).length;

  return {
    sourceFile: options.sourceFile,
    targetFile: options.targetFile,
    targetLanguage,
    totalMatchedKeys: matchedKeys.length,
    checkedKeys: entries.length,
    averageScore,
    flaggedCount,
    entries,
  };
}

export function formatMarkdownSummary(report: I18nQaReport): string {
  const lines: string[] = [
    '## 🌐 LostInTranslation i18n Cultural QA',
    '',
    `- **Source:** \`${path.basename(report.sourceFile)}\``,
    `- **Target:** \`${path.basename(report.targetFile)}\` (\`${report.targetLanguage}\`)`,
    `- **Checked:** ${report.checkedKeys}/${report.totalMatchedKeys} keys | **Flagged:** ${report.flaggedCount} | **Average Score:** ${report.averageScore ?? 'N/A'}/100`,
    '',
    '| Key | Score | Mode | Verdict | Suggested Alternative |',
    '| :--- | :---: | :---: | :--- | :--- |',
  ];

  for (const entry of report.entries) {
    const score = entry.result.score === null ? 'N/A' : `${entry.result.score}/100`;
    const icon = entry.result.issues.length > 0 ? '⚠️' : '✅';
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
    } else if (arg === '--json') {
      jsonOutput = true;
    } else if (!arg.startsWith('--')) {
      positional.push(arg);
    }
  }

  return { sourceFile: positional[0], targetFile: positional[1], targetLanguage, limit, minScore, jsonOutput, markdownPath };
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (!args.sourceFile || !args.targetFile) {
    console.error('Usage: npm run qa:i18n -- <source.json> <target.json> [--lang en] [--limit 50] [--min-score 70] [--json]');
    process.exit(2);
  }

  const report = await runI18nQa({
    sourceFile: path.resolve(args.sourceFile),
    targetFile: path.resolve(args.targetFile),
    targetLanguage: args.targetLanguage,
    limit: args.limit,
  });

  if (args.jsonOutput) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`\nLostInTranslation i18n Cultural QA`);
    console.log(`Source: ${report.sourceFile}`);
    console.log(`Target: ${report.targetFile} (${report.targetLanguage})`);
    console.log(`Checked: ${report.checkedKeys}/${report.totalMatchedKeys} keys | Flagged: ${report.flaggedCount} | Avg Score: ${report.averageScore ?? 'N/A'}\n`);

    for (const entry of report.entries) {
      const scoreLabel = entry.result.score === null ? 'N/A' : `${entry.result.score}/100`;
      const marker = entry.result.issues.length > 0 ? '[WARN]' : '[OK]  ';
      console.log(`${marker} ${entry.key} (${scoreLabel}, ${entry.result.mode}) — ${entry.result.verdict}`);
      for (const issue of entry.result.issues) {
        console.log(`       • [${issue.severity.toUpperCase()}] "${issue.fragment}": ${issue.short}`);
        console.log(`         Suggested: ${issue.alternative}`);
      }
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
