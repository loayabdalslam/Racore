/**
 * Reactive store for branch races so the TUI can show live "threads" while the
 * agent tries several paths in parallel.
 */
import { listRaces, type Race } from "./branch-runner";

type Listener = (races: Race[]) => void;

let races: Race[] = listRaces(20);
const listeners = new Set<Listener>();

function notify() {
  const snapshot = [...races];
  for (const listener of listeners) {
    listener(snapshot);
  }
}

export function subscribeRaces(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function recordRace(race: Race) {
  const index = races.findIndex((item) => item.id === race.id);
  if (index >= 0) {
    races[index] = race;
  } else {
    races = [race, ...races].slice(0, 20);
  }
  notify();
}

export function getRaces(): Race[] {
  return [...races];
}

export function getLatestRace(): Race | null {
  return races[0] ?? null;
}

export function getRace(id: string): Race | null {
  return races.find((race) => race.id === id) ?? null;
}

export function refreshRacesFromDisk() {
  races = listRaces(20);
  notify();
}

export type { Race };
