import { t } from '@apache-superset/core/translation';
import { Behavior, ChartMetadata, ChartPlugin } from '@superset-ui/core';
import buildQuery from './buildQuery';
import controlPanel from './controlPanel';
import transformProps from './transformProps';
import thumbnail from '../images/thumbnail.png';

export default class IncidentLensChartPlugin extends ChartPlugin {
  constructor() {
    super({
      buildQuery,
      controlPanel,
      loadChart: () => import('../IncidentLensChart'),
      metadata: new ChartMetadata({
        name: t('Incident Lens'),
        description: t(
          'Finds intervals where an endpoint’s error ratio is above a threshold and lists them with request and error counts. Click an endpoint to cross-filter the dashboard. Developed by Can Arda Yetiş.',
        ),
        category: t('Evolution'),
        tags: [t('Time'), t('Incident'), t('Error ratio')],
        behaviors: [Behavior.InteractiveChart],
        thumbnail,
      }),
      transformProps,
    });
  }
}
