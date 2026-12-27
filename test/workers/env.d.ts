/// <reference types="@cloudflare/vitest-plugin/types" />
import type { ApprovalsNamespace } from '../../src/policy/approvals';
import type { RateLimiterNamespace } from '../../src/policy/ratelimit';

declare global {
  namespace Cloudflare {
    interface Env {
      APPROVALS: ApprovalsNamespace;
      RATE_LIMITER: RateLimiterNamespace;
      DB: D1Database;
      TEST_MIGRATIONS: import('cloudflare:test').D1Migration[];
    }
  }
}
