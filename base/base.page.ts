import { Locator, Page } from '@playwright/test';

/** Settings that control how an action is retried. */
export interface RetryOptions {
  /** Total attempts, including the first one. Default: 3 */
  attempts?: number;
  /** Timeout for a single attempt in ms. Keep it short so retries actually happen. Default: 5000 */
  timeout?: number;
  /** Wait before the first retry in ms; doubles after each failure. Default: 500 */
  delay?: number;
  /** Upper bound for the backoff delay in ms. Default: 3000 */
  maxDelay?: number;
  /**
   * Optional post-condition. The action only counts as successful when this resolves.
   * Useful when a click "succeeds" but the app ignored it (e.g. the button wasn't hydrated yet).
   */
  verify?: () => Promise<void>;
  /** Optional hook run before each retry, e.g. close a toast/overlay that intercepted the click. */
  beforeRetry?: (attempt: number, error: Error) => Promise<void>;
}

type Target = string | Locator;

/** Errors where retrying is pointless; fail fast instead. */
const NON_RETRYABLE = [
  'Target page, context or browser has been closed',
  'Target closed',
  'strict mode violation', // locator matched multiple elements: a test bug, not flakiness
];

export abstract class BasePage {
  protected readonly defaultRetry: Required<Omit<RetryOptions, 'verify' | 'beforeRetry'>> = {
    attempts: 3,
    timeout: 5_000,
    delay: 500,
    maxDelay: 3_000,
  };

  constructor(protected readonly page: Page) {}

  // ---------------------------------------------------------------------------
  // Core retry engine
  // ---------------------------------------------------------------------------

  /**
   * Runs `action` with retries and exponential backoff.
   * Each attempt gets its own `timeout`; the action receives it so it can pass it to Playwright.
   */
  protected async withRetry<T>(
    description: string,
    action: (timeout: number) => Promise<T>,
    options: RetryOptions = {},
  ): Promise<T> {
    const { attempts, timeout, delay, maxDelay } = { ...this.defaultRetry, ...options };
    let lastError: Error | undefined;
    let wait = delay;

    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        const result = await action(timeout);
        if (options.verify) await options.verify();
        if (attempt > 1) console.log(`[retry] "${description}" succeeded on attempt ${attempt}/${attempts}`);
        return result;
      } catch (err) {
        lastError = err as Error;
        if (this.isNonRetryable(lastError) || attempt === attempts) break;

        console.warn(
          `[retry] "${description}" failed (attempt ${attempt}/${attempts}): ${this.firstLine(lastError)}. Retrying in ${wait}ms`,
        );
        if (options.beforeRetry) await options.beforeRetry(attempt, lastError).catch(() => {});
        await this.page.waitForTimeout(wait);
        wait = Math.min(wait * 2, maxDelay);
      }
    }

    throw new Error(
      `"${description}" failed after ${attempts} attempt(s): ${lastError?.message ?? 'unknown error'}`,
      { cause: lastError },
    );
  }

  // ---------------------------------------------------------------------------
  // Retryable actions
  // ---------------------------------------------------------------------------

  async click(target: Target, options: RetryOptions & Parameters<Locator['click']>[0] = {}) {
    const { retry, action } = this.split(options);
    const locator = this.resolve(target);
    await this.withRetry(`click ${locator}`, (timeout) => locator.click({ ...action, timeout }), retry);
  }

  async dblclick(target: Target, options: RetryOptions & Parameters<Locator['dblclick']>[0] = {}) {
    const { retry, action } = this.split(options);
    const locator = this.resolve(target);
    await this.withRetry(`dblclick ${locator}`, (timeout) => locator.dblclick({ ...action, timeout }), retry);
  }

  async hover(target: Target, options: RetryOptions & Parameters<Locator['hover']>[0] = {}) {
    const { retry, action } = this.split(options);
    const locator = this.resolve(target);
    await this.withRetry(`hover ${locator}`, (timeout) => locator.hover({ ...action, timeout }), retry);
  }

  /** Fills and verifies the value actually stuck (guards against inputs re-rendered mid-typing). */
  async fill(target: Target, value: string, options: RetryOptions & Parameters<Locator['fill']>[1] = {}) {
    const { retry, action } = this.split(options);
    const locator = this.resolve(target);
    await this.withRetry(
      `fill ${locator}`,
      async (timeout) => {
        await locator.fill(value, { ...action, timeout });
        const actual = await locator.inputValue({ timeout });
        if (actual !== value) throw new Error(`Expected value "${value}" but input has "${actual}"`);
      },
      retry,
    );
  }

  async check(target: Target, options: RetryOptions & Parameters<Locator['check']>[0] = {}) {
    const { retry, action } = this.split(options);
    const locator = this.resolve(target);
    await this.withRetry(`check ${locator}`, (timeout) => locator.check({ ...action, timeout }), retry);
  }

  async uncheck(target: Target, options: RetryOptions & Parameters<Locator['uncheck']>[0] = {}) {
    const { retry, action } = this.split(options);
    const locator = this.resolve(target);
    await this.withRetry(`uncheck ${locator}`, (timeout) => locator.uncheck({ ...action, timeout }), retry);
  }

  async selectOption(
    target: Target,
    values: Parameters<Locator['selectOption']>[0],
    options: RetryOptions & Parameters<Locator['selectOption']>[1] = {},
  ) {
    const { retry, action } = this.split(options);
    const locator = this.resolve(target);
    return this.withRetry(
      `selectOption ${locator}`,
      (timeout) => locator.selectOption(values, { ...action, timeout }),
      retry,
    );
  }

  async press(target: Target, key: string, options: RetryOptions & Parameters<Locator['press']>[1] = {}) {
    const { retry, action } = this.split(options);
    const locator = this.resolve(target);
    await this.withRetry(`press "${key}" on ${locator}`, (timeout) => locator.press(key, { ...action, timeout }), retry);
  }

  async getText(target: Target, options: RetryOptions = {}): Promise<string> {
    const locator = this.resolve(target);
    return this.withRetry(`getText ${locator}`, async (timeout) => (await locator.innerText({ timeout })).trim(), options);
  }

  async waitForVisible(target: Target, options: RetryOptions = {}) {
    const locator = this.resolve(target);
    await this.withRetry(`waitForVisible ${locator}`, (timeout) => locator.waitFor({ state: 'visible', timeout }), options);
  }

  /** Navigates with retries; useful for slow or occasionally failing test environments. */
  async goto(url: string, options: RetryOptions & Parameters<Page['goto']>[1] = {}) {
    const { retry, action } = this.split(options);
    return this.withRetry(
      `goto ${url}`,
      (timeout) => this.page.goto(url, { ...action, timeout }),
      { timeout: 30_000, ...retry },
    );
  }

  // ---------------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------------

  protected resolve(target: Target): Locator {
    return typeof target === 'string' ? this.page.locator(target) : target;
  }

  /** Separates retry settings from the options passed straight to Playwright. */
  private split<T extends RetryOptions>(options: T) {
    const { attempts, timeout, delay, maxDelay, verify, beforeRetry, ...action } = options;
    const retry: RetryOptions = { attempts, timeout, delay, maxDelay, verify, beforeRetry };
    (Object.keys(retry) as (keyof RetryOptions)[]).forEach((k) => retry[k] === undefined && delete retry[k]);
    return { retry, action };
  }

  private isNonRetryable(error: Error): boolean {
    return NON_RETRYABLE.some((msg) => error.message?.includes(msg));
  }

  private firstLine(error: Error): string {
    return (error.message ?? String(error)).split('\n')[0].replace(/\.+$/, '');
  }
}
