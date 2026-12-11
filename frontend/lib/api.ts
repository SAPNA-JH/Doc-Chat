export interface User {
  id: string;
  email: string;
}

export interface DocumentInfo {
  id: string;
  name: string;
  filename: string;
  version: number;
  isLatest: boolean;
  status: "processing" | "ready" | "failed" | "superseded";
  error: string | null;
  pageCount: number | null;
  sizeBytes: number;
  summary: string | null;
  warnings: string[];
  createdAt: string;
  chunkCount: number;
}

export interface Citation {
  n: number;
  documentId: string;
  documentName: string;
  filename: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  snippet: string;
  outdated?: boolean;
}

export interface Exchange {
  id: string;
  question: string;
  answer: string;
  found: boolean;
  citations: Citation[];
  createdAt: string;
}

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = init.body instanceof FormData ? undefined : { "Content-Type": "application/json" };
  let res: Response;
  try {
    res = await fetch(`/api${path}`, { credentials: "same-origin", headers, ...init });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiError("Can't reach the server. Check your connection.", 0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error || `Request failed (${res.status})`, res.status);
  return data as T;
}

export const api = {
  me: () => request<{ user: User }>("/auth/me"),
  signup: (email: string, password: string) =>
    request<{ user: User }>("/auth/signup", { method: "POST", body: JSON.stringify({ email, password }) }),
  login: (email: string, password: string) =>
    request<{ user: User }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  logout: () => request("/auth/logout", { method: "POST" }),
  deleteAccount: () => request("/auth/me", { method: "DELETE" }),

  documents: () => request<{ documents: DocumentInfo[] }>("/documents"),
  upload: (file: File, replaceDocumentId?: string) => {
    const form = new FormData();
    form.append("file", file);
    if (replaceDocumentId) form.append("replaceDocumentId", replaceDocumentId);
    return request<{ document: DocumentInfo }>("/documents", { method: "POST", body: form });
  },
  deleteDocument: (id: string) =>
    request<{ versionsDeleted: number; answersDeleted: number }>(`/documents/${id}`, { method: "DELETE" }),

  history: () => request<{ exchanges: Exchange[] }>("/chat/history"),
  ask: (question: string, signal?: AbortSignal) =>
    request<{ exchange: Exchange }>("/chat", { method: "POST", body: JSON.stringify({ question }), signal }),
  /** Deletes this exchange and every later one (used when editing a question). */
  deleteFrom: (id: string) => request<{ deleted: number }>(`/chat/${id}`, { method: "DELETE" }),
  clearHistory: () => request("/chat/history", { method: "DELETE" }),
};

export function pageLabel(c: { pageStart: number | null; pageEnd: number | null }) {
  if (!c.pageStart) return null;
  return c.pageEnd && c.pageEnd !== c.pageStart ? `pages ${c.pageStart}–${c.pageEnd}` : `page ${c.pageStart}`;
}