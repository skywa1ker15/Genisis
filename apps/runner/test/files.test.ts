import { copyFileSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readBig, sendBig, writeBig } from '../src/files.ts';

const dir = mkdtempSync(join(tmpdir(), 'genesis-files-'));
afterEach(() => readdirSync(dir).forEach((f) => rmSync(join(dir, f))));
const bytes = (n: number, k = 7) => Uint8Array.from({ length: n }, (_, i) => (i * k) & 255);

describe('files too big for GitHub', () => {
  it('are kept in parts, read back whole, and leave no old part behind when they shrink', () => {
    const f = join(dir, 'world');
    writeBig(f, bytes(1050), 100);
    expect(readdirSync(dir)).toHaveLength(11);
    expect(Math.max(...readdirSync(dir).map((q) => statSync(join(dir, q)).size))).toBe(100);
    expect(readBig(f).equals(Buffer.from(bytes(1050)))).toBe(true);
    sendBig(f, join(dir, 'previous'), copyFileSync);
    writeBig(f, bytes(150, 3), 100);
    expect(readBig(f).equals(Buffer.from(bytes(150, 3)))).toBe(true);
    expect(readBig(join(dir, 'previous')).equals(Buffer.from(bytes(1050)))).toBe(true);
    sendBig(f, join(dir, 'previous'), copyFileSync);
    expect(readBig(join(dir, 'previous')).equals(Buffer.from(bytes(150, 3)))).toBe(true);
    expect(readdirSync(dir).sort()).toEqual(['previous', 'previous.1', 'world', 'world.1']);
  });
});
