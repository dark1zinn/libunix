// Args: socket path, JSON for `handleSignals`, "true" to add the app's own SIGTERM listener.
import { Server } from '../../src/index.ts';

const [path, handleSignals, extraListener] = process.argv.slice(2);

await Server.create({ id: path!, handleSignals: JSON.parse(handleSignals!) });
if (extraListener === 'true') {
    process.on('SIGTERM', () => {});
}

setInterval(() => {}, 60_000);
process.stdin.on('data', () => process.stdout.write('alive\n'));
process.stdout.write('ready\n');
