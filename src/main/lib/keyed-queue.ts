/**
 * Serializes async operations per string key so concurrent calls for the same key run in order,
 * while calls for different keys run concurrently. Cleans up the map entry once the tail settles.
 */
export function serializeByKey<T>(
  queues: Map<string, Promise<unknown>>,
  key: string,
  fn: () => Promise<T>
): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve();
  const result = previous.then(fn, fn);
  const settled = result.then(
    () => undefined,
    () => undefined
  );
  queues.set(key, settled);
  void settled.finally(() => {
    if (queues.get(key) === settled) {
      queues.delete(key);
    }
  });
  return result;
}
