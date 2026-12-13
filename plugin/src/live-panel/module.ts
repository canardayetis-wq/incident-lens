import { PanelPlugin } from '@grafana/data';
import { LiveRequestsPanel } from './LiveRequestsPanel';
import { LivePanelOptions } from './types';

export const plugin = new PanelPlugin<LivePanelOptions>(LiveRequestsPanel).setPanelOptions((builder) =>
  builder
    .addRadio({
      path: 'windowSec',
      name: 'Window',
      description: 'The numbers and the chart cover this much time up to now.',
      defaultValue: 60,
      settings: {
        options: [
          { value: 60, label: '1 min' },
          { value: 120, label: '2 min' },
          { value: 300, label: '5 min' },
        ],
      },
    })
    .addNumberInput({
      path: 'errorRatioThreshold',
      name: 'Error ratio threshold',
      description: 'Fraction of requests (0.05 = 5%).',
      defaultValue: 0.05,
      settings: { min: 0, max: 1, step: 0.01 },
    })
    .addBooleanSwitch({ path: 'showFeed', name: 'Show latest requests', defaultValue: true })
);
