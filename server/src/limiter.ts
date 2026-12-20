export interface LimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSeconds: number;
  windowMs: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

/** 单进程固定窗口限流器。max <= 0 表示关闭限流。 */
export class FixedWindowLimiter {
  private readonly buckets = new Map<string, Bucket>();
  readonly max: number;
  readonly windowMs: number;

  constructor(max: number, windowMs: number) {
    this.max = max;
    this.windowMs = windowMs;
  }

  hit(key: string, now: number = Date.now()): LimitResult {
    const resetAt = Math.floor(now / this.windowMs) * this.windowMs + this.windowMs;
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
    if (this.max <= 0) {
      return { allowed: true, limit: 0, remaining: 0, resetAt, retryAfterSeconds, windowMs: this.windowMs };
    }
    if (this.buckets.size > 5000) {
      for (const [bucketKey, bucket] of this.buckets) {
        if (bucket.resetAt <= now) this.buckets.delete(bucketKey);
      }
      if (this.buckets.size > 20000) this.buckets.clear();
    }
    let bucket = this.buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt };
      this.buckets.set(key, bucket);
    }
    if (bucket.count >= this.max) {
      return { allowed: false, limit: this.max, remaining: 0, resetAt: bucket.resetAt, retryAfterSeconds, windowMs: this.windowMs };
    }
    bucket.count += 1;
    return {
      allowed: true,
      limit: this.max,
      remaining: Math.max(0, this.max - bucket.count),
      resetAt: bucket.resetAt,
      retryAfterSeconds,
      windowMs: this.windowMs,
    };
  }
}
