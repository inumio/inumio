/**
 * The two AI switches that are promoted to capability cards. Their readiness is
 * computed here, so the admin UI, the save path and the runtime lanes all agree on
 * what "on" means: the switch is on *and* the configuration behind it can work.
 */

export const AI_SEARCH_PROVIDERS: readonly string[] = ['tavily'];

export const AI_CAPABILITY_IDS = ['AI_Enabled', 'AI_Web_Search_Enabled'] as const;

export type AiCapabilityId = (typeof AI_CAPABILITY_IDS)[number];

export interface AiCapabilityIssue {
  /** The setting (or switch) the operator needs to fix. */
  field: string;
  message: string;
}

export interface AiCapabilityState {
  id: AiCapabilityId;
  label: string;
  /** What the switch asks for. */
  requested: boolean;
  /** Whether every prerequisite for the capability is configured. */
  ready: boolean;
  /** The capability the rest of the app will actually use: requested and ready. */
  enabled: boolean;
  issues: AiCapabilityIssue[];
}

export type AiCapabilityStates = Record<AiCapabilityId, AiCapabilityState>;

export interface AiCapabilityInput {
  /** The engine URL in force (environment or saved setting). */
  engineBaseUrl: string;
  /** Whether an environment or saved search key exists. */
  searchKeyConfigured: boolean;
  aiSwitchRequested: boolean;
  searchSwitchRequested: boolean;
}

function engineBaseIssue(engineBaseUrl: string): AiCapabilityIssue | undefined {
  const value = engineBaseUrl.trim();
  if (!value) {
    return {
      field: 'AI_Base_URL',
      message: 'Add an engine base URL in Engine settings to turn on AI enabled.',
    };
  }
  let problem = '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      problem = 'The engine base URL must use http:// or https://.';
    } else if (url.search || url.hash) {
      problem = 'The engine base URL cannot contain a query string or fragment.';
    }
  } catch {
    problem = 'The engine base URL is not a valid URL.';
  }
  return problem
    ? {
        field: 'AI_Base_URL',
        message: `Fix the engine base URL in Engine settings to turn on AI enabled. ${problem}`,
      }
    : undefined;
}

/**
 * Evaluate both capabilities from one input. A capability is never enabled on an
 * unmet prerequisite, and the issues say which field needs attention so the UI can
 * turn that into a gentle nudge instead of a failed request.
 */
export function evaluateAiCapabilities(input: AiCapabilityInput): AiCapabilityStates {
  const engineIssue: AiCapabilityIssue | undefined = engineBaseIssue(input.engineBaseUrl);
  const aiReady = engineIssue === undefined;
  const aiIssues = engineIssue ? [engineIssue] : [];
  const aiEnabled = input.aiSwitchRequested && aiReady;

  const searchIssues: AiCapabilityIssue[] = [];
  if (!aiEnabled) {
    if (input.aiSwitchRequested) {
      searchIssues.push(...aiIssues);
    } else {
      searchIssues.push({ field: 'AI_Enabled', message: 'Turn on AI enabled first.' });
    }
  }
  if (!input.searchKeyConfigured) {
    searchIssues.push({
      field: 'AI_Search_API_Key',
      message: 'Add a search provider key in Web search settings to turn on web search.',
    });
  }
  const searchReady = searchIssues.length === 0;
  const searchEnabled = input.searchSwitchRequested && searchReady;

  return {
    AI_Enabled: {
      id: 'AI_Enabled',
      label: 'AI enabled',
      requested: input.aiSwitchRequested,
      ready: aiReady,
      enabled: aiEnabled,
      issues: aiIssues,
    },
    AI_Web_Search_Enabled: {
      id: 'AI_Web_Search_Enabled',
      label: 'Web search',
      requested: input.searchSwitchRequested,
      ready: searchReady,
      enabled: searchEnabled,
      issues: searchIssues,
    },
  };
}
