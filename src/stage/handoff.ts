/**
 * 串场能力的 handoff（换场交接）语义别名入口。
 * 规范实现位于 ./transition.js。
 */
export {
  isTransitionApplication as isHandoffApplication,
  readTransition as readHandoff,
  reviewTransition as reviewHandoff,
  segmentRequest as handoffSegmentRequest,
} from './transition.js';

export type {
  TransitionRequest as HandoffRequest,
  TransitionSegment as HandoffSegment,
  TransitionReport as HandoffReport,
  SegmentReport as HandoffSegmentReport,
  ContinuityReport as HandoffContinuityReport,
  TransitionFault as HandoffFault,
} from './transition.js';
