import { Desk, decisionId, type Decision, type TrackProblem } from './desk.js';
import type { RightResult } from './rights.js';
import type { Signal } from './meter.js';
import { readRequest, outlet, sound, type ClipRequest, type Outlet, type Sound } from './program.js';
import {
  DeskError, fields, key, list, MAX_TRANSITION_FRAMES, record, span, unique,
  type Span,
} from '../value.js';

/**
 * 串场申请：一次申请覆盖同一时间轴上按顺序相接的若干节目条目（cue）。
 * 每个段落都是一份可以独立判定、独立领取的摘录请求；整段只在全部段落
 * 通过且边界逐帧相接时才可合并公开。
 */

export interface TransitionSegment extends Span {
  id: string;
  cue: string;
  /** 缺省沿用申请级 sound；个别段落可指定自己的用途音轨。 */
  sound?: Sound;
  outlet?: Outlet;
}

export interface TransitionRequest {
  id: string;
  sound: Sound;
  outlet: Outlet;
  segments: TransitionSegment[];
}

export type DeliveryStateName = 'delivered' | 'changed' | 'superseded' | 'pending';

export interface DeliveryReceiptRef extends Span {
  uid: string;
  directory: string;
  verdict: string;
  program: string;
  rights: string;
  cue: string;
  requestId: string;
}

export interface SegmentDeliveryState {
  state: DeliveryStateName;
  receipt?: DeliveryReceiptRef;
  prior?: DeliveryReceiptRef;
  alternates?: DeliveryReceiptRef[];
}

export interface SegmentReport {
  id: string;
  cue: string;
  title: string;
  start: number;
  end: number;
  frames: number;
  sound: Sound;
  outlet: Outlet;
  request: ClipRequest;
  accepted: boolean;
  /** 该段判定的摘要标识，与凭证中的 verdict 同源。 */
  verdict: string;
  reasons: string[];
  decision: Decision;
  coverage: TrackProblem[];
  use: RightResult;
  capture: string | null;
  take: string;
  device: string;
  revision: number;
  output: Signal | null;
  delivery?: SegmentDeliveryState;
}

export interface JoinReport {
  index: number;
  from: string;
  to: string;
  /** 接合帧：左段 end，也是右段期望的 start。 */
  frame: number;
  matched: boolean;
  gap: Span | null;
  overlap: Span | null;
  leftCue: string;
  rightCue: string;
  leftCueEnd: number;
  rightCueStart: number;
  /** 接合点正好是两个节目条目的边界。 */
  atCueBoundary: boolean;
  /** 两个 cue 在节目单排序中相邻（或同一条目）。 */
  cueAdjacent: boolean;
}

export interface ContinuityReport {
  /** 段落窗口按声明顺序首尾相接，无缺口也无重叠。 */
  chainContinuous: boolean;
  /** 每一段要求的音轨都完整覆盖其窗口（与权限、电平无关）。 */
  coverageContinuous: boolean;
  /** 两者同时成立才允许逐帧合并。 */
  continuous: boolean;
  totalFrames: number;
  span: Span;
  joins: JoinReport[];
  gaps: Span[];
  overlaps: Span[];
  cueOrder: string[];
}

export interface TransitionFault extends Span {
  /** 与既有 reason 词表一致的问题代码。 */
  reason: string;
  kind: string;
  segment: string;
  cue: string;
  track: 'mic' | 'bed' | null;
  holds: string[];
}

export interface TransitionProgress {
  store: string;
  exists: boolean;
  scanned: number;
  delivered: number;
  changed: number;
  superseded: number;
  pending: number;
  complete: boolean;
}

export interface TransitionReport {
  kind: 'transition';
  id: string;
  show: string;
  edition: string;
  program: string;
  rights: string;
  sound: Sound;
  outlet: Outlet;
  segments: SegmentReport[];
  /** 与 segments 同一数组，便于按 slate 风格的 items 读取。 */
  items: SegmentReport[];
  continuity: ContinuityReport;
  faults: TransitionFault[];
  accepted: number;
  blocked: number;
  /** 全部段落获准且时间轴逐帧连续。 */
  ready: boolean;
  progress?: TransitionProgress;
}

const MAX_SEGMENTS = 24;

export function isTransitionApplication(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Array.isArray((value as Record<string, unknown>).segments);
}

function readSegment(value: unknown): TransitionSegment {
  const source = record(value, 'transition segment');
  for (const name of ['id', 'cue', 'start', 'end'] as const) {
    if (!Object.hasOwn(source, name)) throw new DeskError('input', `missing transition segment field ${name}`);
  }
  const allowed = new Set(['id', 'cue', 'start', 'end', 'sound', 'outlet']);
  for (const name of Object.keys(source)) {
    if (!allowed.has(name)) throw new DeskError('input', `unknown transition segment field ${name}`);
  }
  const window = span({start: source.start, end: source.end}, 'transition segment');
  const segment: TransitionSegment = {
    ...window,
    id: key(source.id, 'segment id'),
    cue: key(source.cue, 'segment cue'),
  };
  if (source.sound !== undefined) segment.sound = sound(source.sound);
  if (source.outlet !== undefined) segment.outlet = outlet(source.outlet);
  return segment;
}

export function readTransition(value: unknown): TransitionRequest {
  const source = record(value, 'transition application');
  fields(source, ['id', 'sound', 'outlet', 'segments'], 'transition application');
  const id = key(source.id, 'transition id');
  const soundValue = sound(source.sound);
  const outletValue = outlet(source.outlet);
  const segments = list(source.segments, 'transition segments', 1, MAX_SEGMENTS).map(readSegment);
  unique(segments.map(item => item.id), 'transition segment id');
  let total = 0;
  for (const segment of segments) {
    const length = segment.end - segment.start;
    // 复用单段申请的全部校验：每段最多 45 秒、窗口合法。
    readRequest({
      id: segment.id, cue: segment.cue,
      sound: segment.sound ?? soundValue, outlet: segment.outlet ?? outletValue,
      start: segment.start, end: segment.end,
    });
    total += length;
  }
  if (total > MAX_TRANSITION_FRAMES) {
    throw new DeskError('budget', 'transition combined length exceeds three minutes');
  }
  return {id, sound: soundValue, outlet: outletValue, segments};
}

export function segmentSound(transition: TransitionRequest, segment: TransitionSegment): Sound {
  return segment.sound ?? transition.sound;
}

export function segmentOutlet(transition: TransitionRequest, segment: TransitionSegment): Outlet {
  return segment.outlet ?? transition.outlet;
}

export function segmentRequest(transition: TransitionRequest, segment: TransitionSegment): ClipRequest {
  return readRequest({
    id: segment.id,
    cue: segment.cue,
    sound: segmentSound(transition, segment),
    outlet: segmentOutlet(transition, segment),
    start: segment.start,
    end: segment.end,
  });
}

function cueIndex(desk: Desk, cueId: string): number {
  const index = desk.program.cues.findIndex(cue => cue.id === cueId);
  if (index < 0) throw new DeskError('input', `requested cue is not in this program`);
  return index;
}

function analyzeContinuity(
  desk: Desk,
  transition: TransitionRequest,
  segments: SegmentReport[],
): ContinuityReport {
  const joins: JoinReport[] = [];
  const gaps: Span[] = [];
  const overlaps: Span[] = [];
  for (let i = 1; i < segments.length; i++) {
    const previous = segments[i - 1]!;
    const next = segments[i]!;
    const frame = previous.end;
    const matched = previous.end === next.start;
    let gap: Span | null = null;
    let overlap: Span | null = null;
    if (next.start > previous.end) {
      gap = {start: previous.end, end: next.start};
      gaps.push(gap);
    } else if (next.start < previous.end) {
      overlap = {start: next.start, end: previous.end};
      overlaps.push(overlap);
    }
    const leftCue = desk.program.cues[cueIndex(desk, previous.cue)]!;
    const rightCue = desk.program.cues[cueIndex(desk, next.cue)]!;
    const atCueBoundary = previous.end === leftCue.end && next.start === rightCue.start &&
      leftCue.end === rightCue.start;
    const leftIndex = cueIndex(desk, previous.cue);
    const rightIndex = cueIndex(desk, next.cue);
    const cueAdjacent = previous.cue === next.cue || rightIndex === leftIndex + 1;
    joins.push({
      index: i - 1,
      from: previous.id,
      to: next.id,
      frame,
      matched,
      gap,
      overlap,
      leftCue: previous.cue,
      rightCue: next.cue,
      leftCueEnd: leftCue.end,
      rightCueStart: rightCue.start,
      atCueBoundary,
      cueAdjacent,
    });
  }
  const chainContinuous = joins.every(join => join.matched);
  const coverageContinuous = segments.every(segment =>
    segment.coverage.every(problem => problem.gaps.length === 0 && problem.conflicts.length === 0));
  const cueOrder: string[] = [];
  for (const segment of segments) {
    if (cueOrder.at(-1) !== segment.cue) cueOrder.push(segment.cue);
  }
  return {
    chainContinuous,
    coverageContinuous,
    continuous: chainContinuous && coverageContinuous,
    totalFrames: segments.reduce((total, segment) => total + segment.frames, 0),
    span: segments.length
      ? {start: segments[0]!.start, end: segments[segments.length - 1]!.end}
      : {start: 0, end: 0},
    joins,
    gaps,
    overlaps,
    cueOrder,
  };
}

function collectFaults(segments: SegmentReport[]): TransitionFault[] {
  const faults: TransitionFault[] = [];
  const push = (
    segment: SegmentReport, reason: string, span: Span, track: 'mic' | 'bed' | null,
    holds: string[] = [],
  ): void => {
    faults.push({
      start: span.start,
      end: span.end,
      reason,
      kind: reason,
      segment: segment.id,
      cue: segment.cue,
      track,
      holds,
    });
  };
  for (const segment of segments) {
    if (!segment.capture) {
      push(segment, 'capture-missing', {start: segment.start, end: segment.end}, null);
    }
    for (const problem of segment.coverage) {
      for (const window of problem.gaps) {
        push(segment, `${problem.track}-gap`, window, problem.track);
      }
      for (const window of problem.conflicts) {
        push(segment, `${problem.track}-overlap`, window, problem.track);
      }
    }
    for (const window of segment.use.missing) {
      push(segment, 'use-uncovered', window, null);
    }
    for (const window of segment.use.held) {
      push(segment, 'use-held', window, null, segment.use.holds);
    }
    for (const reason of segment.reasons) {
      if (reason === 'capture-missing' || reason === 'use-uncovered' || reason === 'use-held') continue;
      if (reason.endsWith('-gap') || reason.endsWith('-overlap')) continue;
      const track = reason.startsWith('microphone') ? 'mic'
        : reason.startsWith('backing') ? 'bed' : null;
      push(segment, reason, {start: segment.start, end: segment.end}, track);
    }
  }
  return faults.sort((a, b) => a.start - b.start || a.end - b.end || a.cue.localeCompare(b.cue) ||
    a.reason.localeCompare(b.reason));
}

/** 对同一次串场申请逐段出具判定，并汇总时间轴连续性与故障定位。 */
export function reviewTransition(desk: Desk, raw: unknown): TransitionReport {
  const transition = readTransition(raw);
  const segments: SegmentReport[] = transition.segments.map(entry => {
    const request = segmentRequest(transition, entry);
    const {decision} = desk.assess(request);
    const cue = desk.program.cues.find(item => item.id === entry.cue);
    if (!cue) throw new DeskError('input', 'requested cue is not in this program');
    return {
      id: entry.id,
      cue: entry.cue,
      title: cue.title,
      start: entry.start,
      end: entry.end,
      frames: entry.end - entry.start,
      sound: request.sound,
      outlet: request.outlet,
      request,
      accepted: decision.accepted,
      verdict: decisionId(decision),
      reasons: [...decision.reasons],
      decision,
      coverage: decision.coverage,
      use: decision.use,
      capture: decision.capture,
      take: decision.take,
      device: decision.device,
      revision: decision.revision,
      output: decision.output,
    };
  });
  const continuity = analyzeContinuity(desk, transition, segments);
  const faults = collectFaults(segments);
  const accepted = segments.filter(segment => segment.accepted).length;
  return {
    kind: 'transition',
    id: transition.id,
    show: desk.program.id,
    edition: desk.program.edition,
    program: desk.programFingerprint,
    rights: desk.rightsFingerprint,
    sound: transition.sound,
    outlet: transition.outlet,
    segments,
    items: segments,
    continuity,
    faults,
    accepted,
    blocked: segments.length - accepted,
    ready: accepted === segments.length && continuity.continuous,
  };
}

/** 供别名入口使用的语义化名称。 */
export const reviewBridge = reviewTransition;
export const readBridge = readTransition;
/** 与 Desk.assess 命名风格一致的别名。 */
export const assessTransition = reviewTransition;
export type BridgeReport = TransitionReport;
export type BridgeRequest = TransitionRequest;
