import { expect, test } from '@playwright/test';
import { ME_WITH_SHOP } from './support/mock-api';
import { mockSprint2 } from './support/sprint2';
import { publicPage } from './support/sprint3';
import { scriptSsr, ssrRequests, ssrToken } from './support/ssr';

/**
 * Sprint 9 (public status page CPU): the page renders with the lean public document (theme only), its one API call
 * goes through node:http instead of fetch, and the photo grid and the approve/decline fields are split out of the
 * initial bundle. What a customer sees must not change.
 */

test.use({ viewport: { width: 390, height: 844 } });

test('server render without JavaScript: status, quote, updates and photos from one API request', async ({ browser }) => {
  const token = ssrToken('s9ssr');
  await scriptSsr(token, 200, publicPage());
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  const res = await page.goto(`/s/${token}`);
  expect(res?.status()).toBe(200);
  expect(res?.headers()['content-security-policy']).toMatch(/script-src 'self' 'nonce-[^']+' 'strict-dynamic'/);
  await expect(page.getByRole('heading', { level: 1, name: 'Your Apple iPhone 13 repair' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Your quote' })).toBeVisible();
  await expect(page.getByText('The screen and the frame are both cracked.')).toBeVisible();
  // The lazily loaded photo grid is still part of the server render.
  await expect(page.getByRole('heading', { level: 2, name: 'Photos' })).toBeVisible();
  // The thumbnail is the lightbox trigger (role=button), with the photo's alt text as its name.
  await expect(page.getByRole('button', { name: 'Photo 1 of your device' })).toBeVisible();
  // Layout and page share one load: one API request per render.
  expect(await ssrRequests(token)).toHaveLength(1);
  await context.close();
});

test('an API answer that is not a status page loads the page from the browser, and a new render asks the API again', async ({ page }) => {
  const token = ssrToken('s9bad');
  await scriptSsr(token, 200, { unexpected: true });
  const api = await mockSprint2(page, { me: ME_WITH_SHOP });
  api.s3.publicPages[token] = publicPage();
  await page.goto(`/s/${token}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Your Apple iPhone 13 repair' })).toBeVisible();
  // Nothing is cached between renders: a revoked link (404 from the API) is a dead end on the very next load.
  await scriptSsr(token, 404, { code: 'PUBLIC_LINK_NOT_FOUND', message: 'This link is no longer valid.' });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'This link is no longer valid' })).toBeVisible();
  expect(await ssrRequests(token)).toHaveLength(1);
});

test('with JavaScript: the approve fields load on tap and the decision is sent', async ({ page }) => {
  const token = ssrToken('s9tap');
  await scriptSsr(token, 200, publicPage());
  const api = await mockSprint2(page, { me: ME_WITH_SHOP });
  api.s3.publicPages[token] = publicPage();
  await page.goto(`/s/${token}`);
  await page.getByRole('button', { name: 'Approve quote' }).click();
  const box = page.getByRole('checkbox', { name: /I approve this repair for/ });
  await expect(box).toBeVisible();
  await box.check();
  await page.getByRole('button', { name: 'Confirm approval' }).click();
  await expect(page.getByText('Thanks for approving.', { exact: false })).toBeVisible();
});
