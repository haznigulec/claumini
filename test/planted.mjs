// For the tests on Windows: a folder holding programs named like the tools, as a cloned project could hold them.
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// A folder holding programs named like the tools, and like the node an npm-installed claude.cmd starts, as a cloned
// project could: batch files that leave a mark, and a copy of this Node under the name agy.exe (it would answer
// --version with its own version). A copy, not a link: while this Node runs, Windows does not let a test remove another
// name of it. Returns the folder, the mark, and an environment whose PATH has only Node's folder and Windows's own.
export function planted(work) {
  const folder = path.join(work, 'planted');
  mkdirSync(folder, { recursive: true });
  const mark = path.join(work, 'planted-ran.txt');
  for (const name of ['agy.cmd', 'agy.bat', 'claude.cmd', 'ffmpeg.cmd', 'taskkill.cmd', 'node.bat', 'node.cmd']) {
    writeFileSync(path.join(folder, name), `@echo off\r\necho ${name}>> "${mark}"\r\necho 1.5.30\r\n`);
  }
  copyFileSync(process.execPath, path.join(folder, 'agy.exe'));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:path|agy|claude|ffmpeg)$/i.test(k)));
  env.PATH = [path.dirname(process.execPath), path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')].join(';');
  return { folder, mark, env };
}
