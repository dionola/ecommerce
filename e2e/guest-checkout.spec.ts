import { expect, test } from '@playwright/test'

test('guest can browse, add to cart, check out and pay with the mock provider', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { name: /the art of living well/i })).toBeVisible()

  await page.getByRole('button', { name: 'ADD TO CART' }).first().click()
  await expect(page.getByText('Added to cart')).toBeVisible()
  await page.getByRole('button', { name: 'Open bag' }).click()
  await expect(page.getByRole('heading', { name: 'Your Bag' })).toBeVisible()

  await page.getByRole('button', { name: 'CHECKOUT' }).click()
  await expect(page).toHaveURL(/\/checkout/)

  await page.locator('#checkout-email').fill('e2e@example.com')
  await page.locator('#recipient').fill('E2E Customer')
  await page.locator('#phone').fill('09171234567')
  await page.locator('#street').fill('123 Test Street')

  const selects = page.locator('form select')
  await selects.nth(0).selectOption({ label: 'National Capital Region' })
  await expect(selects.nth(1).locator('option')).toHaveCount(18)
  await selects.nth(1).selectOption({ label: 'City of Makati' })
  await expect(selects.nth(2).locator('option')).not.toHaveCount(1)
  await selects.nth(2).selectOption({ label: 'Poblacion' })

  await page.locator('form input[type="checkbox"]').first().check()
  await page.getByRole('button', { name: 'CONTINUE TO PAYMENT' }).click()

  await expect(page).toHaveURL(/\/checkout\/return/)
  await expect(page.getByText('WAITING FOR PAYMENT')).toBeVisible()
  await page.getByRole('button', { name: 'PAY WITH GCASH (MOCK)' }).click()
  await expect(page.getByText('ORDER CONFIRMED')).toBeVisible()
  await expect(page.getByText('Download PDF receipt')).toBeVisible()
})
