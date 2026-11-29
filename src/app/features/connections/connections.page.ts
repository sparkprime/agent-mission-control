import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { ConnectionService } from '../../core/state/connection.service';
import type { ConnectionRuntime } from '../../core/state/connection-runtime';
import { A11yModule } from '@angular/cdk/a11y';
import { Icon } from '../../ui/icon';
import { MenuService } from '../../ui/menu';
import {
  isInsecureNonLoopback,
  isValidConnectionUrl,
  openWebSocketTransport,
} from '../../core/acp/transport/ws-transport';
import { negotiate } from '../../core/acp/protocol/negotiate';
import type { AgentCapabilities } from '../../core/acp/model/types';

interface TestResult {
  ok: boolean;
  error?: string;
  agentName?: string;
  agentVersion?: string;
  protocolVersion?: number;
  authMethods?: string[];
  capabilities?: AgentCapabilities;
}

/**
 * `CapabilityMatrix` renders one Test result; `ConnectionsPage` is the routed
 * manager at `/connections`.
 */
@Component({
  selector: 'app-capability-matrix',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="matrix">
      @if (!result().ok) {
        <div class="test-error">
          <app-icon name="error" [size]="13" />
          <span>{{ result().error || 'Connection failed' }}</span>
        </div>
      } @else {
        <div class="summary">
          <span class="badge ok">protocol v{{ result().protocolVersion }}</span>
          <strong>{{ result().agentName }}</strong>
          @if (result().agentVersion) {
            <span class="muted">{{ result().agentVersion }}</span>
          }
          @for (method of result().authMethods ?? []; track $index) {
            <span class="chip">{{ method }}</span>
          }
        </div>
        <table>
          <tbody>
            @for (row of rows(); track row.label) {
              <tr>
                <th scope="row">{{ row.label }}</th>
                <td>
                  @if (row.value) {
                    <span class="badge ok">yes</span>
                  } @else {
                    <span class="badge muted">no</span>
                  }
                </td>
              </tr>
            }
          </tbody>
        </table>
      }
    </div>
  `,
  styles: `
    .matrix {
      border-top: 1px solid var(--border);
      margin-top: var(--pad-md);
      padding-top: var(--pad-md);
    }
    .summary {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      margin-bottom: var(--pad-sm);
    }
    table {
      border-collapse: collapse;
      max-width: 560px;
    }
    th,
    td {
      text-align: left;
      padding: 2px 12px 2px 0;
      font-weight: 400;
      color: var(--text-muted);
      font-size: 12.5px;
    }
    th {
      white-space: nowrap;
    }
    .test-error {
      display: flex;
      align-items: center;
      gap: 6px;
      color: var(--danger);
      font-size: 12.5px;
    }
  `,
})
class CapabilityMatrix {
  readonly result = input.required<TestResult>();

  readonly rows = computed(() => {
    const caps = this.result().capabilities;
    if (!caps) return [];
    const session = caps.session;
    return [
      { label: 'session/list', value: session.list },
      { label: 'resume with replay', value: session.resumeWithReplay },
      { label: 'resume', value: session.resume },
      { label: 'session/close', value: session.close },
      { label: 'session/delete', value: session.delete },
      { label: 'session/set_title', value: session.title },
      { label: 'session/fork', value: session.fork },
      { label: 'additional directories', value: session.additionalDirectories },
      { label: 'image prompts', value: caps.prompt.image },
      { label: 'audio prompts', value: caps.prompt.audio },
      { label: 'embedded context', value: caps.prompt.embeddedContext },
      { label: 'queued prompts', value: caps.queuedPrompts },
      { label: 'tool-call cancel', value: caps.toolCancel },
      { label: 'MCP http', value: caps.mcp.http },
      { label: 'MCP sse', value: caps.mcp.sse },
    ];
  });
}

@Component({
  selector: 'app-connections-page',
  imports: [Icon, CapabilityMatrix, A11yModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="page">
      <header class="page-head">
        <h1>Connections</h1>
        <div class="grow"></div>
        <button type="button" class="btn primary" (click)="newConnection()">
          <app-icon name="plus" [size]="13" /> Add connection
        </button>
      </header>

      @if (runtimes().length === 0) {
        <div class="empty-state">
          <app-icon name="plug" [size]="28" />
          <h2>No agents yet</h2>
          <p class="muted">Add a new connection above.</p>
        </div>
      }

      <div class="conn-list">
        @for (runtime of runtimes(); track runtime.id) {
          <div class="conn-card" [class.disabled]="!runtime.config.enabled">
            <div class="conn-top">
              <span class="dot" [class]="dotClass(runtime)"></span>
              <strong class="ellipsis">{{ runtime.config.name }}</strong>
              <span class="mono faint ellipsis grow">{{ runtime.config.url }}</span>
              <span class="badge muted">{{ statusLabel(runtime) }}</span>
              <button
                type="button"
                class="btn small"
                [disabled]="testing() === runtime.id"
                (click)="test(runtime)"
              >
                Test
              </button>
              <button type="button" class="btn small" (click)="editConnection(runtime)">
                Edit
              </button>
              <button
                type="button"
                class="icon-btn"
                (click)="menu(runtime, $event)"
                aria-label="More"
              >
                <app-icon name="more" [size]="14" />
              </button>
            </div>
            @if (testing() === runtime.id) {
              <div class="test-pending"><span class="spinner"></span> Testing…</div>
            } @else if (testResults()[runtime.id]; as result) {
              <app-capability-matrix [result]="result" />
            }
          </div>
        }
      </div>

      @if (editing(); as draft) {
        <!-- A backdrop is a pointer-only convenience: keyboard users close via the
             dialog's Close button, and the focus trap keeps Tab inside the dialog. -->
        <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
        <div class="modal-backdrop" (click)="editing.set(null)"></div>
        <div
          class="modal"
          role="dialog"
          aria-modal="true"
          aria-label="Connection"
          cdkTrapFocus
          cdkTrapFocusAutoCapture
        >
          <div class="dialog-head">
            <span class="dialog-title">{{ draft.id ? 'Edit connection' : 'Add connection' }}</span>
            <button type="button" class="icon-btn" (click)="editing.set(null)" aria-label="Close">
              <app-icon name="x" [size]="14" />
            </button>
          </div>
          <div class="dialog-body">
            <label class="field">
              <span class="label-text">Name</span>
              <input
                class="input"
                [value]="draft.name"
                (input)="patchDraft({ name: $any($event.target).value })"
                placeholder="opencode"
              />
            </label>
            <label class="field">
              <span class="label-text">URL</span>
              <input
                class="input mono"
                [value]="draft.url"
                (input)="patchDraft({ url: $any($event.target).value })"
                placeholder="ws://localhost:8765"
              />
              @if (draft.url && !isValidUrl(draft.url)) {
                <span class="hint danger-text">Must be a ws:// or wss:// URL.</span>
              } @else if (draft.url && isInsecure(draft.url)) {
                <span class="hint warn-text">
                  This is a plain ws:// URL to a non-loopback host: traffic and any token in the URL
                  travel unencrypted. An ACP server can run commands on its host — prefer wss:// or
                  localhost.
                </span>
              }
            </label>
            <label class="row">
              <input
                type="checkbox"
                [checked]="draft.enabled"
                (change)="patchDraft({ enabled: $any($event.target).checked })"
              />
              <span>Enabled</span>
            </label>
            @if (!draft.id) {
              <div class="setup-hints">
                <span class="setup-title">Getting a ws:// URL</span>
                <p>
                  Install websocketd (<code>apt-get install websocketd</code> or
                  <code>brew install websocketd</code>), then put an agent behind it and connect
                  here at <code>ws://localhost:&lt;port&gt;</code>:
                </p>
                <ul class="recipes">
                  <li>
                    <span class="recipe-name">opencode</span>
                    <span class="recipe-cmds">
                      <code>websocketd --port 4097 opencode acp</code>
                    </span>
                    <code class="recipe-url">ws://localhost:4097</code>
                  </li>
                  <li>
                    <span class="recipe-name">claude</span>
                    <span class="recipe-cmds">
                      <code>npm install -g claude-agent-acp</code>
                      <code>websocketd --port 4098 claude-agent-acp</code>
                    </span>
                    <code class="recipe-url">ws://localhost:4098</code>
                  </li>
                  <li>
                    <span class="recipe-name">codex</span>
                    <span class="recipe-cmds">
                      <code>npm install -g codex-acp</code>
                      <code>websocketd --port 4099 codex-acp</code>
                    </span>
                    <code class="recipe-url">ws://localhost:4099</code>
                  </li>
                </ul>
                <p class="safety-note">
                  <app-icon name="warning" [size]="13" />
                  <span>
                    These endpoints have no authentication — only safe on a single-user machine
                    where no one else can access localhost.
                  </span>
                </p>
              </div>
            }
            @if (saveConflict()) {
              <span class="hint danger-text">
                This connection was removed in another tab since the dialog opened. Close the dialog
                to see the connections that remain.
              </span>
            }
          </div>
          <div class="dialog-foot">
            <button type="button" class="btn" (click)="editing.set(null)">Cancel</button>
            <button
              type="button"
              class="btn primary"
              [disabled]="!isValidUrl(draft.url)"
              (click)="save(draft)"
            >
              Save
            </button>
          </div>
        </div>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      height: 100%;
      overflow-y: auto;
    }
    .page {
      max-width: 860px;
      margin: 0 auto;
      padding: var(--pad-lg);
      display: flex;
      flex-direction: column;
      gap: var(--pad-lg);
    }
    .page-head {
      display: flex;
      align-items: center;
      gap: var(--pad-md);
    }
    .page-head h1 {
      margin: 0;
      font-size: 18px;
    }
    .empty-state {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: var(--pad-md);
      text-align: center;
      padding: 48px 24px;
      border: 1px dashed var(--border);
      border-radius: var(--radius-lg);
    }
    .empty-state h2 {
      margin: 0;
    }
    .empty-state p {
      margin: 0;
    }
    .conn-list {
      display: flex;
      flex-direction: column;
      gap: var(--pad-md);
    }
    .conn-card {
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      background: var(--bg-raised);
      padding: var(--pad-md) var(--pad-lg);
    }
    .conn-card.disabled {
      opacity: 0.6;
    }
    .conn-top {
      display: flex;
      align-items: center;
      gap: var(--pad-md);
    }
    .test-pending {
      display: flex;
      align-items: center;
      gap: 6px;
      border-top: 1px solid var(--border);
      margin-top: var(--pad-md);
      padding-top: var(--pad-md);
      color: var(--text-muted);
      font-size: 12.5px;
    }
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgb(0 0 0 / 0.35);
      z-index: 50;
    }
    .modal {
      position: fixed;
      top: 12vh;
      left: 50%;
      transform: translateX(-50%);
      z-index: 51;
      width: min(520px, calc(100vw - 32px));
      max-height: 76vh;
      overflow-y: auto;
      background: var(--bg-raised);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      box-shadow: 0 18px 50px rgb(0 0 0 / 0.35);
    }
    .danger-text {
      color: var(--danger);
    }
    .warn-text {
      color: var(--warn);
    }
    .setup-hints {
      border-top: 1px solid var(--border);
      margin-top: var(--pad-lg);
      padding-top: var(--pad-md);
      color: var(--text-muted);
      font-size: 12.5px;
    }
    .setup-hints p {
      margin: 0 0 var(--pad-sm);
    }
    .setup-title {
      display: block;
      font-weight: 600;
      color: var(--text);
      margin-bottom: var(--pad-xs);
    }
    .setup-hints code {
      font-family: var(--font-mono);
      font-size: 11.5px;
      background: var(--bg-sunk);
      padding: 1px 5px;
      border-radius: var(--radius-sm);
      overflow-wrap: break-word;
    }
    .recipes {
      list-style: none;
      margin: 0 0 var(--pad-md);
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: var(--pad-sm);
    }
    .recipes li {
      display: grid;
      grid-template-columns: 62px minmax(0, 1fr) auto;
      column-gap: var(--pad-md);
      align-items: baseline;
    }
    .recipe-name {
      font-weight: 600;
      color: var(--text);
    }
    .recipe-cmds {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .recipe-url {
      white-space: nowrap;
    }
    .safety-note {
      display: flex;
      align-items: flex-start;
      gap: 6px;
      color: var(--warn);
    }
    .safety-note app-icon {
      display: flex;
      flex: none;
      margin-top: 2px;
    }
  `,
})
export class ConnectionsPage {
  private readonly connections = inject(ConnectionService);
  private readonly menuService = inject(MenuService);

  readonly runtimes = this.connections.runtimes;
  readonly editing = signal<{
    id: string;
    name: string;
    url: string;
    enabled: boolean;
    order: number;
  } | null>(null);
  /** A save that found the connection removed in another tab. */
  readonly saveConflict = signal(false);
  readonly testResults = signal<Record<string, TestResult>>({});
  readonly testing = signal<string | null>(null);

  newConnectionDraft(): { id: string; name: string; url: string; enabled: boolean; order: number } {
    return { id: '', name: '', url: '', enabled: true, order: this.runtimes().length };
  }

  newConnection(): void {
    this.saveConflict.set(false);
    this.editing.set(this.newConnectionDraft());
  }

  editConnection(runtime: ConnectionRuntime): void {
    this.saveConflict.set(false);
    this.editing.set({ ...runtime.config });
  }

  patchDraft(patch: Partial<{ name: string; url: string; enabled: boolean }>): void {
    this.editing.update((draft) => (draft ? { ...draft, ...patch } : draft));
  }

  isValidUrl(url: string): boolean {
    return isValidConnectionUrl(url);
  }

  isInsecure(url: string): boolean {
    return isInsecureNonLoopback(url);
  }

  dotClass(runtime: ConnectionRuntime): string {
    switch (runtime.status()) {
      case 'ready':
        return 'ok';
      case 'connecting':
      case 'initializing':
      case 'reconnecting':
        return 'busy';
      case 'error':
        return 'error';
      case 'auth-required':
        return 'warn';
      default:
        return '';
    }
  }

  statusLabel(runtime: ConnectionRuntime): string {
    switch (runtime.status()) {
      case 'ready':
        return 'ready';
      case 'connecting':
        return 'connecting';
      case 'initializing':
        return 'initializing';
      case 'reconnecting':
        return 'reconnecting';
      case 'auth-required':
        return 'auth required';
      case 'error':
        return runtime.errorText() ? 'error' : 'idle';
      case 'disabled':
        return 'disabled';
      default:
        return 'idle';
    }
  }

  save(draft: { id: string; name: string; url: string; enabled: boolean; order: number }): void {
    if (!isValidConnectionUrl(draft.url)) return;
    const url = draft.url.trim();
    if (draft.id) {
      const saved = this.connections.updateConnection({
        id: draft.id,
        name: draft.name.trim() || url,
        url,
        enabled: draft.enabled,
        order: draft.order,
      });
      if (!saved) {
        // Removed in another tab since the dialog read it: there is nothing
        // here to edit, and the message says how to start again.
        this.saveConflict.set(true);
        return;
      }
    } else {
      this.connections.addConnection({ name: draft.name, url });
    }
    this.editing.set(null);
  }

  menu(runtime: ConnectionRuntime, event: Event): void {
    this.menuService.open(event.target as HTMLElement, [
      { label: 'Reconnect', icon: 'plug', action: () => runtime.reconnect() },
      { label: 'Refresh sessions', icon: 'refresh', action: () => void runtime.refresh() },
      { separator: true },
      {
        label: runtime.config.enabled ? 'Disable' : 'Enable',
        action: () => runtime.setEnabled(!runtime.config.enabled),
      },
      {
        label: 'Move up',
        disabled: this.runtimes()[0]?.id === runtime.id,
        action: () => this.move(runtime, -1),
      },
      {
        label: 'Move down',
        disabled: this.runtimes()[this.runtimes().length - 1]?.id === runtime.id,
        action: () => this.move(runtime, 1),
      },
      { separator: true },
      {
        label: 'Remove',
        icon: 'trash',
        danger: true,
        action: () => {
          if (confirm(`Remove connection "${runtime.config.name}"?`)) {
            this.connections.removeConnection(runtime.id);
          }
        },
      },
    ]);
  }

  private move(runtime: ConnectionRuntime, delta: number): void {
    const ids = this.runtimes().map((r) => r.id);
    const index = ids.indexOf(runtime.id);
    const target = index + delta;
    if (target < 0 || target >= ids.length) return;
    [ids[index], ids[target]] = [ids[target], ids[index]];
    this.connections.reorder(ids);
  }

  async test(runtime: ConnectionRuntime): Promise<void> {
    this.testing.set(runtime.id);
    try {
      const { adapter } = await negotiate(() => openWebSocketTransport(runtime.config.url));
      const caps = adapter.capabilities;
      const result: TestResult = {
        ok: true,
        agentName: caps.agent.title ?? caps.agent.name,
        agentVersion: caps.agent.version,
        protocolVersion: caps.protocolVersion,
        authMethods: caps.authMethods.map(
          (m) => `${m.name}${m.type === 'terminal' ? ' (terminal)' : ''}`,
        ),
        capabilities: caps,
      };
      adapter.dispose();
      this.testResults.update((r) => ({ ...r, [runtime.id]: result }));
    } catch (err) {
      this.testResults.update((r) => ({
        ...r,
        [runtime.id]: { ok: false, error: err instanceof Error ? err.message : String(err) },
      }));
    } finally {
      // Tests on different cards can overlap; clear only this one's pending row.
      this.testing.update((id) => (id === runtime.id ? null : id));
    }
  }
}
