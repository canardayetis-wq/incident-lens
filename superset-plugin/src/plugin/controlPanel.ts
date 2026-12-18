import { t } from '@apache-superset/core/translation';
import { validateNonEmpty } from '@superset-ui/core';
import { ControlPanelConfig, sharedControls } from '@superset-ui/chart-controls';

const config: ControlPanelConfig = {
  controlPanelSections: [
    {
      label: t('Query'),
      expanded: true,
      controlSetRows: [
        ['x_axis'],
        ['time_grain_sqla'],
        [
          {
            name: 'groupby',
            config: {
              ...sharedControls.groupby,
              label: t('Endpoint'),
              description: t(
                'Column that names the endpoint, e.g. "endpoint". Several columns are joined with " · ".',
              ),
              validators: [validateNonEmpty],
            },
          },
        ],
        [
          {
            name: 'requests_metric',
            config: {
              ...sharedControls.metric,
              label: t('Requests'),
              description: t('Number of requests in a bucket, e.g. COUNT(*).'),
              validators: [validateNonEmpty],
            },
          },
        ],
        [
          {
            name: 'errors_metric',
            config: {
              ...sharedControls.metric,
              label: t('Errors'),
              description: t('Number of failed requests in a bucket, e.g. SUM(is_error).'),
              validators: [validateNonEmpty],
            },
          },
        ],
        ['adhoc_filters'],
        ['row_limit'],
      ],
    },
    {
      label: t('Incident rule'),
      expanded: true,
      controlSetRows: [
        [
          {
            name: 'error_threshold',
            config: {
              type: 'TextControl',
              label: t('Error ratio threshold'),
              description: t('A bucket breaches when errors ÷ requests is above this value (0–1).'),
              isFloat: true,
              default: 0.05,
              renderTrigger: true,
            },
          },
          {
            name: 'min_requests',
            config: {
              type: 'TextControl',
              label: t('Minimum requests per bucket'),
              description: t('Buckets with fewer requests are shown, but not judged.'),
              isInt: true,
              default: 5,
              renderTrigger: true,
            },
          },
        ],
      ],
    },
  ],
  controlOverrides: {
    time_grain_sqla: { default: 'PT30S' },
    row_limit: { default: 10000 },
  },
};

export default config;
