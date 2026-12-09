/**
 * 串场能力的 bridge 语义别名入口。
 * 规范实现位于 ./transition.js；这里仅转出同名能力，便于按
 * “换场桥接（bridge）”的词汇调用。
 */
export {
  isTransitionApplication as isBridgeApplication,
  readTransition as readBridge,
  reviewTransition as reviewBridge,
  segmentRequest as bridgeSegmentRequest,
} from './transition.js';

export type {
  TransitionRequest as BridgeRequest,
  TransitionSegment as BridgeSegment,
  TransitionReport as BridgeReport,
  SegmentReport as BridgeSegmentReport,
  ContinuityReport as BridgeContinuityReport,
  TransitionFault as BridgeFault,
  TransitionProgress as BridgeProgress,
  SegmentDeliveryState as BridgeDeliveryState,
} from './transition.js';
