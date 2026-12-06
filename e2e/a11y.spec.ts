import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const pages = [
  { name: 'home', path: '/' },
  { name: 'product', path: '/product/wool-blend-throw-38' },
  { name: 'checkout', path: '/checkout' },
  { name: 'about', path: '/about' },
  { name: 'not-found', path: '/this-page-does-not-exist' },
]

for (const pageUnderTest of pages) {
  test(`axe: ${pageUnderTest.name} has no serious or critical violations`, async ({ page }) => {
    await page.goto(pageUnderTest.path)
    await page.waitForLoadState('domcontentloaded')
    await expect(page.locator('body')).toBeVisible()

    const results = await new AxeBuilder({ page })
      .exclude('[aria-hidden="true"]')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    const blocking = results.violations.filter(
      (violation) => violation.impact === 'serious' || violation.impact === 'critical',
    )

    expect(
      blocking.map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        help: violation.help,
        nodes: violation.nodes.map((node) => node.target),
      })),
    ).toEqual([])
  })
}
