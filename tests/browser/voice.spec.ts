import { expect, test, type Page } from '@playwright/test';
import { call, enterAsGuest } from './helpers.ts';

/** A browser whose microphone hears the given sentences, one each time it is switched on, and whose voice is written down. */
async function withVoice(page: Page, sentences: (string | null)[]) {
  await page.addInitScript((heard: (string | null)[]) => {
    const spoken: string[] = [];
    Object.assign(window, { spoken });
    class Recognition {
      onresult: ((e: object) => void) | null = null;
      onend: (() => void) | null = null;
      onerror: ((e: object) => void) | null = null;
      start() {
        setTimeout(() => {
          const transcript = heard.shift();
          if (transcript) this.onresult?.({ results: [{ isFinal: true, 0: { transcript } }] });
          else this.onerror?.({ error: 'no-speech' });
          this.onend?.();
        }, 60);
      }
      stop() {
        this.onend?.();
      }
    }
    class Utterance {
      onend: (() => void) | null = null;
      constructor(readonly text: string) {}
    }
    Object.assign(window, { SpeechRecognition: Recognition, SpeechSynthesisUtterance: Utterance });
    const speak = (u: Utterance) => {
      spoken.push(u.text);
      setTimeout(() => u.onend?.(), 20);
    };
    Object.defineProperty(window, 'speechSynthesis', { value: { speak, cancel() {}, getVoices: () => [] } });
  }, sentences);
}
const spoken = (page: Page) => page.evaluate(() => (window as unknown as { spoken: string[] }).spoken.join(' '));

test('order without touching the screen: ask, hear the bill, say yes', async ({ page }) => {
  await withVoice(page, ['ek masala dosa mangwa do', 'haan kar do', 'bas']);
  await enterAsGuest(page);
  await page.getByRole('button', { name: 'Go hands-free' }).click();
  const tracker = page.getByRole('log').getByRole('group', { name: /^Order TWG-/ });
  await expect(tracker).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('button', { name: 'Go hands-free' })).toBeVisible(); // "bas" ended it
  const said = await spoken(page);
  expect(said).toContain('272 rupees');
  expect(said).toContain('Order kar du?');
  expect(said).not.toMatch(/₹|TWG-/);
  expect((await call(page, 'GET', '/api/orders')).orders).toHaveLength(1);
});

test('hands-free stops by itself when nobody speaks', async ({ page }) => {
  await withVoice(page, [null, null]);
  await enterAsGuest(page);
  await page.getByRole('button', { name: 'Go hands-free' }).click();
  await expect(page.getByRole('alert')).toContainText('Hands-free is off');
  await expect(page.getByRole('button', { name: 'Go hands-free' })).toBeVisible();
});
