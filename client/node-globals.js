// Хуваалцсан lib/ нь Node-ийн Buffer хэрэглэдэг.
export { Buffer } from 'buffer';
export const process = { env: {}, browser: true, version: '', nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)) };
