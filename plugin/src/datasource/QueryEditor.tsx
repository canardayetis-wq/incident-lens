import React, { useEffect, useState } from 'react';
import { QueryEditorProps } from '@grafana/data';
import {
  Combobox,
  ComboboxOption,
  InlineField,
  InlineFieldRow,
  Input,
  MultiCombobox,
  RadioButtonGroup,
} from '@grafana/ui';
import type { TasksEventsDataSource } from './datasource';
import { METRICS } from './frames';
import { DEFAULT_QUERY, GroupBy, QueryType, TasksOptions, TasksQuery } from './types';

type Props = QueryEditorProps<TasksEventsDataSource, TasksQuery, TasksOptions>;

const TYPES: Array<{ value: QueryType; label: string; description: string }> = [
  { value: 'series', label: 'Time series', description: 'A number per time step, over REST' },
  { value: 'requests', label: 'Request table', description: 'One row per request, over REST' },
  { value: 'live', label: 'Live stream', description: 'Requests as they happen, over WebSocket' },
];
const GROUPS: Array<{ value: GroupBy; label: string }> = [
  { value: 'endpoint', label: 'Endpoint' },
  { value: 'route', label: 'Route' },
  { value: 'method', label: 'Method' },
  { value: 'status', label: 'Status' },
  { value: 'none', label: 'Nothing (one series)' },
];
const STATUSES = ['all', '2xx', '3xx', '4xx', '5xx'].map((value) => ({ value, label: value }));
const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((value) => ({ value, label: value }));
const ORDERS = [
  { value: 'newest' as const, label: 'Newest first' },
  { value: 'slowest' as const, label: 'Slowest first' },
];
const LABEL = 14;

export function QueryEditor({ query, onChange, onRunQuery, datasource }: Props) {
  const q = { ...DEFAULT_QUERY, ...query };
  const [routes, setRoutes] = useState<Array<ComboboxOption<string>>>([]);

  useEffect(() => {
    let current = true;
    datasource.labelValues('route').then(
      (values) => current && setRoutes(values.map(({ text }) => ({ value: text, label: text }))),
      () => {
        // The query itself reports an unreachable API. A route can still be typed.
      }
    );
    return () => {
      current = false;
    };
  }, [datasource]);

  const set = (change: Partial<TasksQuery>) => {
    onChange({ ...q, ...change });
    onRunQuery();
  };

  return (
    <>
      <InlineField label="Query type" labelWidth={LABEL}>
        <RadioButtonGroup options={TYPES} value={q.queryType} onChange={(queryType) => set({ queryType })} />
      </InlineField>

      {q.queryType === 'series' && (
        <InlineFieldRow>
          <InlineField label="Metric" labelWidth={LABEL}>
            <Combobox
              id={`metric-${q.refId}`}
              width={26}
              options={METRICS}
              value={q.metric}
              onChange={({ value }) => set({ metric: value })}
            />
          </InlineField>
          <InlineField label="Group by">
            <Combobox
              id={`group-${q.refId}`}
              width={26}
              options={GROUPS}
              value={q.groupBy}
              onChange={({ value }) => set({ groupBy: value })}
            />
          </InlineField>
          <InlineField label="Min step (s)" tooltip="Shortest time step. A longer range uses longer steps.">
            <NumberInput value={q.minStepSec} min={1} max={86_400} onCommit={(v) => set({ minStepSec: v ?? 1 })} />
          </InlineField>
        </InlineFieldRow>
      )}

      <InlineFieldRow>
        <InlineField label="Methods" labelWidth={LABEL} tooltip="Empty: all. Dashboard variables such as $method work.">
          <MultiCombobox
            id={`methods-${q.refId}`}
            width={26}
            placeholder="All methods"
            options={METHODS}
            value={q.methods ?? []}
            createCustomValue
            onChange={(v) => set({ methods: v.map((o) => o.value) })}
          />
        </InlineField>
        <InlineField label="Routes" tooltip="Empty: all. Dashboard variables such as $route work.">
          <MultiCombobox
            id={`routes-${q.refId}`}
            width={40}
            placeholder="All routes"
            options={routes}
            value={q.routes ?? []}
            createCustomValue
            onChange={(v) => set({ routes: v.map((o) => o.value) })}
          />
        </InlineField>
        <InlineField label="Status" tooltip="A class, or a code such as 404">
          <Combobox
            id={`status-${q.refId}`}
            width={14}
            options={STATUSES}
            value={q.status || 'all'}
            createCustomValue
            onChange={({ value }) => set({ status: value })}
          />
        </InlineField>
        <InlineField label="Min duration (ms)">
          <NumberInput value={q.minMs} min={0} max={600_000} onCommit={(minMs) => set({ minMs })} />
        </InlineField>
      </InlineFieldRow>

      {q.queryType === 'requests' && (
        <InlineFieldRow>
          <InlineField label="Order" labelWidth={LABEL}>
            <RadioButtonGroup options={ORDERS} value={q.order} onChange={(order) => set({ order })} />
          </InlineField>
          <InlineField label="Limit" tooltip="Most rows to return, up to 5000">
            <NumberInput
              value={q.limit}
              min={1}
              max={5_000}
              onCommit={(v) => set({ limit: v ?? DEFAULT_QUERY.limit })}
            />
          </InlineField>
        </InlineFieldRow>
      )}

      {q.queryType === 'live' && (
        <InlineField
          label="History (s)"
          labelWidth={LABEL}
          tooltip="Requests to load before the live ones, up to an hour"
        >
          <NumberInput
            value={q.historySec}
            min={0}
            max={3_600}
            onCommit={(v) => set({ historySec: v ?? DEFAULT_QUERY.historySec })}
          />
        </InlineField>
      )}
    </>
  );
}

interface NumberInputProps {
  id?: string;
  value?: number;
  min: number;
  max: number;
  /** A whole number inside the limits, or undefined when the field is empty. */
  onCommit: (value: number | undefined) => void;
}

/** Commits on blur and Enter, so a query does not run for every digit. */
function NumberInput({ id, value, min, max, onCommit }: NumberInputProps) {
  const [text, setText] = useState<string>();
  const commit = () => {
    if (text === undefined) {
      return;
    }
    setText(undefined);
    const n = Math.round(Number(text));
    const next = text.trim() === '' || Number.isNaN(n) ? undefined : Math.min(max, Math.max(min, n));
    if (next !== value) {
      onCommit(next);
    }
  };
  return (
    <Input
      id={id}
      type="number"
      width={12}
      min={min}
      max={max}
      value={text ?? value ?? ''}
      onChange={(e) => setText(e.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(e) => e.key === 'Enter' && commit()}
    />
  );
}
