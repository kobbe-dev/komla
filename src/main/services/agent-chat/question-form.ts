import type {
  AgentChatQuestionAnswers,
  AgentChatQuestionField,
} from '../../../shared/types/agent-chat';
import type { ElicitationSchema } from '@agentclientprotocol/sdk';

/** What a form's field schema may hold that a question reads, whatever its type. */
interface FieldSchema {
  type?: unknown;
  minimum?: unknown;
  maximum?: unknown;
  title?: unknown;
  description?: unknown;
  enum?: unknown;
  oneOf?: unknown;
  items?: { enum?: unknown; anyOf?: unknown } | null;
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** A choice's options, from titled options (`oneOf`, `anyOf`) or plain values (`enum`). */
function choiceOptions(
  titled: unknown,
  plain: unknown
): { value: string; label: string; description?: string }[] {
  if (Array.isArray(titled)) {
    return titled.flatMap((option: unknown) => {
      const { const: value, title, description } = (option ?? {}) as Record<string, unknown>;
      if (typeof value !== 'string') return [];
      return [
        {
          value,
          label: text(title) ?? value,
          ...(text(description) && { description: text(description) }),
        },
      ];
    });
  }
  if (Array.isArray(plain)) {
    return plain
      .filter((value): value is string => typeof value === 'string')
      .map((value) => ({ value, label: value }));
  }
  return [];
}

/**
 * The fields of an ACP form, in its order: a string with options or an array of them is a choice,
 * and any other type the form may grow shows as text, which the agent can still read.
 */
export function toQuestionFields(schema: ElicitationSchema): AgentChatQuestionField[] {
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties ?? {}).map(([key, property]): AgentChatQuestionField => {
    const field = property as FieldSchema;
    const base = {
      key,
      ...(text(field.title) && { title: text(field.title) }),
      ...(text(field.description) && { description: text(field.description) }),
      required: required.has(key),
    };
    if (field.type === 'array') {
      const options = choiceOptions(field.items?.anyOf, field.items?.enum);
      if (options.length > 0) return { ...base, kind: 'choice', multiple: true, options };
    }
    if (field.type === 'string') {
      const options = choiceOptions(field.oneOf, field.enum);
      if (options.length > 0) return { ...base, kind: 'choice', multiple: false, options };
    }
    if (field.type === 'boolean') return { ...base, kind: 'boolean' };
    if (field.type === 'number' || field.type === 'integer')
      return {
        ...base,
        kind: field.type,
        ...(typeof field.minimum === 'number' && { minimum: field.minimum }),
        ...(typeof field.maximum === 'number' && { maximum: field.maximum }),
      };
    return { ...base, kind: 'text' };
  });
}

/** `value` as the field takes it, or undefined when it isn't one the field asked for. */
function acceptedValue(
  field: AgentChatQuestionField,
  value: AgentChatQuestionAnswers[string]
): AgentChatQuestionAnswers[string] | undefined {
  switch (field.kind) {
    case 'choice': {
      const allowed = new Set(field.options.map((option) => option.value));
      if (!field.multiple)
        return typeof value === 'string' && allowed.has(value) ? value : undefined;
      const picked = Array.isArray(value) ? value.filter((item) => allowed.has(item)) : [];
      return picked.length > 0 ? picked : undefined;
    }
    case 'text':
      return typeof value === 'string' && value.trim() ? value : undefined;
    case 'integer':
    case 'number':
      return typeof value === 'number' &&
        Number.isFinite(value) &&
        (field.kind !== 'integer' || Number.isInteger(value)) &&
        (field.minimum === undefined || value >= field.minimum) &&
        (field.maximum === undefined || value <= field.maximum)
        ? value
        : undefined;
    case 'boolean':
      return typeof value === 'boolean' ? value : undefined;
  }
}

/**
 * The answers the agent gets: only its fields', each of the type it asked for, and a choice only
 * of its options. Anything else from the window is dropped.
 */
export function acceptedAnswers(
  fields: AgentChatQuestionField[],
  answers: AgentChatQuestionAnswers
): AgentChatQuestionAnswers {
  const accepted: AgentChatQuestionAnswers = {};
  for (const field of fields) {
    const value = answers[field.key];
    const kept = value === undefined ? undefined : acceptedValue(field, value);
    if (kept !== undefined) accepted[field.key] = kept;
  }
  return accepted;
}
