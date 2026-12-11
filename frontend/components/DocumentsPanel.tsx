"use client";

import { useRef, useState } from "react";
import { api, ApiError, type DocumentInfo } from "@/lib/api";

const ACCEPT = ".pdf,.docx,.txt,.md";

function formatSize(bytes: number) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

interface Props {
  documents: DocumentInfo[];
  onChanged: () => void;
  onDeleted: () => void;
}

export default function DocumentsPanel({ documents, onChanged, onDeleted }: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const replaceInput = useRef<HTMLInputElement>(null);
  const [replaceTarget, setReplaceTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  // Group versions by document name; the first entry is the newest.
  const groups = new Map<string, DocumentInfo[]>();
  for (const d of documents) groups.set(d.name, [...(groups.get(d.name) ?? []), d]);

  async function uploadFiles(files: FileList | File[], replaceId?: string) {
    setError(null);
    setUploading(true);
    try {
      for (const file of Array.from(files)) await api.upload(file, replaceId);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Upload failed");
    } finally {
      setUploading(false);
      onChanged();
    }
  }

  async function remove(id: string) {
    setError(null);
    try {
      await api.deleteDocument(id);
      setConfirmDelete(null);
      onDeleted();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Delete failed");
    }
  }

  return (
    <section className="flex h-full flex-col">
      <div className="border-b border-slate-200 p-4">
        <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Your documents</h2>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            if (e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files);
          }}
          className={`mt-3 rounded-lg border-2 border-dashed p-4 text-center transition ${
            dragging ? "border-indigo-500 bg-indigo-50" : "border-slate-300 bg-white"
          }`}
        >
          <button
            onClick={() => fileInput.current?.click()}
            disabled={uploading}
            className="rounded-lg bg-indigo-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-60"
          >
            {uploading ? "Uploading…" : "Upload documents"}
          </button>
          <p className="mt-2 text-xs text-slate-500">or drop files here · PDF, Word, TXT, Markdown · up to 20 MB</p>
          <input
            ref={fileInput}
            type="file"
            accept={ACCEPT}
            multiple
            hidden
            onChange={(e) => {
              if (e.target.files?.length) uploadFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <input
            ref={replaceInput}
            type="file"
            accept={ACCEPT}
            hidden
            onChange={(e) => {
              if (e.target.files?.length && replaceTarget) uploadFiles(e.target.files, replaceTarget);
              e.target.value = "";
              setReplaceTarget(null);
            }}
          />
        </div>
        {error && (
          <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}
      </div>

      <ul className="flex-1 space-y-3 overflow-y-auto p-4">
        {groups.size === 0 && (
          <li className="text-sm text-slate-500">No documents yet. Upload one to start asking questions.</li>
        )}
        {[...groups.entries()].map(([name, versions]) => {
          // The version answers come from; a newer upload that is still processing
          // or that failed does not replace it.
          const active = versions.find((v) => v.isLatest);
          const current = active ?? versions[0];
          const newer = active ? versions.filter((v) => v.version > active.version) : [];
          const older = versions.filter((v) => v.version < current.version && v.status === "superseded");
          return (
            <li key={name} className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium" title={name}>
                    {name}
                  </p>
                  <p className="mt-0.5 text-xs text-slate-500">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700">
                      v{current.version}
                    </span>{" "}
                    {current.pageCount ? `${current.pageCount} pages · ` : ""}
                    {formatSize(current.sizeBytes)} · {formatDate(current.createdAt)}
                    {current.filename !== name && <> · file: {current.filename}</>}
                  </p>
                </div>
                <StatusBadge status={current.status} />
              </div>

              {current.status === "failed" && <p className="mt-2 text-xs text-red-700">{current.error}</p>}
              {current.status === "processing" && (
                <p className="mt-2 text-xs text-slate-500">Reading and indexing… you can ask questions once it&apos;s ready.</p>
              )}
              {newer.map((v) => (
                <p key={v.id} className={`mt-2 text-xs ${v.status === "failed" ? "text-red-700" : "text-sky-700"}`}>
                  {v.status === "failed"
                    ? `New version v${v.version} failed: ${v.error} Answers still use v${current.version}.`
                    : `New version v${v.version} is processing. Answers use v${current.version} until it's ready.`}
                </p>
              ))}
              {current.summary && <p className="mt-2 text-xs leading-relaxed text-slate-600">{current.summary}</p>}
              {current.warnings?.map((w) => (
                <p key={w} className="mt-2 rounded bg-amber-50 px-2 py-1 text-xs text-amber-800">
                  ⚠ {w}
                </p>
              ))}
              {older.length > 0 && (
                <p className="mt-2 text-xs text-slate-400">
                  Replaced {older.map((o) => `v${o.version}`).join(", ")}. Older versions are no longer searched and their
                  text has been removed.
                </p>
              )}

              {confirmDelete === current.id ? (
                <div className="mt-3 rounded bg-red-50 p-2 text-xs text-red-800">
                  Delete <strong>{name}</strong>, all its versions, and any answers that used it? This can&apos;t be undone.
                  <div className="mt-2 flex gap-2">
                    <button
                      onClick={() => remove(current.id)}
                      className="rounded bg-red-600 px-2 py-1 font-medium text-white hover:bg-red-700"
                    >
                      Delete permanently
                    </button>
                    <button onClick={() => setConfirmDelete(null)} className="rounded px-2 py-1 hover:bg-red-100">
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <div className="mt-3 flex gap-3 text-xs">
                  <button
                    onClick={() => {
                      setReplaceTarget(current.id);
                      replaceInput.current?.click();
                    }}
                    disabled={current.status === "processing"}
                    className="font-medium text-indigo-600 hover:underline disabled:opacity-50"
                  >
                    Upload new version
                  </button>
                  <button onClick={() => setConfirmDelete(current.id)} className="font-medium text-red-600 hover:underline">
                    Delete
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function StatusBadge({ status }: { status: DocumentInfo["status"] }) {
  const styles: Record<string, string> = {
    ready: "bg-emerald-50 text-emerald-700",
    processing: "bg-sky-50 text-sky-700",
    failed: "bg-red-50 text-red-700",
    superseded: "bg-slate-100 text-slate-500",
  };
  const label: Record<string, string> = {
    ready: "Ready",
    processing: "Processing",
    failed: "Failed",
    superseded: "Replaced",
  };
  return (
    <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${styles[status]}`}>{label[status]}</span>
  );
}
