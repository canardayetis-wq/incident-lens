export interface LivePanelOptions {
  windowSec: number;
  /** Fraction of requests, 0.05 = 5%. */
  errorRatioThreshold: number;
  showFeed: boolean;
}
