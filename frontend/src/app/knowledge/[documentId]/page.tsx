/**
 * knowledge/[documentId]/page.tsx
 * Direct deep-link route for inspecting a document, chunks, and optional highlighted citation.
 */

import { DocumentDetailView } from "@/features/knowledge/document-detail-view";

export default async function DocumentDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ documentId: string }>;
  searchParams: Promise<{ chunkId?: string; returnTo?: string }>;
}) {
  const { documentId } = await params;
  const resolvedSearch = await searchParams;

  return (
    <DocumentDetailView
      documentId={documentId}
      highlightedChunkId={resolvedSearch.chunkId ?? null}
      returnTo={resolvedSearch.returnTo ?? null}
      variant="page"
    />
  );
}
