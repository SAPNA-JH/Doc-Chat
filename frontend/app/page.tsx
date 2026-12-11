"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, type DocumentInfo, type Exchange, type User } from "@/lib/api";
import DocumentsPanel from "@/components/DocumentsPanel";
import ChatPanel from "@/components/ChatPanel";

export default function Home() {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [documents, setDocuments] = useState<DocumentInfo[]>([]);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);

  const handleAuthError = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) router.replace("/login");
    },
    [router],
  );

  const loadDocuments = useCallback(
    () => api.documents().then((r) => setDocuments(r.documents)).catch(handleAuthError),
    [handleAuthError],
  );
  const loadHistory = useCallback(
    () => api.history().then((r) => setExchanges(r.exchanges)).catch(handleAuthError),
    [handleAuthError],
  );

  useEffect(() => {
    api
      .me()
      .then((r) => {
        setUser(r.user);
        loadDocuments();
        loadHistory();
      })
      .catch(() => router.replace("/login"));
  }, [router, loadDocuments, loadHistory]);

  // While anything is processing, check again every 2 seconds.
  const processing = documents.some((d) => d.status === "processing");
  useEffect(() => {
    if (!processing) return;
    const t = setInterval(loadDocuments, 2000);
    return () => clearInterval(t);
  }, [processing, loadDocuments]);

  async function logout() {
    await api.logout().catch(() => {});
    router.replace("/login");
  }

  async function deleteAccount() {
    if (!window.confirm("Delete your account and all your documents and answers? This can't be undone.")) return;
    await api.deleteAccount();
    router.replace("/signup");
  }

  if (!user) {
    return <div className="flex h-full items-center justify-center text-sm text-slate-500">Loading…</div>;
  }

  const hasReadyDocuments = documents.some((d) => d.isLatest && d.status === "ready");

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-3">
        <h1 className="text-lg font-bold tracking-tight">DocChat</h1>
        <div className="flex items-center gap-4 text-sm text-slate-600">
          <span className="hidden sm:inline">{user.email}</span>
          <button onClick={logout} className="hover:text-slate-900 hover:underline border-slate-200 px-2 py-1 bg-slate-100 rounded">
            Sign out
          </button>
          <button onClick={deleteAccount} className="text-red-600 hover:underline border-slate-200 px-2 py-1 bg-slate-100 rounded">
            Delete account
          </button>
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <aside className="h-80 shrink-0 border-b border-slate-200 bg-slate-50 md:h-auto md:w-96 md:border-b-0 md:border-r">
          <DocumentsPanel
            documents={documents}
            onChanged={loadDocuments}
            onDeleted={() => {
              loadDocuments();
              loadHistory(); // answers built from the deleted document are gone too
            }}
          />
        </aside>
        <main className="min-h-0 flex-1 bg-slate-50">
          <ChatPanel
            exchanges={exchanges}
            setExchanges={setExchanges}
            hasReadyDocuments={hasReadyDocuments}
            currentDocumentIds={new Set(documents.filter((d) => d.isLatest).map((d) => d.id))}
          />
        </main>
      </div>
    </div>
  );
}
