/** Reading and writing the files that hold the world. */
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';

/** Write via a temporary file and rename, so a crash never leaves half a file. */
export function writeAtomic(path: string, data: string | Uint8Array): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/** GitHub refuses any file over 100 MB, so a big file is kept as `name`, `name.1`, `name.2`…, each well below that. */
const PART = 45_000_000;
const partsOf = (path: string): string[] => {
  const out: string[] = [];
  for (let k = 0, f = path; existsSync(f); f = `${path}.${++k}`) out.push(f);
  return out;
};
export const readBig = (path: string): Buffer => Buffer.concat(partsOf(path).map((f) => readFileSync(f)));
export const removeBig = (path: string): void => partsOf(path).forEach((f) => rmSync(f));
export function writeBig(path: string, data: Uint8Array, part = PART): void {
  const old = partsOf(path).length;
  const n = Math.max(1, Math.ceil(data.byteLength / part));
  for (let k = 0; k < n; k++) writeAtomic(k ? `${path}.${k}` : path, data.subarray(k * part, (k + 1) * part));
  for (let k = n; k < old; k++) rmSync(`${path}.${k}`);
}
/** Copy or move a big file with all its parts, replacing whatever was there. */
export function sendBig(from: string, to: string, how: (a: string, b: string) => void): void {
  removeBig(to);
  for (const f of partsOf(from)) how(f, to + f.slice(from.length));
}
