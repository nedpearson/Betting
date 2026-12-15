import { expect, type Page } from '@playwright/test';

export function primaryNavigation(page: Page, isMobile: boolean) {
  return page.getByRole('navigation', {
    name: isMobile ? 'Mobile navigation' : 'Main navigation', exact: true,
  });
}

export async function openPrimary(page: Page, isMobile: boolean, name: 'Find bets' | 'My bets' | 'Saved') {
  // Counts can precede or follow the label without becoming part of its contract.
  await primaryNavigation(page, isMobile).getByRole('button', {
    name: new RegExp(`(?:^|\\s)${name}(?:\\s|$)`),
  }).click();
}

export async function openMoreSection(page: Page, isMobile: boolean, name: string) {
  await primaryNavigation(page, isMobile).getByRole('button', { name: 'More', exact: true }).click();
  const more = page.getByRole('dialog', { name: 'More', exact: true });
  await expect(more).toBeVisible();
  await more.getByRole('button', { name: new RegExp(`^${name}(?:\\s|$)`) }).click();
  await expect(more).toHaveCount(0);
}
