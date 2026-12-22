// Test mode devices and their waiting commands (shared/testmode.ts). In memory only: a restart ends every test mode.
import { TEST_MODE_MAX_MIN, type TestCommand } from '../../shared/testmode';

export interface TestDevice { id: string; name: string; profile: string; until: number; queue: TestCommand[] }

export class TestModes {
  private readonly devices = new Map<string, TestDevice>();
  constructor(private readonly now: () => number = Date.now) {}

  private sweep(): void {
    const t = this.now();
    for (const [k, d] of this.devices) if (d.until <= t) this.devices.delete(k);
  }

  /** the device itself switches it on (or off with minutes 0); never longer than an hour */
  arm(id: string, name: string, profile: string, minutes: number): TestDevice | null {
    this.sweep();
    const m = Math.min(Math.max(0, Math.floor(minutes)), TEST_MODE_MAX_MIN);
    if (m === 0) {
      this.devices.delete(id);
      return null;
    }
    const d: TestDevice = { id, name: name.slice(0, 60), profile, until: this.now() + m * 60_000, queue: this.devices.get(id)?.queue ?? [] };
    this.devices.set(id, d);
    return d;
  }

  /** the device asks: its next command, or nothing; null = not in test mode (the app turns its banner off) */
  next(id: string): { cmd?: TestCommand; until: number } | null {
    this.sweep();
    const d = this.devices.get(id);
    if (!d) return null;
    const cmd = d.queue.shift();
    return { ...(cmd ? { cmd } : {}), until: d.until };
  }

  /** an admin sends one; refused unless the device is in test mode right now */
  send(id: string, cmd: TestCommand): boolean {
    this.sweep();
    const d = this.devices.get(id);
    if (!d) return false;
    if (d.queue.length >= 5) d.queue.shift();
    d.queue.push(cmd);
    return true;
  }

  list(): { id: string; name: string; profile: string; until: number; waiting: number }[] {
    this.sweep();
    return [...this.devices.values()].map((d) => ({ id: d.id, name: d.name, profile: d.profile, until: d.until, waiting: d.queue.length }));
  }
}
