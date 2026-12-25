/**
 * Measuring without being in the way.
 *
 * What a user feels is the editor not responding, and the editor stops responding when the
 * thread all extensions share is held. So that is what is measured, by how late a timer runs.
 */

import { writeFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { performance } from 'node:perf_hooks';

const TICK_MS = 5;

export class LoopMonitor {
  private timer: NodeJS.Timeout | undefined;
  private expected = 0;
  private maxMs = 0;

  start(): void {
    this.maxMs = 0;
    this.expected = performance.now() + TICK_MS;
    this.timer = setInterval(() => {
      const now = performance.now();
      this.maxMs = Math.max(this.maxMs, now - this.expected);
      this.expected = now + TICK_MS;
    }, TICK_MS);
  }

  /** The longest the thread was held at a stretch. */
  stop(): number {
    clearInterval(this.timer);
    return round(this.maxMs);
  }
}

/** Writes a `.cpuprofile`, which VS Code and Chrome both open as a flame chart. */
export class Profiler {
  private readonly session = new Session();

  async start(): Promise<void> {
    this.session.connect();
    await this.session.post('Profiler.enable');
    await this.session.post('Profiler.setSamplingInterval', { interval: 200 });
    await this.session.post('Profiler.start');
  }

  async stop(path: string): Promise<void> {
    const { profile } = await this.session.post('Profiler.stop');
    writeFileSync(path, JSON.stringify(profile));
    this.session.disconnect();
  }
}

export const round = (value: number): number => Math.round(value * 10) / 10;

export function percentile(values: readonly number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return round(sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0);
}
