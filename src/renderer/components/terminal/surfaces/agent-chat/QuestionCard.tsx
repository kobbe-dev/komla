import { ChatCircleText, Check } from '@phosphor-icons/react';
import React, { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

import type {
  AgentChatEntry,
  AgentChatQuestionAnswers,
  AgentChatQuestionField,
} from '../../../../../shared/types/agent-chat';

type QuestionEntry = Extract<AgentChatEntry, { type: 'question' }>;
type ChoiceField = Extract<AgentChatQuestionField, { kind: 'choice' }>;

/** What was answered, in a line: the options' labels, the text typed, yes or no. */
export function answerSummary(entry: QuestionEntry): string {
  const answers = entry.answers ?? {};
  return entry.fields
    .flatMap((field) => {
      const value = Object.hasOwn(answers, field.key) ? answers[field.key] : undefined;
      if (value === undefined || value === '') return [];
      if (field.kind === 'choice') {
        const values = Array.isArray(value) ? value : [String(value)];
        return values.map(
          (item) => field.options.find((option) => option.value === item)?.label ?? item
        );
      }
      if (field.kind === 'boolean') return [`${field.title ?? field.key}: ${value ? 'yes' : 'no'}`];
      return [String(value)];
    })
    .join(', ');
}

/** Whether a value counts as answered: picked, typed or ticked. */
function isAnswered(value: AgentChatQuestionAnswers[string] | undefined): boolean {
  if (value === undefined) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  return true;
}

/**
 * A question the agent asks, as Claude Code's AskUserQuestion: its options are buttons, with a box
 * for an answer of the user's own. With one question to pick one option for, a click answers it,
 * as the CLI's picker does; otherwise the picks go with Submit. Skip tells the agent no answer came.
 */
export function QuestionCard({
  entry,
  onAnswer,
}: {
  entry: QuestionEntry;
  onAnswer: (entryId: string, answers: AgentChatQuestionAnswers | null) => void;
}) {
  const [answers, setAnswers] = useState<AgentChatQuestionAnswers>({});

  if (entry.outcome) {
    const summary = answerSummary(entry);
    return (
      <div className="flex items-start gap-2 px-1 text-[13px] text-muted-foreground">
        <ChatCircleText className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 break-words">
          {entry.message}
          <span className="text-foreground">
            {' '}
            {entry.outcome === 'answered'
              ? `→ ${summary || 'no answer'}`
              : entry.outcome === 'skipped'
                ? '→ skipped'
                : '→ cancelled'}
          </span>
        </span>
      </div>
    );
  }

  const invalidNumber = entry.fields.some((field) => {
    const value = answers[field.key];
    return (
      typeof value === 'number' &&
      (field.kind === 'number' || field.kind === 'integer') &&
      ((field.kind === 'integer' && !Number.isInteger(value)) ||
        (field.minimum !== undefined && value < field.minimum) ||
        (field.maximum !== undefined && value > field.maximum))
    );
  });
  const choices = entry.fields.filter((field): field is ChoiceField => field.kind === 'choice');
  // One question to pick one option for, and nothing else it needs: a click is the answer.
  const quick =
    !invalidNumber &&
    choices.length === 1 &&
    !choices[0].multiple &&
    entry.fields.every((field) => field === choices[0] || !field.required);
  const set = (key: string, value: AgentChatQuestionAnswers[string] | undefined) =>
    setAnswers((current) => {
      const { [key]: _, ...rest } = current;
      return value === undefined ? rest : { ...rest, [key]: value };
    });
  const submit = (given: AgentChatQuestionAnswers) => {
    const filled = Object.fromEntries(
      Object.entries(given).filter(([, value]) => isAnswered(value))
    );
    onAnswer(entry.id, filled);
  };
  const missingRequired = entry.fields.some(
    (field) =>
      field.required && (!Object.hasOwn(answers, field.key) || !isAnswered(answers[field.key]))
  );
  const anyAnswer = Object.values(answers).some(isAnswered);

  return (
    <div
      className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5"
      role="group"
      aria-label="Question"
    >
      <div className="mb-2.5 flex items-start gap-2 text-[13px]">
        <ChatCircleText className="mt-0.5 size-4 shrink-0 text-primary" />
        <div className="min-w-0 font-medium break-words whitespace-pre-wrap select-text">
          {entry.message}
        </div>
      </div>
      <div className="flex flex-col gap-3 pl-6">
        {entry.fields.map((field) => (
          <QuestionField
            key={field.key}
            field={field}
            value={Object.hasOwn(answers, field.key) ? answers[field.key] : undefined}
            onChange={(value) => set(field.key, value)}
            onPick={
              quick && field.kind === 'choice'
                ? (value) => submit({ ...answers, [field.key]: value })
                : undefined
            }
            onEnter={() => {
              if (!invalidNumber && !missingRequired && anyAnswer) submit(answers);
            }}
          />
        ))}
        <div className="flex gap-1.5">
          {!quick && (
            <Button
              size="sm"
              className="h-7 text-xs"
              disabled={invalidNumber || missingRequired || !anyAnswer}
              onClick={() => submit(answers)}
            >
              Submit
            </Button>
          )}
          {quick && anyAnswer && (
            <Button
              size="sm"
              className="h-7 text-xs"
              disabled={missingRequired}
              onClick={() => submit(answers)}
            >
              Send answer
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 text-xs"
            onClick={() => onAnswer(entry.id, null)}
          >
            Skip
          </Button>
        </div>
      </div>
    </div>
  );
}

function QuestionField({
  field,
  value,
  onChange,
  onPick,
  onEnter,
}: {
  field: AgentChatQuestionField;
  value: AgentChatQuestionAnswers[string] | undefined;
  onChange: (value: AgentChatQuestionAnswers[string] | undefined) => void;
  /** Set when picking an option answers the question. */
  onPick?: (value: string) => void;
  onEnter: () => void;
}) {
  const heading = (field.title || field.description) && (
    <div className="mb-1 text-xs">
      {field.title && <span className="font-medium text-foreground">{field.title}</span>}
      {field.title && field.description && ' '}
      {field.description && field.kind === 'choice' && (
        <span className="text-muted-foreground">{field.description}</span>
      )}
    </div>
  );

  if (field.kind === 'choice') {
    const picked = new Set(Array.isArray(value) ? value : typeof value === 'string' ? [value] : []);
    return (
      <div
        role={field.multiple ? 'group' : 'radiogroup'}
        aria-label={field.title ?? field.description}
      >
        {heading}
        <div className="flex flex-col gap-1">
          {field.options.map((option) => {
            const isPicked = picked.has(option.value);
            return (
              <button
                key={option.value}
                type="button"
                role={field.multiple ? 'checkbox' : 'radio'}
                aria-checked={isPicked}
                className={cn(
                  'flex w-full items-start gap-2 rounded-md border px-2.5 py-1.5 text-left text-[13px] transition-colors',
                  isPicked
                    ? 'border-primary/60 bg-primary/10'
                    : 'border-border bg-card hover:border-primary/40 hover:bg-accent'
                )}
                onClick={() => {
                  if (onPick) return onPick(option.value);
                  if (!field.multiple) return onChange(isPicked ? undefined : option.value);
                  const next = new Set(picked);
                  if (isPicked) next.delete(option.value);
                  else next.add(option.value);
                  onChange(next.size > 0 ? [...next] : undefined);
                }}
              >
                <span
                  className={cn(
                    'mt-0.5 flex size-3.5 shrink-0 items-center justify-center border',
                    field.multiple ? 'rounded-[4px]' : 'rounded-full',
                    isPicked
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-muted-foreground/55'
                  )}
                >
                  {isPicked && <Check weight="bold" className="size-2.5" />}
                </span>
                <span className="min-w-0">
                  <span className="font-medium">{option.label}</span>
                  {option.description && (
                    <span className="block text-xs text-muted-foreground">
                      {option.description}
                    </span>
                  )}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    );
  }

  if (field.kind === 'boolean') {
    return (
      <label className="flex items-center gap-2 text-[13px]">
        <span>{field.title ?? field.description ?? field.key}</span>
        <select
          className="rounded border bg-card px-2 py-1"
          value={value === undefined ? '' : String(value)}
          onChange={(event) =>
            onChange(event.target.value === '' ? undefined : event.target.value === 'true')
          }
        >
          <option value="">Choose…</option>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </select>
      </label>
    );
  }

  const numeric = field.kind === 'number' || field.kind === 'integer';
  return (
    <label className="flex flex-col gap-1 text-xs">
      {field.title ?? field.key}
      <Input
        type={numeric ? 'number' : 'text'}
        min={field.minimum}
        max={field.maximum}
        step={field.kind === 'integer' ? 1 : 'any'}
        className="h-8 text-[13px] invalid:border-destructive"

        aria-label={field.title ?? field.key}
        placeholder={field.description ?? field.title}
        value={value === undefined ? '' : String(value)}
        onChange={(event) => {
          const text = event.target.value;
          if (numeric) {
            const number = Number(text);
            onChange(text.trim() && Number.isFinite(number) ? number : undefined);
          } else {
            onChange(text ? text : undefined);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            onEnter();
          }
        }}
      />
    </label>
  );
}
