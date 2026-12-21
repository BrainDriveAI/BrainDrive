export type PageWorkSave = {
  page?: string;
  files: { title: "Your Goals" | "Your Plan" | "Your Journal"; detail: string }[];
};

export type Message = {
  id: string;
  content: string;
} & ({ role: "user"; openingQuestion?: string; localCommand?: true } | { role: "assistant" } | {
  role: "notice";
  label?: string;
  presentation?: "expert-saved" | "review" | "context-notice";
  pageWork?: PageWorkSave & { turnId: string };
});

export type ExpertWelcome = { title: string; description: string; opening_question?: string };
export type ExpertDraftSave = { conversation_id: string; owner_turns: number };

export interface Project {
  id: string;
  name: string;
  icon: string;
  conversationId: string | null;
  expertInstanceId?: string | null;
  expertWelcome?: ExpertWelcome;
  expertDraftSave?: ExpertDraftSave;
}

export interface ProjectFile {
  name: string;
  path: string;
  last_saved_at?: string;
  ownerLabel?: string;
  statementMonth?: string | null;
  destinationLabel?: string;
  sourceType?: string;
  accountName?: string | null;
}

export type UserProfile = {
  name: string;
  initials: string;
  email: string;
};
