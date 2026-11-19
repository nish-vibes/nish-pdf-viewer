// Tiny event bus so modules can react to each other without import cycles.
const handlers = new Map();
export function on(name, fn) {
  if (!handlers.has(name)) handlers.set(name, new Set());
  handlers.get(name).add(fn);
}
export function emit(name, ...args) {
  const set = handlers.get(name);
  if (!set) return;
  for (const fn of set) {
    try { fn(...args); } catch (err) { console.error(`[${name}]`, err); }
  }
}
