import { DataSourcePlugin } from '@grafana/data';
import { ConfigEditor } from './ConfigEditor';
import { QueryEditor } from './QueryEditor';
import { TasksEventsDataSource } from './datasource';
import { TasksOptions, TasksQuery } from './types';

export const plugin = new DataSourcePlugin<TasksEventsDataSource, TasksQuery, TasksOptions>(TasksEventsDataSource)
  .setConfigEditor(ConfigEditor)
  .setQueryEditor(QueryEditor);
