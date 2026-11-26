// storage.ts — Attempt history and the no-repeat list, kept in this browser.

import type { Attempt } from './types';

const KEY = 'sltp_workshop_execution_lab_v1';
const MAX_ATTEMPTS = 20_000;

interface Stored {
  attempts: Attempt[];
  used: string[];
}

function read(): Stored {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (!raw) return { attempts: [], used: [] };
    const parsed = JSON.parse(raw) as Partial<Stored>;
    return {
      attempts: Array.isArray(parsed.attempts) ? parsed.attempts : [],
      used: Array.isArray(parsed.used) ? parsed.used.filter((item) => typeof item === 'string') : [],
    };
  } catch {
    return { attempts: [], used: [] };
  }
}

function write(store: Stored): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(store));
  } catch {
    // A full quota should not end the run. The current attempt still works.
  }
}

export function readAttempts(): Attempt[] {
  return read().attempts;
}

export function readUsedSymbols(): string[] {
  return read().used;
}

export function saveAttempt(attempt: Attempt): void {
  const store = read();
  if (store.attempts.some((item) => item.id === attempt.id)) return;
  store.attempts.push(attempt);
  if (store.attempts.length > MAX_ATTEMPTS) {
    store.attempts = store.attempts.slice(-MAX_ATTEMPTS);
  }
  write(store);
}

export function markUsed(symbol: string): void {
  const store = read();
  if (store.used.includes(symbol)) return;
  store.used.push(symbol);
  write(store);
}
