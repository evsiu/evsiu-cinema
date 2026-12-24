// A setting with more than two choices opens a list (components/PickRow.tsx); an On / Off one switches in place.
import { expect, type FrameLocator, type Frame, type Page } from '@playwright/test';

/** open the setting's list, press the choice named `label`, and check that the row now shows it */
export async function pickSetting(page: Page | Frame | FrameLocator, key: string, label: string): Promise<void> {
  const row = page.getByTestId(`setting-${key}`);
  await row.click();
  await page.getByTestId(`pick-${key}`).getByRole('radio', { name: label, exact: true }).click();
  await expect(page.getByTestId(`pick-${key}`)).toHaveCount(0);
  await expect(row).toContainText(label);
}
