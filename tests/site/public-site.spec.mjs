import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const stable = JSON.parse(fs.readFileSync('CURRENT_STABLE.json', 'utf8'));
const siteBaseUrl = new URL(process.env.SITE_BASE_URL || 'http://127.0.0.1:4173/');
const expectedOrigin = siteBaseUrl.origin;
const expectedBasePath = siteBaseUrl.pathname.endsWith('/') ? siteBaseUrl.pathname : `${siteBaseUrl.pathname}/`;
const sourceUrl = 'https://github.com/SupraCraft/Bridge';
const allowedExternalUrls = new Set([
  sourceUrl,
  stable.qualification,
  ...Object.values(stable.artifacts).map(item => item.download_url),
]);
const routes = [
  '/',
  '/use/',
  '/compatibility/',
  '/releases/',
  `/releases/${stable.version}/`,
  '/accessibility/',
];

function routeUrl(route) {
  return new URL(route.replace(/^\/+/, ''), siteBaseUrl).toString();
}

function isInternalUrl(value) {
  const target = new URL(value, siteBaseUrl);
  return target.origin === expectedOrigin && target.pathname.startsWith(expectedBasePath);
}

function assertExpectedSite(page, label) {
  const current = new URL(page.url());
  expect(current.origin, `${label} must stay on the site origin under test`).toBe(expectedOrigin);
  expect(current.pathname.startsWith(expectedBasePath), `${label} must stay under the site base path ${expectedBasePath}`).toBe(true);
}

async function assertNoHorizontalOverflow(page, label) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `${label} must not overflow horizontally`).toBeLessThanOrEqual(1);
}

async function assertA11y(page, label) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22a', 'wcag22aa'])
    .analyze();
  expect(results.violations, `${label} axe violations: ${results.violations.map(v => v.id).join(', ')}`).toEqual([]);
}

async function assertOutlinkContract(page, label) {
  const navHrefs = await page.locator('nav[aria-label="Primary"] a[href]').evaluateAll(nodes => nodes.map(node => node.href));
  for (const href of navHrefs) {
    expect(isInternalUrl(href), `${label} primary navigation must remain internal: ${href}`).toBe(true);
  }

  const anchors = await page.locator('a[href]').evaluateAll(nodes => nodes.map(node => {
    const indicator = node.querySelector('.external-link-indicator');
    const note = node.querySelector('.sr-only');
    const rect = indicator?.getBoundingClientRect();
    const style = indicator ? getComputedStyle(indicator) : null;
    return {
      href: node.href,
      target: node.getAttribute('target') || '',
      rel: node.getAttribute('rel') || '',
      className: node.className,
      indicatorText: indicator?.textContent?.trim() || '',
      indicatorAriaHidden: indicator?.getAttribute('aria-hidden') || '',
      indicatorVisible: Boolean(indicator && rect && rect.width > 0 && rect.height > 0 && style?.display !== 'none' && style?.visibility !== 'hidden'),
      noteText: note?.textContent?.trim() || '',
    };
  }));

  const external = anchors.filter(anchor => !isInternalUrl(anchor.href));
  expect(external.length, `${label} should expose only explicit external handoffs`).toBeGreaterThan(0);

  for (const anchor of external) {
    expect(allowedExternalUrls.has(anchor.href), `${label} unexpected outlink: ${anchor.href}`).toBe(true);
    expect(anchor.className.split(/\s+/)).toContain('external-link');
    expect(anchor.target, `${label} external link must preserve the current site`).toBe('_blank');
    const rel = new Set(anchor.rel.split(/\s+/).filter(Boolean));
    expect(rel.has('noopener'), `${label} external link must use noopener`).toBe(true);
    expect(rel.has('noreferrer'), `${label} external link must use noreferrer`).toBe(true);
    expect(anchor.indicatorText, `${label} external link must show the visual indicator`).toBe('↗');
    expect(anchor.indicatorAriaHidden, `${label} visual indicator should not duplicate the assistive notification`).toBe('true');
    expect(anchor.indicatorVisible, `${label} visual indicator must be visibly rendered`).toBe(true);
    expect(anchor.noteText, `${label} external link must provide an accessible new-context notification`).toMatch(/opens in a new tab or window/i);
  }

  const sourceLinks = external.filter(anchor => anchor.href === sourceUrl);
  expect(sourceLinks, `${label} should contain exactly one secondary source outlink`).toHaveLength(1);
}

async function assertThemeControl(page, label) {
  const group = page.getByRole('group', { name: 'Theme' });
  await expect(group, `${label} theme group`).toHaveCount(1);
  await expect(page.locator('#theme-select'), `${label} enhanced select should be replaced`).toHaveCount(0);
  for (const name of ['System', 'Light', 'Dark']) {
    const radio = page.getByRole('radio', { name });
    await expect(radio, `${label} ${name} radio`).toHaveCount(1);
    const box = await radio.evaluate(node => {
      const rect = node.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    });
    expect(box.width, `${label} ${name} target width`).toBeGreaterThanOrEqual(44);
    expect(box.height, `${label} ${name} target height`).toBeGreaterThanOrEqual(44);
  }
}

for (const route of routes) {
  test(`${route} is a complete accessible user page`, async ({ page }, testInfo) => {
    const consoleErrors = [];
    const pageErrors = [];
    page.on('console', message => {
      if (message.type() === 'error') consoleErrors.push(message.text());
    });
    page.on('pageerror', error => pageErrors.push(String(error)));

    const response = await page.goto(routeUrl(route), { waitUntil: 'networkidle' });
    expect(response?.status()).toBeLessThan(400);
    assertExpectedSite(page, `${testInfo.project.name} ${route}`);
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.locator('h1')).toHaveCount(1);
    await expect(page.locator('nav[aria-label="Primary"]')).toHaveCount(1);
    await expect(page.locator('main#main-content')).toHaveCount(1);
    await expect(page.locator('footer')).toHaveCount(1);
    await expect(page.locator('.brand .brand-mark')).toHaveCount(1);
    await assertThemeControl(page, `${testInfo.project.name} ${route}`);
    await expect(page.locator('a.skip-link[href="#main-content"]')).toHaveCount(1);
    await expect(page.locator('[aria-current="page"]')).toHaveCount(1);
    await expect(page.locator('img:not([alt])')).toHaveCount(0);

    const headings = await page.locator('h1,h2,h3,h4,h5,h6').evaluateAll(nodes => nodes.map(n => Number(n.tagName.slice(1))));
    for (let index = 1; index < headings.length; index += 1) {
      expect(headings[index] - headings[index - 1], `heading jump on ${route}`).toBeLessThanOrEqual(1);
    }

    await assertNoHorizontalOverflow(page, `${testInfo.project.name} ${route}`);
    await assertOutlinkContract(page, `${testInfo.project.name} ${route}`);
    await assertA11y(page, `${testInfo.project.name} ${route} light/system`);

    await page.emulateMedia({ colorScheme: 'dark' });
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('data-effective-theme', 'dark');
    await assertOutlinkContract(page, `${testInfo.project.name} ${route} dark/system`);
    await assertA11y(page, `${testInfo.project.name} ${route} dark/system`);

    expect(pageErrors, `${route} page errors`).toEqual([]);
    expect(consoleErrors, `${route} console errors`).toEqual([]);
  });
}

test('primary Bridge user journeys stay on the friendly site', async ({ page }) => {
  await page.goto(routeUrl('/'));
  assertExpectedSite(page, 'homepage');

  await page.getByRole('link', { name: `Use Bridge ${stable.version}` }).click();
  assertExpectedSite(page, 'use journey');
  await expect(page).toHaveURL(/\/use\/$/);
  await expect(page.getByRole('heading', { level: 1 })).toContainText(`Use Bridge ${stable.version}`);
  if (stable.maven.available) {
    await expect(page.locator('pre code').first()).toContainText(stable.maven.group);
  } else {
    await expect(page.getByRole('heading', { name: 'Historical release assets' })).toBeVisible();
  }

  await page.getByRole('link', { name: 'Compatibility' }).first().click();
  assertExpectedSite(page, 'compatibility journey');
  await expect(page).toHaveURL(/\/compatibility\/$/);
  await expect(page.getByRole('table')).toBeVisible();

  await page.getByRole('link', { name: 'Releases' }).first().click();
  assertExpectedSite(page, 'releases journey');
  await expect(page).toHaveURL(/\/releases\/$/);
  await page.getByRole('link', { name: `Bridge ${stable.version}` }).click();
  assertExpectedSite(page, 'release detail journey');
  await expect(page).toHaveURL(new RegExp(`/releases/${stable.version.replaceAll('.', '\\.')}\/$`));

  const primaryArtifact = page.getByRole('link', { name: /^Download/ }).first();
  await expect(primaryArtifact).toHaveAttribute('href', stable.artifacts.bridge.download_url);
  await expect(primaryArtifact).toHaveAttribute('target', '_blank');
  expect(stable.artifacts.bridge.download_url).toContain('/releases/download/');
});

test('theme segmented radios support System, Light, Dark, persistence, keyboard, and focus tooltip', async ({ page }) => {
  await page.goto(routeUrl('/'));
  assertExpectedSite(page, 'theme test homepage');
  await page.evaluate(() => localStorage.removeItem('supracraft-theme'));
  await page.emulateMedia({ colorScheme: 'light' });
  await page.reload();

  await assertThemeControl(page, 'theme test');
  const system = page.getByRole('radio', { name: 'System' });
  const light = page.getByRole('radio', { name: 'Light' });
  const dark = page.getByRole('radio', { name: 'Dark' });
  await expect(system).toBeChecked();
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('data-effective-theme', 'light');

  await dark.check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(dark).toBeChecked();

  await light.check();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  await system.check();
  await expect(page.locator('html')).not.toHaveAttribute('data-theme', /.+/);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('data-effective-theme', 'dark');

  await page.emulateMedia({ colorScheme: 'light' });
  await system.focus();
  const systemOption = page.locator('.theme-option').filter({ has: system });
  await expect(systemOption.locator('.theme-tooltip')).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(light).toBeChecked();
  await page.keyboard.press('ArrowRight');
  await expect(dark).toBeChecked();
});

test('320px reflow keeps navigation and primary controls usable', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  for (const route of routes) {
    await page.goto(routeUrl(route), { waitUntil: 'networkidle' });
    assertExpectedSite(page, `320px ${route}`);
    await assertNoHorizontalOverflow(page, `320px ${route}`);
    await assertOutlinkContract(page, `320px ${route}`);
    await assertThemeControl(page, `320px ${route}`);
    const navLinks = page.locator('nav[aria-label="Primary"] a');
    for (let index = 0; index < await navLinks.count(); index += 1) {
      await expect(navLinks.nth(index)).toBeVisible();
    }
    const primaryControls = page.locator('nav[aria-label="Primary"] a, .theme-option, a.button');
    const boxes = await primaryControls.evaluateAll(nodes => nodes.map(node => {
      const rect = node.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }));
    for (const box of boxes) {
      expect(box.width).toBeGreaterThanOrEqual(24);
      expect(box.height).toBeGreaterThanOrEqual(24);
    }
  }
});

test('desktop keyboard users can skip directly to main content', async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith('desktop-'), 'keyboard tab-order check applies to desktop browser projects');
  await page.goto(routeUrl('/'));
  assertExpectedSite(page, `${testInfo.project.name} keyboard test`);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Tab');
  await expect(page.locator('.skip-link')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();
});

test('Maven XML copy distinguishes clipboard success from denial', async ({ page }) => {
  test.skip(stable.maven?.available === false, 'The stable release has download-only artifacts');
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async value => {
          if (window.denyBridgeCopy) throw new DOMException('Denied', 'NotAllowedError');
          window.copiedBridgeXml = value;
        },
      },
    });
  });
  await page.goto(routeUrl('/use/'));
  const button = page.getByRole('button', { name: 'Copy Maven XML' });
  const snippet = await page.locator('#maven-xml').textContent();
  await button.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#copy-maven-status')).toHaveText('Maven XML copied.');
  expect(await page.evaluate(() => window.copiedBridgeXml)).toBe(snippet);
  await expect(button).toBeFocused();
  await page.evaluate(() => { window.denyBridgeCopy = true; });
  await page.keyboard.press('Enter');
  await expect(page.locator('#copy-maven-status')).toContainText('copy it manually');
  await expect(page.locator('#maven-xml')).toBeVisible();
  expect(await page.locator('#maven-xml').textContent()).toBe(snippet);
  assertExpectedSite(page, 'Maven copy');
});

test('Maven authentication setup opens by keyboard without JavaScript', async ({ browser }) => {
  test.skip(stable.maven?.available === false, 'The stable release has download-only artifacts');
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 320, height: 844 } });
  try {
    const page = await context.newPage();
    await page.goto(routeUrl('/use/'));
    const help = page.locator('.package-auth');
    const summary = help.locator('summary');
    const settings = help.locator('pre code');
    await expect(settings).toBeHidden();
    await summary.focus();
    await page.keyboard.press('Space');
    await expect(settings).toBeVisible();
    await expect(settings).toContainText('<id>bridge-github</id>');
    await expect(settings).toContainText('${env.GITHUB_TOKEN}');
    await expect(help.getByText('HTTP 401 or 403', { exact: false })).toBeVisible();
    await expect(summary).toBeFocused();
    await assertNoHorizontalOverflow(page, 'Maven authentication setup');
  } finally {
    await context.close();
  }
});
