import type { HandleSignalsOptions } from '../types.ts';

export interface LifecycleParticipant {
    close(): Promise<void>;
    disposeSync?(): void;
}

/** What a participant wants to happen on SIGINT/SIGTERM. */
type SignalPolicy = 'reraise' | 'swallow' | 'ignore';

const participants = new Map<LifecycleParticipant, SignalPolicy>();
let exitAttached = false;
let signalsAttached = false;

function resolvePolicy(handleSignals: boolean | HandleSignalsOptions): SignalPolicy {
    if (handleSignals === false) {
        return 'ignore';
    }
    return handleSignals !== true && handleSignals.swallow ? 'swallow' : 'reraise';
}

async function onSignal(signal: NodeJS.Signals): Promise<void> {
    const signalled = [...participants].filter(([, policy]) => policy !== 'ignore');
    // Decide now: closing removes our listeners. Any other listener owns the decision to exit.
    const reraise =
        process.listenerCount(signal) === 1 &&
        signalled.every(([, policy]) => policy === 'reraise');

    await Promise.allSettled(signalled.map(([participant]) => participant.close()));

    if (reraise) {
        setSignalListeners(false);
        // 'exit' does not fire when a signal ends the process.
        onExit();
        process.kill(process.pid, signal);
    }
}

function onExit(): void {
    for (const participant of participants.keys()) {
        participant.disposeSync?.();
    }
}

function setSignalListeners(attach: boolean): void {
    if (attach === signalsAttached) {
        return;
    }
    signalsAttached = attach;
    if (attach) {
        process.on('SIGINT', onSignal);
        process.on('SIGTERM', onSignal);
    } else {
        process.off('SIGINT', onSignal);
        process.off('SIGTERM', onSignal);
    }
}

function setExitListener(attach: boolean): void {
    if (attach === exitAttached) {
        return;
    }
    exitAttached = attach;
    if (attach) {
        process.on('exit', onExit);
    } else {
        process.off('exit', onExit);
    }
}

function updateListeners(): void {
    setExitListener(participants.size > 0);
    setSignalListeners([...participants.values()].some((policy) => policy !== 'ignore'));
}

export function registerLifecycle(
    participant: LifecycleParticipant,
    handleSignals: boolean | HandleSignalsOptions = true,
): void {
    participants.set(participant, resolvePolicy(handleSignals));
    updateListeners();
}

export function unregisterLifecycle(participant: LifecycleParticipant): void {
    participants.delete(participant);
    updateListeners();
}

/** @internal Test helper */
export function lifecycleDebugState(): { refCount: number; listenersAttached: boolean } {
    return { refCount: participants.size, listenersAttached: signalsAttached };
}
