import CopyWebpackPlugin from 'copy-webpack-plugin';
import type { Configuration } from 'webpack';
import baseConfig, { type Env } from './.config/webpack/webpack.config.ts';

/** The scaffold's config bundles the nested plugins too, but copies only the logo of the main one. */
export default async function config(env: Env): Promise<Configuration> {
  const base = await baseConfig(env);
  return {
    ...base,
    plugins: [
      ...(base.plugins ?? []),
      new CopyWebpackPlugin({ patterns: [{ from: '{datasource,live-panel}/img/*.svg', to: '.' }] }),
    ],
  };
}
