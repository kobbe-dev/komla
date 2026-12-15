import { z } from 'zod';

import { automationTeamSchema } from '../../../../shared/ipc/schemas/automation-ipc.schemas';
import {
  setupStepFileSchema,
  setupStepUrlsSchema,
} from '../../../../shared/ipc/schemas/config-ipc.schemas';
import { BRANCH_NAME_PATTERN } from '../../../../shared/ipc/schemas/primitives';
import { setupStepPane } from '../../../../shared/lib/setup-panes';
import { setupDestination } from '../../../../shared/lib/setup-target';
import {
  ACTION_SSH_EXECUTION_LOCATIONS,
  SETTINGS_FILE_RESOURCES,
  SETUP_DESTINATIONS,
  SETUP_STEP_KINDS,
  SETUP_TRIGGERS,
} from '../../../../shared/types';
import { MAX_AUTOMATION_EXTRA_ARGUMENTS_LENGTH } from '../../../../shared/types/automation';
import { createLogger } from '../../../lib/logger';
import {
  MAX_COLOR_LEN,
  MAX_ID_LEN,
  MAX_NAME_LEN,
  MAX_PROMPT_LEN,
} from '../../komla-operation/schema';
import { pluginsService } from '../../plugins.service';
import { getSettingsManagementService } from '../../settings-management-instance';
import {
  SettingsManagementError,
  type SettingsActionScope,
  type SettingsApprovalRequest,
  type SettingsManagementService,
  type SettingsProposalResult,
  type SettingsRequestContext,
} from '../../settings-management.service';
import { isBodyTooLarge, parseRequestUrl, readBody, singleHeader } from '../http-io';

import type { AppearanceSettings } from '../../../../shared/types';
import type http from 'http';

const logger = createLogger('HttpServerService');

const settingsActionSchema = z
  .object({
    id: z.string().min(1).max(MAX_ID_LEN).optional(),
    title: z.string().min(1).max(MAX_NAME_LEN),
    content: z.string().min(1).max(MAX_PROMPT_LEN),
    type: z.enum(['prompt', 'command']),
    projectCount: z.number().int().positive().optional(),
    presetId: z.string().min(1).max(MAX_ID_LEN).optional(),
    launchModeId: z.string().min(1).max(MAX_ID_LEN).optional(),
    sshExecutionLocation: z.enum(ACTION_SSH_EXECUTION_LOCATIONS).optional(),
    background: z.boolean().optional(),
  })
  .strict();

const settingsActionsPayloadSchema = z.object({ actions: z.array(settingsActionSchema) }).strict();

const settingsSetupStepSchema = z
  .object({
    id: z.string().min(1).max(MAX_ID_LEN).optional(),
    name: z.string().min(1).max(MAX_NAME_LEN),
    command: z.string().max(MAX_PROMPT_LEN),
    placement: z.enum(['background', 'tab', 'split-right', 'split-bottom']),
    actionId: z.string().min(1).max(MAX_ID_LEN).optional(),
    agent: z
      .object({
        presetId: z.string().min(1).max(MAX_ID_LEN).optional(),
        launchModeId: z.string().min(1).max(MAX_ID_LEN).optional(),
      })
      .strict()
      .optional(),
    kind: z.enum(SETUP_STEP_KINDS).optional(),
    urls: setupStepUrlsSchema.optional(),
    file: setupStepFileSchema.optional(),
    destination: z.enum(SETUP_DESTINATIONS).optional(),
    scope: z.enum(['all', 'local', 'ssh']).optional(),
    runOn: z.enum(['workspace', 'this-computer']).optional(),
    trigger: z.enum(SETUP_TRIGGERS).optional(),
  })
  .strict()
  .transform(({ scope, runOn, ...step }, ctx) => {
    if (scope === undefined && runOn === undefined) return step;
    if (setupStepPane(step)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Browser and note steps do not accept scope or runOn.',
      });
      return z.NEVER;
    }
    if (!scope || !runOn || step.destination !== undefined) {
      ctx.addIssue({ code: 'custom', message: 'Give both scope and runOn, or destination alone.' });
      return z.NEVER;
    }
    // Match the explicit destination's key order for approval comparisons.
    const { trigger, ...rest } = step;
    return {
      ...rest,
      destination: setupDestination({
        scope,
        target: runOn === 'this-computer' ? 'desktop' : 'workspace',
      }),
      ...(trigger && { trigger }),
    };
  });

// appearanceProblems checks customPalette's fields and colors.
const settingsAppearancePayloadSchema = z
  .object({
    palette: z.string().min(1).max(MAX_ID_LEN),
    customPalette: z.record(z.string(), z.unknown()).optional(),
    accent: z.string().max(MAX_COLOR_LEN),
    borderRadius: z.number(),
  })
  .strict();

// Each settings file checks its own content, so problems name its fields.
const settingsFilePayloadSchema = z.record(z.string(), z.unknown());

/** The guide that describes each settings resource without a schema. */
const SETTINGS_SCHEMA_GUIDES: Record<string, string> = {
  actions: 'project-setup',
  'workspace-setup': 'project-setup',
  automations: 'automations',
  appearance: 'appearance',
};

const settingsAutomationTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local') }).strict(),
  z.object({ kind: z.literal('ssh'), hostId: z.string().min(1).max(MAX_ID_LEN) }).strict(),
]);

const settingsAutomationsPayloadSchema = z
  .object({
    automations: z.array(
      z
        .object({
          id: z.string().min(1).max(MAX_ID_LEN).optional(),
          name: z.string().min(1).max(200),
          prompt: z.string().min(1).max(32_000),
          team: automationTeamSchema.nullable().optional(),
          target: settingsAutomationTargetSchema,
          presetId: z.string().min(1).max(MAX_ID_LEN).optional(),
          launchModeId: z.string().min(1).max(MAX_ID_LEN).optional(),
          // Empty goes back to the agent's default level, or runs without extra arguments.
          reasoningLevelId: z.string().max(MAX_ID_LEN).optional(),
          extraArguments: z.string().max(MAX_AUTOMATION_EXTRA_ARGUMENTS_LENGTH).optional(),
          startBranch: z
            .union([z.literal(''), z.string().max(1024).regex(BRANCH_NAME_PATTERN)])
            .optional(),
          // Shown by settings get; accepted so its output can be sent back unchanged.
          agentName: z.string().max(MAX_NAME_LEN).optional(),
          schedule: z
            .object({
              cron: z.string().min(1).max(256),
              timeZone: z.string().min(1).max(64).optional(),
            })
            .strict(),
          enabled: z.boolean().optional(),
          missedRunGraceMinutes: z.number().int().nonnegative().optional(),
        })
        .strict()
    ),
  })
  .strict();

const settingsWorkspaceSetupPayloadSchema = z
  .object({
    setupSteps: z.array(settingsSetupStepSchema),
    agentPlacement: z.enum(['tab', 'split-right', 'split-bottom']),
    agentLayoutOrder: z.number().int().nonnegative(),
    trashCleanupScript: z.string().max(MAX_PROMPT_LEN),
  })
  .strict();

/** A settings resource: what its GET reads, and what its PUT takes and proposes. */
interface SettingsRoute {
  resource: SettingsApprovalRequest['resource'];
  /** Quick Commands' scope, or `scratch`/`all` for automations and read-only cross-project listings. */
  scope?: SettingsActionScope | 'scratch' | 'all';
  /** Whether this route accepts a `?project=` query parameter to override the current project. */
  acceptsProject?: boolean;
  payload?: z.ZodType;
  read(service: SettingsManagementService, context: SettingsRequestContext): unknown;
  propose?(
    service: SettingsManagementService,
    context: SettingsRequestContext,
    desired: unknown,
    signal: AbortSignal
  ): Promise<SettingsProposalResult<object>>;
}

/** Pairs a payload schema with the proposal that takes what it parsed. */
function settingsRoute<Payload extends z.ZodType>(
  route: Omit<SettingsRoute, 'payload' | 'propose'> & {
    payload: Payload;
    propose(
      service: SettingsManagementService,
      context: SettingsRequestContext,
      desired: z.output<Payload>,
      signal: AbortSignal
    ): Promise<SettingsProposalResult<object>>;
  }
): SettingsRoute {
  return route;
}

function actionsRoute(scope: SettingsActionScope): SettingsRoute {
  return settingsRoute({
    resource: 'actions',
    scope,
    acceptsProject: scope === 'current-project',
    payload: settingsActionsPayloadSchema,
    read: (service, context) => service.readActions(context, scope),
    propose: (service, context, desired, signal) =>
      service.proposeActions(context, scope, desired, signal),
  });
}

const ALL_ACTIONS_ROUTE: SettingsRoute = {
  resource: 'actions',
  scope: 'all',
  read: (service, context) => service.readAllActions(context),
};

const ACTIONS_ROUTES: Record<SettingsActionScope | 'all', SettingsRoute> = {
  global: actionsRoute('global'),
  'current-project': actionsRoute('current-project'),
  all: ALL_ACTIONS_ROUTE,
};

// Every resource but Quick Commands, whose routes depend on the requested scope.
const SETTINGS_ROUTES = new Map<string, SettingsRoute>([
  [
    '/settings/workspace-setup',
    settingsRoute({
      resource: 'workspace-setup',
      acceptsProject: true,
      payload: settingsWorkspaceSetupPayloadSchema,
      read: (service, context) => service.readWorkspaceSetup(context),
      propose: (service, context, desired, signal) =>
        service.proposeWorkspaceSetup(context, desired, signal),
    }),
  ],
  [
    '/settings/automations',
    settingsRoute({
      resource: 'automations',
      acceptsProject: true,
      payload: settingsAutomationsPayloadSchema,
      read: (service, context) => service.readAutomations(context),
      propose: (service, context, desired, signal) =>
        service.proposeAutomations(context, desired, signal),
    }),
  ],
  // Its own path rather than a scope, so a Komla without it answers NOT_FOUND to a newer CLI
  // instead of replacing the project's automations with the Scratch ones.
  [
    '/settings/automations/scratch',
    settingsRoute({
      resource: 'automations',
      scope: 'scratch',
      payload: settingsAutomationsPayloadSchema,
      read: (service, context) => service.readAutomations(context, 'scratch'),
      propose: (service, context, desired, signal) =>
        service.proposeAutomations(context, desired, signal, 'scratch'),
    }),
  ],
  [
    '/settings/automations/all',
    {
      resource: 'automations',
      scope: 'all',
      read: (service, context) => service.readAllAutomations(context),
    },
  ],
  [
    '/settings/appearance',
    settingsRoute({
      resource: 'appearance',
      payload: settingsAppearancePayloadSchema,
      read: (service) => service.readAppearance(),
      propose: (service, context, desired, signal) =>
        service.proposeAppearance(context, desired as AppearanceSettings, signal),
    }),
  ],
  ...SETTINGS_FILE_RESOURCES.map((resource): [string, SettingsRoute] => [
    `/settings/${resource}`,
    settingsRoute({
      resource,
      payload: settingsFilePayloadSchema,
      read: (service) => service.readSettingsFile(resource),
      propose: (service, context, desired, signal) =>
        service.proposeSettingsFile(context, resource, desired, signal),
    }),
  ]),
]);

function logSettingsOutcome(
  service: SettingsManagementService,
  route: SettingsRoute,
  context: SettingsRequestContext,
  outcome: string,
  errorCode?: string
): void {
  // Scratch and cross-project listings belong to no single project, whichever one the caller is in.
  const project =
    route.scope === 'scratch' || route.scope === 'all' ? undefined : service.targetProject(context);
  logger.info('Settings management request', {
    resource: route.resource,
    ...(route.scope ? { scope: route.scope } : {}),
    ...(project ? { project: { id: project.id, name: project.name } } : {}),
    ...(context.project ? { explicitProject: true } : {}),
    ...(context.sshHostId ? { sshHostId: context.sshHostId } : {}),
    ...(context.workspaceId ? { workspaceId: context.workspaceId } : {}),
    ...(context.terminalId ? { terminalId: context.terminalId } : {}),
    outcome,
    ...(errorCode ? { errorCode } : {}),
  });
}

export function handleSettingsManagementRequest(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  rawUrl: string,
  scopedTerminalId?: string
): void {
  void (async () => {
    const url = parseRequestUrl(rawUrl);
    if (!url) return writeSettingsError(res, 400, 'INVALID_URL', 'Invalid request URL.');
    if (req.method !== 'GET' && req.method !== 'PUT') {
      res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'GET, PUT' });
      res.end(
        JSON.stringify({
          error: {
            code: 'METHOD_NOT_ALLOWED',
            message: 'Only GET and PUT are supported.',
            details: [],
          },
        })
      );
      return;
    }
    const { pathname } = url;
    const schemaOf = /^\/settings\/([a-z-]+)\/schema$/.exec(pathname)?.[1];
    if (schemaOf !== undefined) {
      writeSettingsSchema(req, res, schemaOf);
      return;
    }
    const isActions = pathname === '/settings/actions';
    const preview = pathname === '/settings/workspace-setup/preview';
    if (preview && req.method !== 'PUT') {
      res.setHeader('Allow', 'PUT');
      writeSettingsError(res, 405, 'METHOD_NOT_ALLOWED', 'Preview requires a proposed setup.');
      return;
    }
    const namedRoute = SETTINGS_ROUTES.get(preview ? '/settings/workspace-setup' : pathname);
    if (!isActions && !namedRoute) {
      writeSettingsError(res, 404, 'NOT_FOUND', 'Not found.');
      return;
    }
    const rawProject = url.searchParams.get('project');
    const projectParam = rawProject?.trim() || undefined;
    if (rawProject !== null) {
      if (!projectParam) {
        writeSettingsError(res, 400, 'INVALID_SCOPE', 'project must not be empty.');
        return;
      }
      if (projectParam.length > 256) {
        writeSettingsError(res, 400, 'INVALID_SCOPE', 'project must be at most 256 characters.');
        return;
      }
    }
    const rawScope = isActions ? url.searchParams.get('scope') : null;
    const scope = isActions && !rawScope && projectParam ? 'current-project' : rawScope;
    if (isActions && scope !== 'global' && scope !== 'current-project' && scope !== 'all') {
      writeSettingsError(
        res,
        400,
        'INVALID_SCOPE',
        'scope must be global, current-project, or all.'
      );
      return;
    }
    if (isActions && scope === 'all' && req.method === 'PUT') {
      writeSettingsError(
        res,
        400,
        'INVALID_SCOPE',
        'scope=all is read-only; apply global or a project instead.'
      );
      return;
    }
    const route = isActions ? ACTIONS_ROUTES[scope as SettingsActionScope | 'all'] : namedRoute!;
    if (projectParam && !route.acceptsProject) {
      writeSettingsError(
        res,
        400,
        'INVALID_SCOPE',
        'project can only be used with project-scoped settings.'
      );
      return;
    }
    if (req.method === 'PUT' && (!route.propose || !route.payload)) {
      res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'GET' });
      res.end(
        JSON.stringify({
          error: {
            code: 'METHOD_NOT_ALLOWED',
            message: 'This resource is read-only; only GET is supported.',
            details: [],
          },
        })
      );
      return;
    }
    const headerTerminalId = singleHeader(req.headers['x-komla-terminal-id']);
    if (scopedTerminalId && headerTerminalId && scopedTerminalId !== headerTerminalId) {
      writeSettingsError(
        res,
        409,
        'PROJECT_CONTEXT_CONFLICT',
        'Terminal URL and header identities do not match.'
      );
      return;
    }
    const context: SettingsRequestContext = {
      terminalId: scopedTerminalId ?? headerTerminalId,
      workspaceId: singleHeader(req.headers['x-komla-workspace-id']),
      sshHostId: singleHeader(req.headers['x-komla-ssh-host-id']),
      cwd: url.searchParams.get('cwd') ?? undefined,
      project: projectParam,
    };
    const service = getSettingsManagementService();
    try {
      // A plugin just copied into the plugins folder may not have been read yet.
      if (route.resource === 'plugins') await pluginsService.scan();
      if (req.method === 'GET') {
        const read = await route.read(service, context);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(read));
        logSettingsOutcome(service, route, context, 'read');
        return;
      }
      if (!/^application\/json(?:\s*;|$)/i.test(singleHeader(req.headers['content-type']) ?? '')) {
        writeSettingsError(
          res,
          400,
          'INVALID_CONTENT_TYPE',
          'Content-Type must be application/json.'
        );
        return;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(await readBody(req));
      } catch (error) {
        const tooLarge = isBodyTooLarge(error);
        writeSettingsError(
          res,
          tooLarge ? 413 : 400,
          tooLarge ? 'BODY_TOO_LARGE' : 'INVALID_JSON',
          tooLarge ? 'Request body too large.' : 'Malformed JSON.'
        );
        return;
      }
      const controller = new AbortController();
      req.socket?.setKeepAlive?.(true);
      res.on('close', () => {
        if (!res.writableEnded) controller.abort();
      });
      if (preview) {
        const parsed = settingsWorkspaceSetupPayloadSchema.safeParse(raw);
        if (!parsed.success) return invalidPayload(res, parsed.error);
        const plan = service.previewWorkspaceSetup(context, parsed.data);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(plan));
        logSettingsOutcome(service, route, context, 'read');
        return;
      }
      const parsed = route.payload!.safeParse(raw);
      if (!parsed.success) return invalidPayload(res, parsed.error);
      const result = await route.propose!(service, context, parsed.data, controller.signal);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          status: result.status,
          applied: result.applied,
          ...result.value,
          ...(result.checks && { checks: result.checks }),
        })
      );
      logSettingsOutcome(service, route, context, result.status);
    } catch (error) {
      const managed = error instanceof SettingsManagementError;
      const status = managed ? error.status : 500;
      const code = managed ? error.code : 'INTERNAL_ERROR';
      const message = managed ? error.message : 'Failed to update settings.';
      logSettingsOutcome(service, route, context, 'rejected', code);
      if (!managed) logger.error('Settings management request failed:', error);
      writeSettingsError(res, status, code, message, managed ? error.details : []);
    }
  })();
}

/** A settings resource's format, which `komla settings schema` prints. */
function writeSettingsSchema(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  resource: string
): void {
  if (req.method !== 'GET') {
    res.writeHead(405, { 'Content-Type': 'application/json', Allow: 'GET' });
    res.end(
      JSON.stringify({
        error: { code: 'METHOD_NOT_ALLOWED', message: 'Only GET is supported.', details: [] },
      })
    );
    return;
  }
  const fileResource = SETTINGS_FILE_RESOURCES.find((candidate) => candidate === resource);
  if (!fileResource) {
    // Komla checks these beyond what a schema says, so their guides describe them.
    const guide = SETTINGS_SCHEMA_GUIDES[resource];
    writeSettingsError(
      res,
      404,
      guide ? 'SCHEMA_UNAVAILABLE' : 'NOT_FOUND',
      guide ? `${resource} has no schema; \`komla skill ${guide}\` describes it.` : 'Not found.'
    );
    return;
  }
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(getSettingsManagementService().readSettingsFileSchema(fileResource)));
}

function invalidPayload(res: http.ServerResponse, error: z.ZodError): void {
  writeSettingsError(
    res,
    400,
    'INVALID_REQUEST',
    'Invalid request body.',
    error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message }))
  );
}

function writeSettingsError(
  res: http.ServerResponse,
  status: number,
  code: string,
  message: string,
  details: unknown[] = []
): void {
  if (res.writableEnded || res.destroyed) return;
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: { code, message, details } }));
}
