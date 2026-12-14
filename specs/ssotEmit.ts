/**
 * Shared writer for the SSOT generators. Normal run writes the file; with --check nothing is written and the process
 * fails if any generated file differs from what the sources (specs/, profiles/) would produce today.
 */
import * as fs from 'fs';
import * as path from 'path';

export const CHECK_MODE = process.argv.includes('--check');
const stale: string[] = [];

const normalizeEol = (s: string): string => s.replace(/\r\n/g, '\n');

export function emitGenerated(file: string, content: string): void {
  if (CHECK_MODE) {
    const onDisk = fs.existsSync(file) ? normalizeEol(fs.readFileSync(file, 'utf8')) : null;
    if (onDisk !== normalizeEol(content)) stale.push(file);
    return;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
}

/** Returns true in --check mode (caller should stop); exits 1 if something is out of sync. */
export function finishCheck(regenCommand: string): boolean {
  if (!CHECK_MODE) return false;
  if (stale.length > 0) {
    console.error(`[ssot-check] OUT OF SYNC: ${stale.length} generated file(s) differ from their source:`);
    for (const f of stale) console.error(`  - ${path.relative(process.cwd(), f)}`);
    console.error(`Regenerate with "${regenCommand}" and commit the result, or revert the hand edit.`);
    process.exit(1);
  }
  console.log('[ssot-check] OK - generated files match their sources');
  return true;
}
