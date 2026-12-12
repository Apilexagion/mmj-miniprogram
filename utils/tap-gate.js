function createTapGate({ threshold = 5, windowMs = 3000, now = () => Date.now() } = {}) {
  let startedAt = null, count = 0;
  return {
    tap() {
      const current = now();
      if (startedAt === null || current - startedAt > windowMs) { startedAt = current; count = 0; }
      count += 1;
      if (count < threshold) return false;
      startedAt = null; count = 0; return true;
    },
    reset() { startedAt = null; count = 0; }
  };
}
module.exports = { createTapGate };
