export interface Stamp {
  time: number;
  counter: number;
  host: string;
}

export function genesisStamp(host: string, startedAt: number): Stamp {
  return { time: -startedAt, counter: 0, host };
}

export function compareStamps(a: Stamp, b: Stamp): number {
  if (a.time !== b.time) return a.time < b.time ? -1 : 1;
  if (a.counter !== b.counter) return a.counter < b.counter ? -1 : 1;
  if (a.host === b.host) return 0;
  return a.host < b.host ? -1 : 1;
}

export class HybridClock {
  readonly host: string;
  private readonly now: () => number;
  private time: number;
  private counter: number;

  constructor(host: string, last: { time: number; counter: number } | null, now: () => number = Date.now) {
    this.host = host;
    this.now = now;
    this.time = last?.time ?? 0;
    this.counter = last?.counter ?? 0;
  }

  tick(): Stamp {
    const wall = this.now();
    if (wall > this.time) {
      this.time = wall;
      this.counter = 0;
    } else {
      this.counter += 1;
    }
    return { time: this.time, counter: this.counter, host: this.host };
  }

  observe(remote: Stamp): void {
    const wall = this.now();
    const time = Math.max(wall, this.time, remote.time);
    if (time === this.time && time === remote.time) this.counter = Math.max(this.counter, remote.counter) + 1;
    else if (time === this.time) this.counter += 1;
    else if (time === remote.time) this.counter = remote.counter + 1;
    else this.counter = 0;
    this.time = time;
  }

  last(): { time: number; counter: number } {
    return { time: this.time, counter: this.counter };
  }
}
