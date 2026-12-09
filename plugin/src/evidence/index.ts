export * from './types';
export { buildEvidence, longestRun, metricSeries, sortAndNumber, thresholdsOf } from './select';
export { fmtValue, iso, renderDoc, renderGap, renderItem, statLabel } from './render';
export {
  alignedRatios,
  attributedRange,
  clauseRanges,
  claimClauses,
  covers,
  isPeakClause,
  isWindowClause,
  numbersIn,
  peakNumberIndex,
  supportedValues,
  unsupportedClaimNumbers,
  unsupportedNumbers,
  validateAnswer,
} from './validate';
export { MAX_FOLLOW_UP_SAMPLES, decideFollowUp } from './followUp';
export type { FollowUpDecision } from './followUp';
export { ProxyCallError, investigate, proxyCall, sumTokens } from './investigate';
export type {
  CallRecord,
  FollowUpState,
  Investigation,
  InvestigationStatus,
  ProviderMode,
  ProxyCall,
  ProxyRequest,
} from './investigate';
export { evidenceFor, prepareAnalysis } from './prepare';
export { ANSWER_JSON_SCHEMA, SYSTEM_PROMPT, userMessage } from './instructions';
export type { AnalysisSettings, Prepared } from './prepare';
