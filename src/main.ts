import { dirname, resolve } from 'node:path';
import { readdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { decodeCapture, MAX_CAPTURE_BYTES } from './capture/pulse.js';
import { readBounded, readPackage, auditStore, retain } from './release/store.js';
import { issue } from './release/receipt.js';
import {
  attachTransitionProgress, auditTransitions, deliverTransition, readTransitionPackage,
} from './release/transition.js';
import { Desk, compareDecisions } from './stage/desk.js';
import { reviewSlate } from './stage/slate.js';
import { isTransitionApplication, reviewTransition } from './stage/transition.js';
import { DeskError, fields, json, list, record, text, unique } from './value.js';

const MAX_JSON = 512 * 1024;

const help = {
  usage: 'npm run stage -- <command> [arguments]',
  commands: [
    'inspect <capture>',
    'inventory <case>',
    'review <case> <request>',
    'slate <case> <requests>',
    'transition <case> <transition> [store]',
    'transition-deliver <case> <transition> <store>',
    'compare <previous-case> <current-case> <request>',
    'deliver <case> <request-or-transition> <folder>',
    'verify <receipt-folder> [case]',
    'verify-transition <transition-folder> [case]',
    'audit <folder>',
    'audit-transitions <store>',
  ],
  aliases: {
    bridge: 'transition',
    handoff: 'transition',
    'transition-review': 'transition',
    'review-transition': 'transition',
    'bridge-deliver': 'transition-deliver',
    'handoff-deliver': 'transition-deliver',
    'deliver-transition': 'transition-deliver',
    'verify-bridge': 'verify-transition',
    'verify-handoff': 'verify-transition',
    'audit-bridges': 'audit-transitions',
  },
};

async function readJson(file: string): Promise<unknown> {
  return json(await readBounded(file, MAX_JSON), MAX_JSON, 'document');
}

async function openCase(file: string): Promise<Desk> {
  const data = record(await readJson(file), 'case');
  fields(data, ['program','rights','captures'], 'case');
  const dir = dirname(resolve(file));
  const files = list(data.captures, 'capture paths', 0, 24).map(raw => resolve(dir, text(raw, 'capture path', 250)));
  unique(files, 'capture path');
  const loaded: Buffer[] = [];
  let combined = 0;
  for (const source of files) {
    const bytes = await readBounded(source, MAX_CAPTURE_BYTES);
    combined += bytes.length;
    if (combined > 32 * 1024 * 1024) throw new DeskError('budget', 'combined capture size exceeds limit');
    loaded.push(bytes);
  }
  return new Desk(data.program, data.rights, loaded);
}

function count(args: string[], min: number, max = min): void {
  if (args.length < min || args.length > max || args.some(arg => !arg.trim())) {
    throw new DeskError('input', 'unexpected command arguments');
  }
}

export async function command(name: string, args: string[]): Promise<{data: unknown; denied?: boolean}> {
  const resolved = (help.aliases as Record<string, string>)[name] ?? name;
  switch (resolved) {
    case 'help':
    case '--help':
      count(args, 0);
      return {data: help};
    case 'inspect': {
      count(args, 1);
      const file = decodeCapture(await readBounded(args[0]!, MAX_CAPTURE_BYTES));
      return {data: {
        ...file,
        blocks: file.blocks.map(({samples, ...block}) => ({...block, frames: samples.length})),
      }};
    }
    case 'inventory': {
      count(args, 1);
      const desk = await openCase(args[0]!);
      return {data: desk.readInventory()};
    }
    case 'review': {
      count(args, 2);
      const desk = await openCase(args[0]!);
      const raw = await readJson(args[1]!);
      if (isTransitionApplication(raw)) {
        const report = await reviewWithProgress(desk, raw, undefined);
        return {data: report, denied: report.blocked > 0 || !report.continuity.continuous};
      }
      const {decision} = desk.assess(raw);
      return {data: decision, denied: !decision.accepted};
    }
    case 'slate': {
      count(args, 2);
      const desk = await openCase(args[0]!);
      const slate = reviewSlate(desk, await readJson(args[1]!));
      return {data: slate, denied: slate.blocked > 0};
    }
    case 'transition': {
      count(args, 2, 3);
      const desk = await openCase(args[0]!);
      const raw = await readJson(args[1]!);
      const report = await reviewWithProgress(desk, raw, args[2]);
      return {data: report, denied: report.blocked > 0 || !report.continuity.continuous};
    }
    case 'transition-deliver': {
      count(args, 3);
      const desk = await openCase(args[0]!);
      const raw = await readJson(args[1]!);
      const delivery = await deliverTransition(desk, raw, args[2]!);
      return {data: delivery, denied: !delivery.report.ready};
    }
    case 'compare': {
      count(args, 3);
      const request = await readJson(args[2]!);
      const before = await openCase(args[0]!);
      const after = await openCase(args[1]!);
      const a = before.assess(request).decision;
      const b = after.assess(request).decision;
      return {data: {previous: a, current: b, delta: compareDecisions(a, b)}};
    }
    case 'deliver': {
      count(args, 3);
      const desk = await openCase(args[0]!);
      const raw = await readJson(args[1]!);
      if (isTransitionApplication(raw)) {
        const delivery = await deliverTransition(desk, raw, args[2]!);
        return {data: delivery, denied: !delivery.report.ready};
      }
      const item = issue(desk, raw);
      if ('denied' in item) return {data: item.denied, denied: true};
      return {data: await retain(args[2]!, item)};
    }
    case 'verify': {
      count(args, 1, 2);
      const entries = await readdir(args[0]!);
      if (entries.includes('transition.json')) {
        const desk = args.length === 2 ? await openCase(args[1]!) : undefined;
        const receipt = await readTransitionPackage(args[0]!, desk);
        return {data: {sourceConfirmed: !!desk, kind: 'transition', receipt}};
      }
      const desk = args.length === 2 ? await openCase(args[1]!) : undefined;
      return {data: {sourceConfirmed: !!desk, receipt: await readPackage(args[0]!, desk)}};
    }
    case 'verify-transition': {
      count(args, 1, 2);
      const desk = args.length === 2 ? await openCase(args[1]!) : undefined;
      const receipt = await readTransitionPackage(args[0]!, desk);
      return {data: {sourceConfirmed: !!desk, receipt}};
    }
    case 'audit': {
      count(args, 1);
      const audit = await auditStore(args[0]!);
      return {data: audit, denied: !!audit.damaged.length};
    }
    case 'audit-transitions': {
      count(args, 1);
      const audit = await auditTransitions(args[0]!);
      return {data: audit, denied: !!audit.damaged.length};
    }
    default:
      throw new DeskError('input', 'unknown command');
  }
}

async function reviewWithProgress(
  desk: Desk,
  raw: unknown,
  store: string | undefined,
): Promise<ReturnType<typeof reviewTransition>> {
  const report = reviewTransition(desk, raw);
  return store ? attachTransitionProgress(report, store) : report;
}

async function run(): Promise<void> {
  const [name = 'help', ...args] = process.argv.slice(2);
  try {
    const result = await command(name, args);
    console.log(JSON.stringify(result.data, null, 2));
    if (result.denied) process.exitCode = 3;
  } catch (error) {
    const info = error instanceof DeskError
      ? {kind: error.kind, error: error.message, offset: error.offset}
      : {kind: 'io', error: error instanceof Error ? error.message : String(error)};
    console.error(JSON.stringify(info));
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await run();
