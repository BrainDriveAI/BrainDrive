export type RuntimeConfig = {
  memory_root: string;
  provider_adapter: string;
  conversation_store: "markdown";
  auth_mode: AuthMode;
  install_mode: InstallMode;
  tool_sources: string[];
  default_always_send_tools?: string[];
  bind_address: string;
  safety_iteration_limit?: number;
  port?: number;
};

export type AuthMode = "local-owner" | "local" | "managed";
export type InstallMode = "dev" | "local" | "prod" | "unknown";
export type InstallLocation = "local" | "managed" | "unknown";

export type AdapterConfig = {
  base_url: string;
  model: string;
  api_key_env: string;
  provider_id?: string;
  model_context_limits?: Record<string, number>;
  provider_profiles?: Record<string, AdapterProfileConfig>;
  default_provider_profile?: string;
};

export type AdapterProfileConfig = {
  base_url: string;
  model: string;
  api_key_env: string;
  provider_id?: string;
  model_context_limits?: Record<string, number>;
};

export type PermissionSet = {
  memory_access: boolean;
  tool_access: boolean;
  system_actions: boolean;
  delegation: boolean;
  approval_authority: boolean;
  administration: boolean;
};

export type AuthState = {
  actor_id: string;
  actor_type: "owner";
  permissions: PermissionSet;
  mode: AuthMode;
  account_initialized?: boolean;
  account_username?: string;
  account_created_at?: string;
  credential_ref?: string;
  session_policy?: {
    access_ttl_seconds: number;
    refresh_ttl_seconds: number;
  };
  created_at: string;
  updated_at: string;
};

export type AuthContext = {
  actorId: string;
  actorType: "owner";
  permissions: PermissionSet;
  mode: AuthMode;
};

/**
 * PAA v1 identity carried by Auth. Credentials and permission lists are
 * intentionally excluded from the transport context.
 */
export type AuthActor = {
  id: string;
  type: "owner" | "agent" | "service" | "external" | "economic";
  display_name?: string;
  status: "active" | "suspended" | "revoked" | "inactive";
  created: string;
};

/** PAA v1 auth_context shape for the Gateway → Agent Loop boundary. */
export type PaaAuthContext = {
  actor: AuthActor;
  authentication_id: string;
  authenticated_at: string;
  expires_at?: string;
  correlation_id: string;
};

export type AuthAuthorizationRequest = {
  actor: AuthActor;
  resource: string;
  action: string;
  resource_id?: string;
  correlation_id: string;
};

export type AuthAuthorizationDecision = {
  allowed: boolean;
  reason: "allowed" | "unknown_actor" | "inactive_actor" | "unknown_resource" | "unknown_action" | "policy_denied";
};

export type AuthService = {
  authenticate: (request: { authentication_id: string; correlation_id: string }) => Promise<PaaAuthContext>;
  authorize: (request: AuthAuthorizationRequest) => Promise<AuthAuthorizationDecision>;
  manage: (operation: "revoke" | "activate", actorId: string) => Promise<void>;
  exportState: () => Promise<unknown>;
};

export type ClientMessageRequest = {
  content: string;
  metadata?: Record<string, unknown>;
  retry_failure_id?: string;
};

export type MessageRole = "system" | "user" | "assistant" | "tool";

export type ConversationMessage = {
  id: string;
  role: MessageRole;
  content: string;
  timestamp: string;
  /** Authored Expert prompt displayed before this owner message in the host. */
  expert_opening_question?: string;
};

export type ConversationRecord = {
  id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
  message_count: number;
};

export type ConversationDetail = {
  id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
  messages: ConversationMessage[];
  reviews?: ConversationReview[];
  turn_failures?: ConversationTurnFailure[];
};

export type ConversationTurnFailure = {
  id: string;
  user_message_id: string;
  code: StreamErrorCode;
  message: string;
  reason?: "insufficient_credits" | "provider_unreachable" | "page_save";
  retryable: boolean;
  page_save?: {
    page_id: string;
    revision: string;
    draft?: string;
    pending?: { goals?: string; plan?: string };
    journal_saved?: boolean;
    auto_entry_revision?: string;
    saved_updates?: number;
    amount_lines?: Partial<Record<"goals" | "plan", number[]>>;
  };
};

export type GatewayToolCall = {
  id: string;
  name: string;
  input: Record<string, unknown>;
};

export type GatewayMessage = {
  role: MessageRole;
  content: string;
  tool_call_id?: string;
  tool_calls?: GatewayToolCall[];
};

export type GatewayContextSummary = {
  source: "gateway";
  method: "deterministic";
  omitted_turn_count: number;
  text: string;
};

export type GatewayEngineRequest = {
  messages: GatewayMessage[];
  context_summary?: GatewayContextSummary;
  auth_context?: PaaAuthContext;
  metadata: {
    correlation_id: string;
    conversation_id?: string;
    trigger?: string;
    client_context?: Record<string, unknown>;
  };
};

export type StreamErrorCode = "provider_error" | "tool_error" | "context_overflow" | "context_limit_unknown";

export type StreamEvent =
  | { type: "context_notice"; action: "omitted" | "summarized"; omitted_turn_count: number; message: string }
  | { type: "text-delta"; delta: string }
  | { type: "tool-call"; id: string; name: string; input: Record<string, unknown> }
  | { type: "tool-result"; id: string; status: "ok" | "denied" | "error"; output: unknown }
  | ({ type: "approval-request" } & ApprovalRequest)
  | ({ type: "approval-result" } & ApprovalOutcome)
  | { type: "done"; conversation_id: string; message_id: string; finish_reason: string }
  | { type: "error"; code: StreamErrorCode; message: string; reason?: ConversationTurnFailure["reason"];
      conversation_id?: string; failure?: ConversationTurnFailure };

export type ApprovalRequest = {
  request_id: string;
  tool_call_id: string;
  actor_id: string;
  tool_name: string;
  summary: string;
  status: "pending";
  created_at: string;
  expires_at: string;
  correlation_id: string;
};

export type ApprovalSubmission = "approved" | "denied" | "cancelled";

export type ApprovalOutcome = {
  request_id: string;
  actor_id: string;
  decision: ApprovalSubmission | "expired";
  decided_at: string;
  decided_by?: string;
  reason?: string;
  correlation_id: string;
};

// Host presentation data, outside the message list given to the Agent Loop.
export type ConversationReview = {
  request_id: string;
  tool_name: string;
  tool_call_id: string;
  decision: ApprovalOutcome["decision"];
  decided_at: string;
};

export type ApprovalMode = "ask-on-write" | "auto-approve";

export type ToolDefinition = {
  name: string;
  description: string;
  requiresApproval: boolean;
  readOnly: boolean;
  approvalPolicy?: "always";
  userReplacement?: boolean;
  inputSchema: Record<string, unknown>;
  approvalSummary?: (input: Record<string, unknown>) => string | Promise<string>;
  execute: (context: ToolContext, input: Record<string, unknown>) => Promise<unknown>;
};

export type ToolContext = {
  memoryRoot: string;
  auth: AuthContext;
  correlationId: string;
  paaAuthContext?: PaaAuthContext;
  authService?: AuthService;
  pagePlanRevision?: string;
  pageSaveProgress?: {
    pageId: string;
    committedRevision?: string;
    combineJournal?: boolean;
    wroteAutoEntry?: boolean;
    readFile?: { path: string; content: string };
    amountLines?: number[];
  };
  localDate?: string;
};

export type ToolCallRequest = {
  id: string;
  name: string;
  input: Record<string, unknown>;
};

export type ToolExecutionResult = {
  status: "ok" | "denied" | "error";
  output: unknown;
  recoverable?: boolean;
};

export type HistoryEntry = {
  commit: string;
  message: string;
  timestamp: string;
  path: string;
  previous_state?: string;
};

export type ExportResult = {
  archive_path: string;
};

export type Preferences = {
  default_model: string;
  approval_mode: ApprovalMode;
  active_provider_profile?: string;
  provider_activation_revision?: number;
  provider_credentials?: Record<string, ProviderCredentialPreference>;
  provider_base_urls?: Record<string, string>;
  provider_default_models?: Record<string, string>;
  provider_model_context_limits?: Record<string, number>;
  secret_resolution?: SecretResolutionPreference;
  memory_backup?: MemoryBackupPreference;
  prompt_audit?: PromptAuditPreference;
  always_send_tools?: string[];
  braindrive_models_key?: BrainDriveModelsKeyPreference;
  braindrive_models_entitlement?: BrainDriveModelsEntitlementPreference;
};

export type PromptAuditDetail = "minimal" | "standard" | "verbose";

export type BrainDriveModelsKeyPreference = {
  install_public_id?: string;
  key_id?: string;
  key_hash?: string;
  masked_key?: string;
  status?:
    | "provisioned"
    | "ready"
    | "checkout_pending"
    | "zero_balance"
    | "repair_required"
    | "provision_failed"
    | "vault_write_failed";
  checkout_pending?: boolean;
  provisioned_at?: string;
  expires_unfunded_at?: string;
  last_attempt_at?: string;
  last_error?: string | null;
  purchase_email_total_usd?: number;
  purchase_email_balance_usd?: number;
  purchase_email_sent_at?: string;
};

export type BrainDriveModelsEntitlementPreference = {
  operation_id?: string;
  status?: "pending" | "completed" | "partial_success";
  applied_cents?: number;
  provider_activation_revision_at_start?: number;
  last_attempt_at?: string;
  last_error?: string | null;
};

export type PromptAuditPreference = {
  enabled: boolean;
  detail: PromptAuditDetail;
  retention_days: number;
  max_file_bytes: number;
  include_provider_payload: boolean;
  include_provider_response: boolean;
  include_source_snapshots: boolean;
};

export type MemoryBackupFrequency = "manual" | "after_changes" | "hourly" | "daily";

export type MemoryBackupResult = "never" | "success" | "failed";

export type MemoryBackupPreference = {
  repository_url: string;
  frequency: MemoryBackupFrequency;
  token_secret_ref: string;
  last_save_at?: string;
  last_attempt_at?: string;
  last_result?: MemoryBackupResult;
  last_error?: string | null;
};

export type ProviderCredentialPreference =
  | {
      mode: "plain";
      required?: boolean;
    }
  | {
      mode: "secret_ref";
      secret_ref: string;
      env_ref?: string;
      required?: boolean;
    };

export type SecretResolutionPreference = {
  on_missing: "fail_closed" | "prompt_once";
};

export type ResolvedProviderCredential = {
  providerId: string;
  secretRef?: string;
  source: "env_ref" | "vault" | "prompt_once";
  apiKey: string;
};

export type AuditLogEvent = {
  timestamp: string;
  event: string;
  details: Record<string, unknown>;
};
