/**
 * The green record an answered question leaves in the timeline, where the
 * form stood: the headline the request was asked under, and each question
 * above the chosen answer — never the options, which are the form's. The
 * answer is the user's own words, so the record wears the message band's
 * colours, and the transcript wraps it in `.entity.prompt`: previous / next
 * (Alt+Up / Alt+Down) step onto it as onto one of the user's messages.
 *
 * Client state, not the agent's — no agent replays an answer — so it dies
 * with the model it was recorded into
 * (`docs/decisions/answered-requests.md`).
 */
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type { AnswerEntity } from '../../../../core/acp/model/types';
import { Icon } from '../../../../ui/icon';

@Component({
  selector: 'app-answer-entity',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="answer">
      <div class="answer-head">
        <app-icon name="check" [size]="13" />
        <span class="answer-title">{{ entity().title }}</span>
      </div>
      @for (line of entity().lines; track $index) {
        <p class="answer-line">
          @if (line.question) {
            <span class="answer-q">{{ line.question }}</span>
          }
          <span class="answer-a">{{ line.answer }}</span>
        </p>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      padding: 6px 0;
    }
    /* The message band's colours: an answer is the user's own words. */
    .answer {
      padding: 10px 14px;
      border-radius: var(--radius-md);
      background: color-mix(in srgb, var(--accent) 9%, var(--bg));
      border: 1px solid var(--accent-border);
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .answer-head {
      display: flex;
      align-items: center;
      gap: 8px;
      color: var(--accent);
    }
    .answer-title {
      font-weight: 650;
      color: var(--text);
    }
    .answer-line {
      /* Each pair reads top to bottom, the muted question above its answer,
         aligned with the title text: past the 13px icon plus the head's 8px
         gap. */
      margin: 0 0 0 21px;
      display: flex;
      flex-direction: column;
      gap: 2px;
      line-height: 1.5;
    }
    .answer-q {
      color: var(--text-muted);
    }
    .answer-a {
      font-weight: 600;
      color: var(--text);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }
  `,
})
export class AnswerEntityView {
  readonly entity = input.required<AnswerEntity>();
}
