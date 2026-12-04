import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, errorMessage } from './lib/api';
import { useToast } from './ui';

export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

/** Client-side copy of the API's upload rules, so people hear about a bad file before a slow upload. */
export function fileError(file: File): string | null {
  if (file.type && !ACCEPTED.includes(file.type)) return 'Only JPEG, PNG, WebP images and PDF files are accepted';
  if (file.size > MAX_UPLOAD_BYTES) return 'File is larger than 8 MB';
  if (file.size === 0) return 'File is empty';
  return null;
}

/**
 * Phone cameras produce 5–12 MB photos. Scale them down before upload so they fit the 8 MB limit and
 * do not eat a driver's mobile data. Falls back to the original file if the browser cannot do it.
 */
export async function shrinkImage(file: File, maxSide = 1600, quality = 0.82): Promise<Blob> {
  if (!file.type.startsWith('image/') || file.size < 600 * 1024) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file;
  }
}

function useBlobUrl(fileId: string) {
  const query = useQuery({
    queryKey: ['file', fileId],
    queryFn: ({ signal }) => api.blob(`/files/${fileId}`, signal),
    staleTime: Infinity,
    gcTime: 5 * 60_000,
  });
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!query.data) return;
    const u = URL.createObjectURL(query.data);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [query.data]);
  return { url, blob: query.data, error: query.error, isPending: query.isPending };
}

/** A stored file shown inline. GET /files/:id needs the bearer header, so it is fetched as a blob first. */
export function AuthedFile({ fileId, alt }: { fileId: string; alt: string }) {
  const { url, blob, error, isPending } = useBlobUrl(fileId);
  if (isPending) return <div className="file-tile file-tile-note">Loading…</div>;
  if (error) return <div className="file-tile file-tile-note file-tile-error">{errorMessage(error)}</div>;
  if (!url || !blob) return null;
  if (blob.type.startsWith('image/')) {
    return (
      <a className="file-tile" href={url} target="_blank" rel="noreferrer" title="Open full size">
        <img src={url} alt={alt} />
      </a>
    );
  }
  return (
    <a className="file-tile file-tile-note" href={url} target="_blank" rel="noreferrer">
      Open PDF
    </a>
  );
}

/** Opens a stored file in a new tab on demand (used in tables where loading every file up front would be wasteful). */
export function FileOpenButton({ fileId, children = 'View file' }: { fileId: string; children?: string }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      const blob = await api.blob(`/files/${fileId}`);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener');
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="link" onClick={() => void open()} disabled={busy}>
      {busy ? 'Opening…' : children}
    </button>
  );
}

/** Triggers a browser download of JSON data (e.g. a data-access export). */
export function downloadJson(filename: string, data: unknown): void {
  downloadBlob(filename, new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
}

/** Saves a blob (e.g. a CSV fetched through the authenticated client) as a file. */
export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
