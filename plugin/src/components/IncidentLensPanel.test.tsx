import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { FieldType, LoadingState, PanelData, dateTime, toDataFrame } from '@grafana/data';
import { IncidentLensPanel } from './IncidentLensPanel';
import { STUDENT_NAME } from '../student';

const T0 = 1_700_000_000_000;
const times = [0, 1, 2, 3, 4, 5].map((i) => T0 + i * 15000);

function frame(refId: string, route: string, values: number[], interval: number | undefined = 15000) {
  return toDataFrame({
    refId,
    fields: [
      { name: 'Time', type: FieldType.time, values: times, config: interval ? { interval } : {} },
      { name: 'Value', type: FieldType.number, values, labels: { method: 'POST', route } },
    ],
  });
}

function endpointFrames(route: string, errPerSec: number, interval: number | undefined = 15000) {
  const six = (v: number) => [v, v, v, v, v, v];
  return [
    frame('req', route, six(10), interval),
    frame('err', route, six(errPerSec), interval),
    frame('p95', route, six(0.1), interval),
    frame('req_prev', route, six(10), interval),
    frame('err_prev', route, six(0), interval),
    frame('p95_prev', route, six(0.1), interval),
  ];
}

function renderPanel(series: PanelData['series']) {
  const timeRange = { from: dateTime(times[0]), to: dateTime(times[5]), raw: { from: 'now-1m', to: 'now' } };
  const data: PanelData = { state: LoadingState.Done, series, timeRange };
  const props = {
    data,
    timeRange,
    width: 800,
    height: 700,
    options: {
      endpoint: 'POST /api/tasks',
      errorRatioThreshold: 0.05,
      p95ThresholdMs: 500,
      trafficChangeThreshold: 1,
      minPoints: 4,
    },
    onChangeTimeRange: jest.fn(),
  } as unknown as React.ComponentProps<typeof IncidentLensPanel>;
  return render(<IncidentLensPanel {...props} />);
}

describe('IncidentLensPanel', () => {
  it('shows the student name and no-data message for empty data', () => {
    renderPanel([]);
    expect(screen.getByText(`Incident Lens · ${STUDENT_NAME}`)).toBeInTheDocument();
    expect(screen.getByText('No data for the selected time range')).toBeInTheDocument();
  });

  it('renders cards and table rows for the selected endpoint', () => {
    renderPanel([...endpointFrames('/api/tasks', 5), ...endpointFrames('/api/health', 0)]);
    expect(screen.getByText(`Incident Lens · ${STUDENT_NAME}`)).toBeInTheDocument();
    expect(screen.getByTestId('card-Error ratio')).toHaveAttribute('data-breach', 'true');
    expect(screen.getByTestId('card-Error ratio')).toHaveTextContent('50.0%');
    expect(screen.getByTestId('card-Requests/s')).toHaveTextContent('10');
    expect(screen.getByTestId('row-POST /api/tasks')).toBeInTheDocument();
    expect(screen.getByTestId('row-POST /api/health')).toBeInTheDocument();
  });

  it('changes the selection when a table row is clicked', () => {
    renderPanel([...endpointFrames('/api/tasks', 5), ...endpointFrames('/api/health', 0)]);
    expect(screen.getByTestId('row-POST /api/tasks')).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByTestId('row-POST /api/health'));
    expect(screen.getByTestId('row-POST /api/health')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('card-Error ratio')).toHaveAttribute('data-breach', 'false');
    expect(screen.getByTestId('card-Error ratio')).toHaveTextContent('0.0%');
  });

  it('shows no baseline when previous frames are missing', () => {
    renderPanel(endpointFrames('/api/tasks', 0).slice(0, 3));
    expect(screen.getAllByText('no baseline').length).toBe(3);
  });

  it('shows insufficient data below minPoints', () => {
    const short = toDataFrame({
      refId: 'req',
      fields: [
        { name: 'Time', type: FieldType.time, values: times.slice(0, 2) },
        { name: 'Value', type: FieldType.number, values: [1, 1], labels: { method: 'POST', route: '/api/tasks' } },
      ],
    });
    renderPanel([short]);
    expect(screen.getByText(/Insufficient data/)).toBeInTheDocument();
  });

  // review stage 2 finding 1 (UI): missing or idle metrics are labelled, never shown as 0.
  it('regression F1: shows "no samples" for missing latency and errors, not 0', () => {
    renderPanel([frame('req', '/api/tasks', [1, 1, 1, 1, 1, 1])]);
    expect(screen.getByTestId('card-Error ratio')).toHaveTextContent('no samples');
    expect(screen.getByTestId('card-p95 latency')).toHaveTextContent('no samples');
    expect(screen.getByTestId('card-p95 latency')).not.toHaveTextContent('0 ms');
    expect(screen.getByTestId('untested')).toHaveTextContent('errorRatio, p95');
    expect(screen.getByTestId('row-POST /api/tasks')).toHaveTextContent('insufficient');
    // Self-review 1.3 (engineer finding 1): enough traffic points, so the points notice must not appear.
    expect(screen.queryByText(/Insufficient data/)).toBeNull();
  });

  it('regression F1: an idle endpoint shows "no traffic" and status idle', () => {
    renderPanel([frame('req', '/auth/login', [0, 0, 0, 0, 0, 0]), frame('err', '/auth/login', [0, 0, 0, 0, 0, 0])]);
    expect(screen.getByTestId('card-p95 latency')).toHaveTextContent('no traffic');
    expect(screen.getByTestId('row-POST /auth/login')).toHaveTextContent('idle');
    expect(screen.getByTestId('row-POST /auth/login')).not.toHaveTextContent('0 ms');
  });

  // review stage 2 finding 2 (UI): a mostly idle baseline is labelled and raises no traffic breach.
  it('regression F2: labels an inactive baseline and does not flag traffic', () => {
    const six = (v: number) => [v, v, v, v, v, v];
    renderPanel([
      frame('req', '/api/tasks', six(2)),
      frame('err', '/api/tasks', six(0)),
      frame('p95', '/api/tasks', six(0.02)),
      frame('req_prev', '/api/tasks', [0, 0, 0, 0, 0, 1]),
      frame('err_prev', '/api/tasks', six(0)),
      frame('p95_prev', '/api/tasks', [0.02]),
    ]);
    expect(screen.getByTestId('card-Requests/s')).toHaveAttribute('data-breach', 'false');
    expect(screen.getByTestId('card-Requests/s')).toHaveTextContent('baseline mostly idle (1 of 6 samples active)');
    expect(screen.getByTestId('row-POST /api/tasks')).toHaveTextContent('ok');
  });

  // review stage 2 finding 5 (UI): a partially observed metric is labelled and not tested.
  it('regression F5: labels partial error coverage and lists it as untested', () => {
    renderPanel([
      frame('req', '/api/tasks', [10, 10, 10, 10, 10, 10]),
      toDataFrame({
        refId: 'err',
        fields: [
          { name: 'Time', type: FieldType.time, values: times.slice(2) },
          { name: 'Value', type: FieldType.number, values: [5, 5, 5, 5], labels: { method: 'POST', route: '/api/tasks' } },
        ],
      }),
      frame('p95', '/api/tasks', [0.02, 0.02, 0.02, 0.02, 0.02, 0.02]),
    ]);
    expect(screen.getByTestId('card-Error ratio')).toHaveTextContent('50.0% (partial: 4 of 6 samples)');
    expect(screen.getByTestId('card-Error ratio')).toHaveAttribute('data-breach', 'false');
    expect(screen.getByTestId('untested')).toHaveTextContent('errorRatio');
  });

  it('regression S3-F3: an inferred step shows the notice and makes metrics partial', () => {
    renderPanel(endpointFrames('/api/tasks', 5, 0));
    expect(screen.getByTestId('step-untrusted')).toHaveTextContent(
      'Query step unknown (inferred 15 s): coverage not verified, no full-window evidence'
    );
    expect(screen.getByTestId('card-Requests/s')).toHaveTextContent('partial');
  });

  it('shows no notice when the frame carries its step', () => {
    renderPanel(endpointFrames('/api/tasks', 5));
    expect(screen.queryByTestId('step-untrusted')).toBeNull();
  });
});
