export type GatewayMessageRole = "system" | "user" | "assistant" | "tool";

export type GatewayToolCall = {
  id: string;
  name: string;
  input: Record<string, unknown>;
};

export type GatewayMessage = {
  role: GatewayMessageRole;
  content: string;
  tool_calls?: GatewayToolCall[];
  tool_call_id?: string;
};

export type Conversation = {
  id: string;
  title?: string | null;
  created_at: string;
  updated_at: string;
  message_count: number;
};

export type ConversationDetail = {
  id: string;
  title?: string | null;
  created_at: string;
  updated_at: string;
  reviews?: ConversationReview[];
  turn_failures?: ChatTurnFailure[];
  messages: Array<
    GatewayMessage & {
      id?: string;
      timestamp?: string;
      expert_opening_question?: string;
    }
  >;
};

export type ConversationReview = {
  request_id: string;
  tool_name: string;
  tool_call_id: string;
  decision: ApprovalDecision | "expired";
  decided_at: string;
};

type BaseChatEvent = {
  conversation_id?: string;
};

export type TextDeltaEvent = BaseChatEvent & {
  type: "text-delta";
  delta: string;
};

export type ToolCallEvent = BaseChatEvent & {
  type: "tool-call";
  id: string;
  name: string;
  input: Record<string, unknown>;
};

export type ToolResultEvent = BaseChatEvent & {
  type: "tool-result";
  id: string;
  status: "ok" | "denied" | "error";
  output: unknown;
};

export type ApprovalRequestEvent = BaseChatEvent & {
  type: "approval-request";
  request_id: string;
  tool_name: string;
  summary: string;
  created_at?: string;
  expires_at?: string;
};

export type ApprovalResultEvent = BaseChatEvent & {
  type: "approval-result";
  request_id: string;
  decision: ApprovalDecision | "expired";
};

export type ChatTurnFailure = {
  id: string;
  user_message_id: string;
  code: string;
  message: string;
  reason?: "insufficient_credits" | "provider_unreachable" | "page_save";
  retryable: boolean;
  page_save?: { draft?: string };
};

export class ChatTurnError extends Error {
  constructor(readonly failure: ChatTurnFailure) {
    super(failure.message);
    this.name = "ChatTurnError";
  }
}

export type ChatErrorEvent = BaseChatEvent & {
  type: "error";
  code: string;
  message: string;
  failure?: ChatTurnFailure;
};

export type DoneEvent = BaseChatEvent & {
  type: "done";
  finish_reason: string;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
  };
};

export type ContextNoticeEvent = BaseChatEvent & {
  type: "context_notice";
  action: "omitted" | "summarized";
  omitted_turn_count: number;
  message: string;
};

export type ChatEvent =
  | TextDeltaEvent
  | ToolCallEvent
  | ToolResultEvent
  | ApprovalRequestEvent
  | ApprovalResultEvent
  | ChatErrorEvent
  | ContextNoticeEvent
  | DoneEvent;

export type ContextWindowWarning = {
  estimated_tokens?: number;
  budget_tokens?: number;
  ratio?: number;
  threshold?: number;
  managed: boolean;
  message: string;
};

export type ApprovalDecision = "approved" | "denied" | "cancelled";
export type ApprovalMode = "ask-on-write" | "auto-approve";

export type PendingApproval = {
  requestId: string;
  toolName: string;
  summary: string;
  createdAt: string;
};

export type ActivityEvent = {
  id: string;
  type: "tool-call" | "tool-result" | "approval-request" | "approval-result";
  message: string;
  createdAt: string;
  status?: "ok" | "error" | "denied" | "approved" | "cancelled" | "expired";
};

export type Session = {
  mode: "local";
  user: {
    id: string;
    name: string;
    initials: string;
    email: string;
    role: "owner";
  };
};

export type GatewayProviderProfile = {
  id: string;
  provider_id: string;
  base_url: string;
  model: string;
  credential_mode: "plain" | "secret_ref" | "unset";
  credential_ref: string | null;
};

export type GatewayBrainDriveModelsKeyState = {
  status:
    | "provisioned"
    | "ready"
    | "checkout_pending"
    | "zero_balance"
    | "repair_required"
    | "provision_failed"
    | "vault_write_failed";
  checkout_pending: boolean;
  masked_key?: string;
  expires_unfunded_at?: string;
  last_attempt_at?: string;
  last_error?: string | null;
};

export type GatewayMemoryBackupFrequency = "manual" | "after_changes" | "hourly" | "daily";

export type GatewayMemoryBackupSettings = {
  repository_url: string;
  frequency: GatewayMemoryBackupFrequency;
  token_configured: boolean;
  last_save_at?: string;
  last_attempt_at?: string;
  last_result: "never" | "success" | "failed";
  last_error: string | null;
};

export type GatewayMemoryBackupSettingsUpdateRequest = {
  repository_url: string;
  frequency: GatewayMemoryBackupFrequency;
  git_token?: string;
  token_secret_ref?: string;
};

export type GatewayMemoryBackupRunResult = {
  attempted_at: string;
  saved_at?: string;
  result: "success" | "failed" | "noop" | "conflict";
  message?: string;
  resolution_required?: "restore_or_replace_remote";
};

export type GatewayMemoryBackupRunRequest = {
  on_remote_conflict?: "fail" | "replace_remote";
};

export type GatewayMemoryBackupRestoreRequest = {
  target_commit?: string;
};

export type GatewayMemoryBackupRestoreResult = {
  attempted_at: string;
  restored_at: string;
  commit: string;
  source_branch: string;
  warnings: string[];
};

export type GatewayMemoryBackupRunResponse = {
  result: GatewayMemoryBackupRunResult;
  settings: GatewaySettings;
};

export type GatewayMemoryBackupRestoreResponse = {
  result: GatewayMemoryBackupRestoreResult;
  settings: GatewaySettings;
  logout_required?: boolean;
};

export type GatewaySettings = {
  default_model: string;
  approval_mode: ApprovalMode;
  active_provider_profile: string | null;
  provider_activation_revision?: number;
  default_provider_profile: string | null;
  available_models: string[];
  provider_profiles: GatewayProviderProfile[];
  ollama_context_window?: { model: string; tokens: number | null };
  braindrive_models_key: GatewayBrainDriveModelsKeyState | null;
  memory_backup: GatewayMemoryBackupSettings | null;
};

export type GatewayCreditsPurchaseStatus =
  | "activating"
  | "ready"
  | "zero_balance"
  | "repair_required"
  | "unavailable";

export type GatewayCreditsStatus = {
  remaining_usd: number;
  total_purchased_usd?: number;
  total_spent_usd?: number;
  key_valid?: boolean;
  purchase_status?: GatewayCreditsPurchaseStatus;
};

export type GatewayCreditsCheckoutResponse = {
  checkout_url: string;
  purchase_status?: GatewayCreditsPurchaseStatus;
};

export type GatewayEmailCreditCapability = {
  available: boolean;
  version: string | null;
};

export type GatewayEmailCreditResult = {
  state: "pending" | "completed" | "partial_success";
  operation_id: string;
  applied_cents?: number;
  balance?: GatewayCreditsStatus;
  error_code?: "pending_reconciliation" | "balance_refresh_unavailable";
  settings?: GatewaySettings;
};

export type GatewayOnboardingProvider = {
  profile_id: string;
  provider_id: string;
  credential_mode: "plain" | "secret_ref" | "unset";
  credential_ref: string | null;
  requires_secret: boolean;
  credential_resolved: boolean;
  resolution_source: "env_ref" | "vault" | "none";
  resolution_error: string | null;
};

export type GatewayOnboardingStatus = {
  onboarding_required: boolean;
  active_provider_profile: string | null;
  default_provider_profile: string | null;
  providers: GatewayOnboardingProvider[];
};

export type GatewayCredentialUpdateRequest = {
  provider_profile: string;
  mode?: "secret_ref" | "plain";
  api_key?: string;
  secret_ref?: string;
  required?: boolean;
  set_active_provider?: boolean;
};

export type GatewayCredentialUpdateResponse = {
  settings: GatewaySettings;
  onboarding: GatewayOnboardingStatus;
};

export type GatewayModelCatalogEntry = {
  id: string;
  name?: string;
  provider?: string;
  description?: string;
  context_length?: number;
  is_free?: boolean;
  tags?: string[];
};

export type GatewayModelCatalog = {
  provider_profile: string;
  provider_id: string;
  source: "provider" | "fallback";
  warning?: string;
  models: GatewayModelCatalogEntry[];
};

export type GatewaySkillSummary = {
  id: string;
  name: string;
  description: string;
  scope: "global";
  version: number;
  status: "active" | "archived";
  tags: string[];
  updated_at: string;
  seeded_from?: string;
};

export type GatewaySkillDetail = {
  skill: {
    manifest: GatewaySkillSummary;
    content: string;
    references: string[];
    assets: string[];
  };
};

export type GatewaySkillBinding = {
  skill_ids: string[];
  source?: "ui" | "slash" | "nl" | "api";
  conversation_id?: string;
  project_id?: string;
};

export type GatewayMigrationImportResult = {
  imported_at: string;
  schema_version: number;
  source_format: "migration-v1" | "legacy-memory-export";
  restored: {
    memory: boolean;
    secrets: boolean;
  };
  warnings: string[];
  settings: GatewaySettings;
  logout_required?: boolean;
};

export class GatewayError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "GatewayError";
    this.status = status;
    this.code = code;
  }
}

export class GatewayNotFoundError extends GatewayError {
  constructor(message: string, code?: string) {
    super(message, 404, code);
    this.name = "GatewayNotFoundError";
  }
}
