# e2e/screenshots

Generates the images in `docs/screenshots` that the root README embeds. It is not part of the test run: `npm run screenshots` builds the app and runs `screenshots.config.ts` from the repository root, which is where the PNG paths are relative to.

The shots are of the fake agent's seeded demo session, so changing the demo conversation in `e2e/fake-agent` changes them; regenerate and commit when it does. Because they go through `fixtures.ts`, the generic oracles still apply: a screenshot run that trips one fails rather than quietly capturing a broken page.
