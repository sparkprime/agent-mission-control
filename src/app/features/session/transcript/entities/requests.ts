/**
 * The two kinds of request the agent makes of the user. Both render inline in
 * the transcript and are answered through `SessionStore`, which removes the
 * request once answered. A permission answer leaves nothing behind — the tool
 * call it authorises reports itself. An answered question is replaced by its
 * green record (`answer.ts`), a prompt landmark like the user's own messages
 * (`docs/decisions/answered-requests.md`).
 *
 * **Permission card.** The title, an optional markdown description, the subject
 * (the tool call as JSON, or the command), and one button per option, styled by
 * option kind: allow options are primary, reject options danger, any other
 * kind neutral. A request is announced (`role="alertdialog"`) but never takes
 * focus, so typing in the composer cannot answer it by accident. Once the card
 * itself is focused, the number keys pick the option shown on each button.
 * The close button answers "cancelled". If the agent withdraws the request the
 * card goes away; the transcript notes it.
 *
 * **Elicitation form.** Built from the request's field list: boolean, number,
 * a choice (radio list), a multi-choice (checkboxes) or text. Required fields
 * are marked, and Accept stays disabled until each has an answer. Decline and
 * Cancel answer without content. Accept records what was chosen — a chosen
 * option by its label, a typed answer verbatim, a boolean as Yes/No — and
 * Decline and Cancel record one line of their own; the record rides the
 * response to `SessionStore.respondElicitation`. Each question reads top to
 * bottom, text then
 * answers; an agent's `<name>_custom` text field next to a choice is folded
 * into it as a last "Type your own answer" option rather than shown as a
 * second question. Every free-text answer — the plain-text question and the
 * "Type your own answer" box — is a multiline box that grows with what is
 * typed, like the composer's (src/app/features/session/composer/composer.ts).
 * A URL-mode elicitation shows the address in full and opens it only after a
 * confirmation; its "Done" answers cancel.
 */
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  linkedSignal,
  signal,
} from '@angular/core';
import type {
  AnswerLine,
  ElicitationField,
  ElicitationRequest,
  PermissionOption,
  PermissionRequest,
} from '../../../../core/acp/model/types';
import { Icon } from '../../../../ui/icon';
import { SessionStore } from '../../../../core/state/session.store';
import { Markdown } from '../../../../ui/markdown';

@Component({
  selector: 'app-permission-card',
  imports: [Icon, Markdown],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(keydown)': 'onKey($event)',
  },
  template: `
    <div class="card" role="alertdialog" aria-label="Permission request" tabindex="0" #card>
      <div class="card-head">
        <app-icon name="warning" [size]="14" />
        <span class="card-title grow ellipsis">{{ request().title }}</span>
        <button type="button" class="icon-btn" (click)="cancel()" aria-label="Dismiss request">
          <app-icon name="x" [size]="13" />
        </button>
      </div>
      @if (request().description) {
        <div class="card-desc"><app-markdown [text]="request().description!" /></div>
      }
      @if (subjectSummary()) {
        <pre class="card-subject">{{ subjectSummary() }}</pre>
      }
      <div class="card-actions">
        @for (option of options(); track option.optionId; let i = $index) {
          <button
            type="button"
            class="btn"
            [class.primary]="option.kind === 'allow_once' || option.kind === 'allow_always'"
            [class.danger]="option.kind === 'reject_once' || option.kind === 'reject_always'"
            (click)="select(option)"
          >
            {{ option.name }} <span class="key-hint">{{ i + 1 }}</span>
          </button>
        }
      </div>
    </div>
  `,
  styles: `
    :host {
      display: block;
      max-width: 74ch;
    }
    .card {
      border: 1px solid var(--amber);
      background: var(--bg-raised);
      border-radius: var(--radius-lg);
      margin: var(--pad-md) 0;
      box-shadow: 0 4px 18px rgb(0 0 0 / 0.12);
      overflow: hidden;
    }
    .card:focus-visible {
      outline: 2px solid var(--text);
      outline-offset: 2px;
    }
    .card-head {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      background: var(--amber-soft);
      color: var(--amber);
    }
    .card-title {
      font-weight: 700;
    }
    .card-desc {
      padding: 6px 12px;
      color: var(--text-muted);
      font-size: 12.5px;
    }
    .card-subject {
      margin: 0;
      padding: 8px 12px;
      background: var(--bg-sunk);
      font-family: var(--font-mono);
      font-size: 12px;
      max-height: 220px;
      overflow: auto;
      white-space: pre-wrap;
    }
    .card-actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--pad-sm);
      padding: 10px 12px;
    }
    .key-hint {
      font-size: 10px;
      opacity: 0.6;
      border: 1px solid currentColor;
      border-radius: 3px;
      padding: 0 3px;
      margin-left: 4px;
    }
  `,
})
export class PermissionCard {
  readonly request = input.required<PermissionRequest>();
  private readonly sessionStore = inject(SessionStore);

  readonly options = computed<PermissionOption[]>(() => this.request().options);

  readonly subjectSummary = computed(() => {
    const subject = this.request().subject;
    if (!subject) return null;
    if (subject.type === 'tool_call') {
      const toolCall = (subject as { toolCall?: unknown }).toolCall;
      if (toolCall) {
        try {
          return JSON.stringify(toolCall, null, 2);
        } catch {
          return String(toolCall);
        }
      }
      return null;
    }
    if (subject.type === 'command') {
      const command = (subject as { command?: unknown }).command;
      return command ? String(command) : null;
    }
    try {
      return JSON.stringify(subject, null, 2);
    } catch {
      return String(subject);
    }
  });

  onKey(event: KeyboardEvent): void {
    const index = Number(event.key) - 1;
    if (Number.isInteger(index) && index >= 0 && index < this.options().length) {
      event.preventDefault();
      this.select(this.options()[index]);
    }
  }

  select(option: PermissionOption): void {
    this.sessionStore.respondPermission(this.request(), {
      outcome: 'selected',
      optionId: option.optionId,
    });
  }

  cancel(): void {
    this.sessionStore.respondPermission(this.request(), { outcome: 'cancelled' });
  }
}

/** Everything the form needs to render one question. */
interface FormField extends ElicitationField {
  control: 'boolean' | 'number' | 'single' | 'multi' | 'text';
  /** Fixed answers, for `single` and `multi`. */
  choices: { value: string; label: string; description: string | null }[];
  /** Sibling free-text field that acts as one more answer to this question. */
  customKey: string | null;
  /** Short label above the question text; empty when there is nothing to add. */
  heading: string;
}

let nextFormId = 0;

function controlOf(field: ElicitationField): FormField['control'] {
  if (field.type === 'boolean') return 'boolean';
  if (field.type === 'number' || field.type === 'integer') return 'number';
  if (field.multiSelect?.options?.length || field.multiSelect?.values?.length) return 'multi';
  if (field.enumValues?.length || field.enumOptions?.length) return 'single';
  return 'text';
}

function choicesOf(field: ElicitationField): FormField['choices'] {
  const options = field.multiSelect?.options ?? field.enumOptions;
  if (options?.length) {
    return options.map((o) => ({
      value: o.const,
      label: o.title,
      description: o.description || null,
    }));
  }
  const values = field.multiSelect?.values ?? field.enumValues ?? [];
  return values.map((v) => ({ value: v, label: v, description: null }));
}

/** One line tall, growing with the content until the cap, then scrolling. */
function autosize(el: HTMLTextAreaElement): void {
  el.style.height = 'auto';
  el.style.height = `${Math.min(240, el.scrollHeight)}px`;
}

@Component({
  selector: 'app-elicitation-form',
  imports: [Icon],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="card" role="dialog" aria-label="Agent question">
      <div class="card-head">
        <app-icon name="info" [size]="14" />
        <span class="card-title grow">{{ request().message }}</span>
      </div>

      @if (request().mode === 'url') {
        <div class="url-mode">
          <div class="url mono">{{ request().url }}</div>
          <div class="row">
            <button type="button" class="btn primary" (click)="openUrl()">Open link</button>
            <button type="button" class="btn" (click)="respond('cancel')">Done</button>
          </div>
        </div>
      } @else {
        <form class="form" novalidate (submit)="$event.preventDefault()">
          @for (field of view(); track field.name) {
            <div
              class="field"
              [attr.role]="
                field.control === 'single'
                  ? 'radiogroup'
                  : field.control === 'multi'
                    ? 'group'
                    : null
              "
              [attr.aria-labelledby]="field.heading ? domId(field, 'title') : null"
              [attr.aria-describedby]="field.description ? domId(field, 'desc') : null"
            >
              @if (field.control !== 'boolean') {
                @if (field.heading) {
                  <span
                    class="field-title"
                    [class.solo]="!field.description"
                    [id]="domId(field, 'title')"
                  >
                    {{ field.heading }}
                    @if (field.required) {
                      <span class="req" title="Required">*</span>
                    }
                  </span>
                }
                @if (field.description) {
                  <p class="field-desc" [id]="domId(field, 'desc')">{{ field.description }}</p>
                }
              }

              @switch (field.control) {
                @case ('boolean') {
                  <label class="choice" [class.selected]="value(field.name) === true">
                    <input
                      type="checkbox"
                      [name]="field.name"
                      [checked]="value(field.name) === true"
                      (change)="setValue(field.name, $any($event.target).checked)"
                    />
                    <span class="choice-text">
                      <span class="choice-label">
                        {{ field.title || field.name }}
                        @if (field.required) {
                          <span class="req" title="Required">*</span>
                        }
                      </span>
                      @if (field.description) {
                        <span class="choice-desc">{{ field.description }}</span>
                      }
                    </span>
                  </label>
                }
                @case ('number') {
                  <input
                    class="input"
                    type="number"
                    [name]="field.name"
                    [attr.aria-labelledby]="field.heading ? domId(field, 'title') : null"
                    [value]="value(field.name) ?? ''"
                    (input)="setValue(field.name, $any($event.target).value)"
                  />
                }
                @case ('single') {
                  <div class="choices">
                    @for (choice of field.choices; track choice.value) {
                      <label class="choice" [class.selected]="isChosen(field, choice.value)">
                        <input
                          type="radio"
                          [name]="field.name"
                          [value]="choice.value"
                          [checked]="isChosen(field, choice.value)"
                          (change)="choose(field, choice.value, true)"
                        />
                        <span class="choice-text">
                          <span class="choice-label">{{ choice.label }}</span>
                          @if (choice.description) {
                            <span class="choice-desc">{{ choice.description }}</span>
                          }
                        </span>
                      </label>
                    }
                    @if (field.customKey) {
                      <label class="choice" [class.selected]="isCustomOn(field)">
                        <input
                          type="radio"
                          [name]="field.name"
                          value=""
                          [checked]="isCustomOn(field)"
                          (change)="chooseCustom(field, true)"
                        />
                        <span class="choice-text grow">
                          <span class="choice-label">Type your own answer</span>
                          @if (isCustomOn(field)) {
                            <textarea
                              class="input"
                              rows="1"
                              [name]="field.customKey"
                              aria-label="Your own answer"
                              [value]="value(field.customKey) ?? ''"
                              (input)="onText($any($event.target), field.customKey)"
                            ></textarea>
                          }
                        </span>
                      </label>
                    }
                  </div>
                }
                @case ('multi') {
                  <div class="choices">
                    @for (choice of field.choices; track choice.value) {
                      <label class="choice" [class.selected]="isChosen(field, choice.value)">
                        <input
                          type="checkbox"
                          [name]="field.name"
                          [value]="choice.value"
                          [checked]="isChosen(field, choice.value)"
                          (change)="choose(field, choice.value, $any($event.target).checked)"
                        />
                        <span class="choice-text">
                          <span class="choice-label">{{ choice.label }}</span>
                          @if (choice.description) {
                            <span class="choice-desc">{{ choice.description }}</span>
                          }
                        </span>
                      </label>
                    }
                    @if (field.customKey) {
                      <label class="choice" [class.selected]="isCustomOn(field)">
                        <input
                          type="checkbox"
                          [name]="field.name"
                          value=""
                          [checked]="isCustomOn(field)"
                          (change)="chooseCustom(field, $any($event.target).checked)"
                        />
                        <span class="choice-text grow">
                          <span class="choice-label">Type your own answer</span>
                          @if (isCustomOn(field)) {
                            <textarea
                              class="input"
                              rows="1"
                              [name]="field.customKey"
                              aria-label="Your own answer"
                              [value]="value(field.customKey) ?? ''"
                              (input)="onText($any($event.target), field.customKey)"
                            ></textarea>
                          }
                        </span>
                      </label>
                    }
                  </div>
                }
                @default {
                  <textarea
                    class="input"
                    rows="1"
                    [name]="field.name"
                    [attr.aria-labelledby]="field.heading ? domId(field, 'title') : null"
                    [value]="value(field.name) ?? ''"
                    (input)="onText($any($event.target), field.name)"
                  ></textarea>
                }
              }
            </div>
          }
          <div class="row actions">
            <button type="button" class="btn primary" [disabled]="!valid()" (click)="accept()">
              Accept
            </button>
            <button type="button" class="btn" (click)="respond('decline')">Decline</button>
            <button type="button" class="btn" (click)="respond('cancel')">Cancel</button>
          </div>
        </form>
      }
    </div>
  `,
  styles: `
    :host {
      display: block;
      max-width: 74ch;
    }
    /* Like the permission card: the agent has stopped and is waiting on the
       user, which blocks progress. */
    .card {
      border: 1px solid var(--amber);
      background: var(--bg-raised);
      border-radius: var(--radius-lg);
      margin: var(--pad-md) 0;
      box-shadow: 0 4px 18px rgb(0 0 0 / 0.12);
      overflow: hidden;
    }
    .card-head {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 8px 12px;
      background: var(--amber-soft);
      color: var(--amber);
    }
    .card-title {
      font-weight: 650;
    }
    .form {
      padding: var(--pad-lg);
      display: flex;
      flex-direction: column;
      gap: var(--pad-lg);
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: 6px;
      min-width: 0;
    }
    .field-title {
      font-size: 11.5px;
      font-weight: 650;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      color: var(--text-muted);
    }
    .field-title.solo {
      font-size: 14px;
      letter-spacing: 0;
      text-transform: none;
      color: var(--text);
    }
    .field-desc {
      margin: 0;
      font-size: 14px;
      line-height: 1.45;
      color: var(--text);
    }
    .req {
      color: var(--danger);
    }
    .choices {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .choice {
      display: flex;
      align-items: flex-start;
      gap: 10px;
      padding: 6px 10px;
      border: 1px solid var(--border);
      border-radius: var(--radius-md);
      background: var(--bg-raised);
      cursor: pointer;
    }
    .choice:hover {
      background: var(--bg-hover);
    }
    .choice.selected {
      border-color: var(--border-strong);
      background: var(--bg-inset);
    }
    .choice > input {
      flex: none;
      margin-top: 3px;
    }
    .choice-text {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .choice-text.grow {
      flex: 1;
    }
    .choice-label {
      font-weight: 600;
    }
    .choice-desc {
      color: var(--text-muted);
      font-size: 12.5px;
    }
    .choice-text > .input {
      margin-top: 4px;
    }
    textarea.input {
      resize: none;
    }
    .url-mode {
      padding: var(--pad-lg);
      display: flex;
      flex-direction: column;
      gap: var(--pad-md);
    }
    .url {
      font-size: 12px;
      word-break: break-all;
      background: var(--bg-sunk);
      padding: 8px;
      border-radius: var(--radius-sm);
    }
    .actions {
      justify-content: flex-end;
    }
  `,
})
export class ElicitationForm {
  readonly request = input.required<ElicitationRequest>();
  private readonly sessionStore = inject(SessionStore);
  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly formId = `elicitation-${nextFormId++}`;

  readonly values = linkedSignal<Record<string, unknown>>(() => {
    const defaults: Record<string, unknown> = {};
    for (const field of this.request().fields ?? []) {
      if (field.default !== undefined && field.default !== null)
        defaults[field.name] = field.default;
    }
    return defaults;
  });

  /** Fields whose "Type your own answer" choice is selected. */
  private readonly customOn = signal<ReadonlySet<string>>(new Set());

  /** The questions to show: sibling `_custom` fields are folded into theirs. */
  readonly view = computed<FormField[]>(() => {
    const request = this.request();
    const required = new Set(request.requiredFields ?? []);
    const all = (request.fields ?? []).map((f) => ({
      ...f,
      required: f.required || required.has(f.name),
    }));
    const folded = new Set<string>();
    const fields = all.map((f): FormField => {
      const control = controlOf(f);
      let customKey: string | null = null;
      if (control === 'single' || control === 'multi') {
        const sibling = all.find((o) => o.name === `${f.name}_custom` && controlOf(o) === 'text');
        if (sibling) {
          customKey = sibling.name;
          folded.add(sibling.name);
        }
      }
      return {
        ...f,
        control,
        choices: choicesOf(f),
        customKey,
        heading: f.title || (f.description ? '' : f.name),
      };
    });
    return fields.filter((f) => !folded.has(f.name));
  });

  domId(field: FormField, part: 'title' | 'desc'): string {
    return `${this.formId}-${field.name}-${part}`;
  }

  value(name: string): unknown {
    return this.values()[name];
  }

  setValue(name: string, raw: unknown): void {
    const field = this.request().fields?.find((f) => f.name === name);
    let value = raw;
    if (field && (field.type === 'number' || field.type === 'integer')) {
      value = raw === '' ? null : Number(raw);
    }
    this.values.update((v) => ({ ...v, [name]: value }));
  }

  /** A free-text answer stores what was typed and grows its box to fit it. */
  onText(target: HTMLTextAreaElement, name: string): void {
    this.setValue(name, target.value);
    autosize(target);
  }

  isChosen(field: FormField, value: string): boolean {
    const current = this.values()[field.name];
    return field.control === 'multi'
      ? Array.isArray(current) && current.includes(value)
      : current === value;
  }

  isCustomOn(field: FormField): boolean {
    return this.customOn().has(field.name);
  }

  choose(field: FormField, value: string, checked: boolean): void {
    if (field.control === 'multi') {
      const current = this.values()[field.name];
      const others = (Array.isArray(current) ? (current as string[]) : []).filter(
        (v) => v !== value,
      );
      this.setValue(field.name, checked ? [...others, value] : others);
      return;
    }
    this.setValue(field.name, value);
    this.setCustom(field.name, false);
  }

  chooseCustom(field: FormField, on: boolean): void {
    this.setCustom(field.name, on);
    if (!on) return;
    if (field.control === 'single') this.setValue(field.name, undefined);
    afterNextRender(
      () => {
        const box = this.host.nativeElement.querySelector<HTMLTextAreaElement>(
          `textarea[name="${field.customKey}"]`,
        );
        if (!box) return;
        box.focus();
        autosize(box);
      },
      { injector: this.injector },
    );
  }

  private setCustom(name: string, on: boolean): void {
    this.customOn.update((current) => {
      const next = new Set(current);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
  }

  private customText(field: FormField): string {
    if (!field.customKey || !this.customOn().has(field.name)) return '';
    return String(this.values()[field.customKey] ?? '').trim();
  }

  private answered(field: FormField): boolean {
    if (this.customText(field) !== '') return true;
    const value = this.values()[field.name];
    if (Array.isArray(value)) return value.length > 0;
    return value !== undefined && value !== null && value !== '';
  }

  valid(): boolean {
    return this.view().every((field) => !field.required || this.answered(field));
  }

  accept(): void {
    const content: Record<string, unknown> = {};
    const lines: AnswerLine[] = [];
    for (const field of this.view()) {
      const value = this.values()[field.name];
      if (Array.isArray(value)) {
        if (value.length > 0) content[field.name] = value;
      } else if (value !== undefined) {
        content[field.name] = value;
      }
      const custom = this.customText(field);
      if (field.customKey && custom !== '') content[field.customKey] = custom;
      const answer = this.answerOf(field);
      if (answer !== null) {
        lines.push({ question: field.description || field.title || field.name, answer });
      }
    }
    this.sessionStore.respondElicitation(this.request(), { action: 'accept', content }, lines);
  }

  /**
   * The text one field's chosen answer reads as in the record, or null when
   * the field was left unanswered. A typed own answer wins verbatim; a
   * chosen option reads its label; a boolean is Yes/No.
   */
  private answerOf(field: FormField): string | null {
    const custom = this.customText(field);
    if (custom !== '') return custom;
    const value = this.values()[field.name];
    if (field.control === 'boolean') {
      return value === true ? 'Yes' : value === false ? 'No' : null;
    }
    if (Array.isArray(value)) {
      const labels = value.map((v) => field.choices.find((c) => c.value === v)?.label ?? String(v));
      return labels.length > 0 ? labels.join(', ') : null;
    }
    if (value === undefined || value === null || value === '') return null;
    if (field.control === 'single') {
      return field.choices.find((c) => c.value === value)?.label ?? String(value);
    }
    return String(value);
  }

  respond(action: 'decline' | 'cancel'): void {
    // URL mode's "Done" answers cancel without anything answered in-app, so
    // there is nothing to record (docs/decisions/answered-requests.md).
    const lines =
      this.request().mode === 'url'
        ? null
        : [{ question: '', answer: action === 'decline' ? 'Declined' : 'Cancelled' }];
    this.sessionStore.respondElicitation(this.request(), { action }, lines);
  }

  openUrl(): void {
    const url = this.request().url ?? '';
    if (confirm(`Open this URL?\n\n${url}`)) {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }
}
