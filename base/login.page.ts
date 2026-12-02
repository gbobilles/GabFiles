import { Locator, Page, expect } from '@playwright/test';
import { BasePage } from './base.page';

export class LoginPage extends BasePage {
  readonly emailInput: Locator;
  readonly passwordInput: Locator;
  readonly submitButton: Locator;
  readonly cookieBanner: Locator;

  constructor(page: Page) {
    super(page);
    this.emailInput = page.getByLabel('Email');
    this.passwordInput = page.getByLabel('Password');
    this.submitButton = page.getByRole('button', { name: 'Log in' });
    this.cookieBanner = page.getByRole('button', { name: 'Accept cookies' });
  }

  async open() {
    await this.goto('/login');
  }

  async login(email: string, password: string) {
    await this.fill(this.emailInput, email);
    await this.fill(this.passwordInput, password);

    await this.click(this.submitButton, {
      attempts: 4,
      // Only treat the click as done once we've actually left the login page
      verify: () => expect(this.page).not.toHaveURL(/\/login/, { timeout: 5_000 }),
      // If something (e.g. a cookie banner) blocked the click, clear it before retrying
      beforeRetry: async () => {
        if (await this.cookieBanner.isVisible()) await this.cookieBanner.click();
      },
    });
  }
}
