/**
 * The message input, with its toolbar (attach, the config bar, send or stop).
 *
 * **Sending.** On desktop, Enter sends and Shift+Enter inserts a newline by
 * default. With `enterToSend` off, Enter inserts a newline. Ctrl/Cmd+Enter sends
 * in either desktop mode. On touch-first devices, Enter inserts a newline
 * and the Send button submits. The draft text and its queued images are kept
 * per session in `DraftStore` (`core/state/drafts.ts`): the text in the shared document, so
 * a reload keeps it and another tab sees it; the images in this tab's memory,
 * so unloading with any queued asks before dropping them. A prompt is the
 * draft as one text block followed by the image blocks, and is cleared as
 * soon as it is handed to the store; a failed send is shown beside the
 * toolbar. The placeholder hints at only what the agent offers: `/ for
 * commands` while it lists any, `paste images` while it accepts them.
 *
 * **Sizing.** CSS `field-sizing: content` sizes the input to its text, so
 * the box is the right height through every path that changes it — typing,
 * sending, switching sessions, inserting a command — clamped between one
 * line and `min(240px, 40vh)`. No script measures heights.
 *
 * **Slash commands.** While the draft is a lone `/word`, a popover lists the
 * session's `availableCommands` whose name contains the typed text (first 12).
 * Arrow keys move, Enter or Tab inserts `/name `, Esc closes. A command is
 * sent as ordinary prompt text, as ACP specifies.
 *
 * **Send, Stop, queued.** Send and Stop are one button that keeps its box and
 * changes its fill, icon and label. While a turn runs, Send becomes Stop (Esc
 * in the input does the same, after closing the popover). Stop sends
 * `session/cancel` and the button reads "Stopping…" until the agent reports
 * idle. A v1 agent that refuses a prompt while this tab sees no work is
 * probably busy with something unreported (`SessionStore.suspectedBusy`): the
 * button reads Stop, the refused words return to the input, and Stop's
 * "Stopping…" is bounded because no end will be reported. Whether the
 * user may send during a turn depends on the agent: on ACP v2 the agent
 * queues the prompt in order and the message carries a "queued" badge; on v1
 * the send is refused while it works, with an explanation under the
 * input. For a subagent child "running" comes from the association, and the
 * send stays refused.
 *
 * **A blocked send never locks the input.** The draft is the browser's to
 * keep, so the next message can be typed while the agent works: Enter
 * neither sends nor clears it, and the buffered words go out the moment the
 * agent is ready — at a reported idle, or right after a Stop. Only a locked
 * state disables the input itself, and each is explained under it: no
 * session, reconnecting, session unavailable or still loading, agent needs
 * authentication, subagent child.
 *
 * **Images.** Offered only when the agent advertises image prompts; otherwise
 * the attach button is hidden, paste and drop are ignored, and a hint says
 * so. Paste, drop and the picker accept PNG, JPEG, GIF and WebP, shown as
 * removable thumbnails with type and size; the queue is per session with the
 * draft, so images are sent only to the session they were added in. Files
 * are base64-encoded unchanged
 * and sent as is: if the agent or its provider rejects one (too large, say),
 * the error appears like any other send error. The advertised capability is
 * agent-level; the UI cannot know whether the current model can see images, so
 * an agent that accepts them but runs a text-only model answers with an error
 * or a refusal, shown as it arrives.
 */
import { BreakpointObserver } from '@angular/cdk/layout';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import type { ContentBlock, ImageBlock } from '../../../core/acp/model/types';
import type { SessionModel } from '../../../core/state/session.model';
import { DraftStore, type Attachment } from '../../../core/state/drafts';
import { SessionStore } from '../../../core/state/session.store';
import { PersistenceStore } from '../../../core/persistence/local-storage';
import { Icon } from '../../../ui/icon';
import { formatBytes } from '../../../ui/format';
import { ConfigBar } from '../config-bar/config-bar';

const ACCEPTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

@Component({
  selector: 'app-composer',
  imports: [Icon, ConfigBar],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="composer" [class.disabled]="lockedReason()">
      @if (attachments().length > 0) {
        <div class="thumbs">
          @for (attachment of attachments(); track attachment.id) {
            <div class="thumb">
              <img [src]="thumbSrc(attachment)" [alt]="attachment.name" />
              <button
                type="button"
                class="remove"
                (click)="removeAttachment(attachment.id)"
                aria-label="Remove attachment"
              >
                <app-icon name="x" [size]="10" />
              </button>
              <span class="meta"
                >{{ attachment.mimeType.replace('image/', '') }} ·
                {{ formatBytes(attachment.size) }}</span
              >
            </div>
          }
        </div>
      }

      @if (slashOpen() && filteredCommands().length > 0) {
        <div class="slash-popover">
          <div class="slash-list" role="listbox">
            @for (command of filteredCommands(); track command.name; let i = $index) {
              <button
                type="button"
                role="option"
                [class.selected]="i === slashSelected()"
                [attr.aria-selected]="i === slashSelected()"
                (click)="insertCommand(command.name)"
                (mousemove)="slashSelected.set(i)"
              >
                <span class="mono slash-name">/{{ command.name }}</span>
                <span class="slash-desc ellipsis grow">{{ command.description }}</span>
                @if (command.input?.hint) {
                  <span class="faint">{{ command.input.hint }}</span>
                }
              </button>
            }
          </div>
        </div>
      }

      <div class="input-row">
        <textarea
          #textarea
          class="input area"
          [placeholder]="placeholder()"
          rows="1"
          [value]="draft()"
          (input)="onInput($any($event.target).value)"
          (keydown)="onKeyDown($event)"
          (paste)="onPaste($event)"
          (drop)="onDrop($event)"
          (dragover)="$event.preventDefault()"
          [disabled]="!!lockedReason()"
          aria-label="Message"
        ></textarea>
      </div>

      <div class="toolbar">
        @if (imagesAllowed()) {
          <button
            type="button"
            class="icon-btn attach"
            (click)="pickFiles()"
            aria-label="Attach image"
            title="Attach image"
          >
            <app-icon name="plus" [size]="14" />
          </button>
        }
        <input
          #fileInput
          type="file"
          hidden
          [accept]="acceptTypes()"
          multiple
          (change)="onFilesPicked($any($event.target).files)"
        />
        <app-config-bar [model]="model()" />
        <button
          type="button"
          class="btn action"
          [class.primary]="!stoppable()"
          [class.stop]="stoppable()"
          (click)="stoppable() ? stop() : send()"
          [disabled]="stoppable() ? stopping() || !canStop() : !canSend()"
          [title]="model().phase() === 'disconnected' ? 'Session reconnecting' : actionTitle()"
        >
          @if (stopping()) {
            <span class="spinner"></span>
          } @else {
            <app-icon [name]="stoppable() ? 'stop' : 'send'" [size]="12" />
          }
          {{ stopping() ? 'Stopping…' : stoppable() ? 'Stop' : 'Send' }}
        </button>
      </div>

      @if (sendError()) {
        <div class="badge danger send-error" role="alert">{{ sendError() }}</div>
      }
      @if (disabledReason()) {
        <div class="disabled-note">{{ disabledReason() }}</div>
      } @else if (imagesAllowed() === false) {
        <div class="hint-line faint">This agent does not accept image attachments.</div>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      flex: none;
      padding: var(--pad-sm) var(--pad-xl) var(--pad-lg);
      background: var(--bg);
      position: relative;
    }
    /* A soft edge so the transcript visibly continues beneath the composer. */
    :host::before {
      content: '';
      position: absolute;
      left: 0;
      right: 0;
      bottom: 100%;
      height: 16px;
      background: linear-gradient(to bottom, transparent, var(--bg));
      pointer-events: none;
    }
    .composer {
      position: relative;
      max-width: var(--content-width);
      margin: 0 auto;
      padding: var(--pad-md) var(--pad-md) var(--pad-sm);
      display: flex;
      flex-direction: column;
      gap: var(--pad-sm);
      background: var(--bg-raised);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-lg);
      box-shadow: var(--shadow-sm);
      transition:
        border-color 0.15s var(--ease),
        box-shadow 0.15s var(--ease);
    }
    .composer:focus-within {
      border-color: var(--accent);
      box-shadow: var(--glow);
    }
    .input-row {
      display: flex;
      align-items: flex-end;
      gap: var(--pad-sm);
      position: relative;
    }
    .attach {
      margin-left: -4px;
    }
    .area,
    .area:focus {
      resize: none;
      field-sizing: content;
      min-height: 44px;
      max-height: min(240px, 40vh);
      font-family: var(--font-sans);
      line-height: 1.5;
      border: none;
      box-shadow: none;
      background: transparent;
      outline: none;
      padding: 8px 8px 4px;
    }
    .toolbar {
      display: flex;
      align-items: center;
      gap: var(--pad-md);
      flex-wrap: nowrap;
      min-height: 32px;
      padding: 0 2px;
    }
    /* Send and Stop are one button, so it keeps its box and only the fill
       changes. It is cut to the config pills beside it (same radius, type size
       and padding), so the toolbar reads as one row. */
    .action {
      min-width: 96px;
      justify-content: center;
      padding: 3px 12px;
      border-radius: 999px;
      font-size: 12px;
      box-shadow: none;
    }
    /* Hover restated: .btn:hover:not(:disabled) out-specifies .action.stop. */
    .action.stop,
    .action.stop:hover:not(:disabled) {
      background: var(--danger);
      border-color: transparent;
      color: var(--accent-text);
    }
    .action.stop:hover:not(:disabled) {
      filter: brightness(1.08);
    }
    .action.stop .spinner {
      border-color: color-mix(in srgb, currentColor 35%, transparent);
      border-top-color: currentColor;
    }
    /* The bar takes the row's slack and shrinks first: its pills wrap inside
       it before Send gives up its place at the right of the row. */
    app-config-bar {
      flex: 1 1 auto;
      min-width: 0;
    }
    .send-error {
      align-self: start;
      max-width: 100%;
      overflow-wrap: anywhere;
    }
    .thumbs {
      display: flex;
      gap: var(--pad-sm);
      flex-wrap: wrap;
    }
    .thumb {
      position: relative;
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      overflow: hidden;
    }
    .thumb img {
      display: block;
      height: 64px;
      width: auto;
      max-width: 100%;
      object-fit: contain;
    }
    .thumb .remove {
      position: absolute;
      top: 2px;
      right: 2px;
      background: var(--bg-raised);
      border-radius: 999px;
      width: 18px;
      height: 18px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .thumb .meta {
      display: block;
      font-size: 10px;
      color: var(--text-faint);
      padding: 0 6px;
      background: var(--bg-inset);
    }
    .slash-popover {
      position: absolute;
      bottom: 100%;
      left: 0;
      right: 0;
      margin-bottom: 8px;
      z-index: 20;
    }
    .slash-list {
      background: var(--bg-raised);
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      box-shadow: var(--shadow-md);
      max-height: 260px;
      overflow-y: auto;
      padding: 4px;
    }
    .slash-list button {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      padding: 5px 10px;
      border-radius: var(--radius-sm);
      text-align: left;
    }
    @media (width <= 600px), (pointer: coarse) {
      :host {
        padding: var(--pad-sm) var(--pad-lg) var(--pad-md);
      }
      .area,
      .area:focus {
        font-size: 16px;
        max-height: min(160px, calc(var(--visible-height, 100dvh) * 0.3));
      }
      .action {
        min-width: 72px;
        min-height: 44px;
        padding-inline: 8px;
      }
      .attach {
        width: 36px;
        height: 44px;
      }
      .thumbs {
        flex-wrap: nowrap;
        overflow-x: auto;
      }
      .thumb {
        flex: none;
        max-width: 100%;
      }
      .slash-list {
        max-height: min(260px, calc(var(--visible-height, 100dvh) * 0.4));
      }
    }
    .slash-list button.selected,
    .slash-list button:hover {
      background: var(--bg-hover);
    }
    .slash-name {
      color: var(--text);
      font-weight: 600;
      flex: none;
    }
    .slash-desc {
      color: var(--text-muted);
      font-size: 12px;
    }
    .stop {
      padding-inline: 12px;
    }
    .send {
      border-radius: 999px;
      padding-inline: 14px;
      font-weight: 600;
    }
    .disabled-note,
    .hint-line {
      padding: 0 8px 4px;
    }
    .disabled-note,
    .hint-line {
      font-size: 11.5px;
      color: var(--text-muted);
    }
  `,
})
export class Composer {
  readonly model = input.required<SessionModel>();
  readonly compact = input(false);

  private readonly sessionStore = inject(SessionStore);
  private readonly drafts = inject(DraftStore);
  private readonly persistence = inject(PersistenceStore);
  private readonly coarsePointer = toSignal(
    inject(BreakpointObserver).observe('(pointer: coarse)'),
  );

  private readonly textarea = viewChild<ElementRef<HTMLTextAreaElement>>('textarea');
  private readonly fileInput = viewChild<ElementRef<HTMLInputElement>>('fileInput');

  /** Bumped on every write to the attachment store; `attachments` re-reads on it. */
  private readonly attachmentsVersion = signal(0);
  /** The open session's queued images, read from the store like the draft. */
  readonly attachments = computed(() => {
    // The version signal is the store's change notice; the bare read tracks it.
    this.attachmentsVersion();
    const open = this.open();
    return open ? this.drafts.getAttachments(open.connection.id, open.sessionId) : [];
  });
  readonly slashOpen = signal(false);
  readonly slashSelected = signal(0);
  readonly sendError = this.sessionStore.sendError;
  readonly stopping = computed(() => {
    const child = this.childOf();
    if (child?.state?.state === 'idle') return false;
    return this.sessionStore.stopping();
  });

  readonly open = this.sessionStore.current;

  constructor() {
    if (typeof window === 'undefined') return;
    // Queued images are the one draft content an unload still loses — the
    // text is stored — so the browser's own ask is the honest warning.
    const beforeUnload = (event: BeforeUnloadEvent) => {
      if (this.attachments().length === 0) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', beforeUnload);
    inject(DestroyRef).onDestroy(() => window.removeEventListener('beforeunload', beforeUnload));
  }

  /** The subagent association when the open session is somebody's child. */
  protected readonly childOf = computed(() => {
    const open = this.open();
    return open ? open.connection.subagents.associations().get(open.sessionId) : undefined;
  });

  readonly running = computed(() => {
    const open = this.open();
    const activity = this.model().state().activity;
    if (!open) return activity !== 'idle';
    const assoc = open.connection.subagents.associations().get(open.sessionId);
    if (assoc) {
      return assoc.state ? assoc.state.state !== 'idle' : activity !== 'idle';
    }
    // `unknown` reads as not working: the Stop button needs work the client
    // can observe, and the composer must not stay disabled against an agent
    // that never reports (see `SessionStore.prompt`).
    return activity === 'running' || activity === 'requires_action';
  });
  /**
   * The action button reads Stop: work is observed, a cancel is settling, or
   * the agent just refused a prompt as if busy while none was visible
   * (`SessionStore.suspectedBusy`). Only `running` gates the input: a
   * suspicion must not lock the composer.
   */
  readonly stoppable = computed(
    () =>
      this.model().phase() === 'ready' &&
      (this.running() || this.stopping() || this.sessionStore.suspectedBusy()),
  );
  readonly actionTitle = computed(() => {
    if (!this.stoppable()) return '';
    if (!this.canStop()) return 'This subagent does not accept cancellation';
    return this.running() || this.stopping()
      ? ''
      : 'The agent refused the message and may still be working. Stop it, then send again.';
  });
  readonly commands = computed(() => this.model().state().commands);

  /**
   * The agent's answer on image prompts: true where it advertises them
   * (negotiated at the handshake, and remembered through a disconnect — an
   * outage must not make the composer claim the agent stopped accepting
   * them), false where it advertises none, and null while nothing has been
   * negotiated. Attach, paste and drop queue in this tab until the send, so
   * a disconnected composer that still takes them loses nothing.
   */
  readonly imagesAllowed = computed<boolean | null>(() => {
    const caps = this.open()?.connection.capabilities();
    return caps ? caps.prompt.image === true : null;
  });
  readonly acceptTypes = computed(() => ACCEPTED_IMAGE_TYPES.join(','));

  /**
   * Why the input is locked: typing itself is impossible, so sending is too.
   * Always shown to the user, never silent.
   */
  readonly lockedReason = computed<string | null>(() => {
    const open = this.open();
    if (!open) return 'No active session.';
    if (open.model.phase() === 'error') return 'Session unavailable.';
    if (open.model.phase() === 'replaying') return 'Loading session…';
    if (open.connection.status() === 'auth-required')
      return 'This agent requires authentication — see the Connections section of Settings.';
    const child = this.childOf();
    if (child) {
      return 'This is a subagent session — send instructions through its parent.';
    }
    return null;
  });

  /**
   * Why nothing can be sent, always shown under the input: a lock, or a
   * running turn on an agent that cannot queue. A blocked send never locks
   * the input — the draft waits in it for the agent to be ready.
   */
  readonly disabledReason = computed<string | null>(() => {
    const locked = this.lockedReason();
    if (locked) return locked;
    if (this.model().phase() === 'disconnected') return null;
    if (this.running() && !this.open()?.connection.capabilities()?.queuedPrompts) {
      return 'This agent cannot receive a prompt while it is working.';
    }
    return null;
  });

  /** A child can be stopped only if its association says it accepts `session/cancel`. */
  readonly canStop = computed(() => {
    const child = this.childOf();
    return !child || child.cancel;
  });

  readonly placeholder = computed(() => {
    // Only the hints the agent earns: no commands or images, no clutter.
    const parts = ['Message…'];
    if (this.commands().length > 0) parts.push('/ for commands');
    if (!this.compact() && this.imagesAllowed()) parts.push('paste images');
    const base = parts.join('  ·  ');
    return this.compact() || this.coarsePointer()?.matches || this.persistence.prefs().enterToSend
      ? base
      : `${base}  (Enter inserts a line; Ctrl+Enter sends)`;
  });

  canSend(): boolean {
    const draft = this.draft();
    return (
      this.model().phase() === 'ready' &&
      (draft.trim().length > 0 || this.attachments().length > 0) &&
      !this.disabledReason()
    );
  }

  draft(): string {
    const open = this.open();
    if (!open) return '';
    return this.drafts.get(open.connection.id, open.sessionId);
  }

  onInput(value: string): void {
    const open = this.open();
    if (!open) return;
    this.drafts.set(open.connection.id, open.sessionId, value);
    // The popover is open while the draft is a lone `/word`.
    const trimmed = value.trimStart();
    if (trimmed.startsWith('/') && !trimmed.includes(' ')) {
      this.slashOpen.set(true);
      this.slashSelected.set(0);
    } else {
      this.slashOpen.set(false);
    }
  }

  onKeyDown(event: KeyboardEvent): void {
    if (event.isComposing) return;
    if (this.slashOpen()) {
      const commands = this.filteredCommands();
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        this.slashSelected.update((i) => Math.min(commands.length - 1, i + 1));
        return;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        this.slashSelected.update((i) => Math.max(0, i - 1));
        return;
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        event.preventDefault();
        const command = commands[this.slashSelected()];
        if (command) this.insertCommand(command.name);
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        this.slashOpen.set(false);
        return;
      }
    }
    if (event.key === 'Enter' && !this.coarsePointer()?.matches) {
      const sendShortcut = event.ctrlKey || event.metaKey;
      const plain = !sendShortcut && !event.shiftKey && !event.altKey;
      if (sendShortcut || (plain && this.persistence.prefs().enterToSend)) {
        event.preventDefault();
        this.send();
        return;
      }
    }
    if (event.key === 'Escape' && this.stoppable()) {
      event.preventDefault();
      this.stop();
    }
  }

  /** Closes the slash popover, else stops the turn; true when it consumed Esc. */
  onGlobalEscape(): boolean {
    if (this.slashOpen()) {
      this.slashOpen.set(false);
      return true;
    }
    if (this.stoppable()) {
      this.stop();
      return true;
    }
    return false;
  }

  filteredCommands(): {
    name: string;
    description: string;
    input?: { hint?: string | null } | null;
  }[] {
    const draft = this.draft().trimStart();
    const query = draft.startsWith('/') ? draft.slice(1).toLowerCase() : '';
    return this.commands()
      .filter((c) => c.name.toLowerCase().includes(query))
      .slice(0, 12);
  }

  insertCommand(name: string): void {
    const open = this.open();
    if (!open) return;
    this.drafts.set(open.connection.id, open.sessionId, `/${name} `);
    this.slashOpen.set(false);
    this.textarea()?.nativeElement.focus();
  }

  async send(): Promise<void> {
    if (!this.canSend()) return;
    const open = this.open();
    if (!open) return;
    const draft = this.draft();
    const attachments = this.attachments();
    const content: ContentBlock[] = [];
    if (draft.trim().length > 0) {
      // A slash command is ordinary prompt text; ACP has no separate invocation.
      content.push({ type: 'text', text: draft });
    }
    for (const attachment of attachments) {
      const block: ImageBlock = {
        type: 'image',
        data: attachment.data,
        mimeType: attachment.mimeType,
      };
      content.push(block);
    }
    if (content.length === 0) return;
    this.drafts.set(open.connection.id, open.sessionId, '');
    this.drafts.setAttachments(open.connection.id, open.sessionId, []);
    this.attachmentsVersion.update((version) => version + 1);
    if (await this.sessionStore.prompt(content)) return;
    // Refused and shown nowhere else: the words go back to the input, unless
    // the user has already started something new there.
    if (this.drafts.get(open.connection.id, open.sessionId) === '') {
      this.drafts.set(open.connection.id, open.sessionId, draft);
    }
    if (this.drafts.getAttachments(open.connection.id, open.sessionId).length === 0) {
      this.drafts.setAttachments(open.connection.id, open.sessionId, attachments);
      this.attachmentsVersion.update((version) => version + 1);
    }
  }

  stop(): void {
    this.sessionStore.cancel();
  }

  // -- attachments --------------------------------------------------------------

  onPaste(event: ClipboardEvent): void {
    if (!this.imagesAllowed()) return;
    const files = event.clipboardData?.files;
    if (files && files.length > 0) {
      event.preventDefault();
      this.addFiles(files);
    }
  }

  onDrop(event: DragEvent): void {
    if (!this.imagesAllowed()) return;
    if (event.dataTransfer?.files?.length) {
      event.preventDefault();
      this.addFiles(event.dataTransfer.files);
    }
  }

  pickFiles(): void {
    this.fileInput()?.nativeElement.click();
  }

  onFilesPicked(files: FileList | null): void {
    if (files) this.addFiles(files);
  }

  addFiles(files: FileList | File[]): void {
    const open = this.open();
    if (!open) return;
    // The queue is per session: a read that finishes after a session switch
    // still lands in the session the files were dropped into.
    const connId = open.connection.id;
    const sessionId = open.sessionId;
    const picked = Array.from(files).filter((file) => ACCEPTED_IMAGE_TYPES.includes(file.type));
    void Promise.all(picked.map((file) => this.readFile(file))).then((read) => {
      const added = read.filter((attachment): attachment is Attachment => attachment !== null);
      if (added.length === 0) return;
      this.drafts.setAttachments(connId, sessionId, [
        ...this.drafts.getAttachments(connId, sessionId),
        ...added,
      ]);
      this.attachmentsVersion.update((version) => version + 1);
    });
  }

  private async readFile(file: File): Promise<Attachment | null> {
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let binary = '';
      const chunk = 0x8000;
      for (let i = 0; i < bytes.length; i += chunk) {
        binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
      }
      return {
        id: `att-${Math.random().toString(36).slice(2, 9)}`,
        mimeType: file.type,
        data: btoa(binary),
        name: file.name,
        size: file.size,
      };
    } catch {
      return null;
    }
  }

  removeAttachment(id: string): void {
    const open = this.open();
    if (!open) return;
    this.drafts.setAttachments(
      open.connection.id,
      open.sessionId,
      this.attachments().filter((attachment) => attachment.id !== id),
    );
    this.attachmentsVersion.update((version) => version + 1);
  }

  thumbSrc(attachment: Attachment): string {
    return `data:${attachment.mimeType};base64,${attachment.data}`;
  }

  formatBytes(size: number): string {
    return formatBytes(size);
  }
}
