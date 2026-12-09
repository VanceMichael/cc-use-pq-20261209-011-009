import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  handoffCaptures, handoffRights, handoffStage, handoffTransition,
} from '../examples/sample.js';
import { command } from '../src/main.js';
import { Desk, decisionId } from '../src/stage/desk.js';
import { reviewTransition } from '../src/stage/transition.js';
import { reviewBridge } from '../src/stage/bridge.js';
import type { Rights } from '../src/stage/rights.js';
import { deliverBridge } from '../src/release/bridge.js';
import { fromWave } from '../src/release/wave.js';
import { auditStore, readPackage } from '../src/release/store.js';
import { issue } from '../src/release/receipt.js';
import {
  attachTransitionProgress, auditTransitions, confirmTransitionSource,
  inspectTransitionPackage, issueTransition, parseTransitionReceipt, readTransitionPackage,
} from '../src/release/transition.js';
import { canonical } from '../src/value.js';

async function scratch(t: {after(fn: () => Promise<void>): void}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'handoff-test-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  return root;
}

async function writeCase(
  dir: string,
  version: 1 | 2,
  broken = false,
): Promise<{caseFile: string; transitionFile: string; files: string[]}> {
  await mkdir(dir, {recursive: true});
  const wires = handoffCaptures({version, brokenInBed: broken});
  const names = ['out.pul', 'host.pul', 'in.pul'];
  for (let i = 0; i < wires.length; i++) {
    await writeFile(join(dir, names[i]!), wires[i]!);
  }
  const caseFile = join(dir, 'case.json');
  await writeFile(caseFile, JSON.stringify({
    program: handoffStage(version), rights: handoffRights(version), captures: names,
  }));
  const transitionFile = join(dir, 'transition.json');
  await writeFile(transitionFile, JSON.stringify(handoffTransition(version)));
  return {caseFile, transitionFile, files: names};
}

function deskFor(version: 1 | 2, broken = false): Desk {
  return new Desk(handoffStage(version), handoffRights(version),
    handoffCaptures({version, brokenInBed: broken}));
}

interface CliDelivery {
  report: {
    id: string; ready: boolean; accepted: number; blocked: number;
    program: string; rights: string;
    segments: Array<{
      id: string; cue: string; accepted: boolean; reasons: string[]; verdict: string;
      delivery?: {state: string; receipt?: {uid: string; directory: string}; prior?: {uid: string; start: number; end: number}};
    }>;
    continuity: {continuous: boolean; chainContinuous: boolean; coverageContinuous: boolean; totalFrames: number;
      joins: Array<{from: string; to: string; frame: number; matched: boolean; atCueBoundary: boolean; cueAdjacent: boolean}>};
    faults: Array<{reason: string; cue: string; segment: string; track: string | null; start: number; end: number}>;
    progress?: {delivered: number; pending: number; superseded: number; complete: boolean};
  };
  segments: Array<{id: string; cue: string; accepted: boolean; reasons: string[]; receipt?: string; directory?: string; status?: string}>;
  transition: {receipt: string; directory: string; status: string} | null;
}

test('one transition application yields per-segment verdicts on a frame-continuous timeline', () => {
  const desk = deskFor(1);
  const report = reviewTransition(desk, handoffTransition(1));
  assert.equal(report.kind, 'transition');
  assert.equal(report.id, 'morning-handoff-011');
  assert.equal(report.show, 'morning-show');
  assert.equal(report.edition, 'handoff-v1');
  assert.equal(report.program, desk.programFingerprint);
  assert.equal(report.rights, desk.rightsFingerprint);
  assert.deepEqual(report.segments.map(s => [s.id, s.cue]), [
    ['out-tail', 'song-out'], ['host-talk', 'host-bridge'], ['in-head', 'song-in'],
  ]);
  assert.equal(report.items, report.segments);
  assert.deepEqual(report.segments.every(s => s.accepted), true);
  assert.deepEqual(report.segments.map(s => s.reasons), [[], [], []]);
  for (const segment of report.segments) {
    assert.equal(segment.verdict, decisionId(segment.decision));
    assert.equal(segment.request.id, segment.id);
    assert.equal(segment.sound, 'mix');
    assert.equal(segment.outlet, 'radio');
  }
  assert.equal(report.accepted, 3);
  assert.equal(report.blocked, 0);
  assert.equal(report.ready, true);
  const continuity = report.continuity;
  assert.equal(continuity.chainContinuous, true);
  assert.equal(continuity.coverageContinuous, true);
  assert.equal(continuity.continuous, true);
  assert.equal(continuity.totalFrames, 800 + 1600 + 800);
  assert.deepEqual(continuity.span, {start: 1600, end: 4800});
  assert.deepEqual(continuity.joins.map(j => [j.from, j.to, j.frame, j.matched, j.atCueBoundary, j.cueAdjacent]), [
    ['out-tail', 'host-talk', 2400, true, true, true],
    ['host-talk', 'in-head', 4000, true, true, true],
  ]);
  assert.deepEqual(continuity.gaps, []);
  assert.deepEqual(continuity.overlaps, []);
  assert.deepEqual(continuity.cueOrder, ['song-out', 'host-bridge', 'song-in']);
  assert.deepEqual(report.faults, []);
});

test('transition documents are validated as strict applications with a three-minute ceiling', () => {
  const desk = deskFor(1);
  assert.throws(() => reviewTransition(desk, {...handoffTransition(1), extra: 1}), /unknown transition application field/);
  const dup = handoffTransition(1);
  dup.segments = [dup.segments[0]!, dup.segments[0]!];
  assert.throws(() => reviewTransition(desk, dup), /duplicate transition segment id/);
  assert.throws(() => reviewTransition(desk, {...handoffTransition(1), sound: 'stereo'}), /sound must be/);
  const tooLong = {
    id: 'long-chain', sound: 'mix', outlet: 'radio',
    segments: Array.from({length: 5}, (_, i) => ({id: `seg-${i}`, cue: 'song-out', start: 0, end: 320000})),
  };
  assert.throws(() => reviewTransition(desk, tooLong), /three minutes/);
  assert.throws(() => reviewTransition(desk, {id: 'bad', sound: 'mix', outlet: 'radio', segments: []}),
    /transition segments must contain 1 to 24/);
});

test('a broken accompaniment at one side is localized to its exact time and cue', () => {
  const desk = deskFor(1, true);
  const report = reviewTransition(desk, handoffTransition(1));
  const [out, host, incoming] = report.segments;
  assert.equal(out!.accepted, true);
  assert.equal(host!.accepted, true);
  assert.equal(incoming!.accepted, false);
  assert.deepEqual(incoming!.reasons, ['bed-gap']);
  assert.deepEqual(incoming!.coverage, [
    {track: 'bed', gaps: [{start: 4400, end: 4600}], conflicts: []},
  ]);
  assert.deepEqual(out!.coverage, []);
  assert.deepEqual(host!.coverage, []);
  assert.equal(report.ready, false);
  assert.equal(report.continuity.chainContinuous, true);
  assert.equal(report.continuity.coverageContinuous, false);
  assert.equal(report.continuity.continuous, false);
  assert.equal(report.faults.length, 1);
  assert.deepEqual(report.faults[0], {
    start: 4400, end: 4600, reason: 'bed-gap', kind: 'bed-gap',
    segment: 'in-head', cue: 'song-in', track: 'bed', holds: [],
  });
  // 相邻合格一侧的有效范围绝不并入坏件。
  assert.ok(!report.faults.some(f => f.cue === 'host-bridge' || f.cue === 'song-out'));
  assert.deepEqual(
    report.faults.map(f => [f.cue, f.start, f.end]),
    [['song-in', 4400, 4600]],
  );
  // 坏件中未受损的前 400 帧仍可作为独立区间判定通过。
  const narrowed = desk.assess({
    id: 'in-head-clear', cue: 'song-in', sound: 'mix', outlet: 'radio', start: 4000, end: 4400,
  });
  assert.equal(narrowed.decision.accepted, true);
});

test('CLI review exposes the report through the existing entry and aliases', async t => {
  const root = await scratch(t);
  const dir = join(root, 'case');
  const {caseFile, transitionFile} = await writeCase(dir, 1);
  const viaReview = await command('review', [caseFile, transitionFile]);
  assert.equal(viaReview.denied, false);
  assert.equal((viaReview.data as CliDelivery['report']).ready, true);
  const viaTransition = await command('transition', [caseFile, transitionFile]);
  assert.equal(viaTransition.denied, false);
  assert.equal((viaTransition.data as CliDelivery['report']).id, 'morning-handoff-011');
  const viaBridge = await command('bridge', [caseFile, transitionFile]);
  assert.equal((viaBridge.data as CliDelivery['report']).accepted, 3);
});

test('transition-deliver claims each ready segment as a normal excerpt and seals the timeline', async t => {
  const root = await scratch(t);
  const dir = join(root, 'case');
  const store = join(root, 'store');
  const {caseFile, transitionFile} = await writeCase(dir, 1);

  const result = await command('transition-deliver', [caseFile, transitionFile, store]);
  assert.equal(result.denied, false);
  const delivery = result.data as CliDelivery;
  assert.equal(delivery.report.ready, true);
  assert.deepEqual(delivery.segments.map(s => [s.id, s.accepted, s.status]), [
    ['out-tail', true, 'written'],
    ['host-talk', true, 'written'],
    ['in-head', true, 'written'],
  ]);
  assert.ok(delivery.transition);
  assert.equal(delivery.transition!.status, 'written');
  const tpDir = delivery.transition!.directory;

  const storeNames = await readdir(store);
  assert.deepEqual(storeNames.sort(),
    [...delivery.segments.map(s => s.receipt!), 'transitions'].sort());
  const audit = await auditStore(store);
  assert.equal(audit.verified.length, 3);
  assert.deepEqual(audit.damaged, []);
  const transitionAudit = await auditTransitions(store);
  assert.deepEqual(transitionAudit.verified, [delivery.transition!.receipt]);
  assert.deepEqual(transitionAudit.damaged, []);
  const cliAudit = await command('audit-transitions', [store]);
  assert.equal(cliAudit.denied, false);
  assert.equal((cliAudit.data as {verified: string[]}).verified.length, 1);

  // 新入口与既有 verify 入口都能复算来源。
  const tpVerify = await command('verify-transition', [tpDir, caseFile]);
  assert.equal((tpVerify.data as {sourceConfirmed: boolean}).sourceConfirmed, true);
  const autoVerify = await command('verify', [tpDir, caseFile]);
  assert.equal((autoVerify.data as {kind?: string; sourceConfirmed: boolean}).kind, 'transition');
  assert.equal((autoVerify.data as {sourceConfirmed: boolean}).sourceConfirmed, true);
  for (const segment of delivery.segments) {
    const verified = await command('verify', [segment.directory!, caseFile]);
    assert.equal((verified.data as {sourceConfirmed: boolean}).sourceConfirmed, true);
  }

  // 同一时间轴逐帧连续：边界帧恰好出现一次，尾音不丢、不重。
  const receipt = await readTransitionPackage(tpDir);
  assert.deepEqual(receipt.timeline.map(e => [e.segment, e.offset, e.frames]), [
    ['out-tail', 0, 800], ['host-talk', 800, 1600], ['in-head', 2400, 800],
  ]);
  const transitionWav = await readFile(join(tpDir, 'transition.wav'));
  const assembled = fromWave(transitionWav);
  assert.equal(assembled.length, 3200);
  assert.equal(assembled[799], -3500);   // 上一首尾段最后一帧（mic -2600 + bed -900）
  assert.equal(assembled[800], 2300);    // 主持人段第一帧（mic +1800 + bed +500）
  assert.equal(assembled[2399], 2300);   // 主持人段最后一帧
  assert.equal(assembled[2400], 3200);   // 下一首开头第一帧（mic +2400 + bed +800）
  const concat = new Int16Array(3200);
  let cursor = 0;
  for (const segment of delivery.segments) {
    const wav = await readFile(join(segment.directory!, 'excerpt.wav'));
    const samples = fromWave(wav);
    concat.set(samples, cursor);
    cursor += samples.length;
  }
  assert.deepEqual([...assembled], [...concat]);

  // 幂等：重复领取只留一份凭证，串场包也只封存一次。
  const again = await command('transition-deliver', [caseFile, transitionFile, store]);
  const second = again.data as CliDelivery;
  assert.deepEqual(second.segments.map(s => s.status), ['retained', 'retained', 'retained']);
  assert.equal(second.transition!.status, 'retained');
  assert.equal((await auditStore(store)).verified.length, 3);
  assert.equal((await auditTransitions(store)).verified.length, 1);

  // 既有 deliver 入口收到串场申请时同样走整组交付。
  const store2 = join(root, 'store-via-deliver');
  const viaDeliver = await command('deliver', [caseFile, transitionFile, store2]);
  assert.equal(viaDeliver.denied, false);
  const delivered2 = viaDeliver.data as CliDelivery;
  assert.equal(delivered2.segments.length, 3);
  assert.ok(delivered2.transition);
});

test('a blocked side is skipped while the qualified neighbors are claimed and progress is tracked', async t => {
  const root = await scratch(t);
  const dir = join(root, 'broken');
  const store = join(root, 'store');
  const {caseFile, transitionFile} = await writeCase(dir, 1, true);

  const result = await command('transition-deliver', [caseFile, transitionFile, store]);
  assert.equal(result.denied, true);
  const delivery = result.data as CliDelivery;
  assert.deepEqual(delivery.segments.map(s => [s.id, s.accepted]), [
    ['out-tail', true], ['host-talk', true], ['in-head', false],
  ]);
  assert.deepEqual(delivery.segments[2]!.reasons, ['bed-gap']);
  assert.equal(delivery.transition, null);
  const hexDirs = (await readdir(store)).filter(name => /^[0-9a-f]{64}$/.test(name));
  assert.equal(hexDirs.length, 2);
  const transitionAudit = await auditTransitions(store);
  assert.deepEqual(transitionAudit.verified, []);

  const review = await command('transition', [caseFile, transitionFile, store]);
  assert.equal(review.denied, true);
  const report = review.data as CliDelivery['report'];
  assert.deepEqual(report.progress && {
    delivered: report.progress.delivered, pending: report.progress.pending,
    superseded: report.progress.superseded, complete: report.progress.complete,
  }, {delivered: 2, pending: 1, superseded: 0, complete: false});
  assert.deepEqual(report.segments.map(s => s.delivery?.state), ['delivered', 'delivered', 'pending']);
  const deliveredOut = report.segments[0]!.delivery!.receipt!;
  const retained = delivery.segments[0]!;
  assert.equal(deliveredOut.uid, retained.receipt);
  assert.equal(deliveredOut.directory, retained.directory);
});

test('schedule version changes keep old credentials on original boundaries and never mix editions', async t => {
  const root = await scratch(t);
  const v1Dir = join(root, 'v1');
  const v2Dir = join(root, 'v2');
  const store = join(root, 'store');
  const v1 = await writeCase(v1Dir, 1);
  const v2 = await writeCase(v2Dir, 2);

  const first = await command('transition-deliver', [v1.caseFile, v1.transitionFile, store]);
  assert.equal(first.denied, false);
  const d1 = first.data as CliDelivery;
  assert.ok(d1.transition);
  const oldTpDir = d1.transition!.directory;
  const oldSegDirs = d1.segments.map(s => s.directory!);
  const v1Desk = deskFor(1);
  const v2Desk = deskFor(2);

  // 旧领取凭证仍按原节目边界核验：配原案件通过，配新案件被拒。
  const oldSegVerify = await command('verify', [oldSegDirs[1]!, v1.caseFile]);
  assert.equal((oldSegVerify.data as {sourceConfirmed: boolean}).sourceConfirmed, true);
  await assert.rejects(command('verify', [oldSegDirs[1]!, v2.caseFile]), /source documents do not match/);
  const oldTpVerify = await command('verify-transition', [oldTpDir, v1.caseFile]);
  assert.equal((oldTpVerify.data as {sourceConfirmed: boolean}).sourceConfirmed, true);
  await assert.rejects(command('verify-transition', [oldTpDir, v2.caseFile]),
    /source documents do not match the transition receipt/);

  // 新版串场评审把旧凭证识别为另一节目版本，且保留旧边界证据。
  const v2Review = await command('transition', [v2.caseFile, v2.transitionFile, store]);
  assert.equal(v2Review.denied, false);
  const r2 = v2Review.data as CliDelivery['report'];
  assert.equal(r2.program, v2Desk.programFingerprint);
  assert.deepEqual(r2.segments.map(s => s.delivery?.state),
    ['superseded', 'superseded', 'superseded']);
  assert.deepEqual(r2.segments[1]!.delivery!.prior && [
    r2.segments[1]!.delivery!.prior!.start, r2.segments[1]!.delivery!.prior!.end,
  ], [2400, 4000]);
  assert.deepEqual(r2.segments[2]!.delivery!.prior && [
    r2.segments[2]!.delivery!.prior!.start, r2.segments[2]!.delivery!.prior!.end,
  ], [4000, 4800]);

  // 用新版节目单后续领取：全新 v2 段落凭证与 v2 整段包入库。
  const second = await command('transition-deliver', [v2.caseFile, v2.transitionFile, store]);
  assert.equal(second.denied, false);
  const d2 = second.data as CliDelivery;
  assert.deepEqual(d2.segments.map(s => [s.id, s.accepted]), [
    ['out-tail', true], ['host-talk', true], ['in-head', true],
  ]);
  assert.ok(d2.transition);
  assert.equal((await auditStore(store)).verified.length, 6);
  const transitions = await auditTransitions(store);
  assert.equal(transitions.verified.length, 2);

  // v2 整段凭证只引用 v2 判定与 v2 段落凭证，边界是新版坐标。
  const tp2 = await readTransitionPackage(d2.transition!.directory, v2Desk);
  assert.equal(tp2.program, v2Desk.programFingerprint);
  assert.equal(tp2.rights, v2Desk.rightsFingerprint);
  assert.deepEqual(tp2.timeline.map(e => [e.segment, e.start, e.end, e.offset, e.frames]), [
    ['out-tail', 1600, 2400, 0, 800],
    ['host-talk', 2400, 4400, 800, 2000],
    ['in-head', 4400, 5200, 2800, 800],
  ]);
  const v1Uids = new Set(d1.segments.map(s => s.receipt!));
  for (const entry of tp2.timeline) {
    assert.ok(!v1Uids.has(entry.receipt), 'v2 timeline must not reuse a v1 segment credential');
    const segmentReceipt = await readPackage(join(store, entry.receipt), v2Desk);
    assert.equal(segmentReceipt.uid, entry.receipt);
    assert.equal(segmentReceipt.request.start, entry.start);
    assert.equal(segmentReceipt.request.end, entry.end);
  }
  const tp1 = await readTransitionPackage(oldTpDir, v1Desk);
  assert.deepEqual(tp1.timeline.map(e => [e.segment, e.start, e.end]), [
    ['out-tail', 1600, 2400], ['host-talk', 2400, 4000], ['in-head', 4000, 4800],
  ]);

  // 交叉复算一律拒绝，两版归属不能混在同一凭证里。
  await assert.rejects(command('verify-transition', [d2.transition!.directory, v1.caseFile]),
    /source documents do not match/);
  const tp2Bytes = Buffer.from(canonical(tp2));
  const tp2Wav = await readFile(join(d2.transition!.directory, 'transition.wav'));
  assert.throws(() => confirmTransitionSource(v1Desk, tp2Bytes, tp2Wav),
    /source documents do not match the transition receipt/);
  assert.doesNotThrow(() => confirmTransitionSource(v2Desk, tp2Bytes, tp2Wav));
});

test('bridge/handoff alias modules expose the same implementation', () => {
  assert.equal(reviewBridge, reviewTransition);
  assert.equal(typeof deliverBridge, 'function');
});

test('a segment may override sound and outlet and is judged against its own grant', () => {
  const base = handoffRights(1);
  const rights: Rights = {
    show: handoffStage(1).id,
    edition: base.edition,
    rulings: [
      ...base.rulings,
      {
        id: 'h-host-mic-archive', cue: 'host-bridge', revision: 1,
        outlet: 'archive', sound: 'mic', ruling: 'allow', start: 2400, end: 4000,
      },
    ],
  };
  const desk = new Desk(handoffStage(1), rights, handoffCaptures());
  const raw = handoffTransition(1);
  raw.segments[1] = {...raw.segments[1]!, sound: 'mic', outlet: 'archive'};
  const report = reviewTransition(desk, raw);
  assert.equal(report.sound, 'mix');
  assert.equal(report.outlet, 'radio');
  const host = report.segments[1]!;
  assert.equal(host.sound, 'mic');
  assert.equal(host.outlet, 'archive');
  assert.equal(host.accepted, true);
  assert.deepEqual(host.use.allowances, ['h-host-mic-archive']);
  assert.equal(report.segments[0]!.accepted, true);
  assert.equal(report.segments[2]!.accepted, true);
  assert.equal(report.ready, true);
});

test('a missing grant or narrow hold names the segment whose broadcast permission is incomplete', () => {
  const incomplete = handoffRights(1);
  incomplete.rulings = incomplete.rulings.filter(ruling => ruling.id !== 'h-in-radio');
  const desk = new Desk(handoffStage(1), incomplete, handoffCaptures());
  const report = reviewTransition(desk, handoffTransition(1));
  assert.equal(report.segments[0]!.accepted, true);
  assert.equal(report.segments[1]!.accepted, true);
  assert.equal(report.segments[2]!.accepted, false);
  assert.deepEqual(report.segments[2]!.reasons, ['use-uncovered']);
  const missingFault = report.faults.find(fault => fault.reason === 'use-uncovered');
  assert.ok(missingFault);
  assert.deepEqual([missingFault!.cue, missingFault!.start, missingFault!.end],
    ['song-in', 4000, 4800]);
  assert.equal(report.ready, false);

  const heldRights: Rights = {
    ...handoffRights(1),
    rulings: [
      ...handoffRights(1).rulings,
      {
        id: 'h-host-hold', cue: 'host-bridge', revision: 1,
        outlet: 'radio', sound: 'mix', ruling: 'hold', start: 2800, end: 3000,
      },
    ],
  };
  const heldDesk = new Desk(handoffStage(1), heldRights, handoffCaptures());
  const held = reviewTransition(heldDesk, handoffTransition(1));
  const host = held.segments[1]!;
  assert.equal(host.accepted, false);
  assert.deepEqual(host.reasons, ['use-held']);
  assert.deepEqual(host.use.held, [{start: 2800, end: 3000}]);
  const holdFault = held.faults.find(fault => fault.reason === 'use-held');
  assert.ok(holdFault);
  assert.deepEqual(
    [holdFault!.cue, holdFault!.start, holdFault!.end, holdFault!.holds],
    ['host-bridge', 2800, 3000, ['h-host-hold']],
  );
  // 许可未齐的段落被挡住，相邻已获准段落仍可独立签发。
  const issued = issue(heldDesk, held.segments[0]!.request);
  assert.ok('receipt' in issued);
  const blocked = issue(heldDesk, host.request);
  assert.ok('denied' in blocked);
});

test('transition receipt integrity and source replay reject tampering', async t => {
  const root = await scratch(t);
  const desk = deskFor(1);
  const item = issueTransition(desk, handoffTransition(1));
  const encoded = Buffer.from(canonical(item.receipt));
  const parsed = parseTransitionReceipt(encoded);
  assert.equal(parsed.uid, item.receipt.uid);

  // 改波形一个字节：哈希失配。
  const badWav = Buffer.from(item.wav);
  badWav[badWav.length - 1] = badWav[badWav.length - 1]! ^ 1;
  assert.throws(() => inspectTransitionPackage(encoded, badWav), /transition waveform does not match/);

  // 改申请标识但不重算 uid：结构校验通过后在摘要处被拒。
  const {uid: _originalUid, ...bodyWithoutUid} = structuredClone(item.receipt);
  const tampered = Buffer.from(canonical({
    ...bodyWithoutUid, transition: 'morning-handoff-012', uid: '0'.repeat(64),
  }));
  assert.throws(() => parseTransitionReceipt(tampered), /transition receipt digest mismatch/);

  // 用错误的案件来源复算被拒；原案可逐帧复现。
  const otherDesk = new Desk(handoffStage(2), handoffRights(2), handoffCaptures({version: 2}));
  assert.throws(() => confirmTransitionSource(otherDesk, encoded, item.wav),
    /source documents do not match the transition receipt/);
  const confirmed = confirmTransitionSource(desk, encoded, item.wav);
  assert.equal(confirmed.uid, item.receipt.uid);

  // 进度扫描在库不存在时全部 pending，而不是报错。
  const report = reviewTransition(desk, handoffTransition(1));
  await attachTransitionProgress(report, join(root, 'missing-store'));
  assert.equal(report.progress!.exists, false);
  assert.deepEqual(report.segments.map(s => s.delivery?.state), ['pending', 'pending', 'pending']);
});
