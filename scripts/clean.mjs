// Removes build output. Cross-platform replacement for `rm -rf dist out`.
import { rmSync } from 'node:fs';

for (const dir of ['dist', 'out']) rmSync(dir, { recursive: true, force: true });
