import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Table for `describe.each`. */
export const ADAPTERS: ['bun' | 'node'][] = [['bun'], ['node']];

export function tempSocketPath(prefix = 'libunix-test'): string {
    return join(tmpdir(), `${prefix}-${crypto.randomUUID()}.sock`);
}

export async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
    const deadline = performance.now() + timeoutMs;
    while (!predicate()) {
        if (performance.now() > deadline) {
            throw new Error(`Condition not met within ${timeoutMs}ms`);
        }
        await Bun.sleep(2);
    }
}

/** Leaves a socket file behind that nobody listens on, like a crashed server does. */
export async function makeStaleSocket(path: string): Promise<void> {
    const script = `Bun.listen({ unix: ${JSON.stringify(path)}, socket: { data() {} } });
        process.kill(process.pid, 'SIGKILL');`;
    await Bun.spawn([process.execPath, '-e', script]).exited;
    if (!existsSync(path)) {
        throw new Error(`No stale socket left at ${path}`);
    }
}
