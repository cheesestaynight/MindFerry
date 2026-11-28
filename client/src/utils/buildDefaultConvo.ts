import {
  parseConvo,
  EModelEndpoint,
  isAgentsEndpoint,
  isEphemeralAgentId,
  isAssistantsEndpoint,
} from 'librechat-data-provider';
import type { TConversation, EndpointSchemaKey } from 'librechat-data-provider';
import { DEFAULT_CHAT_ENDPOINT, DEFAULT_CHAT_MODEL } from './defaultChatTarget';
import { clearModelForNonEphemeralAgent } from './endpoints';
import { getLocalStorageItems } from './localStorage';

const buildDefaultConvo = ({
  models,
  conversation,
  endpoint = null,
  lastConversationSetup,
  defaultParamsEndpoint,
}: {
  models: string[];
  conversation: TConversation;
  endpoint?: EModelEndpoint | null;
  lastConversationSetup: TConversation | null;
  defaultParamsEndpoint?: string | null;
}): TConversation => {
  const { lastSelectedModel, lastSelectedTools } = getLocalStorageItems();
  const endpointType = lastConversationSetup?.endpointType ?? conversation.endpointType;

  if (!endpoint) {
    // Fresh profile, endpoints not loaded yet: no endpoint was resolved,
    // so the new chat would otherwise be created with no endpoint and no
    // model. Default to the MindFerry default chat target, unless this is
    // an agent/assistant conversation or a preset/saved setup is in play.
    if (!lastConversationSetup && !conversation?.agent_id && !conversation?.assistant_id) {
      return {
        ...conversation,
        endpointType,
        endpoint: DEFAULT_CHAT_ENDPOINT,
        model: DEFAULT_CHAT_MODEL,
      };
    }
    return {
      ...conversation,
      endpointType,
      endpoint,
    };
  }

  const availableModels = models;
  const savedModel = lastConversationSetup?.model ?? lastSelectedModel?.[endpoint] ?? '';
  // A saved "auto" model is the old, rate-limited default, not a choice the
  // person made: ignore it so the pinned default applies instead.
  const model = savedModel === 'auto' ? '' : savedModel;

  let possibleModels: string[];

  if (availableModels.includes(model)) {
    possibleModels = [model, ...availableModels];
  } else if (endpoint === DEFAULT_CHAT_ENDPOINT && availableModels.includes(DEFAULT_CHAT_MODEL)) {
    // No saved model: run the default model instead of the endpoint's first listed model.
    possibleModels = [DEFAULT_CHAT_MODEL, ...availableModels];
  } else if (endpoint === DEFAULT_CHAT_ENDPOINT && !model && availableModels.length === 0) {
    // Fresh profile, models catalogue not loaded yet: default to the
    // known-good model anyway instead of leaving the new chat model-less.
    possibleModels = [DEFAULT_CHAT_MODEL];
  } else {
    possibleModels = [...availableModels];
  }

  // The endpoint's first listed model is the rate-limited "auto" router
  // (FreeLLMAPI lists it first): never start a new chat on it. Fall back
  // to the pinned default instead of sending the chat to the limit.
  let resolvedEndpoint = endpoint;
  if (possibleModels[0] === 'auto') {
    resolvedEndpoint = DEFAULT_CHAT_ENDPOINT;
    possibleModels = [DEFAULT_CHAT_MODEL];
  }

  const convo = parseConvo({
    endpoint: resolvedEndpoint as EndpointSchemaKey,
    endpointType: endpointType as EndpointSchemaKey,
    conversation: lastConversationSetup,
    possibleValues: {
      models: possibleModels,
    },
    defaultParamsEndpoint,
  });

  const defaultConvo = {
    ...conversation,
    ...convo,
    endpointType,
    endpoint: resolvedEndpoint,
  };

  // Ensures assistant_id is always defined
  const assistantId = convo?.assistant_id ?? conversation?.assistant_id ?? '';
  const defaultAssistantId = lastConversationSetup?.assistant_id ?? '';
  if (isAssistantsEndpoint(endpoint) && !defaultAssistantId && assistantId) {
    defaultConvo.assistant_id = assistantId;
  }

  // Ensures agent_id is always defined
  const agentId = convo?.agent_id ?? '';
  const defaultAgentId = lastConversationSetup?.agent_id ?? '';
  if (
    isAgentsEndpoint(endpoint) &&
    agentId &&
    (!defaultAgentId || isEphemeralAgentId(defaultAgentId))
  ) {
    defaultConvo.agent_id = agentId;
  }

  // Clear model for non-ephemeral agents - agents use their configured model internally
  clearModelForNonEphemeralAgent(defaultConvo);

  defaultConvo.tools = lastConversationSetup?.tools ?? lastSelectedTools ?? defaultConvo.tools;

  return defaultConvo;
};

export default buildDefaultConvo;
