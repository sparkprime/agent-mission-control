import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
  input,
  signal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { ActivatedRoute, Router } from '@angular/router';
import { ConnectionService } from '../../core/state/connection.service';
import type { ConnectionRuntime } from '../../core/state/connection-runtime';
import { defaultHostAlias, effectiveHostAlias } from '../../core/state/host-groups';
import { A11yModule } from '@angular/cdk/a11y';
import { Icon } from '../../ui/icon';
import { MenuService } from '../../ui/menu';
import { isInsecureNonLoopback, isValidConnectionUrl } from '../../core/acp/transport/ws-transport';
import {
  DEFAULT_TICKET_EXCHANGE,
  certificateTrustUrl,
  isValidTicketEndpoint,
  isValidTicketSubprotocol,
  transportOpener,
} from '../../core/acp/transport/ticket-transport';
import { isValidTokenUrl, parseTokenHeaders } from '../../core/acp/transport/token-endpoint';
import { negotiate } from '../../core/acp/protocol/negotiate';
import type { AgentCapabilities, AuthMethod } from '../../core/acp/model/types';
import {
  PersistenceStore,
  type AuthType,
  type BackendType,
  type DisplayPreferences,
} from '../../core/persistence/local-storage';

interface TestResult {
  ok: boolean;
  error?: string;
  agentName?: string;
  agentVersion?: string;
  protocolVersion?: number;
  /** The login methods the agent advertised at `initialize`; the spec allows several. */
  authMethods: AuthMethod[];
  capabilities?: AgentCapabilities;
}

/**
 * What the connections dialog edits: one connection config, plus where the
 * ticket key of that config lives. A key saved with its section's
 * *remember* consent goes into the shared document; without it, this tab keeps the
 * key in its session storage and a new tab starts without it
 * (`docs/decisions/key-storage.md`).
 */
interface ConnectionDraft {
  id: string;
  name: string;
  url: string;
  hostAlias: string;
  /**
   * Carried, not edited: the dialog has no enabled switch — enable/disable is
   * the rail's and the card's menu, where it acts on a connection that
   * already exists. A new connection starts enabled; an edit preserves.
   */
  enabled: boolean;
  order: number;
  backend: BackendType;
  /** Which ticket credential the connection presents; `none` opens a plain socket. */
  auth: AuthType;
  /** The HTTP Basic username (`basic` only). */
  username: string;
  /** The typed secret: the Basic password, or the whole shared Bearer key. */
  key: string;
  /** The consent that stores the key in the shared document. */
  rememberKey: boolean;
  /** The ticket endpoint: a path, a whole `http(s)` URL, or empty for the connection's own path. */
  ticketEndpoint: string;
  /** The JSON path of the ticket in the endpoint's answer. */
  ticketJsonPath: string;
  /** What the ticket is appended to, to make the subprotocol offered; empty offers the bare ticket. */
  ticketSubprotocol: string;
  /** The URL whose answer carries the token (auth `token-endpoint`). */
  tokenUrl: string;
  /** The JSON path of the token in the answer; '' is OAuth's `access_token`. */
  tokenPath: string;
  /** The JSON path of the token's lifetime in seconds; '' is OAuth's `expires_in`. */
  expiresInPath: string;
  /** The mint's request headers, one Name: value pair per line; '' sends none. */
  tokenHeaders: string;
  /** Minutes to hold a token that states no lifetime; null is the default. */
  fallbackMinutes: number | null;
}

/**
 * `CapabilityMatrix` renders one Test result; `ConnectionManager` is the
 * Connections section of the Settings page: the connection cards with their
 * Test buttons, the add/edit dialog, and the auto-connect preference.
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
        @if (result().authMethods.length > 0) {
          <div class="auth-methods">
            <span class="auth-title">Advertised authentication methods</span>
            <ul>
              @for (method of result().authMethods; track method.id) {
                <li>
                  <strong>{{ method.name }}</strong>
                  <span class="badge muted">{{ method.type }}</span>
                  @if (method.description; as description) {
                    <span class="muted">{{ description }}</span>
                  }
                  @if (method.command; as command) {
                    <code>{{ command.command }} {{ command.args?.join(' ') }}</code>
                  }
                </li>
              }
            </ul>
          </div>
        }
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
    /* The spec allows several methods, so these are labelled rows below the
       matrix, not a summary chip. Information only: the agent authenticates
       itself, so there is nothing to act on here. */
    .auth-methods {
      margin-top: var(--pad-md);
      max-width: 560px;
      display: flex;
      flex-direction: column;
      gap: var(--pad-sm);
    }
    .auth-title {
      font-weight: 600;
      color: var(--text);
      font-size: 12.5px;
    }
    .auth-methods ul {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: var(--pad-sm);
    }
    .auth-methods li {
      display: flex;
      align-items: baseline;
      flex-wrap: wrap;
      gap: var(--pad-sm);
      font-size: 12.5px;
    }
    .auth-methods code {
      font-family: var(--font-mono);
      font-size: 11.5px;
      background: var(--bg-sunk);
      padding: 1px 5px;
      border-radius: var(--radius-sm);
      overflow-wrap: break-word;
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
  selector: 'app-connection-manager',
  imports: [Icon, CapabilityMatrix, A11yModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="card" id="connections">
      <div class="section-head">
        <h2>Connections</h2>
        <div class="grow"></div>
        <button type="button" class="btn primary" (click)="newConnection()">
          <app-icon name="plus" [size]="13" /> Add connection
        </button>
      </div>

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
              <span class="badge muted host-badge" [title]="hostTitle(runtime)">{{
                hostAlias(runtime)
              }}</span>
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
            <span class="dialog-title">{{
              draft.id ? 'Edit ACP Connection' : 'Add ACP Connection'
            }}</span>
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
            <label class="field">
              <span class="label-text">Host alias</span>
              <input
                class="input mono"
                [value]="draft.hostAlias"
                (input)="patchDraft({ hostAlias: $any($event.target).value })"
                [placeholder]="defaultHost(draft.url) || 'devbox'"
              />
              <span class="hint">
                Connections with the same host alias share one folder tree in the sidebar.
                @if (defaultHost(draft.url); as host) {
                  Leave blank to group by <code>{{ host }}</code>.
                } @else {
                  Leave blank to group by the URL hostname.
                }
              </span>
            </label>
            <label class="field">
              <span class="label-text">Backend</span>
              <select class="input" (change)="patchDraft({ backend: $any($event.target).value })">
                <option value="standard" [selected]="draft.backend === 'standard'">
                  Simple WebSocket
                </option>
                <option value="ticket" [selected]="draft.backend === 'ticket'">
                  Ticketed WebSocket
                </option>
              </select>
              @if (draft.backend === 'standard') {
                <span class="hint"> Simple covers every plain ACP WebSocket endpoint. </span>
              }
              @if (draft.backend === 'ticket') {
                <span class="hint">
                  The server accepts the given credential on a special-purpose HTTP endpoint,
                  returning a one-time ticket. This is provided via a WebSocket 'subprotocol'. ACP
                  does not define this exchange; the endpoint and subprotocol are set under
                  Advanced, and start out as acp-demux's.
                </span>
              }
            </label>
            @if (draft.backend === 'ticket') {
              <label class="field">
                <span class="label-text">Authentication</span>
                <select class="input" (change)="patchDraft({ auth: $any($event.target).value })">
                  <option value="none" [selected]="draft.auth === 'none'">None</option>
                  <option value="basic" [selected]="draft.auth === 'basic'">HTTP Basic</option>
                  <option value="shared-key" [selected]="draft.auth === 'shared-key'">
                    Shared key (Bearer)
                  </option>
                  <option value="token-endpoint" [selected]="draft.auth === 'token-endpoint'">
                    Token endpoint (browser sign-in)
                  </option>
                </select>
                @if (draft.auth === 'none') {
                  <span class="hint">
                    The connection opens a plain socket: no ticket exchange. A server that wants a
                    credential refuses it at the handshake.
                  </span>
                } @else if (draft.auth === 'basic') {
                  <span class="hint">
                    The username and password are sent as HTTP Basic to the server's ticket
                    endpoint, and answered with a one-time ticket.
                  </span>
                } @else if (draft.auth === 'shared-key') {
                  <span class="hint">
                    The key is sent whole as the Bearer credential to the server's ticket endpoint:
                    a static token, not one minted from an endpoint.
                  </span>
                } @else {
                  <span class="hint">
                    The browser signs in to a token endpoint — by Kerberos, a certificate or an
                    existing session, without interaction — and the answer's token goes to the
                    ticket exchange as a Bearer credential.
                  </span>
                }
              </label>
              @if (draft.auth === 'basic') {
                <label class="field">
                  <span class="label-text">Username</span>
                  <input
                    class="input"
                    autocomplete="off"
                    [value]="draft.username"
                    (input)="patchDraft({ username: $any($event.target).value })"
                    placeholder="optional"
                  />
                  <span class="hint">Both fields are optional.</span>
                </label>
                <label class="field">
                  <span class="label-text" id="secret-label">Password</span>
                  <span class="secret">
                    <input
                      class="input"
                      [type]="showSecret() ? 'text' : 'password'"
                      aria-labelledby="secret-label"
                      autocomplete="off"
                      [value]="draft.key"
                      (input)="patchDraft({ key: $any($event.target).value })"
                      placeholder="optional"
                    />
                    <button
                      type="button"
                      class="icon-btn reveal"
                      [attr.aria-label]="showSecret() ? 'Hide password' : 'Show password'"
                      (click)="showSecret.set(!showSecret())"
                    >
                      <app-icon [name]="showSecret() ? 'eyeOff' : 'eye'" [size]="14" />
                    </button>
                  </span>
                </label>
                <label class="row">
                  <input
                    type="checkbox"
                    [checked]="draft.rememberKey"
                    (change)="patchDraft({ rememberKey: $any($event.target).checked })"
                  />
                  <span>Remember the password in this browser</span>
                </label>
              }
              @if (draft.auth === 'shared-key') {
                <label class="field">
                  <span class="label-text" id="secret-label">Key</span>
                  <span class="secret">
                    <input
                      class="input"
                      [type]="showSecret() ? 'text' : 'password'"
                      aria-labelledby="secret-label"
                      autocomplete="off"
                      [value]="draft.key"
                      (input)="patchDraft({ key: $any($event.target).value })"
                      placeholder="the server's token"
                    />
                    <button
                      type="button"
                      class="icon-btn reveal"
                      [attr.aria-label]="showSecret() ? 'Hide key' : 'Show key'"
                      (click)="showSecret.set(!showSecret())"
                    >
                      <app-icon [name]="showSecret() ? 'eyeOff' : 'eye'" [size]="14" />
                    </button>
                  </span>
                </label>
                <label class="row">
                  <input
                    type="checkbox"
                    [checked]="draft.rememberKey"
                    (change)="patchDraft({ rememberKey: $any($event.target).checked })"
                  />
                  <span>Remember the key in this browser</span>
                </label>
              }
              @if (draft.auth === 'token-endpoint') {
                <label class="field">
                  <span class="label-text">Token URL</span>
                  <input
                    class="input mono"
                    [value]="draft.tokenUrl"
                    (input)="patchDraft({ tokenUrl: $any($event.target).value })"
                    placeholder="https://sso.example.corp/token"
                  />
                  @if (draft.tokenUrl && !validTokenUrl(draft.tokenUrl)) {
                    <span class="hint danger-text">Must be an http:// or https:// URL.</span>
                  }
                </label>
              }
              @if (draft.auth !== 'none') {
                <details class="advanced">
                  <summary>Advanced</summary>
                  <label class="field">
                    <span class="label-text">Ticket endpoint</span>
                    <input
                      class="input mono"
                      [value]="draft.ticketEndpoint"
                      (input)="patchDraft({ ticketEndpoint: $any($event.target).value })"
                    />
                    @if (!validTicketEndpoint(draft.ticketEndpoint)) {
                      <span class="hint danger-text">
                        Must be a path, or a whole http:// or https:// address.
                      </span>
                    } @else {
                      <span class="hint">
                        A path added to the connection's, a whole http(s) address, or empty for the
                        connection's own path. The credential is POSTed here.
                      </span>
                    }
                  </label>
                  <label class="field">
                    <span class="label-text">Ticket JSON path</span>
                    <input
                      class="input mono"
                      [value]="draft.ticketJsonPath"
                      (input)="patchDraft({ ticketJsonPath: $any($event.target).value })"
                    />
                    @if (!draft.ticketJsonPath.trim()) {
                      <span class="hint danger-text">Required.</span>
                    } @else {
                      <span class="hint">Where the endpoint's JSON answer carries the ticket.</span>
                    }
                  </label>
                  <label class="field">
                    <span class="label-text">Subprotocol prefix</span>
                    <input
                      class="input mono"
                      [value]="draft.ticketSubprotocol"
                      (input)="patchDraft({ ticketSubprotocol: $any($event.target).value })"
                    />
                    @if (!validTicketSubprotocol(draft.ticketSubprotocol)) {
                      <span class="hint danger-text">
                        Letters, digits and the symbols of an HTTP token only.
                      </span>
                    } @else {
                      <span class="hint">
                        The ticket is appended to this to make the subprotocol the socket offers;
                        empty offers the bare ticket.
                      </span>
                    }
                  </label>
                  @if (draft.auth === 'token-endpoint') {
                    <label class="field">
                      <span class="label-text">Token JSON path</span>
                      <input
                        class="input mono"
                        [value]="draft.tokenPath"
                        (input)="patchDraft({ tokenPath: $any($event.target).value })"
                        placeholder="access_token"
                      />
                    </label>
                    <label class="field">
                      <span class="label-text">Lifetime JSON path</span>
                      <input
                        class="input mono"
                        [value]="draft.expiresInPath"
                        (input)="patchDraft({ expiresInPath: $any($event.target).value })"
                        placeholder="expires_in"
                      />
                      <span class="hint">
                        Seconds. A token whose answer states none is held for its own JWT expiry,
                        then for the fallback lifetime below.
                      </span>
                    </label>
                    <label class="field">
                      <span class="label-text">Fallback lifetime (minutes)</span>
                      <input
                        class="input"
                        type="number"
                        min="1"
                        [value]="fallbackValue()"
                        (input)="
                          patchDraft({ fallbackMinutes: numberOrNull($any($event.target).value) })
                        "
                        placeholder="60"
                      />
                    </label>
                    <label class="field">
                      <span class="label-text">Request headers</span>
                      <textarea
                        class="input mono"
                        rows="3"
                        [value]="draft.tokenHeaders"
                        (input)="patchDraft({ tokenHeaders: $any($event.target).value })"
                        placeholder="Key1: Value1&#10;Key2: Value2"
                      ></textarea>
                      @if (tokenHeadersError(); as error) {
                        <span class="hint danger-text">{{ error }}</span>
                      } @else {
                        <span class="hint">
                          One Name: value pair per line, sent with every mint.
                        </span>
                      }
                    </label>
                  }
                </details>
              }
              @if (trustLink(); as link) {
                <div class="trust-row">
                  <span class="hint">
                    If the server's certificate is self-signed, it has to be accepted once in the
                    browser: open its page, accept the warning, then connect.
                  </span>
                  <a class="btn small" [href]="link" target="_blank" rel="noopener noreferrer">
                    Open the server's page
                  </a>
                </div>
              }
            }

            @if (draft.backend === 'standard') {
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
                      <code>npm install -g @agentclientprotocol/codex-acp</code>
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
              [disabled]="!canSave(draft)"
              (click)="save(draft)"
            >
              Save
            </button>
          </div>
        </div>
      }

      <label class="check">
        <input
          type="checkbox"
          [checked]="prefs().autoConnect"
          (change)="setAutoConnect($any($event.target).checked)"
        />
        <span>Connect to all agents when the page loads</span>
      </label>
    </section>
  `,
  styles: `
    :host {
      display: block;
    }
    .card {
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      background: var(--bg-raised);
      padding: var(--pad-lg);
      display: flex;
      flex-direction: column;
      gap: var(--pad-md);
    }
    .section-head {
      display: flex;
      align-items: center;
      gap: var(--pad-md);
    }
    .section-head h2 {
      margin: 0;
      font-size: 14px;
    }
    .check {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .check input {
      width: auto;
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
      top: calc(var(--visible-height, 100dvh) * 0.12);
      left: 50%;
      transform: translateX(-50%);
      z-index: 51;
      width: min(520px, calc(100vw - 32px));
      max-height: calc(var(--visible-height, 100dvh) * 0.76);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      background: var(--bg-raised);
      border: 1px solid var(--border);
      border-radius: var(--radius-lg);
      box-shadow: 0 18px 50px rgb(0 0 0 / 0.35);
    }
    /* The title and the buttons stay in view; the fields scroll between them. */
    .modal .dialog-head,
    .modal .dialog-foot {
      flex: none;
    }
    .modal .dialog-body {
      flex: 1 1 auto;
      min-height: 0;
      padding-bottom: var(--pad-lg);
    }
    .modal .dialog-foot {
      border-top: 1px solid var(--border);
      padding-top: var(--pad-lg);
    }
    .modal .dialog-body > :last-child {
      margin-bottom: 0;
    }
    .modal .dialog-body > .hint {
      display: block;
      margin-top: var(--pad-md);
      font-size: 12px;
    }
    .modal label.row {
      margin-bottom: var(--pad-lg);
    }
    .secret {
      position: relative;
      display: block;
    }
    .secret .input {
      padding-right: 34px;
    }
    .secret .reveal {
      position: absolute;
      top: 50%;
      right: 3px;
      transform: translateY(-50%);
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
    @media (width <= 600px) {
      .conn-top {
        flex-wrap: wrap;
      }
      .conn-top > strong {
        flex: 1 1 calc(100% - 24px);
      }
      .conn-top > .mono {
        flex-basis: 100%;
      }
      .recipes li {
        grid-template-columns: minmax(0, 1fr);
        row-gap: var(--pad-xs);
      }
      .recipe-url {
        white-space: normal;
      }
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
    .trust-row {
      display: flex;
      align-items: center;
      gap: var(--pad-md);
      border-top: 1px solid var(--border);
      margin-top: var(--pad-lg);
      padding-top: var(--pad-lg);
    }
    .trust-row .hint {
      flex: 1;
      margin: 0;
      color: var(--text-muted);
      font-size: 12px;
      line-height: 1.45;
    }
    .advanced {
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      padding: var(--pad-sm) var(--pad-md);
      margin-bottom: var(--pad-lg);
    }
    .advanced > :last-child {
      margin-bottom: var(--pad-sm);
    }
    .advanced summary {
      cursor: pointer;
      color: var(--text-muted);
      font-size: 12.5px;
      user-select: none;
    }
    .advanced[open] summary {
      margin-bottom: var(--pad-sm);
    }
  `,
})
export class ConnectionManager {
  private readonly connections = inject(ConnectionService);
  private readonly menuService = inject(MenuService);
  private readonly router = inject(Router);

  readonly runtimes = this.connections.runtimes;
  readonly editing = signal<ConnectionDraft | null>(null);
  /** A save that found the connection removed in another tab. */
  readonly saveConflict = signal(false);
  /** The dialog's password or key field shows its text; every opening starts hidden. */
  readonly showSecret = signal(false);
  readonly testResults = signal<Record<string, TestResult>>({});
  readonly testing = signal<string | null>(null);

  private readonly persistence = inject(PersistenceStore);
  readonly prefs = this.persistence.prefs;

  /**
   * The connection whose edit dialog the deep link asks for, as the route
   * fragment: the rail's Edit… navigates to /settings#<connection id>.
   */
  private readonly fragment = toSignal(inject(ActivatedRoute).fragment, { initialValue: null });

  constructor() {
    effect(() => {
      const id = this.fragment();
      if (!id) return;
      const runtime = this.runtimes().find((r) => r.id === id);
      if (runtime) {
        this.editConnection(runtime);
        document.getElementById('connections')?.scrollIntoView();
      }
      // Consume the fragment either way — the URL shows what the screen shows.
      void this.router.navigate([], { fragment: undefined, replaceUrl: true });
    });
  }

  setAutoConnect(enabled: boolean): void {
    this.persistence.updatePrefs({ autoConnect: enabled } as Partial<DisplayPreferences>);
  }

  newConnectionDraft(): ConnectionDraft {
    return {
      id: '',
      name: '',
      url: '',
      hostAlias: '',
      enabled: true,
      order: this.runtimes().length,
      backend: 'standard',
      auth: 'none',
      username: '',
      key: '',
      rememberKey: false,
      ...DEFAULT_TICKET_EXCHANGE,
      tokenUrl: '',
      tokenPath: '',
      expiresInPath: '',
      tokenHeaders: '',
      fallbackMinutes: null,
    };
  }

  newConnection(): void {
    this.saveConflict.set(false);
    this.showSecret.set(false);
    this.editing.set(this.newConnectionDraft());
  }

  editConnection(runtime: ConnectionRuntime): void {
    this.saveConflict.set(false);
    this.showSecret.set(false);
    // The key field shows the secret this tab knows (remembered in the
    // shared document, or kept in this tab's session storage), and the
    // checkbox reflects where it lives. A token endpoint has no typed secret
    // to prefill, and an unset fallback lifetime shows as the empty input.
    const config = runtime.config;
    const auth = this.connections.effectiveAuth(config);
    this.editing.set({
      ...config,
      key: auth && auth.kind !== 'token-endpoint' ? auth.key : '',
      rememberKey: !!config.key,
      fallbackMinutes: config.fallbackMinutes || null,
    });
  }

  patchDraft(patch: Partial<ConnectionDraft>): void {
    // A different credential is a different secret: it starts hidden.
    if (patch.auth !== undefined) this.showSecret.set(false);
    this.editing.update((draft) => (draft ? { ...draft, ...patch } : draft));
  }

  /** The `open the server's page` link: the server's own page, for wss:// URLs on the ticket backend. */
  trustLink(): string | null {
    const draft = this.editing();
    if (!draft || draft.backend !== 'ticket') return null;
    return certificateTrustUrl(draft.url);
  }

  defaultHost(url: string): string {
    return url.trim() ? defaultHostAlias(url) : '';
  }

  hostAlias(runtime: ConnectionRuntime): string {
    return effectiveHostAlias(runtime.config);
  }

  hostTitle(runtime: ConnectionRuntime): string {
    const custom = runtime.config.hostAlias.trim();
    return custom ? `Host alias: ${custom}` : `Host alias (from URL): ${this.hostAlias(runtime)}`;
  }

  isValidUrl(url: string): boolean {
    return isValidConnectionUrl(url);
  }

  /** A token endpoint has to be an http(s) URL; the danger hint says when it is not. */
  validTokenUrl(url: string): boolean {
    return isValidTokenUrl(url);
  }

  /** The ticket endpoint and subprotocol prefix must be usable when the exchange is configured. */
  validTicketEndpoint(value: string): boolean {
    return isValidTicketEndpoint(value);
  }

  validTicketSubprotocol(value: string): boolean {
    return isValidTicketSubprotocol(value);
  }

  /**
   * Save waits for a valid URL, a valid token URL and parseable request
   * headers when the auth is that, and a usable ticket endpoint, JSON path
   * and subprotocol prefix when a credential is exchanged.
   */
  canSave(draft: ConnectionDraft): boolean {
    if (!isValidConnectionUrl(draft.url)) return false;
    if (draft.backend !== 'ticket' || draft.auth === 'none') return true;
    return (
      isValidTicketEndpoint(draft.ticketEndpoint) &&
      draft.ticketJsonPath.trim() !== '' &&
      isValidTicketSubprotocol(draft.ticketSubprotocol) &&
      (draft.auth !== 'token-endpoint' ||
        (isValidTokenUrl(draft.tokenUrl) && parseTokenHeaders(draft.tokenHeaders).error === null))
    );
  }

  /** The fallback-lifetime input as a positive number, or null when empty or invalid. */
  numberOrNull(value: string): number | null {
    const n = Number(value);
    return value !== '' && Number.isFinite(n) && n > 0 ? n : null;
  }

  /** The fallback-lifetime input's value: the number, or empty when unset. */
  fallbackValue(): string {
    const minutes = this.editing()?.fallbackMinutes;
    return minutes === null || minutes === undefined ? '' : String(minutes);
  }

  /** The first headers line that is not a Name: value pair, for the danger hint. */
  tokenHeadersError(): string | null {
    return parseTokenHeaders(this.editing()?.tokenHeaders ?? '').error;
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

  save(draft: ConnectionDraft): void {
    if (!isValidConnectionUrl(draft.url)) return;
    if (draft.auth === 'token-endpoint' && parseTokenHeaders(draft.tokenHeaders).error !== null) {
      return;
    }
    // One write of every field, key routing included; a false means the
    // connection was removed in another tab since the dialog read it.
    const saved = this.connections.saveConnection(draft);
    if (!saved) {
      // Removed in another tab since the dialog read it: there is nothing
      // here to edit, and the message says how to start again.
      this.saveConflict.set(true);
      return;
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
      // The same transport path the runtime connects on: a ticketed socket
      // when the connection has a ticket credential, a plain one otherwise.
      const opener = transportOpener(
        runtime.config.url,
        this.connections.effectiveAuth(runtime.config),
        runtime.config,
      );
      const { adapter } = await negotiate(opener);
      const caps = adapter.capabilities;
      const result: TestResult = {
        ok: true,
        agentName: caps.agent.title ?? caps.agent.name,
        agentVersion: caps.agent.version,
        protocolVersion: caps.protocolVersion,
        authMethods: caps.authMethods,
        capabilities: caps,
      };
      adapter.dispose();
      this.testResults.update((r) => ({ ...r, [runtime.id]: result }));
      // The probe reached an endpoint the runtime believes is failed, and
      // proved everything a connect needs — the endpoint answers initialize
      // and advertises session/list — so the runtime retries the real
      // connection at once instead of keeping a failed badge on a live
      // endpoint. A runtime that is up is left alone, and a failed Test
      // changes nothing.
      const status = runtime.status();
      if (status === 'error' || status === 'auth-required' || status === 'reconnecting') {
        runtime.reconnect();
      }
    } catch (err) {
      this.testResults.update((r) => ({
        ...r,
        [runtime.id]: {
          ok: false,
          authMethods: [],
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    } finally {
      // Tests on different cards can overlap; clear only this one's pending row.
      this.testing.update((id) => (id === runtime.id ? null : id));
    }
  }
}
