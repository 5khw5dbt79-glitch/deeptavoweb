// 使用模拟接口验证帮写、风格和续写，不消耗模型额度。
import assert from 'node:assert/strict';
import { chromium } from 'playwright';

const base = process.env.TAVO_TEST_URL || 'http://127.0.0.1:8080';
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const requests = [];
  const original = '他推过一封信。“写给你的。”';
  const addition = '落款处有一枚旧邮戳。';
  let fail = false;
  await page.route('**/chat/completions', async route => {
    const body = route.request().postDataJSON();
    requests.push(body.messages);
    if (fail) return route.fulfill({ status: 500, json: { error: { message: '模拟失败' } } });
    if (!body.stream) {
      const content = '1. 「谁寄来的？」\n2、*我接过信。*\n3）「谢谢。」';
      return route.fulfill({ json: { choices: [{ message: { content } }] } });
    }
    const text = body.messages.at(-1).content.includes('续写指令') ? addition : original;
    const chunks = [text.slice(0, 3), text.slice(3)].map(content =>
      'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n');
    return route.fulfill({ contentType: 'text/event-stream', body: chunks.join('') + 'data: [DONE]\n\n' });
  });
  await page.goto(base + '/#/chat');
  await page.waitForSelector('.chat-start');
  await page.evaluate(async () => {
    const state = await import('./js/state.js');
    state.updateSettings({ apiKey: 'mock', baseURL: location.origin, stream: true });
    state.addCharacter({ name: '季夏' });
    state.addCharacter({ name: '沈砚', greeting: '「欢迎，{{user}}。」', description: '旧书店店员' });
    state.updateProtagonist({ enabled: true, name: '小满', personality: '爽朗' });
  });
  const input = page.locator('#composer-input');
  const style = page.locator('#reply-style');
  const help = page.locator('#btn-help-think');
  const generate = page.locator('[data-action="refresh-suggestions"]');
  const items = page.locator('.suggest-item');
  const last = page.locator('.message').last();
  assert.equal(await page.locator('#character-nav .active small').textContent(), '旧书店店员');
  await style.selectOption('scene');
  await help.click();
  assert.equal(await page.locator('[aria-pressed=true][data-mode]').getAttribute('data-mode'), 'voice');
  assert.ok(await page.isDisabled('[data-mode=polish]'));
  const tray = page.locator('#suggest-tray');
  assert.notEqual(await tray.evaluate(el => getComputedStyle(el).animationName), 'none');
  await page.click('[data-mode=ideas]');
  const selectedSegment = () => page.locator('#writing-modes').evaluate(el => {
    const thumb = getComputedStyle(el, '::before');
    return new DOMMatrix(thumb.transform).m41;
  });
  await page.waitForFunction(() => !document.querySelector('#writing-modes').getAnimations({ subtree: true }).length);
  assert.equal(await selectedSegment(), 0);
  await page.click('[data-mode=voice]');
  await page.waitForFunction(() => !document.querySelector('#writing-modes').getAnimations({ subtree: true }).length);
  assert.ok(await selectedSegment() > 0);
  await page.selectOption('#writing-tone', 'quiet');
  await page.selectOption('#writing-length', 'short');
  await page.fill('#writing-direction', '先道谢');
  await generate.click();
  await items.last().waitFor();
  assert.equal(await items.count(), 3);
  assert.match(requests[0][0].content, /第一人称/);
  assert.match(requests[0][0].content, /语气克制/);
  assert.match(requests[0][0].content, /10–30 字/);
  for (const part of ['小满', '爽朗', '先道谢', '欢迎，小满', '旧书店店员']) {
    assert.ok(requests[0][1].content.includes(part), part);
  }
  await items.first().click();
  assert.equal(await input.inputValue(), '「谁寄来的？」');
  assert.equal(await page.locator('.message').count(), 1);
  assert.equal(requests.length, 1);
  await help.click();
  assert.equal(await page.getAttribute('[data-mode=polish]', 'aria-pressed'), 'true');
  assert.equal(await page.inputValue('#writing-tone'), 'auto');
  assert.equal(await page.inputValue('#writing-length'), 'auto');
  for (const [mode, prompt] of [['polish', /精炼/], ['expand', /丰富表达/], ['ideas', /试探追问/]]) {
    await page.click('[data-mode=' + mode + ']');
    await generate.click();
    await items.first().waitFor();
    assert.match(requests.at(-1)[0].content, prompt);
    assert.match(requests.at(-1)[1].content, /谁寄来的/);
  }
  await items.nth(1).click();
  assert.equal(await input.inputValue(), '*我接过信。*');
  await input.press('Control+z');
  assert.equal(await input.inputValue(), '「谁寄来的？」');
  await input.press('Enter');
  await last.locator('.continue-btn').waitFor();
  assert.match(requests.at(-1).at(-2).content, /沉浸叙事/);
  assert.equal(await last.locator('.rp-quote').textContent(), '“写给你的。”');
  const menu = page.locator('#message-actions');
  await page.locator('.message.user .msg-more').click();
  await menu.locator('[data-action=edit-msg]').click();
  assert.ok(await menu.isHidden());
  assert.equal(await page.inputValue('.message.user .msg-edit-input'), '「谁寄来的？」');
  await page.locator('.msg-edit-input').press('Escape');
  await last.locator('.continue-btn').click();
  await last.locator('.variant-label').waitFor();
  assert.equal(requests.at(-1).at(-2).content, original);
  assert.equal(await last.locator('.message-text').textContent(), original + '\n\n' + addition);
  assert.equal(await page.locator('.message').count(), 3);
  await input.press('ArrowLeft');
  assert.equal(await last.locator('.message-text').textContent(), original);
  await input.press('ArrowRight');
  await input.press('ArrowUp');
  await page.locator('.msg-edit-input').press('Escape');
  fail = true;
  await last.locator('.continue-btn').click();
  await page.getByText('模拟失败', { exact: true }).waitFor();
  assert.equal(await last.locator('.message-text').textContent(), original + '\n\n' + addition);
  assert.equal(await last.locator('.variant-label').textContent(), '2 / 2');
  await input.fill('原稿');
  await help.click();
  await generate.click();
  await page.locator('#writing-status').filter({ hasText: '模拟失败' }).waitFor();
  assert.equal(await input.inputValue(), '原稿');
  fail = false;
  await generate.click();
  await items.first().waitFor();
  await page.selectOption('#writing-tone', 'warm');
  assert.equal(await items.count(), 0);
  await input.fill('更新的草稿');
  assert.equal(await items.count(), 0);
  // 旧请求在修改草稿后才返回，也不能填入新建议。
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  await page.route('**/chat/completions', async route => {
    await blocked;
    await route.fulfill({ json: { choices: [{ message: { content: '过期的建议' } }] } });
  }, { times: 1 });
  const started = page.waitForRequest('**/chat/completions');
  await generate.click();
  await started;
  const cancelled = page.waitForEvent('requestfailed', r => r.url().endsWith('/chat/completions'));
  await input.fill('更新的草稿！');
  await cancelled;
  release();
  assert.equal(await items.count(), 0);
  assert.ok(await generate.isEnabled());
  await page.locator('#character-nav button').first().click();
  assert.equal(await input.inputValue(), '');
  assert.equal(await style.inputValue(), 'preset');
  assert.ok(await page.isHidden('#suggest-tray'));
  await page.locator('#character-nav button').last().click();
  assert.equal(await input.inputValue(), '更新的草稿！');
  await page.reload();
  await last.locator('.variant-label').waitFor();
  assert.equal(await style.inputValue(), 'scene');
  assert.equal(await last.locator('.message-text').textContent(), original + '\n\n' + addition);
  // 重新加载的历史消息不重播入场，减少动态效果时仍能即时切换和操作。
  assert.equal(await page.locator('.message.is-new').count(), 0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 320, height: 640 });
  assert.equal(await page.locator('#messages').evaluate(el => getComputedStyle(el).scrollBehavior), 'auto');
  await input.press('ArrowLeft');
  await input.press('ArrowRight');
  assert.equal(await last.locator('.message-text').evaluate(el => el.getAnimations().length), 0);
  assert.equal(await last.locator('.variant-label').textContent(), '2 / 2');
  await last.locator('.msg-more').click();
  assert.equal(await menu.evaluate(el => getComputedStyle(el).animationName), 'none');
  const menuRect = await menu.boundingBox();
  assert.ok(menuRect.x >= 0 && menuRect.x + menuRect.width <= 320 && menuRect.y + menuRect.height <= 640);
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await help.click();
  await generate.click();
  await items.first().waitFor();
  assert.equal(await tray.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
  assert.ok(await page.evaluate(() => ['.composer-tools', '#suggest-tray', '.chat-header'].every(selector => {
    const el = document.querySelector(selector);
    return el.scrollWidth <= el.clientWidth;
  })));
  await page.setViewportSize({ width: 390, height: 420 });
  await page.waitForSelector('body.kb-open', { state: 'attached' });
  await page.fill('#writing-direction', '语气更安静');
  await page.press('#writing-direction', 'Enter');
  await items.first().waitFor();
  const firstRect = await items.first().boundingBox();
  const trayRect = await page.locator('#suggest-tray').boundingBox();
  assert.ok(firstRect.y >= trayRect.y && firstRect.y + firstRect.height <= trayRect.y + trayRect.height);
  await items.first().click();
  assert.equal(await input.inputValue(), '「谁寄来的？」');
  assert.deepEqual(errors, []);
  console.log('PASS  帮写模式、草稿保护、风格、流式续写、失败回退、快捷键、持久化、动效偏好与窄屏布局');
} finally {
  await browser.close();
}
