import { Database } from 'bun:sqlite';
import { copyFileSync, existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = 'C:\\Users\\Itive Peace Ufuoma\\AppData\\Local\\Google\\Chrome\\User Data';
const tmp = mkdtempSync(join(tmpdir(), 'chromelogin-'));

for (const profile of ['Profile 47', 'Default']) {
  for (const file of ['Login Data', 'Login Data For Account']) {
    const src = join(ROOT, profile, file);
    if (!existsSync(src)) continue;
    const copy = join(tmp, `${profile}-${file}.db`);
    try { copyFileSync(src, copy); } catch (error) { console.log(`${profile}/${file}: copy failed - ${error.message}`); continue; }
    try {
      const db = new Database(copy, { readonly: true });
      const rows = db.query("SELECT origin_url, username_value FROM logins WHERE origin_url LIKE '%datamoll%' OR username_value LIKE '%affiliatescale%'").all();
      console.log(`${profile}/${file}: ${rows.length} match(es)`);
      for (const row of rows) console.log(`   ${row.origin_url}  ->  ${row.username_value}`);
      db.close();
    } catch (error) { console.log(`${profile}/${file}: query failed - ${error.message}`); }
  }
}
process.exit(0);
