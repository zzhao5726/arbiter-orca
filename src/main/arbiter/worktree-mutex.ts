const queues = new Map<string, Promise<void>>()

export async function withWorktreeMutex<T>(
  hostId: string,
  key: string,
  fn: () => Promise<T>
): Promise<T> {
  const id = JSON.stringify([hostId, key])
  const previous = queues.get(id) ?? Promise.resolve()
  const result = previous.then(fn)
  const tail = result.then(
    () => undefined,
    () => undefined
  )
  queues.set(id, tail)
  try {
    return await result
  } finally {
    if (queues.get(id) === tail) {
      queues.delete(id)
    }
  }
}
