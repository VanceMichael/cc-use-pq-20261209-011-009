/**
 * 串场整段交付与核验的 handoff 语义别名入口。
 * 规范实现位于 ./transition.js（release 侧）。
 */
export {
  attachTransitionProgress as attachHandoffProgress,
  auditTransitions as auditHandoffs,
  buildTransitionPackage as buildHandoffPackage,
  deliverTransition as deliverHandoff,
  issueTransition as issueHandoff,
  parseTransitionReceipt as parseHandoffReceipt,
  readTransitionPackage as readHandoffPackage,
  retainTransition as retainHandoff,
  confirmTransitionSource as confirmHandoffSource,
  inspectTransitionPackage as inspectHandoffPackage,
} from './transition.js';

export type {
  TransitionPackage as HandoffPackage,
  TransitionReceipt as HandoffReceipt,
  TransitionTimelineEntry as HandoffTimelineEntry,
  TransitionDelivery as HandoffDelivery,
  SegmentDeliveryResult as HandoffSegmentDelivery,
} from './transition.js';
