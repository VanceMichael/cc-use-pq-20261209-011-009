import {
  lstat, mkdir, mkdtemp, open, readdir, rename, rm,
} from 'node:fs/promises';
import { join } from 'node:path';
import type { Desk } from '../stage/desk.js';
import {
  reviewTransition,
  type DeliveryReceiptRef, type SegmentReport, type TransitionReport, type TransitionRequest,
} from '../stage/transition.js';
import {
  canonical, DeskError, fields, hex, integer, json, key, list, MAX_TRANSITION_FRAMES,
  record, sha,
} from '../value.js';
import { outlet, sound } from '../stage/program.js';
import { fromWave, toWaveWithin, MAX_TRANSITION_WAVE_BYTES } from './wave.js';
import { issue, type Package } from './receipt.js';
import { readBounded, readPackage, retain } from './store.js';

export { readTransition } from '../stage/transition.js';
export { reviewTransition } from '../stage/transition.js';

export const MAX_TRANSITION_RECEIPT_BYTES = 1024 * 1024;
const TRANSITION_WAVE = 'transition.wav';
const TRANSITION_RECEIPT = 'transition.json';
const TRANSITIONS_DIR = 'transitions';

export interface TransitionTimelineEntry {
  segment: string;
  cue: string;
  title: string;
  take: string;
  device: string;
  revision: number;
  start: number;
  end: number;
  frames: number;
  /** 该段在合并时间轴 WAV 中的起始样本偏移。 */
  offset: number;
  sound: TransitionRequest['sound'];
  outlet: TransitionRequest['outlet'];
  verdict: string;
  /** 该段作为普通摘录入库后的凭证标识（与 store 中目录同名）。 */
  receipt: string;
  permissions: string[];
}

export interface TransitionReceipt {
  version: 1;
  kind: 'transition';
  uid: string;
  transition: string;
  program: string;
  rights: string;
  sound: TransitionRequest['sound'];
  outlet: TransitionRequest['outlet'];
  timeline: TransitionTimelineEntry[];
  permissions: string[];
  waveform: {bytes: number; hash: string};
}

export interface TransitionPackage {
  receipt: TransitionReceipt;
  wav: Buffer;
}

export interface SegmentDeliveryResult {
  id: string;
  cue: string;
  accepted: boolean;
  reasons: string[];
  receipt?: string;
  directory?: string;
  status?: 'written' | 'retained';
}

export interface TransitionDelivery {
  store: string;
  report: TransitionReport;
  segments: SegmentDeliveryResult[];
  transition: {receipt: string; directory: string; status: 'written' | 'retained'} | null;
}

function ioCode(error: unknown): string | undefined {
  return error !== null && typeof error === 'object' && 'code' in error
    ? String((error as {code: unknown}).code) : undefined;
}

function unionIds(groups: readonly string[][]): string[] {
  const result: string[] = [];
  for (const group of groups) for (const id of group) if (!result.includes(id)) result.push(id);
  return result;
}

async function writeExclusive(file: string, bytes: Buffer): Promise<void> {
  const handle = await open(file, 'wx', 0o600);
  try {
    await handle.writeFile(bytes);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** 把各段已签发的摘录波形按申请顺序逐帧拼接，生成整段串场包。 */
export function buildTransitionPackage(desk: Desk, raw: unknown): TransitionPackage {
  const report = reviewTransition(desk, raw);
  if (!report.ready) {
    throw new DeskError('receipt', 'transition is not fully approved and frame-continuous');
  }
  const parts: {segment: SegmentReport; package: Package}[] = [];
  for (const segment of report.segments) {
    const issued = issue(desk, segment.request);
    if ('denied' in issued) {
      throw new DeskError('receipt', `transition segment ${segment.id} has no deliverable excerpt`);
    }
    parts.push({segment, package: issued});
  }
  const total = report.continuity.totalFrames;
  const samples = new Int16Array(total);
  const timeline: TransitionTimelineEntry[] = [];
  let offset = 0;
  for (const part of parts) {
    const segmentSamples = fromWave(part.package.wav);
    if (segmentSamples.length !== part.segment.frames) {
      throw new DeskError('receipt', `segment ${part.segment.id} waveform length disagrees with its window`);
    }
    samples.set(segmentSamples, offset);
    timeline.push({
      segment: part.segment.id,
      cue: part.segment.cue,
      title: part.segment.title,
      take: part.segment.take,
      device: part.segment.device,
      revision: part.segment.revision,
      start: part.segment.start,
      end: part.segment.end,
      frames: part.segment.frames,
      offset,
      sound: part.segment.sound,
      outlet: part.segment.outlet,
      verdict: part.segment.verdict,
      receipt: part.package.receipt.uid,
      permissions: [...part.segment.use.allowances],
    });
    offset += segmentSamples.length;
  }
  if (offset !== total) throw new DeskError('receipt', 'assembled timeline length is inconsistent');
  const wav = toWaveWithin(samples, MAX_TRANSITION_FRAMES);
  const body: Omit<TransitionReceipt, 'uid'> = {
    version: 1,
    kind: 'transition',
    transition: report.id,
    program: report.program,
    rights: report.rights,
    sound: report.sound,
    outlet: report.outlet,
    timeline,
    permissions: unionIds(timeline.map(entry => entry.permissions)),
    waveform: {bytes: wav.length, hash: sha(wav)},
  };
  const receipt: TransitionReceipt = {...body, uid: sha(canonical(body))};
  if (Buffer.byteLength(canonical(receipt)) > MAX_TRANSITION_RECEIPT_BYTES) {
    throw new DeskError('budget', 'transition record exceeds the receipt byte limit');
  }
  return {receipt, wav};
}

export function issueTransition(desk: Desk, raw: unknown): TransitionPackage {
  return buildTransitionPackage(desk, raw);
}

function timelineEntry(raw: unknown): TransitionTimelineEntry {
  const value = record(raw, 'transition timeline entry');
  fields(value, [
    'segment', 'cue', 'title', 'take', 'device', 'revision', 'start', 'end', 'frames', 'offset',
    'sound', 'outlet', 'verdict', 'receipt', 'permissions',
  ], 'transition timeline entry');
  const start = integer(value.start, 'entry start', 0, 8000 * 60 * 2 - 1);
  const end = integer(value.end, 'entry end', start + 1, 8000 * 60 * 2);
  const frames = integer(value.frames, 'entry frames', 1, MAX_TRANSITION_FRAMES);
  if (frames !== end - start) throw new DeskError('receipt', 'timeline entry frame count mismatch');
  const offset = integer(value.offset, 'entry offset', 0, MAX_TRANSITION_FRAMES - 1);
  if (typeof value.title !== 'string' || value.title.trim() !== value.title || value.title === '' ||
      Buffer.byteLength(value.title) > 120 || /[\u0000-\u001f\u007f\uD800-\uDFFF]/u.test(value.title)) {
    throw new DeskError('receipt', 'timeline title must be printable text within 120 bytes');
  }
  return {
    segment: key(value.segment, 'timeline segment id'),
    cue: key(value.cue, 'timeline cue id'),
    title: value.title,
    take: key(value.take, 'timeline take'),
    device: key(value.device, 'timeline device'),
    revision: integer(value.revision, 'timeline revision', 1, 65535),
    start, end, frames, offset,
    sound: sound(value.sound),
    outlet: outlet(value.outlet),
    verdict: hex(value.verdict, 'decision digest'),
    receipt: hex(value.receipt, 'segment receipt'),
    permissions: list(value.permissions, 'timeline permissions', 0, 512).map(item => key(item, 'permission')),
  };
}

export function parseTransitionReceipt(bytes: Uint8Array): TransitionReceipt {
  const raw = record(json(bytes, MAX_TRANSITION_RECEIPT_BYTES, 'transition receipt'), 'transition receipt');
  fields(raw, [
    'version', 'kind', 'uid', 'transition', 'program', 'rights', 'sound', 'outlet', 'timeline',
    'permissions', 'waveform',
  ], 'transition receipt');
  if (raw.version !== 1 || raw.kind !== 'transition') {
    throw new DeskError('receipt', 'unsupported transition receipt');
  }
  const waveform = record(raw.waveform, 'transition waveform');
  fields(waveform, ['bytes', 'hash'], 'transition waveform');
  const uid = hex(raw.uid, 'transition receipt ID');
  const body: Omit<TransitionReceipt, 'uid'> = {
    version: 1,
    kind: 'transition',
    transition: key(raw.transition, 'transition id'),
    program: hex(raw.program, 'program digest'),
    rights: hex(raw.rights, 'rights digest'),
    sound: sound(raw.sound),
    outlet: outlet(raw.outlet),
    timeline: list(raw.timeline, 'transition timeline', 1, 24).map(timelineEntry),
    permissions: list(raw.permissions, 'transition permissions', 0, 512).map(item => key(item, 'permission')),
    waveform: {
      bytes: integer(waveform.bytes, 'waveform size', 46, MAX_TRANSITION_WAVE_BYTES),
      hash: hex(waveform.hash, 'waveform digest'),
    },
  };
  let cursor = 0;
  for (const entry of body.timeline) {
    if (entry.offset !== cursor) throw new DeskError('receipt', 'timeline offsets are not consecutive');
    cursor += entry.frames;
  }
  if (cursor > MAX_TRANSITION_FRAMES) throw new DeskError('receipt', 'transition timeline too long');
  if (uid !== sha(canonical(body))) throw new DeskError('receipt', 'transition receipt digest mismatch');
  return {...body, uid};
}

export function inspectTransitionPackage(receiptBytes: Uint8Array, wav: Buffer): TransitionReceipt {
  const receipt = parseTransitionReceipt(receiptBytes);
  if (wav.length !== receipt.waveform.bytes || sha(wav) !== receipt.waveform.hash) {
    throw new DeskError('receipt', 'transition waveform does not match the receipt');
  }
  const samples = fromWave(wav);
  const frames = receipt.timeline.reduce((total, entry) => total + entry.frames, 0);
  if (samples.length !== frames) {
    throw new DeskError('receipt', 'transition waveform frame count disagrees with the timeline');
  }
  return receipt;
}

export function confirmTransitionSource(
  desk: Desk,
  receiptBytes: Uint8Array,
  wav: Buffer,
): TransitionReceipt {
  const original = inspectTransitionPackage(receiptBytes, wav);
  if (original.program !== desk.programFingerprint || original.rights !== desk.rightsFingerprint) {
    throw new DeskError('receipt', 'source documents do not match the transition receipt');
  }
  const replayRaw = {
    id: original.transition,
    sound: original.sound,
    outlet: original.outlet,
    segments: original.timeline.map(entry => ({
      id: entry.segment, cue: entry.cue, start: entry.start, end: entry.end,
    })),
  };
  const replay = issueTransition(desk, replayRaw);
  if (replay.receipt.uid !== original.uid || !replay.wav.equals(wav)) {
    throw new DeskError('receipt', 'frozen transition evidence cannot reproduce the receipt');
  }
  return original;
}

async function readTransitionFolder(dir: string, desk?: Desk): Promise<TransitionReceipt> {
  if (!(await lstat(dir)).isDirectory()) throw new DeskError('receipt', 'expected a real transition directory');
  const files = (await readdir(dir)).sort();
  if (files.length !== 2 || !files.includes(TRANSITION_WAVE) || !files.includes(TRANSITION_RECEIPT)) {
    throw new DeskError('receipt', 'transition directory must contain transition.wav and transition.json');
  }
  const [receiptBytes, wav] = await Promise.all([
    readBounded(join(dir, TRANSITION_RECEIPT), MAX_TRANSITION_RECEIPT_BYTES),
    readBounded(join(dir, TRANSITION_WAVE), MAX_TRANSITION_WAVE_BYTES),
  ]);
  return desk ? confirmTransitionSource(desk, receiptBytes, wav)
    : inspectTransitionPackage(receiptBytes, wav);
}

export async function readTransitionPackage(dir: string, desk?: Desk): Promise<TransitionReceipt> {
  return readTransitionFolder(dir, desk);
}

export async function retainTransition(
  root: string,
  item: TransitionPackage,
): Promise<{directory: string; receipt: string; status: 'written' | 'retained'}> {
  const encoded = Buffer.from(canonical(item.receipt));
  const verified = inspectTransitionPackage(encoded, item.wav);
  const base = join(root, TRANSITIONS_DIR);
  const directory = join(base, verified.uid);
  await mkdir(base, {recursive: true, mode: 0o700});
  if (!(await lstat(root)).isDirectory()) throw new DeskError('receipt', 'store root must be a real directory');
  try {
    const old = await readTransitionFolder(directory);
    if (old.uid !== verified.uid) throw new DeskError('conflict', 'directory contains a different transition receipt');
    return {directory, receipt: verified.uid, status: 'retained'};
  } catch (error) {
    if (ioCode(error) !== 'ENOENT') throw error;
  }
  const temp = await mkdtemp(join(base, '.incoming-'));
  try {
    await writeExclusive(join(temp, TRANSITION_WAVE), item.wav);
    await writeExclusive(join(temp, TRANSITION_RECEIPT), encoded);
    try {
      await rename(temp, directory);
    } catch (error) {
      if (!['ENOTEMPTY', 'EEXIST'].includes(ioCode(error) ?? '')) throw error;
      const old = await readTransitionFolder(directory);
      if (old.uid !== verified.uid) {
        throw new DeskError('conflict', 'another transition receipt occupied the destination');
      }
      return {directory, receipt: verified.uid, status: 'retained'};
    }
    return {directory, receipt: verified.uid, status: 'written'};
  } finally {
    await rm(temp, {recursive: true, force: true});
  }
}

export async function auditTransitions(root: string): Promise<{
  verified: string[]; damaged: {id: string; issue: string}[]; pending: number;
}> {
  const verified: string[] = [];
  const damaged: {id: string; issue: string}[] = [];
  let pending = 0;
  const base = join(root, TRANSITIONS_DIR);
  let names: string[];
  try {
    names = (await readdir(base)).sort();
  } catch (error) {
    if (ioCode(error) === 'ENOENT') return {verified, damaged, pending};
    throw error;
  }
  for (const name of names) {
    if (name.startsWith('.incoming-')) {
      pending++;
      continue;
    }
    if (!/^[0-9a-f]{64}$/.test(name)) continue;
    try {
      const receipt = await readTransitionFolder(join(base, name));
      if (receipt.uid !== name) {
        throw new DeskError('receipt', 'directory name differs from transition receipt ID');
      }
      verified.push(name);
    } catch (error) {
      damaged.push({id: name, issue: error instanceof Error ? error.message : String(error)});
    }
  }
  return {verified, damaged, pending};
}

interface ScannedReceipt {
  uid: string;
  directory: string;
  requestId: string;
  program: string;
  rights: string;
  verdict: string;
  cue: string;
  start: number;
  end: number;
}

async function scanExcerptReceipts(root: string): Promise<ScannedReceipt[]> {
  let names: string[];
  try {
    names = await readdir(root);
  } catch (error) {
    if (ioCode(error) === 'ENOENT') return [];
    throw error;
  }
  const found: ScannedReceipt[] = [];
  for (const name of names.sort()) {
    if (!/^[0-9a-f]{64}$/.test(name)) continue;
    const directory = join(root, name);
    try {
      const receipt = await readPackage(directory);
      found.push({
        uid: receipt.uid,
        directory,
        requestId: receipt.request.id,
        program: receipt.program,
        rights: receipt.rights,
        verdict: receipt.verdict,
        cue: receipt.request.cue,
        start: receipt.request.start,
        end: receipt.request.end,
      });
    } catch {
      // 损坏或非摘录包由 audit 命令报告；进度扫描只认可读凭证。
    }
  }
  return found;
}

function toRef(item: ScannedReceipt): DeliveryReceiptRef {
  return {
    uid: item.uid, directory: item.directory, verdict: item.verdict,
    program: item.program, rights: item.rights, cue: item.cue,
    requestId: item.requestId, start: item.start, end: item.end,
  };
}

/** 扫描摘录库，把每段已留存凭证按“同一申请 id + 同一节目版本 + 同一判定”归位。 */
export async function attachTransitionProgress(
  report: TransitionReport,
  storeRoot: string,
): Promise<TransitionReport> {
  let exists = true;
  try {
    await lstat(storeRoot);
  } catch (error) {
    if (ioCode(error) === 'ENOENT') exists = false;
    else throw error;
  }
  const scanned = exists ? await scanExcerptReceipts(storeRoot) : [];
  const counts = {delivered: 0, changed: 0, superseded: 0, pending: 0};
  for (const segment of report.segments) {
    const sameRequest = scanned.filter(item => item.requestId === segment.id);
    const current = sameRequest.find(item =>
      item.program === report.program && item.rights === report.rights &&
      item.verdict === segment.verdict);
    const sameVersion = sameRequest.find(item =>
      item.program === report.program && item.verdict !== segment.verdict);
    const otherVersion = sameRequest.filter(item => item.program !== report.program);
    if (current) {
      segment.delivery = {state: 'delivered', receipt: toRef(current)};
      counts.delivered++;
    } else if (sameVersion) {
      segment.delivery = {
        state: 'changed',
        receipt: toRef(sameVersion),
        alternates: otherVersion.map(toRef),
      };
      counts.changed++;
    } else if (otherVersion.length) {
      segment.delivery = {
        state: 'superseded',
        prior: toRef(otherVersion[0]!),
        alternates: otherVersion.slice(1).map(toRef),
      };
      counts.superseded++;
    } else {
      segment.delivery = {state: 'pending'};
      counts.pending++;
    }
  }
  report.progress = {
    store: storeRoot,
    exists,
    scanned: scanned.length,
    ...counts,
    complete: counts.delivered === report.segments.length,
  };
  return report;
}

/** 先领已获准且可独立播放的段落；全部就绪时再封存整段串场包。 */
export async function deliverTransition(
  desk: Desk,
  raw: unknown,
  storeRoot: string,
): Promise<TransitionDelivery> {
  const report = reviewTransition(desk, raw);
  const segments: SegmentDeliveryResult[] = [];
  for (const segment of report.segments) {
    const issued = issue(desk, segment.request);
    if ('denied' in issued) {
      segments.push({
        id: segment.id, cue: segment.cue, accepted: false,
        reasons: [...issued.denied.reasons],
      });
      continue;
    }
    const retained = await retain(storeRoot, issued);
    segments.push({
      id: segment.id,
      cue: segment.cue,
      accepted: true,
      reasons: [],
      receipt: retained.receipt,
      directory: retained.directory,
      status: retained.status,
    });
  }
  let transition: TransitionDelivery['transition'] = null;
  if (report.ready) {
    const packageItem = issueTransition(desk, raw);
    const retained = await retainTransition(storeRoot, packageItem);
    transition = {
      receipt: retained.receipt,
      directory: retained.directory,
      status: retained.status,
    };
  }
  await attachTransitionProgress(report, storeRoot);
  return {store: storeRoot, report, segments, transition};
}
