'use strict';

const fs = require('node:fs');
const path = require('node:path');

const SCENARIO_ROOT = path.join(__dirname, '..', 'scenarios');

/**
 * Resolves `assets` (folders under the scenarios root, e.g. "_shared/three") to absolute paths.
 * Rejecting absolute paths and ".." here keeps a scenario.json from reaching outside the scenarios root.
 */
function resolveAssets(name, root, assets) {
  if (assets === undefined) return [];
  if (!Array.isArray(assets)) throw new Error(`scenario "${name}": assets must be an array of folder paths`);
  return assets.map((rel) => {
    if (typeof rel !== 'string' || !rel.trim()) throw new Error(`scenario "${name}": every asset must be a folder path`);
    if (path.isAbsolute(rel) || /^[A-Za-z]:/.test(rel)) {
      throw new Error(`scenario "${name}": asset "${rel}" must be relative to the scenarios folder (absolute paths are not allowed)`);
    }
    const parts = rel.split(/[\\/]+/).filter(Boolean);
    if (parts.includes('..')) throw new Error(`scenario "${name}": asset "${rel}" must not contain ".."`);
    return path.join(root, ...parts);
  });
}

/**
 * A scenario is a folder:
 *   scenario.json  { id, title, category, difficulty, suites: ["quick","full"], timeoutSec, task,
 *                    preview, watchFor, source, assets: ["_shared/three"] }
 *   repo/          starting snapshot the agent works in (identical for every agent)
 *   hidden/        grading tests, copied in only AFTER the agent finishes
 *   solution/      reference solution, used by the built-in "oracle" agent to validate the scenario
 *   assets         folders from the scenarios root copied into the workspace as given files
 */
function loadScenarios(root = SCENARIO_ROOT) {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(root, d.name, 'scenario.json')))
    .map((d) => {
      const dir = path.join(root, d.name);
      const meta = JSON.parse(fs.readFileSync(path.join(dir, 'scenario.json'), 'utf8'));
      const id = meta.id || d.name;
      return {
        suites: ['full'],
        timeoutSec: 600,
        difficulty: 'medium',
        ...meta,
        id,
        dir,
        preview: meta.preview || null,
        watchFor: meta.watchFor || [],
        source: meta.source || null,
        assets: meta.assets || [],
        assetDirs: resolveAssets(id, root, meta.assets),
        hasSolution: fs.existsSync(path.join(dir, 'solution')),
      };
    })
    .sort((a, b) => (a.order || 99) - (b.order || 99) || a.id.localeCompare(b.id));
}

function selectScenarios(all, { suite, ids }) {
  if (ids && ids.length) {
    const picked = ids.map((id) => {
      const s = all.find((x) => x.id === id);
      if (!s) throw new Error(`Unknown scenario "${id}". Run "benchmyagent list" to see them.`);
      return s;
    });
    return picked;
  }
  const name = suite || 'quick';
  const picked = all.filter((s) => s.suites.includes(name));
  if (!picked.length) throw new Error(`No scenarios in suite "${name}". Use fun, quick, full or visual.`);
  return picked;
}

module.exports = { SCENARIO_ROOT, loadScenarios, selectScenarios };
