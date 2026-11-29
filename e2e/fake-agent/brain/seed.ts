/**
 * The data the brain seeds itself with: fourteen sessions over three working
 * directories. `agent.ts` turns each into a session with a replayable turn.
 */

/** The seeded sessions, spread over `SEED_PROJECTS` round-robin, newest first. */
export const SEED_SESSIONS: { title: string; prompt: string }[] = [
  {
    title: 'Fix auth bug',
    prompt:
      'The auth test started failing after the last merge. Can you find the regression and fix it?',
  },
  {
    title: 'Refactor transcript rendering',
    prompt: 'Split the transcript renderer into smaller components without changing behaviour.',
  },
  {
    title: 'Summarize meeting notes',
    prompt: 'Summarize the notes from Tuesday into action items.',
  },
  { title: 'Add dark mode toggle to settings', prompt: 'Add a theme toggle to the settings page.' },
  {
    title: 'Fix tooltip clipping in sidebar',
    prompt: 'Tooltips in the sidebar are cut off at the edge. Can you fix that?',
  },
  {
    title: 'Draft release announcement',
    prompt: 'Draft a short announcement for the 0.3 release.',
  },
  {
    title: 'Debounce session list refresh',
    prompt: 'The session list refreshes far too often. Please debounce it.',
  },
  {
    title: 'Virtualize long transcripts',
    prompt: 'Long transcripts are slow to scroll. Can we virtualize them?',
  },
  {
    title: 'Reorganize reading list',
    prompt: 'Group my reading list by topic and drop the duplicates.',
  },
  {
    title: 'Handle websocket reconnect backoff',
    prompt: 'Add exponential backoff when the websocket reconnects.',
  },
  {
    title: 'Tidy button hover states',
    prompt: 'Make the hover and focus states of the buttons consistent.',
  },
  {
    title: 'Outline blog post on ACP',
    prompt: 'Outline a blog post explaining the Agent Client Protocol.',
  },
  {
    title: 'Write e2e test for permission prompts',
    prompt: 'Add an end-to-end test for the permission prompt flow.',
  },
  {
    title: 'Audit colour contrast',
    prompt: 'Check the colour contrast of the UI against WCAG AA and list problems.',
  },
];

export const SEED_PROJECTS = [
  { cwd: '/home/user/agent-mission-control', name: 'agent-mission-control' },
  { cwd: '/home/user/agent-mission-control/ui', name: 'ui' },
  { cwd: '/home/user/notes', name: 'notes' },
];
