export async function withCancellation(signal, run) {
  signal.throwIfAborted();
  let abort;
  const expired = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([run(), expired]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
