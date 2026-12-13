// For the tests on Windows: a folder holding programs named like the tools, as a cloned project could hold them.
import { copyFileSync, linkSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// A folder holding programs named like the tools, as a cloned project could: batch files that leave a mark, and this
// Node under the name agy.exe (it would answer --version with its own version). Returns the folder, the mark, and an
// environment whose PATH has only Node's folder and Windows's own.
export function planted(work) {
  const folder = path.join(work, 'planted');
  mkdirSync(folder, { recursive: true });
  const mark = path.join(work, 'planted-ran.txt');
  for (const name of ['agy.cmd', 'agy.bat', 'claude.cmd', 'ffmpeg.cmd', 'taskkill.cmd']) {
    writeFileSync(path.join(folder, name), `@echo off\r\necho ${name}>> "${mark}"\r\necho 1.5.30\r\n`);
  }
  try { linkSync(process.execPath, path.join(folder, 'agy.exe')); } catch { copyFileSync(process.execPath, path.join(folder, 'agy.exe')); }
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:path|agy|claude|ffmpeg)$/i.test(k)));
  env.PATH = [path.dirname(process.execPath), path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')].join(';');
  return { folder, mark, env };
}
