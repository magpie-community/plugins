// Node 20.0 has AbortSignal.timeout but not AbortSignal.any. A scoped fan-in also
// lets callers remove listeners as soon as a request ends, not at a later timer.
export function combineSignals(inputs) {
  const controller = new AbortController();
  const signals = [...new Set(inputs.filter(Boolean))];
  const listeners = new Map();
  const dispose = () => {
    for (const [signal, listener] of listeners) signal.removeEventListener("abort", listener);
    listeners.clear();
  };
  for (const signal of signals) {
    if (signal.aborted) { controller.abort(signal.reason); dispose(); break; }
    const listener = () => { controller.abort(signal.reason); dispose(); };
    listeners.set(signal, listener);
    signal.addEventListener("abort", listener, { once: true });
  }
  return { signal: controller.signal, dispose };
}
