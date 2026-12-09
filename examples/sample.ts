import { encodeCapture, type BlockInput, type CaptureInput, type Track } from '../src/capture/pulse.js';
import type { ClipRequest, Program } from '../src/stage/program.js';
import type { Authority, Rights } from '../src/stage/rights.js';
import type { TransitionRequest, TransitionSegment } from '../src/stage/transition.js';

export const anchor = 800;
export const v = {start: 800, end: 1600};
export const p = {start: 2400, end: 3200};
export const stage: Program = {
  id: 'night',
  edition: 'run-one',
  title: '合成舞台夜场',
  cues: [
    {id:'duet', title:'试演合唱', take:'duet-take', device:'desk-a', revision:1,
      ...v, bedRequired:true, limits:{minRms:200, maxPeak:24000, maxClipped:0}},
    {id:'solo', title:'独唱留档', take:'solo-take', device:'desk-a', revision:1,
      ...p, bedRequired:false, limits:{minRms:100,maxPeak:14000,maxClipped:0}},
  ],
};

export function authority(patch: Partial<Authority> = {}): Authority {
  return {id:'duet-radio',cue:'duet',revision:1,outlet:'radio',sound:'mix',ruling:'allow',...v,...patch};
}

export function rights(rulings = [
  authority(),
  authority({id:'duet-mic', sound:'mic'}),
  authority({id:'solo-archive', cue:'solo', outlet:'archive', sound:'mic', ...p}),
]): Rights {
  return {show:stage.id, edition:stage.edition, rulings};
}

export function request(patch: Partial<ClipRequest> = {}): ClipRequest {
  return {id:'radio-cut',cue:'duet',sound:'mix',outlet:'radio',...v,...patch};
}

export function block(track: Track, start: number, size: number, amplitude: number,
                      encoding: BlockInput['encoding'] = 'delta'): BlockInput {
  return {
    track,
    start,
    encoding,
    samples:Int16Array.from({length:size}, (_, i) => i % 30 < 15 ? amplitude : -amplitude),
  };
}

export function capture(blocks: readonly BlockInput[] = [
  block('bed', 1200, 400, 700, 'pcm'), block('mic', 800, 400, 2800),
  block('mic', 1200, 400, 3600), block('bed', 800, 400, 900),
], patch: Partial<CaptureInput> = {}): Buffer {
  return encodeCapture({show:'night',device:'desk-a',take:'duet-take',revision:1,blocks,...patch});
}

export function solo(): Buffer {
  return capture([block('mic', 2400, 800, 1300)], {take:'solo-take'});
}

export function soloRequest(): ClipRequest {
  return request({id:'solo-master',cue:'solo',sound:'mic',outlet:'archive',...p});
}

// ── 三节目串场夹具：上一首尾段 → 主持人串场 → 下一首开头，边界逐帧相接 ──

export const handoffShow = 'morning-show';

export interface HandoffCoordinates {
  outCue: SpanLike; hostCue: SpanLike; inCue: SpanLike;
  outSegment: TransitionSegment;
  hostSegment: TransitionSegment;
  inSegment: TransitionSegment;
}
interface SpanLike { start: number; end: number }

export const handoffV1: HandoffCoordinates = {
  outCue: {start: 800, end: 2400},
  hostCue: {start: 2400, end: 4000},
  inCue: {start: 4000, end: 5600},
  outSegment: {id: 'out-tail', cue: 'song-out', start: 1600, end: 2400},
  hostSegment: {id: 'host-talk', cue: 'host-bridge', start: 2400, end: 4000},
  inSegment: {id: 'in-head', cue: 'song-in', start: 4000, end: 4800},
};

/** 节目单改了下一个节目起点后的第二版：主持人段延长 400 帧，下一首整体后移。 */
export const handoffV2: HandoffCoordinates = {
  outCue: {start: 800, end: 2400},
  hostCue: {start: 2400, end: 4400},
  inCue: {start: 4400, end: 6000},
  outSegment: {id: 'out-tail', cue: 'song-out', start: 1600, end: 2400},
  hostSegment: {id: 'host-talk', cue: 'host-bridge', start: 2400, end: 4400},
  inSegment: {id: 'in-head', cue: 'song-in', start: 4400, end: 5200},
};

function handoffCues(c: HandoffCoordinates): Program['cues'] {
  return [
    {id:'song-out', title:'上一首·尾段', take:'song-out-take', device:'desk-a', revision:1,
      ...c.outCue, bedRequired:true, limits:{minRms:200, maxPeak:24000, maxClipped:0}},
    {id:'host-bridge', title:'主持人串场', take:'host-take', device:'desk-a', revision:1,
      ...c.hostCue, bedRequired:true, limits:{minRms:100, maxPeak:20000, maxClipped:0}},
    {id:'song-in', title:'下一首·开头', take:'song-in-take', device:'desk-b', revision:1,
      ...c.inCue, bedRequired:true, limits:{minRms:200, maxPeak:24000, maxClipped:0}},
  ];
}

export function handoffStage(version: 1 | 2 = 1): Program {
  return {
    id: handoffShow,
    edition: version === 1 ? 'handoff-v1' : 'handoff-v2',
    title: '清晨栏目串场',
    cues: handoffCues(version === 1 ? handoffV1 : handoffV2),
  };
}

function handoffAuthority(id: string, cue: string, revision: number, window: SpanLike): Authority {
  return {
    ...window,
    id, cue, revision, outlet: 'radio', sound: 'mix', ruling: 'allow',
  };
}

export function handoffRights(version: 1 | 2 = 1): Rights {
  const c = version === 1 ? handoffV1 : handoffV2;
  return {
    show: handoffShow,
    edition: version === 1 ? 'handoff-v1' : 'handoff-v2',
    rulings: [
      handoffAuthority('h-out-radio', 'song-out', 1, c.outSegment),
      handoffAuthority('h-host-radio', 'host-bridge', 1, c.hostSegment),
      handoffAuthority('h-in-radio', 'song-in', 1, c.inSegment),
    ],
  };
}

export function handoffTransition(version: 1 | 2 = 1): TransitionRequest {
  const c = version === 1 ? handoffV1 : handoffV2;
  return {
    id: 'morning-handoff-011',
    sound: 'mix',
    outlet: 'radio',
    segments: [c.outSegment, c.hostSegment, c.inSegment].map(s => ({...s})),
  };
}

function encodeHandoff(input: CaptureInput): Buffer {
  return encodeCapture(input);
}

/** 三段录音：前两段共用 desk-a 的不同音轨批次，下一首换 desk-b。 */
export function handoffCaptures(options: {brokenInBed?: boolean; version?: 1 | 2} = {}): Buffer[] {
  const version = options.version ?? 1;
  const c = version === 1 ? handoffV1 : handoffV2;
  const out = c.outSegment;
  const host = c.hostSegment;
  const inHead = c.inSegment;
  const outWire = encodeHandoff({
    show: handoffShow, device: 'desk-a', take: 'song-out-take', revision: 1,
    blocks: [
      block('mic', out.start, out.end - out.start, 2600),
      block('bed', out.start, out.end - out.start, 900, 'pcm'),
    ],
  });
  const hostWire = encodeHandoff({
    show: handoffShow, device: 'desk-a', take: 'host-take', revision: 1,
    blocks: [
      block('mic', host.start, host.end - host.start, 1800),
      block('bed', host.start, host.end - host.start, 500, 'pcm'),
    ],
  });
  const inBlocks: BlockInput[] = [block('mic', inHead.start, inHead.end - inHead.start, 2400)];
  if (options.brokenInBed) {
    // 下一首伴奏在换场后 400 帧处坏了 200 帧：[inStart+400, inStart+600) 无块覆盖。
    const gapStart = inHead.start + 400;
    const gapEnd = inHead.start + 600;
    inBlocks.push(block('bed', inHead.start, gapStart - inHead.start, 800, 'pcm'));
    inBlocks.push(block('bed', gapEnd, inHead.end - gapEnd, 800, 'pcm'));
  } else {
    inBlocks.push(block('bed', inHead.start, inHead.end - inHead.start, 800, 'pcm'));
  }
  const inWire = encodeHandoff({
    show: handoffShow, device: 'desk-b', take: 'song-in-take', revision: 1,
    blocks: inBlocks,
  });
  return [outWire, hostWire, inWire];
}

/** 只返回坏伴奏那一段的录音（用于组装“一侧坏件”案件）。 */
export function handoffBrokenInWire(version: 1 | 2 = 1): Buffer {
  return handoffCaptures({brokenInBed: true, version})[2]!;
}
