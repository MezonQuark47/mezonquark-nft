// How much one caller may ask for in a stretch of time. Counted in memory, so
// a restart starts over and two API processes count separately.

const MAX_CALLERS = 50_000

export class Allowance {
  private readonly max: number
  private readonly windowMs: number
  private readonly now: () => number
  private readonly used = new Map<string, { since: number; amount: number }>()

  constructor(max: number, windowMs: number, now: () => number = Date.now) {
    this.max = max
    this.windowMs = windowMs
    this.now = now
  }

  /** Books `amount` for a caller. Answers 0, or the seconds to wait when it does not fit; then nothing is booked. */
  take(caller: string, amount = 1): number {
    const t = this.now()
    let u = this.used.get(caller)
    if (!u || t - u.since >= this.windowMs) {
      if (this.used.size >= MAX_CALLERS) this.forgetOld(t)
      u = { since: t, amount: 0 }
      this.used.set(caller, u)
    }
    if (u.amount + amount > this.max) return Math.max(1, Math.ceil((u.since + this.windowMs - t) / 1000))
    u.amount += amount
    return 0
  }

  private forgetOld(t: number) {
    for (const [caller, u] of this.used) if (t - u.since >= this.windowMs) this.used.delete(caller)
    // Still full: somebody is making up callers. Starting over costs the least.
    if (this.used.size >= MAX_CALLERS) this.used.clear()
  }
}
