/**
 * 串场整段交付与核验的 bridge 语义别名入口。
 * 规范实现位于 ./transition.js（release 侧）。
 */
export {
  attachTransitionProgress as attachBridgeProgress,
  auditTransitions as auditBridges,
  buildTransitionPackage as buildBridgePackage,
  deliverTransition as deliverBridge,
  issueTransition as issueBridge,
  parseTransitionReceipt as parseBridgeReceipt,
  readTransitionPackage as readBridgePackage,
  retainTransition as retainBridge,
  confirmTransitionSource as confirmBridgeSource,
  inspectTransitionPackage as inspectBridgePackage,
} from './transition.js';

export type {
  TransitionPackage as BridgePackage,
  TransitionReceipt as BridgeReceipt,
  TransitionTimelineEntry as BridgeTimelineEntry,
  TransitionDelivery as BridgeDelivery,
  SegmentDeliveryResult as BridgeSegmentDelivery,
} from './transition.js';
