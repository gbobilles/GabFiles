import { test, expect } from '@playwright/test';
import { LoginPage } from '../../pages/login.page';

test.describe('login', () => {
  test('lets a user log in with valid credentials', async ({ page }) => {
    const loginPage = new LoginPage(page);
    await loginPage.open();
    await loginPage.login('user@example.com', 'correct-password');

    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  });
});
