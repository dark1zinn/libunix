# libunix

Unix domain socket (UDS) IPC for [Bun](https://bun.com) and **Node.js 20+**: framed messages, `Server` / `Client`, correlation-based request/response, and lifecycle helpers. **Linux and macOS only**.

## Install

```bash
bun add libunix
# or
npm install libunix
```

## Usage

Typed event maps mirror the integration tests: define the events your app exchanges, then wire handlers on each connected `RemotePeer`.

```ts
import { Client, Server } from 'libunix';

type EchoEvents = {
    echo: { msg: string };
    [key: string]: unknown;
};

const server = await Server.create<EchoEvents>({ id: 'my-app', adapter: 'bun' });

const ready = Promise.withResolvers<void>();
server.on('connection', (peer) => {
    peer.onRequest('echo', (data) => ({ echo: data.msg }));
    ready.resolve();
});

const client = await Client.connect<EchoEvents>({ id: 'my-app', adapter: 'bun' });
await ready.promise;

const result = await client.request('echo', { msg: 'hello' });
// { echo: 'hello' }

await client.disconnect();
await server.close();
```

### Socket `id`

- **Logical id** (e.g. `'my-app'`): resolved to `$TMPDIR/my-app.sock` (letters, digits, `.`, `_`, `-` only).
- **Filesystem path**: pass a path containing `/` or ending in `.sock` (e.g. `/run/myapp.sock`).

On **Bun**, omit `adapter` (defaults to `Bun.listen` / `Bun.connect`). On **Node**, omit `adapter` (auto-detects `node:net`) or pass `adapter: 'node'` explicitly.

### Node.js 20+

Same API; use the `node:net` transport (no extra dependencies):

```ts
import { Client, Server } from 'libunix';

const server = await Server.create({ id: 'my-app', adapter: 'node' });
// ... same handler wiring as above

const client = await Client.connect({ id: 'my-app', adapter: 'node' });
```

Verify on Node after build: `bun run test:node`.

### One-way events (emit)

```ts
type LoopEvents = {
    ping: null;
    tick: { n: number };
    [key: string]: unknown;
};

const server = await Server.create<LoopEvents>({ id: 'my-app', adapter: 'bun' });
const ready = Promise.withResolvers<void>();
server.on('connection', (peer) => {
    peer.onRequest('ping', () => 'pong');
    peer.on('tick', () => {});
    ready.resolve();
});

const client = await Client.connect<LoopEvents>({ id: 'my-app', adapter: 'bun' });
await ready.promise;

await client.emit('tick', { n: 0 });
const pong = await client.request('ping', null);

await client.disconnect();
await server.close();
```

### Requests from the server, and broadcast

Both ends can ask and answer. The second type parameter describes what the server sends:

```ts
type ToServer = { hello: { name: string } };
type ToClient = { set_model: { model: string }; roster: string[] };

const server = await Server.create<ToServer, ToClient>({ id: 'my-app' });
server.on('connection', (peer) => {
    peer.onRequest('hello', async ({ name }) => {
        await server.broadcast('roster', [name]);
        return 'welcome';
    });
});

const client = await Client.connect<ToServer, ToClient>({ id: 'my-app' });
client.on('roster', (names) => console.log(names));
client.onRequest('set_model', ({ model }) => ({ ok: true, model }));
await client.request('hello', { name: 'worker-1' });

for (const peer of server.peers.values()) {
    await peer.request('set_model', { model: 'large' }, 10_000);
}
```

### Connection lifecycle

```ts
server.on('disconnect', (peer, error) => {
    // Fires once per client. `error` is set if a socket error or bad data ended the connection.
});
await peer.close(); // sends what is queued, then drops this client

const client = await Client.connect({
    id: 'my-app',
    reconnect: true, // or { delayMs, backoff, maxDelayMs, attempts }
    onConnect: async (session) => {
        session.on('roster', updateRoster);
        await session.request('hello', { name: 'worker-1' });
    },
});
client.onDisconnect((error) => {});
```

- `reconnect: true` waits 1 second between tries. The first connect gives up after `attempts` retries (default 5); after a later loss the client retries until `disconnect()`.
- `onConnect` runs on every connect and reconnect. Until it finishes, only `session` can send; `client.request()` and `client.emit()` reject with `CONNECTION_LOST`, as they do while disconnected.
- Register handlers for server events before the first request in `onConnect`: the server's first message can arrive together with the reply.
- To refuse a client, throw in its `hello` handler. If you also want to drop it, call `peer.close()` from `setImmediate`, because closing inside the handler suppresses the reply.

### Process signals

By default libunix closes its servers and clients on SIGINT and SIGTERM. The signal then ends the process, unless your app has its own listener for it.

- `handleSignals: { swallow: true }` closes them but keeps the process running.
- `handleSignals: false` leaves signals to your app.

### Server startup options

- `mkdirParent: true` creates a missing parent directory with mode `0700`; pass `{ mode }` to change it.
- `lockfile: true` holds `<socket path>.lock` while starting, so that two servers starting at once cannot remove each other's socket. Every server on that path must set it.

### Limits

One message can be up to 1 MiB; `maxFrameBytes` lowers that. Sending a larger one rejects. Receiving a larger one, or data that is not valid libunix traffic, closes the connection.

`emit()` and `broadcast()` resolve once a message is queued, not once the other side has read it. If more than `maxQueuedBytes` (default 64 MiB) are waiting for one connection, that connection is closed: `disconnect` and `onDisconnect` get a `QUEUE_FULL` error, and the `emit()` that went over the limit rejects with `CONNECTION_LOST`. Other connections are not affected. The limit also applies to a burst sent without waiting for I/O, so split up very large transfers, for example with `request()`.

Socket paths can be up to 107 bytes (103 on macOS). The Bun adapter on Linux has no such limit.

### Errors

```ts
import { LibunixError, isLibunixError } from 'libunix';

try {
    await Server.create({ id: socketPath, adapter: 'bun' });
} catch (err) {
    if (isLibunixError(err) && err.code === 'EADDRINUSE') {
        // socket already in use
    }
}
```

`ENOTSOCK` means that the path exists but is not a socket; libunix never removes such a file. A failed `Client.connect()` rejects with `CONNECTION_LOST` and the original error as `cause`.

## Upgrading from 0.1

- `reconnect` is now `boolean | { delayMs, backoff, maxDelayMs, attempts }`; `initialDelay` became `delayMs`. It also covers losses after the first connect.
- SIGINT and SIGTERM now end the process after cleanup. Set `handleSignals: { swallow: true }` for the old behaviour.
- `peer.emit()` rejects with `CONNECTION_LOST` once the client is gone.
- A malformed message closes the connection instead of only being reported.
- A path that is not a socket fails with `ENOTSOCK` instead of `EADDRINUSE`.
- Errors from `peer.on()` handlers reach `server.on('error')` as `HANDLER_THROW`, with the original error as `cause`.

## Development

```bash
bun install
bun test
bun run build   # tsdown → dist/
```

Benchmarks (hyperfine, requires Nix dev shell): `bun run bench`. Tracked baselines live in [docs/benchmarks/](docs/benchmarks/).

## Security / trust model

libunix targets **local Unix domain socket IPC** between processes on the same machine. Any process that can connect to the socket path is treated as a trusted peer (similar to any local service bound to a world-readable socket file).

- Inbound envelopes always use **safe JSON parsing** (`__proto__` / `constructor` / `prototype` keys are dropped).
- Optional **`strictEnvelope: true`** on `Server.create` / `Client.connect` rejects oversized or deeply nested JSON (`maxEnvelopeBytes`, `maxEnvelopeDepth`).
- This is **not** authentication or encryption; do not expose UDS endpoints to untrusted networks.

Publish tarball is built with [tsdown](https://tsdown.dev/guide/getting-started); `prepublishOnly` runs format check, tests, and build.

## License

[MIT](./LICENSE)
