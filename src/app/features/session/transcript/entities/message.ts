/**
 * User and agent messages. Agent text is rendered as markdown; user text is
 * shown verbatim, whitespace kept. Images and resource chips stay where they
 * were between the text runs. A message sent locally and not yet confirmed
 * is dimmed, and carries a "queued" badge while the agent holds it behind a
 * running turn.
 *
 * Images come from the user's attachments or the agent. Embedded data renders
 * as a thumbnail (click to enlarge); a remote `https` URI renders only after a
 * click, and any other URI is shown as text and never loaded. A replayed image
 * the agent did not keep arrives without data and is shown as a placeholder,
 * never dropped. `resource_link` and embedded resources show as chips; any
 * other content block type shows as an "unsupported content" chip.
 */
import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import type { ContentBlock, MessageEntity } from '../../../../core/acp/model/types';
import { Markdown } from '../../../../ui/markdown';
import { textRuns } from '../../../../ui/text-runs';
import { Icon } from '../../../../ui/icon';
import { formatBytes } from '../../../../ui/format';

/** An image block: embedded `data` renders directly, a remote `https` URI only after a click. */
@Component({
  selector: 'app-image-thumb',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (src()) {
      <button
        type="button"
        class="thumb"
        (click)="enlarged.set(!enlarged())"
        [attr.aria-label]="'Image, ' + label()"
      >
        <img [src]="src()" [alt]="label()" [class.big]="enlarged()" loading="lazy" />
        <span class="meta">{{ label() }}</span>
      </button>
    } @else if (placeholder()) {
      <button type="button" class="img-load chip" (click)="load.set(true)">
        <app-icon name="image" [size]="11" />
        Load image — {{ placeholder() }}
      </button>
    }
  `,
  styles: `
    .thumb {
      display: inline-flex;
      flex-direction: column;
      gap: 2px;
      padding: 0;
      border-radius: var(--radius-md);
      overflow: hidden;
      border: 1px solid var(--border);
      max-width: 100%;
    }
    .thumb img {
      display: block;
      max-width: 100%;
      max-height: 220px;
    }
    .thumb img.big {
      max-height: 70vh;
    }
    .meta {
      font-size: 10px;
      color: var(--text-faint);
      padding: 1px 6px;
      background: var(--bg-inset);
      text-align: left;
    }
  `,
})
class ImageThumb {
  readonly block = input.required<Extract<ContentBlock, { type: 'image' }>>();
  readonly load = signal(false);
  readonly enlarged = signal(false);

  readonly src = computed(() => {
    const block = this.block();
    if (block.data) {
      const mime = block.mimeType || 'image/png';
      return `data:${mime};base64,${block.data}`;
    }
    if (this.load() && block.uri && /^https:\/\//.test(block.uri)) {
      return block.uri;
    }
    return null;
  });

  readonly placeholder = computed(() => {
    const uri = this.block().uri;
    if (this.block().data) return null;
    if (!uri) return '(image without data)';
    if (!/^https:\/\//.test(uri)) return uri; // never fetched
    return this.load() ? null : uri;
  });

  label(): string {
    const block = this.block();
    const size = block.data ? formatBytes(Math.ceil((block.data.length * 3) / 4)) : '';
    return [block.mimeType || 'image', size].filter(Boolean).join(' · ');
  }
}

@Component({
  selector: 'app-message-entity',
  imports: [Markdown, Icon, ImageThumb],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="msg" [class]="entity().role" [class.local]="entity().local">
      <div class="who sr-only">{{ who() }}</div>
      <div class="body">
        @for (run of runs(); track $index) {
          @if (run.kind === 'text') {
            @if (entity().role === 'agent') {
              <app-markdown [text]="run.text" />
            } @else {
              <div class="user-text">{{ run.text }}</div>
            }
          } @else {
            @switch (run.block.type) {
              @case ('image') {
                <app-image-thumb [block]="asImage(run.block)" />
              }
              @case ('resource_link') {
                <span class="chip path" [title]="uriOf(run.block)">
                  <app-icon name="file" [size]="11" />
                  {{ nameOf(run.block) }}
                </span>
              }
              @case ('resource') {
                <span class="chip" [title]="resourceUriOf(run.block)">
                  <app-icon name="file" [size]="11" />
                  {{ resourceUriOf(run.block) }}
                </span>
              }
              @default {
                <span class="chip faint">unsupported content: {{ run.block.type }}</span>
              }
            }
          }
        }
        @if (entity().queued) {
          <span class="badge muted">queued</span>
        }
        @if (entity().deliveryUnconfirmed && showDeliveryStatus()) {
          <span class="badge muted">Delivery unconfirmed</span>
        }
      </div>
    </div>
  `,
  styles: `
    :host {
      display: block;
      padding: 6px 0;
    }
    .body {
      display: flex;
      flex-direction: column;
      gap: 6px;
      align-items: flex-start;
    }
    .body app-markdown {
      align-self: stretch;
    }
    /* The user's prompt is the transcript's strongest marker: a full-width,
       tinted band, so the eye can find where each turn starts. */
    .msg.user .body {
      padding: 10px 14px;
      border-radius: var(--radius-md);
      background: color-mix(in srgb, var(--accent) 9%, var(--bg));
      border: 1px solid var(--accent-border);
      align-items: stretch;
    }
    .msg.user .user-text {
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      line-height: 1.55;
      font-weight: 500;
    }
    .msg.local {
      opacity: 0.75;
    }
  `,
})
export class MessageEntityView {
  readonly showDeliveryStatus = input(true);
  readonly entity = input.required<MessageEntity>();

  /** Adjacent text blocks joined into runs, so streamed chunks form one document. */
  readonly runs = computed(() => textRuns(this.entity().content));

  who(): string {
    switch (this.entity().role) {
      case 'user':
        return 'You';
      case 'agent':
        return 'Agent';
      default:
        return 'Thought';
    }
  }

  asImage(block: ContentBlock): Extract<ContentBlock, { type: 'image' }> {
    return block as Extract<ContentBlock, { type: 'image' }>;
  }

  uriOf(block: ContentBlock): string {
    return String((block as { uri?: unknown }).uri ?? '');
  }

  nameOf(block: ContentBlock): string {
    return String((block as { name?: unknown }).name ?? '');
  }

  resourceUriOf(block: ContentBlock): string {
    return String((block as { resource?: { uri?: unknown } }).resource?.uri ?? '');
  }
}
