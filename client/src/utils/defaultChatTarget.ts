import { EModelEndpoint } from 'librechat-data-provider';

/**
 * The model a new conversation runs on when the person has no chat open and
 * no last setup stored, so Ask and a fresh chat work with zero manual
 * picking. claude-haiku-4-5-20251001 on Anthropic answered Ask in the
 * Raindrop E2E round 6 (2026-11-19) and in the live probes, while the
 * FreeLLMAPI "auto" model failed twice on provider rate/spending limits.
 * It is also the cheapest Anthropic model, so it is a safe default.
 */
export const DEFAULT_CHAT_ENDPOINT = EModelEndpoint.anthropic;
export const DEFAULT_CHAT_MODEL = 'claude-haiku-4-5-20251001';
export const DEFAULT_CHAT_TARGET = { endpoint: DEFAULT_CHAT_ENDPOINT, model: DEFAULT_CHAT_MODEL };
