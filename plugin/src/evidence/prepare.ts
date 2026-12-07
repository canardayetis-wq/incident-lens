import { DataFrame } from '@grafana/data';
import { AnalysisOptions, Grouped, StepInfo, expectedPoints, groupFrames, isTrustedStep, stepInfo } from '../analysis';
import { buildEvidence } from './select';
import { Arm, EvidenceDoc } from './types';

/** The panel options that shape the analysis (thresholds and the default endpoint). */
export interface AnalysisSettings {
  endpoint?: string;
  errorRatioThreshold?: number;
  p95ThresholdMs?: number;
  trafficChangeThreshold?: number;
  minPoints?: number;
}

export interface Prepared {
  grouped: Grouped;
  step: StepInfo;
  options: AnalysisOptions;
}

/**
 * Grafana frames → grouped series, query step and analysis options, exactly as the panel does it.
 * Shared by the panel and the stage 4 benchmark runner (bench/), so both build the same evidence.
 */
export function prepareAnalysis(
  series: DataFrame[],
  from: number,
  to: number,
  settings: AnalysisSettings | undefined,
  requestIntervalMs?: number
): Prepared {
  const step = stepInfo(series, requestIntervalMs);
  const options: AnalysisOptions = {
    endpoint: settings?.endpoint ?? 'POST /api/tasks',
    errorRatioThreshold: settings?.errorRatioThreshold ?? 0.05,
    p95ThresholdMs: settings?.p95ThresholdMs ?? 500,
    trafficChangeThreshold: settings?.trafficChangeThreshold ?? 1.0,
    minPoints: settings?.minPoints ?? 4,
    stepTrusted: isTrustedStep(step.source),
    expectedPoints: expectedPoints(from, to, step.ms),
  };
  return { grouped: groupFrames(series), step, options };
}

/** The evidence document for one arm, or null when the query step is unknown (the panel disables Investigate then). */
export function evidenceFor(arm: Arm, p: Prepared, from: number, to: number): EvidenceDoc | null {
  if (p.step.ms === null) {
    return null;
  }
  return buildEvidence({ arm, grouped: p.grouped, options: p.options, from, to, stepMs: p.step.ms, stepSource: p.step.source });
}
