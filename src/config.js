import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.YCA_DATA_DIR || path.join(ROOT, 'data');
export const SHOT_DIR = path.join(DATA_DIR, 'screenshots');
export const PROFILE_DIR = path.join(ROOT, 'profiles');

for (const d of [DATA_DIR, SHOT_DIR, PROFILE_DIR]) fs.mkdirSync(d, { recursive: true });

const DEFAULTS = {
  profiles: ['유튜브1'],
  comment: { min_chars: 40, max_chars: 120, brand: '운명원' },
  limits: { daily_max_comments: 10 },
  cleanup: { auto_delete_after_verify: true, delete_after_seconds: 15 },
  search: { keywords: ['연애 고민'], upload_date: 'week', max_results: 24 },
  rising: { keyword: '연애', min_views: 1000, max_views: 5000, min_views_per_hour: 150 },
  typing: { min_delay_ms: 60, max_delay_ms: 160 },
  ai: { provider: 'auto', anthropic_model: 'claude-sonnet-5-5', openai_model: 'gpt-4.1-mini', gemini_model: 'gemini-3.5-flash-lite' },
};

function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? merge(base[k] || {}, v) : v;
  }
  return out;
}

export function loadConfig() {
  const file = path.join(ROOT, 'config.yaml');
  const raw = fs.existsSync(file) ? YAML.parse(fs.readFileSync(file, 'utf8')) : {};
  return merge(DEFAULTS, raw);
}
