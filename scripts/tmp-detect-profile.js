import { Database } from 'bun:sqlite';
import { readdirSync, copyFileSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = 'C:\\Users\\Itive Peace Ufuoma\\AppData\\Local\\Google\\Chrome\\User Data';
const tmp = mkdtempSync(join(tmpdir(), 'chromeprof-'));

function probe(profileDir) {
  const out = { profile: profileDir, historyHits: 0, lastVisit: null, cookieRows: 0 };
  const history = join(ROOT, profileDir, 'History');
  if (existsSync(history)) {
    try {
      const copy = join(tmp, `${profileDir}-History`);
      copyFileSync(history, copy);
      const db = new Database(copy, { readonly: true });
      const row = db.query("SELECT COUNT(*) AS n, MAX(last_visit_time) AS last FROM urls WHERE url LIKE '%datamoll%'").get();
      out.historyHits = row?.n ?? 0;
      out.lastVisit = row?.last ? new Date(Number(row.last) / 1000 - 11644473600000).toISOString() : null;
      db.close();
    } catch (error) { out.historyError = error.message; }
  }
  const cookies = join(ROOT, profileDir, 'Network', 'Cookies');
  if (existsSync(cookies)) {
    try {
      const copy = join(tmp, `${profileDir}-Cookies`);
      copyFileSync(cookies, copy);
      const db = new Database(copy, { readonly: true });
      const row = db.query("SELECT COUNT(*) AS n FROM cookies WHERE host_key LIKE '%datamoll%'").get();
      out.cookieRows = row?.n ?? 0;
      db.close();
    } catch (error) { out.cookieError = error.message; }
  }
  return out;
}

const profiles = readdirSync(ROOT, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && (entry.name === 'Default' || entry.name.startsWith('Profile ')))
  .map((entry) => entry.name);

const results = profiles.map(probe).filter((r) => r.historyHits > 0 || r.cookieRows > 0);
console.log(JSON.stringify(results, null, 2));
process.exit(0);
