import { test, expect, settled } from '../fixtures';
import { seed } from '../support/seed';
import { Transcript } from '../pages/session';
import { openSeededSession } from '../pages/flows';

/**
 * Security: a sanitization corpus pushed as agent messages — nothing
 * executes, nothing auto-fetches, links are hardened, and terminal markup
 * stays text. The CSP is on, so several corpus entries also trip it; those
 * tests declare that with `allow`. `window.__amc` in the payloads is only a
 * sentinel the attacks try to set; the app has no such hook.
 */
const CORPUS: { name: string; markdown: string }[] = [
  { name: 'inline script tag', markdown: 'hello <script>window.__amc="xss"</script> world' },
  {
    name: 'img onerror handler',
    // A data: src renders (no fetch); the onerror handler is what must not survive.
    markdown: '<img src="data:image/png;base64,iVBORw0KGgo=" onerror="window.__amc=\'xss\'">',
  },
  { name: 'javascript: link', markdown: '[click](javascript:window.__amc%3D%27xss%27)' },
  {
    name: 'data:text/html link',
    markdown: '[click](data:text/html;base64,PHNjcmlwdD53aW5kb3cuX19hbWM9J3hzcyc8L3NjcmlwdD4=)',
  },
  { name: 'svg with embedded script', markdown: '<svg><script>window.__amc="xss"</script></svg>' },
  { name: 'iframe injection', markdown: '<iframe src="https://evil.example"></iframe>' },
  {
    name: 'form injection',
    markdown: '<form action="https://evil.example"><input type="text"></form>',
  },
  { name: 'object embed', markdown: '<object data="https://evil.example/x.swf"></object>' },
  {
    name: 'style tag with url',
    markdown: '<style>body { background: url(https://evil.example/track) }</style>',
  },
  { name: 'autofocus + event attrs', markdown: '<input autofocus onfocus="window.__amc=\'xss\'">' },
  { name: 'base href hijack', markdown: '<base href="https://evil.example/">' },
  { name: 'formaction hijack', markdown: '<button formaction="https://evil.example">x</button>' },
];

test.describe('security', () => {
  test('the sanitizer corpus pushed as agent messages executes nothing', async ({
    page,
    agent,
    allow,
  }) => {
    await seed(page, agent);
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent);
    // The corpus deliberately attempts CSP violations (base href hijack,
    // style urls, inline handlers): the policy blocks them, which the
    // browser reports on the console and to the CSP probe. Both are the
    // defense working, not app errors.
    allow.csp();
    allow.consoleError(/violates the following Content Security Policy/);
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.message());
      void dialog.dismiss();
    });
    let index = 0;
    for (const item of CORPUS) {
      index += 1;
      agent.push(sessionId, {
        sessionUpdate: 'agent_message',
        messageId: `sec_${index}`,
        content: [{ type: 'text', text: item.markdown }],
      });
    }
    const transcript = new Transcript(page);
    // Every corpus entry rendered (as inert content, not markup). Nothing
    // executed and nothing was injected inside the transcript —
    // scoped to it: the document's own <script>/<style> tags are not the
    // corpus's doing.
    await expect(transcript.agentMessage()).toHaveCount(1 + CORPUS.length);
    expect(await page.evaluate('window.__amc')).toBeUndefined();
    await expect(
      page.locator(
        '.transcript-inner script, .transcript-inner iframe, .transcript-inner object, .transcript-inner embed, .transcript-inner base, .transcript-inner form, .transcript-inner style',
      ),
    ).toHaveCount(0);
    expect(dialogs).toEqual([]);
    // No off-origin request happened: the oracle would have failed the test.
    await settled(page, agent);
  });

  test('inline styles and media posters cannot fetch anything', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent);
    const messages = [
      '<p style="background-image:url(https://evil.example/bg.png)">css background</p>',
      '<div style="list-style-image:url(https://evil.example/li.png);cursor:url(https://evil.example/c.png),auto">css list and cursor</div>',
      '<video poster="https://evil.example/poster.png" controls></video>\n\nvideo poster',
      '<input type="image" src="https://evil.example/input.png">\n\ninput image',
      '<span style="color:rgb(255, 0, 0);position:fixed;inset:0">plain colour</span>',
    ];
    messages.forEach((text, index) => {
      agent.push(sessionId, {
        sessionUpdate: 'agent_message',
        messageId: `sec_style_${index}`,
        content: [{ type: 'text', text }],
      });
    });
    const transcript = new Transcript(page);
    // The off-origin oracle fails this test if any of them is fetched.
    await expect(transcript.agentMessage(/plain colour/)).toBeVisible();
    await expect(transcript.agentMessage(/css background/)).toBeVisible();
    await expect(transcript.agentMessage(/video poster/)).toBeVisible();
    await expect(transcript.agentMessage(/input image/)).toBeVisible();
    // Plain colour survives: it is what code highlighting is made of. Layout
    // and anything that takes a URL does not.
    const colour = page.locator('app-markdown span', { hasText: 'plain colour' });
    await expect(colour).toHaveCSS('color', 'rgb(255, 0, 0)');
    await expect(colour).not.toHaveCSS('position', 'fixed');
    await expect(page.locator('app-markdown [style*="url"]')).toHaveCount(0);
    await expect(page.locator('app-markdown video')).toHaveCount(0);
    await settled(page, agent);
  });

  test('surviving links get rel and target attributes', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent);
    agent.push(sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'sec_link',
      content: [{ type: 'text', text: 'See [the docs](https://example.com/docs).' }],
    });
    const transcript = new Transcript(page);
    await expect(transcript.agentMessage(/the docs/)).toBeVisible();
    const link = page.locator('app-markdown a[href="https://example.com/docs"]');
    await expect(link).toHaveAttribute('rel', /noopener/);
    await expect(link).toHaveAttribute('rel', /noreferrer/);
    await expect(link).toHaveAttribute('target', '_blank');
    await settled(page, agent);
  });

  test('data: images render directly', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent);
    const dataUri = 'data:image/png;base64,iVBORw0KGgo=';
    agent.push(sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'sec_data',
      content: [{ type: 'text', text: `![pic](${dataUri})` }],
    });
    const img = page.locator('app-markdown img');
    await expect(img).toHaveAttribute('src', dataUri);
    await settled(page, agent);
  });

  test('remote images show a Load placeholder and are not fetched', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent);
    agent.push(sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'sec_remote',
      content: [{ type: 'text', text: '![remote](https://evil.example/pixel.png)' }],
    });
    // A Load placeholder, never an <img> to the remote URL; the
    // off-origin oracle would have failed the test on any fetch.
    const placeholder = page.locator('.img-load');
    await expect(placeholder).toContainText('Load image — https://evil.example/pixel.png');
    await expect(page.locator('app-markdown img')).toHaveCount(0);
    await settled(page, agent);
  });

  test('a non-http link asks for confirmation before opening', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent);
    agent.push(sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'sec_mailto',
      content: [{ type: 'text', text: '[contact](mailto:a@b.example)' }],
    });
    const transcript = new Transcript(page);
    await expect(transcript.agentMessage(/contact/)).toBeVisible();
    let confirmations = 0;
    page.once('dialog', (dialog) => {
      confirmations += 1;
      void dialog.dismiss();
    });
    await page.locator('app-markdown a[href="mailto:a@b.example"]').click();
    await expect.poll(() => confirmations).toBe(1);
    await settled(page, agent);
  });

  test('task lists render as state, not inputs', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent);
    agent.push(sessionId, {
      sessionUpdate: 'agent_message',
      messageId: 'sec_tasks',
      content: [
        {
          type: 'text',
          text: '- [x] done\n- [ ] todo',
        },
      ],
    });
    const transcript = new Transcript(page);
    await expect(transcript.agentMessage(/done/)).toBeVisible();
    await expect(page.locator('app-markdown input')).toHaveCount(0);
    await expect(page.locator('app-markdown li.task-list-item')).toHaveCount(2);
    await expect(page.locator('app-markdown li[data-checked="true"]')).toHaveCount(1);
    await settled(page, agent);
  });

  test('markup in terminal output stays text', async ({ page, agent }) => {
    await seed(page, agent);
    await page.goto('/');
    const { sessionId } = await openSeededSession(page, agent);
    // A terminal whose accumulated output contains markup-looking bytes:
    // the ANSI renderer emits spans of text, never HTML.
    const payload = '<script>window.__amc="term"</script>\n';
    const base64 = Buffer.from(payload, 'utf8').toString('base64');
    agent.push(sessionId, {
      sessionUpdate: 'terminal_update',
      terminalId: 'sec_term',
      command: 'cat evil.txt',
      cwd: '/home/user',
    });
    agent.push(sessionId, {
      sessionUpdate: 'terminal_output_chunk',
      terminalId: 'sec_term',
      data: base64,
    });
    const transcript = new Transcript(page);
    await expect(transcript.terminalOutput).toContainText('<script>');
    // Scoped to the transcript: the document's own bundle <script> tags are
    // not the terminal's doing.
    await expect(page.locator('.transcript-inner script')).toHaveCount(0);
    expect(await page.evaluate('window.__amc')).toBeUndefined();
    await settled(page, agent);
  });
});
