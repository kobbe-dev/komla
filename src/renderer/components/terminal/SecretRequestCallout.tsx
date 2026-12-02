import { Key, X } from '@phosphor-icons/react';
import { useId, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Checkbox } from '@/components/ui/checkbox';
import { IconButton } from '@/components/ui/icon-button';
import { cn } from '@/lib/utils';
import { selectWaitingSecretRequest, useSecretRequestsStore } from '@/stores/secret-requests.store';

import { useAnchorPosition, type CalloutPosition } from './BrowserOfferCallout';

import type { SecretRequest, SecretRequestAnswer } from '../../../shared/types/secret-request';

/** The field's id, so the key button can take the user to it. */
const SECRET_FIELD_ID = 'secret-request-value';

/**
 * A key button beside the globe while an agent waits in the workspace for a value from
 * `komla secret ask`, with the callout that asks for it hanging from it. As the globe's offer, it
 * never takes focus, so typing elsewhere goes on undisturbed; the key button moves to its field.
 */
export function SecretRequestButton({ workspaceId }: { workspaceId: string }) {
  const request = useSecretRequestsStore((s) => selectWaitingSecretRequest(s, workspaceId));
  const anchorRef = useRef<HTMLButtonElement>(null);
  const position = useAnchorPosition(anchorRef, request !== undefined);
  if (!request) return null;
  return (
    <>
      <IconButton
        ref={anchorRef}
        label="An agent asks for a value"
        className="rounded-md hover:bg-muted/60"
        data-secret-request-button
        onClick={() => document.getElementById(SECRET_FIELD_ID)?.focus()}
      >
        <span className="relative flex">
          <Key className="size-3.5" />
          <span
            aria-hidden="true"
            className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-primary"
          />
        </span>
      </IconButton>
      {position &&
        createPortal(
          <SecretRequestCallout key={request.id} request={request} position={position} />,
          document.body
        )}
    </>
  );
}

function SecretRequestCallout({
  request,
  position,
}: {
  request: SecretRequest;
  position: CalloutPosition;
}) {
  const [value, setValue] = useState('');
  const [shown, setShown] = useState(false);
  const [keep, setKeep] = useState(false);
  const [writeAnyway, setWriteAnyway] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const titleId = useId();
  const wholeFile = request.name === undefined;
  const where = request.hostName ? `${request.file} on ${request.hostName}` : request.file;
  const canSave = value !== '' && (!request.notIgnored || writeAnyway) && !busy;

  const answer = async (reply: SecretRequestAnswer): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      const result = await window.api.answerSecretRequest(request.id, reply);
      if (result.error) setError(result.error);
    } catch (thrown) {
      setError(thrown instanceof Error ? thrown.message : String(thrown));
    } finally {
      setBusy(false);
    }
  };

  const save = (event: FormEvent): void => {
    event.preventDefault();
    if (canSave) void answer({ kind: 'save', value, keep });
  };

  const fieldClass =
    'w-full rounded-md border border-input bg-card px-2.5 py-1.5 font-mono text-xs placeholder:text-muted-foreground-60 focus-visible:outline-hidden focus-visible:border-ring/70 focus-visible:ring-[3px] focus-visible:ring-ring/20';

  return (
    <form
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      data-native-overlay="secret-request"
      data-secret-request={request.id}
      onSubmit={save}
      className="floating-surface fixed z-50 w-80 rounded-[calc(var(--radius)+2px)] border p-3 text-popover-foreground shadow-xl animate-in fade-in-0"
      style={{ top: position.top, right: position.right }}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p id={titleId} className="text-sm font-medium">
            {request.asker ? `${request.asker} asks for a value` : 'An agent asks for a value'}
          </p>
          {request.reason && (
            <p className="text-xs break-words text-muted-foreground">“{request.reason}”</p>
          )}
        </div>
        <IconButton
          label="Dismiss"
          className="-mt-1 -mr-1 size-6 shrink-0 rounded-md"
          disabled={busy}
          onClick={() => void answer({ kind: 'dismiss' })}
        >
          <X className="size-3.5" />
        </IconButton>
      </div>

      <label
        htmlFor={SECRET_FIELD_ID}
        className="mt-3 block font-mono text-xs font-medium break-all"
      >
        {request.name ?? request.file}
      </label>
      <div className="mt-1 flex items-start gap-1.5">
        {wholeFile ? (
          <textarea
            id={SECRET_FIELD_ID}
            value={value}
            rows={3}
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste the file’s contents"
            onChange={(event) => setValue(event.target.value)}
            className={cn(fieldClass, 'resize-none', !shown && '[-webkit-text-security:disc]')}
          />
        ) : (
          <input
            id={SECRET_FIELD_ID}
            type={shown ? 'text' : 'password'}
            value={value}
            autoComplete="off"
            spellCheck={false}
            placeholder="Paste the value"
            onChange={(event) => setValue(event.target.value)}
            onPaste={(event) => {
              // The field would drop the line breaks of a value such as a private key, and save
              // it changed: only a whole file keeps them.
              if (/[\r\n]/.test(event.clipboardData.getData('text').trim())) {
                event.preventDefault();
                setError(
                  `This value has line breaks, which Komla can’t set in ${request.file}. Ask the agent to have it as a whole file instead.`
                );
              }
            }}
            className={cn(fieldClass, 'h-8')}
          />
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-pressed={shown}
          className="h-8 shrink-0 px-2 text-xs"
          onClick={() => setShown(!shown)}
        >
          {shown ? 'Hide' : 'Show'}
        </Button>
      </div>
      <p className="mt-1.5 text-xs break-words text-muted-foreground">
        Komla writes it to {where}
        {request.name ? '' : ', replacing what it holds'}.
      </p>

      {request.notIgnored && (
        <Callout
          tone="warning"
          size="sm"
          className="mt-2.5"
          title={`Git would commit ${request.file}`}
        >
          <label className="mt-1 flex cursor-pointer items-center gap-2">
            <Checkbox
              checked={writeAnyway}
              onChange={(event) => setWriteAnyway(event.target.checked)}
            />
            Write it anyway
          </label>
        </Callout>
      )}

      {request.canKeep && (
        <label className="mt-2.5 flex cursor-pointer items-center gap-2 text-xs text-muted-foreground">
          <Checkbox checked={keep} onChange={(event) => setKeep(event.target.checked)} />
          Keep for this project
        </label>
      )}

      {error && (
        <p role="alert" className="mt-2 text-xs break-words text-error">
          {error}
        </p>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={!canSave}>
          Save
        </Button>
        {request.notIgnored && (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => void answer({ kind: 'decline-not-ignored' })}
          >
            Don’t write it
          </Button>
        )}
      </div>
    </form>
  );
}
