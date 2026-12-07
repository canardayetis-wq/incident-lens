// Can Arda Yetiş
// Stand-in for @grafana/data when the panel's analysis and evidence code runs under Deno (bench/).
// That code needs only the FieldType enum (values copied from @grafana/data 13.2.4,
// dist/types/types/dataFrame.d.ts) and the DataFrame shape. @grafana/data itself does not load
// under Deno (moment-timezone CommonJS interop), and the panel bundle still uses the real package.
export enum FieldType {
  time = "time",
  number = "number",
  string = "string",
  boolean = "boolean",
  trace = "trace",
  geo = "geo",
  enum = "enum",
  other = "other",
  frame = "frame",
  nestedFrames = "nestedFrames",
}

export interface Field {
  name: string;
  type: FieldType;
  config: { interval?: number; [k: string]: unknown };
  values: unknown[];
  labels?: Record<string, string>;
}

export interface DataFrame {
  name?: string;
  refId?: string;
  meta?: { executedQueryString?: string; custom?: Record<string, unknown>; [k: string]: unknown };
  fields: Field[];
  length: number;
}
