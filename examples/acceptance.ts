import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Desk, compareDecisions } from '../src/stage/desk.js';
import { reviewSlate } from '../src/stage/slate.js';
import { reviewTransition } from '../src/stage/transition.js';
import { auditStore, readPackage, retain } from '../src/release/store.js';
import { issue } from '../src/release/receipt.js';
import {
  attachTransitionProgress, auditTransitions, deliverTransition, readTransitionPackage,
} from '../src/release/transition.js';
import {
  authority, block, capture, handoffCaptures, handoffRights, handoffStage, handoffTransition,
  request, rights, solo, soloRequest, stage,
} from './sample.js';

const sound = capture();
const voice = solo();
const approved = new Desk(stage, rights(), [sound, voice]);
const overload = capture([block('mic', 800, 800, 23000), block('bed', 800, 800, 10000)]);
const louder = new Desk(stage, rights(), [overload, voice]);
const requestA = request();
const requestB = soloRequest();
const first = approved.assess(requestA).decision;
const second = louder.assess(requestA).decision;
assert.equal(first.accepted, true);
assert.equal(second.accepted, false);
assert.ok(second.reasons.includes('output-clipped'));
assert.equal(compareDecisions(first, second).captureChanged, true);

const narrowed = new Desk(stage, rights([
  ...rights().rulings,
  authority({id:'duet-hold',ruling:'hold',start:1150,end:1250}),
]), [sound, voice]);
const summary = reviewSlate(narrowed, {id:'morning',requests:[requestA, requestB]});
assert.equal(summary.accepted, 1);
assert.equal(summary.items[0]?.reasons[0], 'use-held');
assert.equal(summary.items[1]?.accepted, true);

const release = issue(approved, requestA);
assert.ok('receipt' in release);
const root = await mkdtemp(join(tmpdir(), 'stage-evidence-'));
try {
  const a = await retain(root, release);
  assert.equal(a.status, 'written');
  assert.equal((await retain(root, release)).status, 'retained');
  const receipt = await readPackage(a.directory, approved);
  assert.deepEqual(receipt, release.receipt);
  assert.deepEqual((await auditStore(root)).verified, [receipt.uid]);

  const damaged = Buffer.from(sound);
  damaged[damaged.length - 1] = damaged[damaged.length - 1]! ^ 1;
  assert.throws(() => new Desk(stage, rights(), [damaged, voice]), /capture digest mismatch/);
  assert.equal((await readPackage(a.directory)).uid, receipt.uid);

  // 串场：同一次申请覆盖上一首尾段、主持人串场、下一首开头三个节目条目。
  const handoffDesk = new Desk(handoffStage(1), handoffRights(1), handoffCaptures());
  const handoffReport = reviewTransition(handoffDesk, handoffTransition(1));
  assert.equal(handoffReport.ready, true);
  assert.equal(handoffReport.segments.length, 3);
  assert.deepEqual(handoffReport.faults, []);
  assert.deepEqual(
    handoffReport.continuity.joins.map(join => [join.frame, join.matched, join.atCueBoundary]),
    [[2400, true, true], [4000, true, true]],
  );

  // 换场一侧伴奏损坏：精确定位到节目 song-in 与帧区间，邻段不受牵连。
  const brokenDesk = new Desk(handoffStage(1), handoffRights(1),
    handoffCaptures({brokenInBed: true}));
  const brokenReport = reviewTransition(brokenDesk, handoffTransition(1));
  assert.equal(brokenReport.ready, false);
  assert.deepEqual(
    brokenReport.faults.map(fault => [fault.cue, fault.reason, fault.start, fault.end]),
    [['song-in', 'bed-gap', 4400, 4600]],
  );

  // 已获准的两段先领；三段齐备后整段串场包封存到同一摘录库。
  const handoffDelivery = await deliverTransition(handoffDesk, handoffTransition(1), root);
  assert.equal(handoffDelivery.segments.every(segment => segment.accepted), true);
  assert.ok(handoffDelivery.transition);
  assert.deepEqual((await auditTransitions(root)).verified, [handoffDelivery.transition!.receipt]);
  const handoffPackage = await readTransitionPackage(handoffDelivery.transition!.directory, handoffDesk);
  assert.equal(handoffPackage.uid, handoffDelivery.transition!.receipt);
  assert.deepEqual(handoffPackage.timeline.map(entry => [entry.segment, entry.offset, entry.frames]),
    [['out-tail', 0, 800], ['host-talk', 800, 1600], ['in-head', 2400, 800]]);

  // 节目单改版（下一个节目起点移动）：旧凭证按旧边界核验，新版领取不混版。
  const v2Desk = new Desk(handoffStage(2), handoffRights(2), handoffCaptures({version: 2}));
  const v2Review = reviewTransition(v2Desk, handoffTransition(2));
  await attachTransitionProgress(v2Review, root);
  assert.deepEqual(v2Review.segments.map(segment => segment.delivery?.state),
    ['superseded', 'superseded', 'superseded']);
  const v2Delivery = await deliverTransition(v2Desk, handoffTransition(2), root);
  assert.equal(v2Delivery.report.ready, true);
  assert.ok(v2Delivery.transition);
  const v2Package = await readTransitionPackage(v2Delivery.transition!.directory, v2Desk);
  assert.deepEqual(v2Package.timeline.map(entry => [entry.segment, entry.start, entry.end]),
    [['out-tail', 1600, 2400], ['host-talk', 2400, 4400], ['in-head', 4400, 5200]]);
  assert.equal((await auditStore(root)).verified.length, 7);
  assert.equal((await auditTransitions(root)).verified.length, 2);

  console.log(JSON.stringify({
    show: stage.id,
    clean: first.output,
    overloaded: second.reasons,
    narrowed: summary.items.map(item => [item.id, item.accepted]),
    verified: receipt.uid,
    handoff: {
      application: handoffReport.id,
      segments: handoffReport.segments.map(item => [item.id, item.cue, item.accepted]),
      joins: handoffReport.continuity.joins.map(join => [join.frame, join.matched]),
      brokenFault: brokenReport.faults.map(fault => [fault.cue, fault.reason, fault.start, fault.end]),
      firstDelivery: handoffDelivery.segments.map(item => [item.id, item.status]),
      transition: handoffDelivery.transition!.receipt,
      v2Timeline: v2Package.timeline.map(entry => [entry.segment, entry.start, entry.end]),
      v2Transition: v2Delivery.transition!.receipt,
      storeExcerpts: (await auditStore(root)).verified.length,
      transitionPackages: (await auditTransitions(root)).verified.length,
    },
  }, null, 2));
} finally {
  await rm(root, {recursive: true, force: true});
}
