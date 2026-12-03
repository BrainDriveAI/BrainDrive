export type Message = {
  id: string;
  role: "user" | "assistant" | "notice";
  content: string;
};

export interface Project {
  id: string;
  name: string;
  icon: string;
  conversationId: string | null;
  expertInstanceId?: string | null;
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
