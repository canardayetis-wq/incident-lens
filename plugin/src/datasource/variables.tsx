import React from 'react';
import { Observable, from, map } from 'rxjs';
import { CustomVariableSupport, DataQueryRequest, DataQueryResponse, QueryEditorProps } from '@grafana/data';
import { InlineField, RadioButtonGroup } from '@grafana/ui';
import type { TasksEventsDataSource } from './datasource';
import { TasksOptions, TasksQuery, TasksVariableQuery, VariableKind } from './types';

const KINDS: Array<{ value: VariableKind; label: string }> = [
  { value: 'route', label: 'Routes' },
  { value: 'method', label: 'Methods' },
];

type EditorProps = QueryEditorProps<TasksEventsDataSource, TasksQuery, TasksOptions, TasksVariableQuery>;

export function VariableEditor({ query, onChange }: EditorProps) {
  return (
    <InlineField label="Values" labelWidth={12} tooltip="Seen in the request history of the Tasks API">
      <RadioButtonGroup
        options={KINDS}
        value={query.kind ?? 'route'}
        onChange={(kind) => onChange({ ...query, refId: query.refId ?? 'variable', kind })}
      />
    </InlineField>
  );
}

/** Dashboard variables whose values come from the data source. */
export class TasksVariableSupport extends CustomVariableSupport<TasksEventsDataSource, TasksVariableQuery> {
  editor = VariableEditor;

  constructor(private readonly datasource: TasksEventsDataSource) {
    super();
  }

  query(request: DataQueryRequest<TasksVariableQuery>): Observable<DataQueryResponse> {
    return from(this.datasource.labelValues(request.targets[0]?.kind ?? 'route')).pipe(map((data) => ({ data })));
  }
}
