import { createAgentQueuedTurnModel, createAgentQueuedTurnSequenceModel } from './queuedTurn';
import { createAgentTriggerLaneSequenceModel } from './triggerLaneSequence';
import { createScheduleModel, createScheduleRunModel } from './schedule';
import { getTenantIndexMigrationHint } from '~/migrations/tenantIndexes';
import { createSkillSyncCredentialModel } from './skillSyncCredential';
import { createOpenIDRefreshFlightModel } from './openidRefreshFlight';
import { createAgentTriggerUserPurgeModel } from './triggerUserPurge';
import { createRefreshTokenBridgeModel } from './refreshTokenBridge';
import { createAgentTriggerDeliveryModel } from './triggerDelivery';
import { createToolApprovalGrantModel } from './toolApprovalGrant';
import { createLibraryHighlightModel } from './libraryHighlight';
import { createSkillSyncStatusModel } from './skillSyncStatus';
import { createConversationTagModel } from './conversationTag';
import { createCodeEnvironmentModel } from './codeEnvironment';
import { createLibraryDocumentModel } from './libraryDocument';
import { createLibraryProgressModel } from './libraryProgress';
import { createLibraryResourceModel } from './libraryResource';
import { createHubOAuthClientModel } from './hubOAuthClient';
import { createLibrarySessionModel } from './librarySession';
import { createBridgeProposalModel } from './bridgeProposal';
import { createAgentCategoryModel } from './agentCategory';
import { createLibrarySourceModel } from './librarySource';
import { createLibraryFolderModel } from './libraryFolder';
import { createLibraryBriefModel } from './libraryBrief';
import { createLibraryInboxModel } from './libraryInbox';
import { createLibraryShareModel } from './libraryShare';
import { createLibraryViewModel } from './libraryView';
import { createChatProjectModel } from './chatProject';
import { createAgentApiKeyModel } from './agentApiKey';
import { createTransactionModel } from './transaction';
import { createPromptGroupModel } from './promptGroup';
import { createSystemGrantModel } from './systemGrant';
import { createLibraryUnitModel } from './libraryUnit';
import { createLibraryFeedModel } from './libraryFeed';
import { createBridgeAuditModel } from './bridgeAudit';
import { createStripeEventModel } from './stripeEvent';
import { createBridgeRoleModel } from './bridgeRole';
import { createPluginAuthModel } from './pluginAuth';
import { createSharedLinkModel } from './sharedLink';
import { createAccessRoleModel } from './accessRole';
import { createToolFavoriteModel } from './favorite';
import { createBridgeRunModel } from './bridgeRun';
import { createHubThreadModel } from './hubThread';
import { createMCPServerModel } from './mcpServer';
import { createAssistantModel } from './assistant';
import { createSkillFileModel } from './skillFile';
import { createConversationModel } from './convo';
import { createToolCallModel } from './toolCall';
import { createAclEntryModel } from './aclEntry';
import { createAuditLogModel } from './auditLog';
import { createHubNoteModel } from './hubNote';
import { createSessionModel } from './session';
import { createPasskeyModel } from './passkey';
import { createBalanceModel } from './balance';
import { createSyncRunModel } from './syncRun';
import { createMessageModel } from './message';
import { createActionModel } from './action';
import { createBannerModel } from './banner';
import { createPresetModel } from './preset';
import { createPromptModel } from './prompt';
import { createMemoryModel } from './memory';
import { createConfigModel } from './config';
import { createTokenModel } from './token';
import { createAgentModel } from './agent';
import { createSkillModel } from './skill';
import { createGroupModel } from './group';
import { createUserModel } from './user';
import { createRoleModel } from './role';
import { createFileModel } from './file';
import { createKeyModel } from './key';
import logger from '~/config/winston';

/**
 * Creates all database models for all collections
 */
export function createModels(mongoose: typeof import('mongoose')): {
  User: ReturnType<typeof createUserModel>;
  ToolApprovalGrant: ReturnType<typeof createToolApprovalGrantModel>;
  Token: ReturnType<typeof createTokenModel>;
  Session: ReturnType<typeof createSessionModel>;
  Passkey: ReturnType<typeof createPasskeyModel>;
  Balance: ReturnType<typeof createBalanceModel>;
  StripeEvent: ReturnType<typeof createStripeEventModel>;
  SyncRun: ReturnType<typeof createSyncRunModel>;
  Conversation: ReturnType<typeof createConversationModel>;
  ChatProject: ReturnType<typeof createChatProjectModel>;
  CodeEnvironment: ReturnType<typeof createCodeEnvironmentModel>;
  Message: ReturnType<typeof createMessageModel>;
  Agent: ReturnType<typeof createAgentModel>;
  AgentApiKey: ReturnType<typeof createAgentApiKeyModel>;
  HubThread: ReturnType<typeof createHubThreadModel>;
  HubNote: ReturnType<typeof createHubNoteModel>;
  HubOAuthClient: ReturnType<typeof createHubOAuthClientModel>;
  LibraryDocument: ReturnType<typeof createLibraryDocumentModel>;
  LibraryBrief: ReturnType<typeof createLibraryBriefModel>;
  LibraryHighlight: ReturnType<typeof createLibraryHighlightModel>;
  LibraryProgress: ReturnType<typeof createLibraryProgressModel>;
  LibraryUnit: ReturnType<typeof createLibraryUnitModel>;
  LibraryResource: ReturnType<typeof createLibraryResourceModel>;
  LibraryFeed: ReturnType<typeof createLibraryFeedModel>;
  LibraryInbox: ReturnType<typeof createLibraryInboxModel>;
  LibrarySource: ReturnType<typeof createLibrarySourceModel>;
  LibraryFolder: ReturnType<typeof createLibraryFolderModel>;
  LibraryView: ReturnType<typeof createLibraryViewModel>;
  LibraryShare: ReturnType<typeof createLibraryShareModel>;
  LibrarySession: ReturnType<typeof createLibrarySessionModel>;
  BridgeRole: ReturnType<typeof createBridgeRoleModel>;
  BridgeRun: ReturnType<typeof createBridgeRunModel>;
  BridgeProposal: ReturnType<typeof createBridgeProposalModel>;
  BridgeAudit: ReturnType<typeof createBridgeAuditModel>;
  AgentCategory: ReturnType<typeof createAgentCategoryModel>;
  MCPServer: ReturnType<typeof createMCPServerModel>;
  Role: ReturnType<typeof createRoleModel>;
  Action: ReturnType<typeof createActionModel>;
  Assistant: ReturnType<typeof createAssistantModel>;
  File: ReturnType<typeof createFileModel>;
  Banner: ReturnType<typeof createBannerModel>;
  Key: ReturnType<typeof createKeyModel>;
  PluginAuth: ReturnType<typeof createPluginAuthModel>;
  Transaction: ReturnType<typeof createTransactionModel>;
  Preset: ReturnType<typeof createPresetModel>;
  Prompt: ReturnType<typeof createPromptModel>;
  PromptGroup: ReturnType<typeof createPromptGroupModel>;
  Skill: ReturnType<typeof createSkillModel>;
  SkillFile: ReturnType<typeof createSkillFileModel>;
  SkillSyncCredential: ReturnType<typeof createSkillSyncCredentialModel>;
  SkillSyncStatus: ReturnType<typeof createSkillSyncStatusModel>;
  ConversationTag: ReturnType<typeof createConversationTagModel>;
  SharedLink: ReturnType<typeof createSharedLinkModel>;
  ToolCall: ReturnType<typeof createToolCallModel>;
  MemoryEntry: ReturnType<typeof createMemoryModel>;
  ToolFavorite: ReturnType<typeof createToolFavoriteModel>;
  AccessRole: ReturnType<typeof createAccessRoleModel>;
  AclEntry: ReturnType<typeof createAclEntryModel>;
  SystemGrant: ReturnType<typeof createSystemGrantModel>;
  AuditLog: ReturnType<typeof createAuditLogModel>;
  Group: ReturnType<typeof createGroupModel>;
  Config: ReturnType<typeof createConfigModel>;
  AgentTriggerDelivery: ReturnType<typeof createAgentTriggerDeliveryModel>;
  AgentTriggerLaneSequence: ReturnType<typeof createAgentTriggerLaneSequenceModel>;
  AgentTriggerUserPurge: ReturnType<typeof createAgentTriggerUserPurgeModel>;
  AgentQueuedTurn: ReturnType<typeof createAgentQueuedTurnModel>;
  AgentQueuedTurnSequence: ReturnType<typeof createAgentQueuedTurnSequenceModel>;
  Schedule: ReturnType<typeof createScheduleModel>;
  ScheduleRun: ReturnType<typeof createScheduleRunModel>;
  RefreshTokenBridge: ReturnType<typeof createRefreshTokenBridgeModel>;
  OpenIDRefreshFlight: ReturnType<typeof createOpenIDRefreshFlightModel>;
} {
  const models = {
    User: createUserModel(mongoose),
    ToolApprovalGrant: createToolApprovalGrantModel(mongoose),
    Token: createTokenModel(mongoose),
    Session: createSessionModel(mongoose),
    Passkey: createPasskeyModel(mongoose),
    Balance: createBalanceModel(mongoose),
    StripeEvent: createStripeEventModel(mongoose),
    SyncRun: createSyncRunModel(mongoose),
    Conversation: createConversationModel(mongoose),
    ChatProject: createChatProjectModel(mongoose),
    CodeEnvironment: createCodeEnvironmentModel(mongoose),
    Message: createMessageModel(mongoose),
    Agent: createAgentModel(mongoose),
    AgentApiKey: createAgentApiKeyModel(mongoose),
    HubThread: createHubThreadModel(mongoose),
    HubNote: createHubNoteModel(mongoose),
    HubOAuthClient: createHubOAuthClientModel(mongoose),
    LibraryDocument: createLibraryDocumentModel(mongoose),
    LibraryBrief: createLibraryBriefModel(mongoose),
    LibraryHighlight: createLibraryHighlightModel(mongoose),
    LibraryProgress: createLibraryProgressModel(mongoose),
    LibraryUnit: createLibraryUnitModel(mongoose),
    LibraryResource: createLibraryResourceModel(mongoose),
    LibraryFeed: createLibraryFeedModel(mongoose),
    LibraryInbox: createLibraryInboxModel(mongoose),
    LibrarySource: createLibrarySourceModel(mongoose),
    LibraryFolder: createLibraryFolderModel(mongoose),
    LibraryView: createLibraryViewModel(mongoose),
    LibraryShare: createLibraryShareModel(mongoose),
    LibrarySession: createLibrarySessionModel(mongoose),
    BridgeRole: createBridgeRoleModel(mongoose),
    BridgeRun: createBridgeRunModel(mongoose),
    BridgeProposal: createBridgeProposalModel(mongoose),
    BridgeAudit: createBridgeAuditModel(mongoose),
    AgentCategory: createAgentCategoryModel(mongoose),
    MCPServer: createMCPServerModel(mongoose),
    Role: createRoleModel(mongoose),
    Action: createActionModel(mongoose),
    Assistant: createAssistantModel(mongoose),
    File: createFileModel(mongoose),
    Banner: createBannerModel(mongoose),
    Key: createKeyModel(mongoose),
    PluginAuth: createPluginAuthModel(mongoose),
    Transaction: createTransactionModel(mongoose),
    Preset: createPresetModel(mongoose),
    Prompt: createPromptModel(mongoose),
    PromptGroup: createPromptGroupModel(mongoose),
    Skill: createSkillModel(mongoose),
    SkillFile: createSkillFileModel(mongoose),
    SkillSyncCredential: createSkillSyncCredentialModel(mongoose),
    SkillSyncStatus: createSkillSyncStatusModel(mongoose),
    ConversationTag: createConversationTagModel(mongoose),
    SharedLink: createSharedLinkModel(mongoose),
    ToolCall: createToolCallModel(mongoose),
    MemoryEntry: createMemoryModel(mongoose),
    ToolFavorite: createToolFavoriteModel(mongoose),
    AccessRole: createAccessRoleModel(mongoose),
    AclEntry: createAclEntryModel(mongoose),
    SystemGrant: createSystemGrantModel(mongoose),
    AuditLog: createAuditLogModel(mongoose),
    Group: createGroupModel(mongoose),
    Config: createConfigModel(mongoose),
    AgentTriggerDelivery: createAgentTriggerDeliveryModel(mongoose),
    AgentTriggerLaneSequence: createAgentTriggerLaneSequenceModel(mongoose),
    AgentTriggerUserPurge: createAgentTriggerUserPurgeModel(mongoose),
    AgentQueuedTurn: createAgentQueuedTurnModel(mongoose),
    AgentQueuedTurnSequence: createAgentQueuedTurnSequenceModel(mongoose),
    Schedule: createScheduleModel(mongoose),
    ScheduleRun: createScheduleRunModel(mongoose),
    RefreshTokenBridge: createRefreshTokenBridgeModel(mongoose),
    OpenIDRefreshFlight: createOpenIDRefreshFlightModel(mongoose),
  };
  /**
   * Background index builds fail silently unless an 'index' listener is
   * attached (e.g. Amazon DocumentDB <5.0 rejecting partialFilterExpression),
   * leaving unique constraints unenforced with no trace in the logs.
   */
  for (const model of Object.values(models)) {
    if (model.listenerCount('index') === 0) {
      model.on('index', (error?: Error) => {
        if (error) {
          logger.error(`Index build failed for "${model.modelName}": ${error.message}`);
          // eslint-disable-next-line no-restricted-syntax -- Collection name metadata only, no raw driver operations.
          const hint = getTenantIndexMigrationHint(model.collection.collectionName, error);
          if (hint) {
            logger.warn(hint);
          }
        }
      });
    }
  }
  return models;
}
