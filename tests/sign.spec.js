import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const TOKEN = 'ab'.repeat(32);
const PDF = readFileSync(new URL('./fixtures/sample-contract.pdf', import.meta.url));
const API = '**/functions/v1/costco-signoff-sign*';
const BALANCE = "Installation COD: $5,102.23";
const ZERO = "Installation COD: $0.00";

function pending(balance = 5102.23, header = 'Victoria Norman') {
  return {
    status: 'pending',
    form_type: 'victoria_norman',
    header,
    customer_name: 'Sample Customer',
    balance_amount: balance,
    installation_pdf: PDF.toString('base64'),
    review_hash: 'd'.repeat(64),
  };
}

async function mockApi(page, options = {}) {
  const posts = [];
  const getStatus = options.getStatus == null ? 200 : options.getStatus;
  const getBody = options.getBody === undefined ? pending() : options.getBody;
  const postStatus = options.postStatus == null ? 200 : options.postStatus;
  const postBody = options.postBody || { status: 'signed', signed_at: '2026-12-10T18:04:00Z' };
  await page.route(API, async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      posts.push(request.postDataJSON());
      await route.fulfill({
        status: postStatus,
        contentType: 'application/json',
        body: JSON.stringify(postBody),
      });
      return;
    }
    await route.fulfill({
      status: getStatus,
      contentType: 'application/json',
      body: JSON.stringify(getBody),
    });
  });
  return posts;
}

async function openSign(page, token = TOKEN) {
  await page.goto('/?t=' + token);
}

async function drawSignature(page, enableSelector) {
  const canvas = page.locator('#signature');
  await canvas.scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const pad = document.getElementById('signature');
    const bar = document.querySelector('.sign-bar');
    const barHeight = bar ? bar.getBoundingClientRect().height : 0;
    const rect = pad.getBoundingClientRect();
    const overflow = rect.bottom - (window.innerHeight - barHeight - 12);
    if (overflow > 0) window.scrollBy(0, overflow);
  });
  const box = await canvas.boundingBox();
  if (!box) throw new Error('signature pad has no box');
  const start = { x: box.x + box.width * 0.22, y: box.y + box.height * 0.58 };
  const mid = { x: box.x + box.width * 0.48, y: box.y + box.height * 0.36 };
  const end = { x: box.x + box.width * 0.74, y: box.y + box.height * 0.62 };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(mid.x, mid.y, { steps: 8 });
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
  const button = page.locator(enableSelector);
  if (await button.isEnabled()) return;
  await canvas.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const fire = (type, x, y, buttons) => {
      el.dispatchEvent(new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + x,
        clientY: rect.top + y,
        pointerId: 1,
        pointerType: 'pen',
        isPrimary: true,
        button: 0,
        buttons,
      }));
    };
    fire('pointerdown', rect.width * 0.25, rect.height * 0.55, 1);
    fire('pointermove', rect.width * 0.7, rect.height * 0.4, 1);
    fire('pointerup', rect.width * 0.7, rect.height * 0.4, 0);
  });
  await expect(button).toBeEnabled();
}

test('renders the installation acceptance page, shows the balance twice, and submits one signature', async ({ page }, testInfo) => {
  const posts = await mockApi(page);
  await openSign(page);
  await expect(page).toHaveTitle('Victoria Norman · MTS Installations');
  await expect(page.getByRole('heading', { name: 'Sample Customer' })).toBeVisible();
  await expect(page.locator('.vn-kicker')).toHaveText('Victoria Norman');
  await expect(page.getByText('Costco sign-off')).toHaveCount(0);
  await expect(page.locator('#balance-top')).toHaveText(BALANCE);
  await expect(page.locator('#balance-bar')).toHaveText(BALANCE);
  const pdf = page.locator('#vn-pdf canvas');
  await expect(pdf).toHaveCount(1);
  const metrics = await pdf.evaluate((el) => {
    const pixels = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
    let ink = 0;
    for (let i = 0; i < pixels.length; i += 16) {
      if (pixels[i] < 245 || pixels[i + 1] < 245 || pixels[i + 2] < 245) ink += 1;
    }
    return { width: el.width, height: el.height, ink };
  });
  expect(metrics.width / metrics.height).toBeCloseTo(612 / 792, 2);
  expect(metrics.ink).toBeGreaterThan(20);
  const topBox = await page.locator('#balance-top').boundingBox();
  const pdfBox = await pdf.boundingBox();
  expect(topBox.y + topBox.height).toBeLessThanOrEqual(pdfBox.y + 1);
  const barBox = await page.locator('#balance-bar').boundingBox();
  const signBox = await page.locator('#open-sign').boundingBox();
  const overlap = Math.min(barBox.y + barBox.height, signBox.y + signBox.height) - Math.max(barBox.y, signBox.y);
  expect(overlap).toBeGreaterThan(12);
  expect(barBox.x + barBox.width).toBeLessThanOrEqual(signBox.x + 4);
  await expect(page.getByRole('heading', { name: 'Customer signature' })).toBeVisible();
  await expect(page.getByText(/initials/i)).toHaveCount(0);
  await expect(page.getByText(/countersign/i)).toHaveCount(0);
  await expect(page.locator('#signature')).toHaveCount(1);
  await page.screenshot({ path: 'test-results/screens/vn-' + testInfo.project.name + '-pending.png' });

  await drawSignature(page, '#open-sign');
  await page.locator('#clear-signature').click();
  await expect(page.locator('#open-sign')).toBeDisabled();
  await drawSignature(page, '#open-sign');
  if (testInfo.project.name !== 'desktop') {
    await page.screenshot({ path: 'test-results/screens/vn-' + testInfo.project.name + '-signature.png' });
  }
  await page.locator('#open-sign').click();
  await expect(page.getByRole('heading', { name: 'Signed, thank you' })).toBeVisible();
  expect(posts).toHaveLength(1);
  expect(posts[0].token).toBe(TOKEN);
  expect(posts[0].review_hash).toBe('d'.repeat(64));
  expect(Object.keys(posts[0]).sort()).toEqual(['review_hash', 'signature', 'token']);
  expect(posts[0].signature).toMatch(/^data:image\/png;base64,/);
  const png = Buffer.from(posts[0].signature.split(',')[1], 'base64');
  expect(png[0]).toBe(0x89);
  expect(png[1]).toBe(0x50);
  if (testInfo.project.name !== 'pixel-7') {
    await page.screenshot({ path: 'test-results/screens/vn-' + testInfo.project.name + '-signed.png' });
  }
});

test('shows a zero balance twice', async ({ page }, testInfo) => {
  await mockApi(page, { getBody: pending(0) });
  await openSign(page);
  await expect(page.locator('#balance-top')).toHaveText(ZERO);
  await expect(page.locator('#balance-bar')).toHaveText(ZERO);
  await expect(page.locator('#vn-pdf canvas')).toHaveCount(1);
  if (testInfo.project.name === 'desktop') {
    await page.screenshot({ path: 'test-results/screens/vn-desktop-zero-balance.png' });
  }
});

test('uses the header from the response', async ({ page }) => {
  await mockApi(page, { getBody: pending(12.5, 'Victoria Norman Installation') });
  await openSign(page);
  await expect(page.locator('.vn-kicker')).toHaveText('Victoria Norman Installation');
  await expect(page).toHaveTitle('Victoria Norman Installation · MTS Installations');
  await expect(page.getByText('Costco sign-off')).toHaveCount(0);
  await expect(page.locator('#balance-top')).toHaveText("Installation COD: $12.50");
});

const loadErrors = [
  { name: 'flag off', status: 403, body: { error: 'flag_off' }, heading: 'Signing is turned off' },
  { name: 'invalid', status: 404, body: { error: 'invalid' }, heading: "This link isn't valid" },
  { name: 'expired', status: 410, body: { error: 'expired', status: 'expired' }, heading: 'This link has expired' },
  { name: 'already signed', status: 409, body: { error: 'already_signed', status: 'signed', signed_at: '2026-12-01T17:00:00Z' }, heading: 'Already signed' },
  { name: 'processing', status: 423, body: { status: 'processing' }, heading: 'Your signature is being checked' },
  { name: 'contract unavailable', status: 422, body: { error: 'contract_unavailable' }, heading: "The installation form isn't available" },
];

for (const item of loadErrors) {
  test('load error: ' + item.name, async ({ page }, testInfo) => {
    await mockApi(page, { getStatus: item.status, getBody: item.body });
    await openSign(page);
    await expect(page.getByRole('heading', { level: 1, name: item.heading })).toBeVisible();
    await expect(page.locator('#open-sign')).toHaveCount(0);
    if (testInfo.project.name === 'desktop') {
      await page.screenshot({
        path: 'test-results/screens/vn-desktop-' + item.name.replace(/\s+/g, '-') + '.png',
      });
    }
    if (testInfo.project.name === 'iphone-13' && item.status === 403) {
      await page.screenshot({ path: 'test-results/screens/vn-iphone-13-flag-off.png' });
    }
  });
}

test('a bad signature can be corrected', async ({ page }, testInfo) => {
  const posts = await mockApi(page, { postStatus: 400, postBody: { error: 'invalid_signature' } });
  await openSign(page);
  await expect(page.locator('#vn-pdf canvas')).toHaveCount(1);
  await drawSignature(page, '#open-sign');
  await page.locator('#open-sign').click();
  await expect(page.getByText('That signature could not be read. Clear it and sign again.')).toBeVisible();
  expect(posts).toHaveLength(1);
  await expect(page.locator('#open-sign')).toBeEnabled();
  if (testInfo.project.name === 'desktop') {
    await page.screenshot({ path: 'test-results/screens/vn-desktop-bad-signature.png' });
  }
});

test('an oversized signature is refused', async ({ page }) => {
  await mockApi(page, { postStatus: 413, postBody: { error: 'signature_too_large' } });
  await openSign(page);
  await expect(page.locator('#vn-pdf canvas')).toHaveCount(1);
  await drawSignature(page, '#open-sign');
  await page.locator('#open-sign').click();
  await expect(page.getByText('That signature is too large to send. Clear it and sign again.')).toBeVisible();
});

test('posting after the link expired shows the expired state', async ({ page }) => {
  await mockApi(page, { postStatus: 410, postBody: { error: 'expired', status: 'expired' } });
  await openSign(page);
  await expect(page.locator('#vn-pdf canvas')).toHaveCount(1);
  await drawSignature(page, '#open-sign');
  await page.locator('#open-sign').click();
  await expect(page.getByRole('heading', { name: 'This link has expired' })).toBeVisible();
});

test('posting a second time shows already signed', async ({ page }) => {
  await mockApi(page, {
    postStatus: 409,
    postBody: { error: 'already_signed', status: 'signed', signed_at: '2026-12-10T18:04:00Z' },
  });
  await openSign(page);
  await expect(page.locator('#vn-pdf canvas')).toHaveCount(1);
  await drawSignature(page, '#open-sign');
  await page.locator('#open-sign').click();
  await expect(page.getByRole('heading', { name: 'Already signed' })).toBeVisible();
});

test('a reserved signature shows confirmation pending', async ({ page }) => {
  await mockApi(page, { postStatus: 423, postBody: { status: 'processing', error: 'processing' } });
  await openSign(page);
  await expect(page.locator('#vn-pdf canvas')).toHaveCount(1);
  await drawSignature(page, '#open-sign');
  await page.locator('#open-sign').click();
  await expect(page.getByRole('heading', { name: 'Your signature is being checked' })).toBeVisible();
});

test('turning the flag off during submit explains that signing is off', async ({ page }) => {
  await mockApi(page, { postStatus: 403, postBody: { error: 'flag_off' } });
  await openSign(page);
  await expect(page.locator('#vn-pdf canvas')).toHaveCount(1);
  await drawSignature(page, '#open-sign');
  await page.locator('#open-sign').click();
  await expect(page.getByRole('heading', { name: 'Signing is turned off' })).toBeVisible();
});

test('a missing contract on submit explains that the contract is unavailable', async ({ page }) => {
  await mockApi(page, { postStatus: 422, postBody: { error: 'contract_unavailable' } });
  await openSign(page);
  await expect(page.locator('#vn-pdf canvas')).toHaveCount(1);
  await drawSignature(page, '#open-sign');
  await page.locator('#open-sign').click();
  await expect(page.getByRole('heading', { name: "The installation form isn't available" })).toBeVisible();
});

test('the Costco form still uses its own title and one signature for both pages', async ({ page }, testInfo) => {
  const posts = [];
  const png = readFileSync(new URL('./fixtures/costco-page.png', import.meta.url));
  await page.route(API, async (route) => {
    const request = route.request();
    if (request.method() === 'POST') {
      posts.push(request.postDataJSON());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ status: 'signed', signed_at: '2026-12-10T18:04:00Z' }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        status: 'pending',
        form_type: 'costco',
        pages: [
          { page: 1, image_url: 'https://forms.test/p1.png', width: 612, height: 792, overlays: [] },
          {
            page: 2,
            image_url: 'https://forms.test/p2.png',
            width: 612,
            height: 792,
            overlays: [{ key: 'signature', label: 'Member signature', x: 40, y: 700, w: 220, h: 48, fill_at_signing: true }],
          },
        ],
      }),
    });
  });
  await page.route('https://forms.test/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'image/png', body: png });
  });
  await openSign(page);
  await expect(page).toHaveTitle('Costco sign-off · MTS Installations');
  await expect(page.getByRole('heading', { name: 'Costco sign-off' })).toBeAttached();
  await expect(page.locator('.page-image')).toHaveCount(2);
  await expect(page.locator('#vn-pdf')).toHaveCount(0);
  await expect(page.getByText(BALANCE)).toHaveCount(0);
  if (testInfo.project.name === 'desktop') {
    await page.screenshot({ path: 'test-results/screens/costco-desktop-pending.png' });
  }
  await page.locator('#open-sign').click();
  await expect(page.getByRole('heading', { name: 'Sign both pages' })).toBeVisible();
  await drawSignature(page, '#submit-signature');
  await page.locator('#submit-signature').click();
  await expect(page.getByRole('heading', { name: 'Signed, thank you' })).toBeVisible();
  expect(posts).toHaveLength(1);
  expect(posts[0].token).toBe(TOKEN);
  expect(posts[0].signature).toMatch(/^data:image\/png;base64,/);
  expect(posts[0].initials).toBeUndefined();
});

test('an unknown form still says it is not supported', async ({ page }) => {
  await mockApi(page, { getBody: { status: 'pending', form_type: 'other_form' } });
  await openSign(page);
  await expect(page.getByRole('heading', { name: "This form isn't available" })).toBeVisible();
  await expect(page.getByText('other_form')).toBeVisible();
});

test('never opens a legacy quote URL in place of the installation sheet', async ({ page }) => {
  await mockApi(page, {getBody: {...pending(), installation_pdf: null, contract_pdf_url:'https://example.test/quote.pdf'}});
  await openSign(page);
  await expect(page.getByText("The installation form isn't available")).toBeVisible();
  await expect(page.locator('#signature')).toHaveCount(0);
});

test('changed sheet requires a fresh review', async ({ page }) => {
  await mockApi(page, {postStatus:412, postBody:{error:'review_changed'}});
  await openSign(page);
  await drawSignature(page, '#open-sign');
  await page.locator('#open-sign').click();
  await expect(page.getByText(/installation details changed/)).toBeVisible();
  await expect(page.locator('#signature')).toHaveCount(0);
});

test('a phone without a PDF worker can open the same sheet in its viewer before signing', async ({page}) => {
  await mockApi(page);
  await page.route('**/vendor/pdfjs/pdf.min.mjs', route => route.abort());
  await openSign(page);
  await expect(page.getByText(/Open the PDF and review/)).toBeVisible();
  await expect(page.locator('#signature')).toBeHidden();
  const link = page.getByRole('link', {name: 'View full-size PDF'});
  expect(await link.evaluate(async a => (await (await fetch(a.href)).arrayBuffer()).byteLength)).toBe(PDF.length);
  await link.click();
  await expect(page.locator('#signature')).toBeVisible();
});
