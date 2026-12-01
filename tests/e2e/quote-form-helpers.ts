import { expect, type Page } from '@playwright/test'

/**
 * P5-T5 item 5: the quote form pre-selects nothing, so every flow through it answers the four
 * step 1 questions first. The values are fixed so the tests can read them back from the request.
 */
export const QUOTE_STEP1_ANSWERS = {
  projectType: 'commercial-office',
  projectStage: 'tender',
  service: 'electrical',
  projectLocation: 'riyadh',
} as const

export async function answerQuoteStep1(page: Page): Promise<void> {
  await page.locator('#quote-project-type').selectOption(QUOTE_STEP1_ANSWERS.projectType)
  await page.locator('#quote-project-stage').selectOption(QUOTE_STEP1_ANSWERS.projectStage)
  const chip = page.locator(`[data-service-chip="${QUOTE_STEP1_ANSWERS.service}"]`)
  if ((await chip.getAttribute('aria-pressed')) !== 'true') {
    await chip.click()
  }
  await expect(chip).toHaveAttribute('aria-pressed', 'true')
  await page.locator('#quote-project-location').selectOption(QUOTE_STEP1_ANSWERS.projectLocation)
}
