// tsc compiles only .ts; copy the node icons and the codex file (UniLink.node.json) next to the compiled node files.
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

for (const dir of ['nodes/UniLink']) {
  mkdirSync(join('dist', dir), { recursive: true });
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.svg') || f.endsWith('.node.json')))
    copyFileSync(join(dir, file), join('dist', dir, file));
}
