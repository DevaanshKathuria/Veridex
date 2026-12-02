"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Plus, Trash2 } from "lucide-react";
import { IngestInputForm, IngestSubmission } from "@/components/analysis/IngestInputForm";
import { AuthGuard } from "@/components/layout/AuthGuard";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { analyzeAPI, documentAPI, ingestAPI } from "@/lib/api";
import type { DocumentDTO } from "@/lib/types";

export default function DocumentsPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [isUploading, setIsUploading] = useState(false);

  const query = useQuery<{ documents: DocumentDTO[] }>({
    queryKey: ["documents"],
    queryFn: async () => (await documentAPI.getAll()).data,
    refetchInterval: (q) => {
      const docs = q.state.data?.documents ?? [];
      return docs.some((doc) => !["READY", "FAILED"].includes(doc.status)) ? 2_000 : false;
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => documentAPI.delete(id),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["documents"] }),
  });

  async function upload(payload: IngestSubmission) {
    setUploadError("");
    setIsUploading(true);
    try {
      await ingestAPI.create(payload);
      setDialogOpen(false);
      await queryClient.invalidateQueries({ queryKey: ["documents"] });
    } catch (error: unknown) {
      const err = error as { response?: { data?: { error?: string; message?: string } }; message?: string };
      setUploadError(err.response?.data?.error || err.response?.data?.message || err.message || "Upload failed");
    } finally {
      setIsUploading(false);
    }
  }

  async function runAnalysis(documentId: string) {
    const { data } = await analyzeAPI.start(documentId);
    router.push(`/analyses/${data.analysisId || data.analysis?._id}`);
  }

  return (
    <AuthGuard>
      <div className="mesh-bg min-h-[calc(100vh-52px)] px-4 py-8">
        <div className="mx-auto max-w-7xl">
          <div className="mb-5 flex items-center justify-between gap-3">
            <div>
              <h1 className="text-2xl font-semibold">Documents</h1>
              <p className="mt-1 text-sm text-text-secondary">Manage ingested source material.</p>
            </div>
            <Button className="primary-glow" onClick={() => setDialogOpen(true)}>
              <Plus className="size-4" /> Upload new document
            </Button>
          </div>

          {dialogOpen ? (
            <Card className="glass-card mb-5 rounded-[10px] border-border-dim">
              <CardHeader><CardTitle>New document</CardTitle></CardHeader>
              <CardContent className="space-y-3">
                <IngestInputForm
                  onSubmitPayload={upload}
                  isSubmitting={isUploading}
                  actions={
                    <div className="flex gap-2">
                      <Button type="submit" disabled={isUploading}>
                        {isUploading ? "Uploading..." : "Upload"}
                      </Button>
                      <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
                        Cancel
                      </Button>
                    </div>
                  }
                />
                {uploadError ? (
                  <p role="status" className="text-sm text-verdict-false">{uploadError}</p>
                ) : null}
              </CardContent>
            </Card>
          ) : null}

          <Card className="rounded-[10px] border border-border-dim bg-surface">
            <CardContent>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Source</TableHead>
                    <TableHead>Input type</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Chars</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead>Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(query.data?.documents ?? []).map((doc) => (
                    <TableRow key={doc._id}>
                      <TableCell className="max-w-xs truncate text-text-primary">
                        {doc.sourceTitle || doc.title || doc.fileName || doc.sourceUrl || "Untitled source"}
                      </TableCell>
                      <TableCell className="font-mono text-xs text-text-secondary">
                        {doc.inputType || doc.sourceType || "raw_text"}
                      </TableCell>
                      <TableCell><Badge variant="outline">{doc.status}</Badge></TableCell>
                      <TableCell className="font-mono text-xs">{doc.charCount ?? "--"}</TableCell>
                      <TableCell className="text-text-tertiary">
                        {doc.createdAt ? new Date(doc.createdAt).toLocaleDateString() : "--"}
                      </TableCell>
                      <TableCell className="flex gap-2">
                        <Button size="sm" variant="outline" disabled={doc.status !== "READY"} onClick={() => runAnalysis(doc._id)}>
                          {!["READY", "FAILED"].includes(doc.status) ? <Loader2 className="size-3 animate-spin" /> : null} Run Analysis
                        </Button>
                        <Button size="icon-sm" variant="destructive" onClick={() => deleteMutation.mutate(doc._id)}>
                          <Trash2 className="size-4" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </div>
      </div>
    </AuthGuard>
  );
}
