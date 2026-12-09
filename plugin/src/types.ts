export interface PanelOptions {
  endpoint: string;
  errorRatioThreshold: number;
  p95ThresholdMs: number;
  trafficChangeThreshold: number;
  minPoints: number;
  aiProxyUrl?: string;
  aiMode?: 'mock' | 'live' | 'browser';
  aiArm?: 'selected' | 'summary' | 'raw';
}
