// Removes the package's dist folder so files deleted from src never ship from a stale build.
import { rmSync } from 'node:fs';
rmSync('dist', { recursive: true, force: true });
