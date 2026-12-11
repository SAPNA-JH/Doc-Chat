"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { api, ApiError, pageLabel, type Citation, type Exchange } from "@/lib/api";

interface Props {
  exchanges: Exchange[];
  setExchanges: (fn: (prev: Exchange[]) => Exchange[]) => void;
  hasReadyDocuments: boolean;
  /** Ids of the document versions answers currently come from. */
  currentDocumentIds: Set<string>;
}

export default function ChatPanel({ exchanges, setExchanges, hasReadyDocuments, currentDocumentIds }: Props) {
  const [question, setQuestion] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: "smooth" });
  }, [exchanges.length, pending]);

  async function send(q: string) {
    setError(null);
    setPending(q);
    setQuestion("");
    const abort = new AbortController();
    controller.current = abort;
    try {
      const { exchange } = await api.ask(q, abort.signal);
      setExchanges((prev) => [...prev, exchange]);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return; // stopped by the user
      setError(err instanceof ApiError ? err.message : "Something went wrong");
      setQuestion(q);
    } finally {
      if (controller.current === abort) {
        controller.current = null;
        setPending(null);
      }
    }
  }

  function ask(e: React.FormEvent) {
    e.preventDefault();
    const q = question.trim();
    if (q && !pending) send(q);
  }

  /** Stop: cancel the request and put the question back so it can be fixed. */
  function stop(e: React.MouseEvent) {
    // Without this, the browser finishes the click on the Ask (submit) button
    // that replaces Stop, and the question is sent again.
    e.preventDefault();
    controller.current?.abort();
    controller.current = null;
    setQuestion(pending ?? "");
    setPending(null);
    input.current?.focus();
  }

  /** Edit: like ChatGPT, the edited question replaces this message and everything after it. */
  async function edit(exchangeId: string, newQuestion: string) {
    setError(null);
    try {
      await api.deleteFrom(exchangeId);
      setExchanges((prev) => prev.slice(0, prev.findIndex((e) => e.id === exchangeId)));
      await send(newQuestion);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not edit the message");
    }
  }

  async function clear() {
    setError(null);
    try {
      await api.clearHistory();
      setExchanges(() => []);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not clear the chat");
    }
  }

  return (
    <section className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-slate-200 bg-white px-6 py-3">
        <div>
          <h2 className="font-medium">Ask your documents</h2>
          <p className="text-xs text-slate-500">
            Answers come only from your current documents, with sources. If the answer isn&apos;t there, you&apos;ll be told.
          </p>
        </div>
        {exchanges.length > 0 && (
          <button onClick={clear} disabled={!!pending} className="text-xs text-slate-500 hover:text-slate-800 hover:underline disabled:opacity-50">
            Clear chat
          </button>
        )}
      </div>

      <div className="flex-1 space-y-6 overflow-y-auto px-6 py-6">
        {exchanges.length === 0 && !pending && (
          <div className="mx-auto mt-16 max-w-md text-center text-sm text-slate-500">
            {hasReadyDocuments
              ? "Ask anything about your documents, e.g. “What is the notice period?” or “Summarise the fees table.”"
              : "Upload a document on the left. When it shows “Ready”, ask your first question here."}
          </div>
        )}
        {exchanges.map((ex) => (
          <ExchangeView
            key={ex.id}
            exchange={ex}
            currentDocumentIds={currentDocumentIds}
            canEdit={!pending}
            onEdit={(text) => edit(ex.id, text)}
          />
        ))}
        {pending && (
          <div className="space-y-3">
            <UserBubble text={pending} />
            <p className="animate-pulse text-sm text-slate-500">Searching your documents…</p>
          </div>
        )}
        <div ref={bottom} />
      </div>

      <form onSubmit={ask} className="border-t border-slate-200 bg-white p-4">
        {error && (
          <p role="alert" className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
        <div className="flex gap-2">
          <input
            ref={input}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={hasReadyDocuments ? "Ask a question…" : "Upload a document first"}
            disabled={!hasReadyDocuments || !!pending}
            maxLength={2000}
            className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100 disabled:bg-slate-50"
          />
          {pending ? (
            <button
              key="stop"
              type="button"
              onClick={stop}
              className="flex items-center gap-1.5 rounded-lg bg-slate-800 px-4 py-2 text-sm font-medium text-white hover:bg-slate-900"
              title="Stop this answer"
            >
              <span className="block h-2.5 w-2.5 rounded-sm bg-white" aria-hidden />
              Stop
            </button>
          ) : (
            <button
              key="ask"
              type="submit"
              disabled={!hasReadyDocuments || !question.trim()}
              className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              Ask
            </button>
          )}
        </div>
      </form>
    </section>
  );
}

// ---------------------------------------------------------------------------

function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard can be blocked (e.g. on http in some browsers); nothing else to do.
    }
  }
  return (
    <button onClick={copy} className="rounded px-1.5 py-0.5 text-xs text-slate-500 hover:bg-slate-100 hover:text-slate-800" title={label}>
      {copied ? "✓ Copied" : label}
    </button>
  );
}

function UserBubble({ text, actions }: { text: string; actions?: React.ReactNode }) {
  return (
    <div className="group flex flex-col items-end">
      <p className="max-w-[80%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2 text-sm text-white">
        {text}
      </p>
      {actions && (
        <div className="mt-1 flex gap-1 opacity-100 transition md:opacity-0 md:group-hover:opacity-100 md:focus-within:opacity-100">
          {actions}
        </div>
      )}
    </div>
  );
}

function EditBox({ initial, onSave, onCancel }: { initial: string; onSave: (text: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(initial);
  const save = () => text.trim() && onSave(text.trim());
  return (
    <div className="ml-auto w-full max-w-[80%] rounded-2xl border border-indigo-200 bg-white p-3 shadow-sm">
      <textarea
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            save();
          }
          if (e.key === "Escape") onCancel();
        }}
        rows={Math.min(6, Math.max(2, text.split("\n").length))}
        maxLength={2000}
        className="w-full resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-100"
      />
      <div className="mt-2 flex justify-end gap-2 text-sm">
        <button onClick={onCancel} className="rounded-lg px-3 py-1.5 text-slate-600 hover:bg-slate-100">
          Cancel
        </button>
        <button
          onClick={save}
          disabled={!text.trim()}
          className="rounded-lg bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
        >
          Send
        </button>
      </div>
    </div>
  );
}

/** Plain-text version of an answer for copying: citation markers become a source list. */
function answerForCopy(exchange: Exchange): string {
  if (exchange.citations.length === 0) return exchange.answer;
  const sources = exchange.citations
    .map((c) => {
      const page = pageLabel(c);
      return `[${c.n}] ${c.documentName} (v${c.version}${page ? `, ${page}` : ""})`;
    })
    .join("\n");
  return `${exchange.answer}\n\nSources:\n${sources}`;
}

function ExchangeView({
  exchange,
  currentDocumentIds,
  canEdit,
  onEdit,
}: {
  exchange: Exchange;
  currentDocumentIds: Set<string>;
  canEdit: boolean;
  onEdit: (text: string) => void;
}) {
  const [open, setOpen] = useState<number | null>(null);
  const [editing, setEditing] = useState(false);

  return (
    <div className="space-y-3">
      {editing ? (
        <EditBox
          initial={exchange.question}
          onCancel={() => setEditing(false)}
          onSave={(text) => {
            setEditing(false);
            onEdit(text);
          }}
        />
      ) : (
        <UserBubble
          text={exchange.question}
          actions={
            <>
              <CopyButton text={exchange.question} />
              {canEdit && (
                <button
                  onClick={() => setEditing(true)}
                  className="rounded px-1.5 py-0.5 text-xs text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                  title="Edit and resend this question"
                >
                  ✎ Edit
                </button>
              )}
            </>
          }
        />
      )}

      {exchange.found ? (
        <div className="max-w-[90%] rounded-2xl rounded-bl-sm border border-slate-200 bg-white px-4 py-3 shadow-sm">
          <p className="whitespace-pre-wrap text-sm leading-relaxed">
            <AnswerText text={exchange.answer} onCite={(n) => setOpen(open === n ? null : n)} />
          </p>
          {exchange.citations.length > 0 && (
            <div className="mt-3 space-y-2 border-t border-slate-100 pt-3">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-400">Sources</p>
              {exchange.citations.map((c) => (
                <CitationCard
                  key={c.n}
                  citation={{ ...c, outdated: !currentDocumentIds.has(c.documentId) }}
                  open={open === c.n}
                  onToggle={() => setOpen(open === c.n ? null : c.n)}
                />
              ))}
            </div>
          )}
          <div className="mt-2 flex justify-end">
            <CopyButton text={answerForCopy(exchange)} label="Copy answer" />
          </div>
        </div>
      ) : (
        <div className="max-w-[90%] rounded-2xl rounded-bl-sm border border-slate-200 bg-slate-100 px-4 py-3 text-sm text-slate-700">
          <p className="font-medium">Not found in your documents</p>
          <p className="mt-1">{exchange.answer}</p>
          <p className="mt-1 text-xs text-slate-500">
            Try rephrasing, or check that the right document is uploaded and shows “Ready”.
          </p>
        </div>
      )}
    </div>
  );
}

/** Renders the answer, turning [1], [2] into buttons that open the source. */
function AnswerText({ text, onCite }: { text: string; onCite: (n: number) => void }) {
  const parts = text.split(/(\[\d+\])/g);
  return (
    <>
      {parts.map((part, i) => {
        const m = part.match(/^\[(\d+)\]$/);
        if (!m) return <Fragment key={i}>{part}</Fragment>;
        const n = Number(m[1]);
        return (
          <button
            key={i}
            onClick={() => onCite(n)}
            className="mx-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded bg-indigo-50 px-1 align-text-top text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
            title="Show source"
          >
            {n}
          </button>
        );
      })}
    </>
  );
}

function CitationCard({ citation: c, open, onToggle }: { citation: Citation; open: boolean; onToggle: () => void }) {
  const page = pageLabel(c);
  return (
    <div className={`rounded-lg border text-xs ${open ? "border-indigo-200 bg-indigo-50/40" : "border-slate-200"}`}>
      <button onClick={onToggle} className="flex w-full items-center gap-2 px-3 py-2 text-left">
        <span className="flex h-5 min-w-5 items-center justify-center rounded bg-indigo-50 px-1 font-semibold text-indigo-700">
          {c.n}
        </span>
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-slate-800">{c.documentName}</span>
          <span className="text-slate-500">
            {" "}
            · v{c.version}
            {page ? ` · ${page}` : ""}
          </span>
        </span>
        {c.outdated && (
          <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-amber-800" title="A newer version was uploaded after this answer">
            older version
          </span>
        )}
        <span className="shrink-0 text-slate-400">{open ? "Hide" : "Show text"}</span>
      </button>
      {open && (
        <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap border-t border-slate-200 px-3 py-2 font-sans text-slate-700">
          {c.snippet}
        </pre>
      )}
    </div>
  );
}