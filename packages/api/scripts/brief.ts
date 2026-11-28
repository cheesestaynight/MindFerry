/**
 * B3: run a "concierge" cited research brief from the command line (no UI).
 *
 * Run inside the backend container, after the backend image has been built
 * with this file in it:
 *
 *   docker compose exec -T backend node packages/api/scripts/brief.ts \
 *     --user e2e-test-20261118@example.com \
 *     --question "What do my saved sources say about staying healthy?" \
 *     --ids <id1>,<id2>,... \
 *     --out /tmp/briefs --cost-cap-usd 0.05 --language en --yes
 *
 * (Node 24 in the backend image runs this .ts file directly with type
 * stripping, so it uses require() -- the api package is CommonJS -- and
 * imports only the compiled @librechat/api build, never the TS sources.)
 *
 * Step 1 is operator confirmation: the script prints the selected sources
 * (top 12 by the current ranking, documents below 20 words dropped and
 * reported as "N tai lieu bi loai: qua ngan") and, unless --yes is given,
 * asks the operator to confirm before any LLM call is made. The per-brief
 * cost cap is a script parameter (default $0.05); the product job reads it from the library.brief
 * config block instead. Cost is recorded by the llm.ts
 * generator with feature "brief" (B2 plumbing) and measured here from the
 * llmcosts ledger, so the report is real tokens + USD via B2's price table.
 * The brief language is --language (vi|en); when omitted it is detected from the question, and the question is kept verbatim. The filename stamp and the brief date both use America/Vancouver.
 * The brief is written as Markdown and as HTML (for PDF printing) into
 * --out; nothing is published, and no public link is created.
 */
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

// The server registers the '~' alias (the api/ directory) at startup
// via module-alias, but a standalone script runs outside the server
// entry point, so the alias is not active. Register it explicitly
// before requiring any server code (api/models, Config), which
// requires '~/cache/getLogStores' and other '~/...' paths.
require('module-alias').addAlias('~', '/app/api');
const mongoose = require('mongoose');
const dataSchemas = require('@librechat/data-schemas');
const api = require('@librechat/api');


function parseArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      continue;
    }
    const key = arg.slice(2);
    if (key === 'yes') {
      out.yes = true;
      continue;
    }
    const value = argv[i + 1];
    if (value == null || value.startsWith('--')) {
      throw new Error('Missing value for --' + key);
    }
    out[key] = value;
    i += 1;
  }
  return out;
}
function stripHtml(html: string): string {
  return html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}
async function confirm(message: string): Promise<boolean> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await new Promise<string>((resolve) => {
      rl.question(message + ' (y/N) ', (a: string) => resolve(a));
    });
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}
async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const email = String(args.user || '');
  const question = String(args.question || '');
  const ids = String(args.ids || '').split(',').map((s) => s.trim()).filter(Boolean);
  const outDir = String(args.out || '/home/deploy/briefs');
  const costCapUsd = Number(args['cost-cap-usd'] || api.BRIEF_DEFAULT_COST_CAP_USD || 0.05);
  const language = String(args.language || '');
  if (language !== '' && language !== 'vi' && language !== 'en') {
    console.error('Invalid --language: use "vi" or "en"');
    process.exitCode = 2;
    return;
  }
  if (!email || !question || ids.length === 0) {
    console.error('Usage: node packages/api/scripts/brief.ts --user <email> --question "<q>" --ids <id1,id2> [--out <dir>] [--cost-cap-usd <n>] [--language vi|en] [--yes]');
    process.exitCode = 2;
    return;
  }
  const uri = process.env.MONGO_URI || '';
  if (!uri) {
    throw new Error('MONGO_URI is not set in the backend container');
  }
  await mongoose.connect(uri);
  try {
    const models = dataSchemas.createModels(mongoose);
    const methods = dataSchemas.createMethods(mongoose);
    const user = await models.User.findOne({ email });
    if (!user) {
      throw new Error('No such user: ' + email);
    }
    const userId = String(user._id);
    const docs: any[] = [];
    for (const id of ids) {
      const doc = await methods.getLibraryDocument(userId, id);
      if (!doc) {
        console.error('Skipping missing document: ' + id);
        continue;
      }
      docs.push(doc);
    }
    if (docs.length === 0) {
      throw new Error('None of the given document IDs belong to ' + email);
    }
    const ranked = typeof dataSchemas.rankLibrarySearchResults === 'function'
      ? dataSchemas.rankLibrarySearchResults(docs, question)
      : docs;
    const sources: any[] = [];
    for (const doc of ranked) {
      const highlights = await methods.listLibraryHighlights(userId, String(doc.id));
      const text = (doc.text || '').trim() || stripHtml(String(doc.contentHtml || ''));
      sources.push({
        id: String(doc.id),
        title: doc.title || 'Untitled',
        byline: doc.byline || undefined,
        siteName: doc.siteName || undefined,
        url: doc.normalizedUrl || doc.url || undefined,
        savedAt: doc.fetchedAt || doc.createdAt,
        text,
        wordCount: doc.wordCount,
        highlights: (highlights || []).map((h: any) => ({
          exact: String(h.anchor && h.anchor.exact ? h.anchor.exact : ''),
          unitIndex: h.unit && typeof h.unit.index === 'number' ? h.unit.index : undefined,
          orphaned: Boolean(h.orphaned),
        })).filter((h: any) => h.exact),
      });
    }
    const selection = api.selectBriefSources(sources);
    console.log('Question: ' + question);
    console.log('Selected sources (' + selection.selected.length + '):');
    for (const s of selection.selected) {
      console.log('  - ' + s.id + ' | ' + s.title + ' | ' + api.countWords(s.text) + ' words | saved ' + String(s.savedAt));
    }
    if (selection.excludedCount > 0) {
      console.log(selection.excludedCount + ' tai lieu bi loai: qua ngan');
      for (const s of selection.excludedTooShort) {
        console.log('  - excluded (too short): ' + s.id + ' | ' + s.title);
      }
    }
    if (!args.yes) {
      const ok = await confirm('Proceed with these ' + selection.selected.length + ' sources?');
      if (!ok) {
        console.log('Aborted by operator; no LLM call was made.');
        return;
      }
    }
    const startedAt = new Date();
    const db = require('/app/api/models');
    const configModule = require('/app/api/server/services/Config');
    const appConfig = typeof configModule.getAppConfig === 'function' ? await configModule.getAppConfig({ baseOnly: true }) : undefined;
    const caps = api.getLibraryCostCaps(appConfig);
    const totals = await api.getLlmCostTotals(userId);
    const effective = api.decideLlmCostCap(totals, caps);
    console.log('B2 cost caps: per-user daily $' + effective.perUserDailyUsd + ', deployment total $' + effective.deploymentTotalUsd + '; used today $' + totals.userTodayUsd.toFixed(6) + ', deployment $' + totals.deploymentTotalUsd.toFixed(6) + '; per-brief cap $' + costCapUsd);
    const generateText = api.createLibraryTextGenerator({ db });
    const req: any = { user: { id: userId }, config: appConfig, body: {} };
    const measureCost = async (): Promise<any> => {
      const rows = await mongoose.connection.db.collection('llmcosts').find({ userId, feature: 'brief', createdAt: { $gte: startedAt } }).toArray();
      let inputTokens = 0;
      let outputTokens = 0;
      let costUsd = 0;
      for (const row of rows) {
        inputTokens += Number(row.inputTokens || 0);
        outputTokens += Number(row.outputTokens || 0);
        costUsd += Number(row.costUsd || 0);
      }
      return { inputTokens, outputTokens, costUsd };
    };
    const result = await api.buildBrief({ question, sources: selection.selected, generateText, req, userId, costCapUsd, costCaps: caps, measureCost, language: language || undefined, date: startedAt });
    fs.mkdirSync(outDir, { recursive: true });
    const stamp = api.formatBriefDate(startedAt);
    const base = 'brief-' + stamp + '-' + userId.slice(-6);
    const mdPath = path.join(outDir, base + '.md');
    const htmlPath = path.join(outDir, base + '.html');
    fs.writeFileSync(mdPath, result.markdown);
    fs.writeFileSync(htmlPath, result.html);
    const measured = await measureCost();
    console.log('Brief written: ' + mdPath);
    console.log('HTML (for PDF printing): ' + htmlPath);
    console.log('Body words: ' + result.bodyWordCount + ' (cap 1200); sources used: ' + result.sourcesUsed + '; excluded too short: ' + result.excludedTooShort);
    console.log('Quotes checked: ' + result.quotesChecked + ', dropped: ' + result.quotesDropped + ', trimmed: ' + result.quotesTrimmed + ', paragraphs dropped: ' + result.paragraphsDropped);
    console.log('Model: ' + result.model + ' (' + result.endpoint + ')');
    console.log('Measured cost: ' + measured.inputTokens + ' input + ' + measured.outputTokens + ' output tokens = $' + measured.costUsd.toFixed(6) + ' (per-brief cap $' + costCapUsd + ')');
  } finally {
    await mongoose.disconnect();
  }
}
main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
