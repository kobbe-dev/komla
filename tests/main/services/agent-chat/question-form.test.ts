import { describe, expect, it } from 'vitest';

import {
  acceptedAnswers,
  toQuestionFields,
} from '../../../../src/main/services/agent-chat/question-form';

import type { ElicitationSchema } from '@agentclientprotocol/sdk';

/** The form Claude Code's ACP adapter sends for an AskUserQuestion with two questions. */
const askUserQuestionForm = {
  type: 'object',
  properties: {
    question_0: {
      type: 'string',
      title: 'Auth',
      description: 'Which auth method should the app use?',
      oneOf: [
        { const: 'OAuth', title: 'OAuth', description: 'Sign in with GitHub' },
        { const: 'Password', title: 'Password' },
      ],
    },
    question_0_custom: {
      type: 'string',
      title: 'Other',
      description: 'Type your own answer, or add a note to the option you chose above (optional).',
    },
    question_1: {
      type: 'array',
      title: 'Extras',
      description: 'Which extras?',
      items: {
        anyOf: [
          { const: 'Tests', title: 'Tests' },
          { const: 'Docs', title: 'Docs' },
        ],
      },
    },
  },
} as ElicitationSchema;

describe('toQuestionFields', () => {
  it("reads Claude Code's AskUserQuestion form as choices with an Other box", () => {
    expect(toQuestionFields(askUserQuestionForm)).toEqual([
      {
        key: 'question_0',
        kind: 'choice',
        title: 'Auth',
        description: 'Which auth method should the app use?',
        required: false,
        multiple: false,
        options: [
          { value: 'OAuth', label: 'OAuth', description: 'Sign in with GitHub' },
          { value: 'Password', label: 'Password' },
        ],
      },
      {
        key: 'question_0_custom',
        kind: 'text',
        title: 'Other',
        description:
          'Type your own answer, or add a note to the option you chose above (optional).',
        required: false,
      },
      {
        key: 'question_1',
        kind: 'choice',
        title: 'Extras',
        description: 'Which extras?',
        required: false,
        multiple: true,
        options: [
          { value: 'Tests', label: 'Tests' },
          { value: 'Docs', label: 'Docs' },
        ],
      },
    ]);
  });

  it('reads plain enums, yes-or-no and number fields, and which are required', () => {
    const fields = toQuestionFields({
      type: 'object',
      required: ['size'],
      properties: {
        color: { type: 'string', enum: ['red', 'blue'] },
        confirm: { type: 'boolean', title: 'Overwrite?' },
        size: { type: 'integer', title: 'Size' },
      },
    } as ElicitationSchema);

    expect(fields).toEqual([
      {
        key: 'color',
        kind: 'choice',
        required: false,
        multiple: false,
        options: [
          { value: 'red', label: 'red' },
          { value: 'blue', label: 'blue' },
        ],
      },
      { key: 'confirm', kind: 'boolean', title: 'Overwrite?', required: false },
      { key: 'size', kind: 'integer', title: 'Size', required: true },
    ]);
  });

  it('shows a field of a type it does not know as text', () => {
    const fields = toQuestionFields({
      type: 'object',
      properties: { when: { type: '_future', title: 'When' } },
    } as unknown as ElicitationSchema);

    expect(fields).toEqual([{ key: 'when', kind: 'text', title: 'When', required: false }]);
  });
});

describe('acceptedAnswers', () => {
  const fields = toQuestionFields(askUserQuestionForm);

  it('accepts only whole numbers in the requested integer range', () => {
    const quantity = toQuestionFields({
      type: 'object',
      properties: { count: { type: 'integer', minimum: 1, maximum: 3 } },
    } as ElicitationSchema);
    for (const count of [0, 1.5, 4]) expect(acceptedAnswers(quantity, { count })).toEqual({});
    expect(acceptedAnswers(quantity, { count: 3 })).toEqual({ count: 3 });
  });

  it('passes on the picks and the typed answer', () => {
    expect(
      acceptedAnswers(fields, {
        question_0: 'OAuth',
        question_0_custom: 'with a fallback',
        question_1: ['Tests', 'Docs'],
      })
    ).toEqual({
      question_0: 'OAuth',
      question_0_custom: 'with a fallback',
      question_1: ['Tests', 'Docs'],
    });
  });

  it('drops what the form did not ask: other keys, other options, other types', () => {
    expect(
      acceptedAnswers(fields, {
        question_0: 'Magic link',
        question_0_custom: 42,
        question_1: ['Tests', 'Lasers'],
        injected: 'value',
      })
    ).toEqual({ question_1: ['Tests'] });
  });
});
