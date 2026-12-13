import React from 'react';
import { DataSourcePluginOptionsEditorProps } from '@grafana/data';
import { Field, Input } from '@grafana/ui';
import { TasksOptions } from './types';

const isHttpUrl = (s: string) => /^https?:\/\/[^\s/]+/.test(s);

export function ConfigEditor({ options, onOptionsChange }: DataSourcePluginOptionsEditorProps<TasksOptions>) {
  const invalid = options.url !== '' && !isHttpUrl(options.url);
  return (
    <Field
      label="URL"
      description="Events API of the Tasks proxy, as the Grafana server reaches it. The same address serves REST and the WebSocket."
      invalid={invalid}
      error="Enter an address that starts with http:// or https://"
      required
    >
      <Input
        id="tasks-events-url"
        width={50}
        value={options.url}
        placeholder="http://proxy:9092"
        onChange={(e) => onOptionsChange({ ...options, access: 'proxy', url: e.currentTarget.value.trim() })}
      />
    </Field>
  );
}
