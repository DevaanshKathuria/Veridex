"use client";

import { FormEvent, ReactNode, useState } from "react";
import { FileUp, Link2, MessageSquare, Package, ScrollText, Type } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { API_INPUT_TYPES, IngestInputKey } from "@/lib/types";
import { cn } from "@/lib/utils";

const inputTypes: Array<{ key: IngestInputKey; label: string; icon: typeof Type }> = [
  { key: "text", label: "Text", icon: Type },
  { key: "url", label: "URL", icon: Link2 },
  { key: "pdf", label: "PDF", icon: FileUp },
  { key: "transcript", label: "Transcript", icon: ScrollText },
  { key: "tweet", label: "Tweet", icon: MessageSquare },
  { key: "product", label: "Product", icon: Package },
];

export type IngestSubmission = FormData | Record<string, unknown>;

export function buildIngestPayload(
  inputType: IngestInputKey,
  text: string,
  url: string,
  file: File | null,
): IngestSubmission {
  const apiType = API_INPUT_TYPES[inputType];
  if (file && (inputType === "pdf" || inputType === "transcript")) {
    const form = new FormData();
    form.append("file", file);
    form.append("inputType", apiType);
    return form;
  }
  if (inputType === "url") {
    return { inputType: apiType, url: url.trim() };
  }
  return { inputType: apiType, text: text.trim() };
}

export function IngestInputForm({
  initialText = "",
  onSubmitPayload,
  submitLabel = "Analyze",
  isSubmitting = false,
  actions,
}: {
  initialText?: string;
  onSubmitPayload: (payload: IngestSubmission, meta: { inputType: IngestInputKey; text: string; url: string }) => Promise<void>;
  submitLabel?: string;
  isSubmitting?: boolean;
  actions?: ReactNode;
}) {
  const [inputType, setInputType] = useState<IngestInputKey>("text");
  const [text, setText] = useState(initialText);
  const [url, setUrl] = useState("");
  const [file, setFile] = useState<File | null>(null);

  // Sync initialText only when provided externally (e.g. landing page demo text).
  const [lastInitial, setLastInitial] = useState(initialText);
  if (initialText && initialText !== lastInitial) {
    setLastInitial(initialText);
    setText(initialText);
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    const payload = buildIngestPayload(inputType, text, url, file);
    await onSubmitPayload(payload, { inputType, text, url });
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div className="rounded-lg border border-border-dim bg-void p-1">
        <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 xl:grid-cols-6">
          {inputTypes.map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              className={cn(
                "flex min-h-11 items-center justify-center gap-2 rounded-md border px-3 text-xs text-text-secondary transition-all duration-150",
                inputType === key
                  ? "border-border-default bg-surface-2 text-text-primary"
                  : "border-transparent hover:bg-surface hover:text-text-primary",
              )}
              onClick={() => {
                setInputType(key);
                setFile(null);
              }}
            >
              <Icon className="size-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {["text", "tweet", "product"].includes(inputType) ? (
        <div className="overflow-hidden rounded-lg border border-border-dim bg-void focus-within:border-glow-blue/60 focus-within:ring-4 focus-within:ring-glow-blue/10">
          <Textarea
            className="max-h-[420px] min-h-72 resize-y border-0 bg-transparent font-mono text-sm leading-7 focus-visible:ring-0"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Paste text to verify..."
          />
          <p className="border-t border-border-dim px-4 py-2 text-right font-mono text-[11px] text-text-tertiary">
            {text.length.toLocaleString()} chars
          </p>
        </div>
      ) : inputType === "url" ? (
        <Input
          type="url"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          placeholder="https://example.com/article"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
        />
      ) : (
        <div className="space-y-3">
          <label className="flex cursor-pointer flex-col items-center justify-center rounded-lg border border-dashed border-border-dim bg-void p-8 text-center text-sm text-text-secondary transition-colors hover:border-border-bright">
            <FileUp className="mb-3 size-6 text-text-accent" />
            {file
              ? `${file.name} (${Math.round(file.size / 1024)} KB)`
              : inputType === "pdf"
                ? "Drop a PDF file here or click to upload"
                : "Drop a transcript (.txt, .vtt, .srt) or paste below"}
            <input
              className="hidden"
              type="file"
              accept={inputType === "pdf" ? "application/pdf" : ".txt,.vtt,.srt,text/plain,text/vtt"}
              onChange={(event) => setFile(event.target.files?.[0] ?? null)}
            />
          </label>
          {inputType === "transcript" && !file ? (
            <Textarea
              className="min-h-36 bg-void font-mono text-sm"
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="Or paste transcript text directly..."
            />
          ) : null}
        </div>
      )}

      {actions ?? (
        <button
          type="submit"
          disabled={isSubmitting}
          className="primary-glow inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-md px-4 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-40"
        >
          {isSubmitting ? <span className="shimmer h-4 w-28 rounded" /> : submitLabel}
        </button>
      )}
    </form>
  );
}
