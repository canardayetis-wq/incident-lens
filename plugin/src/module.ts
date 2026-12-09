import { PanelPlugin } from '@grafana/data';
import { PanelOptions } from './types';
import { IncidentLensPanel } from './components/IncidentLensPanel';

export const plugin = new PanelPlugin<PanelOptions>(IncidentLensPanel).setPanelOptions((builder) =>
  builder
    .addTextInput({
      path: 'endpoint',
      name: 'Endpoint',
      description: 'Endpoint key, "<method> <route>". Blank picks the worst endpoint automatically.',
      defaultValue: 'POST /api/tasks',
    })
    .addNumberInput({
      path: 'errorRatioThreshold',
      name: 'Error ratio threshold',
      description: 'Fraction of requests (0.05 = 5%).',
      defaultValue: 0.05,
    })
    .addNumberInput({ path: 'p95ThresholdMs', name: 'p95 threshold (ms)', defaultValue: 500 })
    .addNumberInput({
      path: 'trafficChangeThreshold',
      name: 'Traffic change threshold',
      description: 'Relative change of mean requests/s vs the preceding window (1.0 = 100%).',
      defaultValue: 1.0,
    })
    .addNumberInput({ path: 'minPoints', name: 'Minimum points', defaultValue: 4 })
    .addTextInput({
      path: 'aiProxyUrl',
      name: 'AI proxy URL',
      category: ['AI investigation'],
      defaultValue: 'http://localhost:8787/investigate',
    })
    .addRadio({
      path: 'aiMode',
      name: 'AI mode',
      description: 'Default provider. browser model: a small model runs in the browser on WebGPU; live: Claude through the ai-proxy.',
      category: ['AI investigation'],
      defaultValue: 'mock',
      settings: {
        options: [
          { value: 'mock', label: 'mock' },
          { value: 'browser', label: 'browser model' },
          { value: 'live', label: 'live (ai-proxy)' },
        ],
      },
    })
    .addRadio({
      path: 'aiArm',
      name: 'AI arm',
      description: 'Default evidence method; the panel also lets you switch it.',
      category: ['AI investigation'],
      defaultValue: 'selected',
      settings: {
        options: [
          { value: 'selected', label: 'selected' },
          { value: 'summary', label: 'summary' },
          { value: 'raw', label: 'raw' },
        ],
      },
    })
);
