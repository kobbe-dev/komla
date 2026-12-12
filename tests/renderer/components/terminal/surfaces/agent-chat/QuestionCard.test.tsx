/**
 * @vitest-environment jsdom
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { QuestionCard } from '../../../../../../src/renderer/components/terminal/surfaces/agent-chat/QuestionCard';

import type {
  AgentChatEntry,
  AgentChatQuestionField,
} from '../../../../../../src/shared/types/agent-chat';

const auth: AgentChatQuestionField = {
  key: 'question_0',
  kind: 'choice',
  title: 'Auth',
  required: false,
  multiple: false,
  options: [
    { value: 'OAuth', label: 'OAuth' },
    { value: 'Password', label: 'Password' },
  ],
};

function question(fields: AgentChatQuestionField[]): Extract<AgentChatEntry, { type: 'question' }> {
  return { id: 'q', type: 'question', message: 'Which auth?', fields };
}

describe('QuestionCard', () => {
  it('answers one question with one pick on click', async () => {
    const onAnswer = vi.fn();
    render(
      <QuestionCard
        entry={question([auth, { key: 'question_0_custom', kind: 'text', required: false }])}
        onAnswer={onAnswer}
      />
    );
    await userEvent.click(screen.getByRole('radio', { name: /OAuth/ }));
    expect(onAnswer).toHaveBeenCalledWith('q', { question_0: 'OAuth' });
  });

  it('waits for Submit when another field must be filled too', async () => {
    const onAnswer = vi.fn();
    render(
      <QuestionCard
        entry={question([auth, { key: 'reason', kind: 'text', title: 'Reason', required: true }])}
        onAnswer={onAnswer}
      />
    );
    await userEvent.click(screen.getByRole('radio', { name: /OAuth/ }));
    expect(onAnswer).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Submit' })).toBeDisabled();
  });

  it('lets the user explicitly answer no to a required boolean', async () => {
    const onAnswer = vi.fn();
    render(
      <QuestionCard
        entry={question([
          { key: 'overwrite', kind: 'boolean', title: 'Overwrite?', required: true },
        ])}
        onAnswer={onAnswer}
      />
    );
    await userEvent.selectOptions(screen.getByRole('combobox'), 'false');
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    expect(onAnswer).toHaveBeenCalledWith('q', { overwrite: false });
  });

  it('sends nothing but a skip from Skip', async () => {
    const onAnswer = vi.fn();
    render(<QuestionCard entry={question([auth])} onAnswer={onAnswer} />);
    await userEvent.click(screen.getByRole('button', { name: 'Skip' }));
    expect(onAnswer).toHaveBeenCalledWith('q', null);
  });
});
