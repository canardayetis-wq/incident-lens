// Registers the Incident Lens chart in a Superset frontend checkout: the documented steps for a
// local chart plugin (dependency in package.json, link in node_modules, entry in MainPreset).
// Usage: node install-plugin.mjs <superset-frontend dir>. Safe to run twice.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] ?? '.');
const PKG = 'superset-plugin-chart-incident-lens';
const DIR = 'plugins/plugin-chart-incident-lens';
const KEY = 'incident_lens';

if (!fs.existsSync(path.join(root, DIR, 'package.json'))) {
  throw new Error(`Copy the plugin to ${path.join(root, DIR)} first.`);
}

const pkgFile = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
pkg.dependencies[PKG] = `file:./${DIR}`;
fs.writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);

const link = path.join(root, 'node_modules', PKG);
if (!fs.existsSync(link)) {
  fs.symlinkSync(path.join('..', DIR), link, 'dir');
}

const presetFile = path.join(root, 'src/visualizations/presets/MainPreset.ts');
let preset = fs.readFileSync(presetFile, 'utf8');
const anchor = 'new BigNumberChartPlugin().configure({ key: VizType.BigNumber }),';
if (!preset.includes(PKG)) {
  if (!preset.includes(anchor)) {
    throw new Error(`MainPreset.ts has changed: "${anchor}" not found.`);
  }
  preset = `import { IncidentLensChartPlugin } from '${PKG}';\n${preset}`.replace(
    anchor,
    `${anchor}\n        new IncidentLensChartPlugin().configure({ key: '${KEY}' }),`,
  );
  fs.writeFileSync(presetFile, preset);
}
console.log(`Registered ${PKG} as viz_type "${KEY}".`);
