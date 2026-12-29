import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = 'C:\\Users\\Itive Peace Ufuoma\\AppData\\Local\\Google\\Chrome\\User Data';
const NEEDLES = ['affiliatescale365'];
const SKIP_DIRS = new Set(['Cache', 'Code Cache', 'GPUCache', 'CacheStorage', 'ShaderCache', 'GraphiteDawnCache', 'GrShaderCache', 'Crashpad', 'component_crx_cache', 'extensions_crx_cache', 'MediaFoundationWidevineCdm']);
const MAX_BYTES = 60 * 1024 * 1024;

function walk(dir, hits, depth = 0) {
  if (depth > 8) return;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (entry.name === 'Snapshot' || entry.name.endsWith('.log')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, hits, depth + 1);
    } else if (entry.isFile()) {
      let size;
      try { size = statSync(full).size; } catch { continue; }
      if (size === 0 || size > MAX_BYTES) continue;
      let buf;
      try { buf = readFileSync(full); } catch { continue; }
      const hay = buf.toString('latin1');
      for (const needle of NEEDLES) {
        if (hay.includes(needle)) hits.push(full.replace(ROOT + '\\', ''));
      }
    }
  }
}

for (const profile of ['Default', 'Profile 47']) {
  const dir = join(ROOT, profile);
  if (!existsSync(dir)) continue;
  const hits = [];
  walk(dir, hits);
  console.log(`${profile}: ${hits.length} file(s) containing affiliatescale365`);
  for (const hit of hits.slice(0, 12)) console.log(`   ${hit}`);
}
process.exit(0);
