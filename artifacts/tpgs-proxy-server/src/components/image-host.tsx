import { useRef, useState } from "react";
import type { FormEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Copy, ExternalLink, ImagePlus, Trash2 } from "lucide-react";
import {
  getListMyHostedImagesQueryKey,
  useCreateHostedImage,
  useDeleteHostedImage,
  useListMyHostedImages,
  useRequestHostedImageUploadUrl,
} from "@workspace/api-client-react";

const maxImageBytes = 10_000_000;
const allowedTypes = ["image/png", "image/jpeg", "image/webp", "image/gif"];

function fullImageUrl(path: string): string {
  return new URL(path, window.location.origin).toString();
}

function readableSize(size: number): string {
  return size >= 1_000_000
    ? `${(size / 1_000_000).toFixed(1)} MB`
    : `${Math.max(1, Math.round(size / 1_000))} KB`;
}

export function ImageHostPanel() {
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const images = useListMyHostedImages({
    query: {
      queryKey: getListMyHostedImagesQueryKey(),
      refetchOnMount: "always",
    },
  });
  const requestUpload = useRequestHostedImageUploadUrl();
  const createImage = useCreateHostedImage();
  const deleteImage = useDeleteHostedImage();
  const [file, setFile] = useState<File | null>(null);
  const [slug, setSlug] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [copiedSlug, setCopiedSlug] = useState("");

  const submitUpload = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!file) {
      setError("Choose an image to upload.");
      return;
    }
    if (!allowedTypes.includes(file.type)) {
      setError("Choose a PNG, JPEG, WebP, or GIF image.");
      return;
    }
    if (file.size > maxImageBytes) {
      setError("Images must be no larger than 10 MB.");
      return;
    }

    setBusy(true);
    setError("");
    setMessage("");
    try {
      const contentType = file.type as
        | "image/png"
        | "image/jpeg"
        | "image/webp"
        | "image/gif";
      const upload = await requestUpload.mutateAsync({
        data: { name: file.name, size: file.size, contentType },
      });
      const uploadResponse = await fetch(upload.uploadURL, {
        method: "PUT",
        headers: { "Content-Type": contentType },
        body: file,
      });
      if (!uploadResponse.ok) {
        throw new Error("The image could not be uploaded to storage.");
      }

      await createImage.mutateAsync({
        data: {
          objectPath: upload.objectPath,
          name: file.name,
          size: file.size,
          contentType,
          ...(slug.trim() ? { slug: slug.trim() } : {}),
        },
      });
      await queryClient.invalidateQueries({
        queryKey: getListMyHostedImagesQueryKey(),
      });
      setFile(null);
      setSlug("");
      if (fileInput.current) fileInput.current.value = "";
      setMessage("Image uploaded. Copy its link below to share it.");
    } catch (uploadError) {
      setError(
        uploadError instanceof Error
          ? uploadError.message
          : "The image could not be uploaded.",
      );
    } finally {
      setBusy(false);
    }
  };

  const copyUrl = async (imageSlug: string, imagePath: string) => {
    setError("");
    setMessage("");
    const url = fullImageUrl(imagePath);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedSlug(imageSlug);
      setMessage("Image URL copied to your clipboard.");
      window.setTimeout(() => {
        setCopiedSlug((current) => (current === imageSlug ? "" : current));
      }, 2000);
    } catch {
      setError("Clipboard access is unavailable. Select and copy the URL shown.");
    }
  };

  const removeImage = async (imageId: string, imageSlug: string) => {
    if (
      !window.confirm(
        `Delete this image? Its public URL /api/images/${imageSlug} will stop working.`,
      )
    ) {
      return;
    }
    setError("");
    setMessage("");
    try {
      await deleteImage.mutateAsync({ imageId });
      await queryClient.invalidateQueries({
        queryKey: getListMyHostedImagesQueryKey(),
      });
      setMessage("Image deleted. Its public URL is no longer available.");
    } catch (deleteError) {
      setError(
        deleteError instanceof Error
          ? deleteError.message
          : "The image could not be deleted.",
      );
    }
  };

  return (
    <section className="image-host-panel" aria-labelledby="image-host-title">
      <div className="social-section-title">
        <span id="image-host-title">Your hosted images</span>
        <span>Public links</span>
      </div>
      <p className="image-host-note">
        Anyone with an image link can view it. Upload only images you’re
        comfortable sharing. PNG, JPEG, WebP, or GIF · up to 10 MB.
      </p>

      <form className="image-host-form" onSubmit={(event) => void submitUpload(event)}>
        <label className="image-host-field">
          <span>Image file</span>
          <input
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={(event) => {
              setFile(event.target.files?.[0] || null);
              setError("");
              setMessage("");
            }}
          />
        </label>
        <label className="image-host-field">
          <span>Custom URL name <small>optional</small></span>
          <input
            value={slug}
            minLength={3}
            maxLength={64}
            pattern="[a-z0-9][a-z0-9_-]{1,62}[a-z0-9]"
            placeholder="e.g. summer-trip"
            autoComplete="off"
            onChange={(event) =>
              setSlug(
                event.target.value
                  .toLowerCase()
                  .replace(/\s+/g, "-")
                  .replace(/[^a-z0-9_-]/g, ""),
              )
            }
          />
          <small>Leave blank to generate a unique name automatically.</small>
        </label>
        {error && <div className="image-host-alert" role="alert">{error}</div>}
        {message && <div className="image-host-success" role="status">{message}</div>}
        <button className="image-host-submit" type="submit" disabled={busy || !file}>
          <ImagePlus size={15} />
          {busy ? "Uploading…" : "Upload image"}
        </button>
      </form>

      <div className="image-host-library-heading">
        <strong>Recent uploads</strong>
        <span>Up to 100 images</span>
      </div>
      {images.isLoading ? (
        <div className="social-empty">Loading your images…</div>
      ) : images.isError ? (
        <div className="social-error">
          Your images could not be loaded.
          <button type="button" onClick={() => void images.refetch()}>Try again</button>
        </div>
      ) : !images.data?.length ? (
        <div className="social-empty">
          <ImagePlus size={20} />
          Your uploaded images and copyable links will appear here.
        </div>
      ) : (
        <div className="image-host-grid">
          {images.data.map((image) => {
            const url = fullImageUrl(image.imageUrl);
            return (
              <article className="image-host-card" key={image.id}>
                <a
                  className="image-host-preview"
                  href={url}
                  target="_blank"
                  rel="noreferrer"
                  aria-label={`Open hosted image ${image.slug}`}
                >
                  <img src={image.imageUrl} alt={image.name} loading="lazy" />
                </a>
                <div className="image-host-card-info">
                  <strong title={image.name}>{image.name}</strong>
                  <span>/{image.slug} · {readableSize(image.size)}</span>
                </div>
                <input
                  className="image-host-url"
                  value={url}
                  readOnly
                  aria-label={`Public image URL for ${image.name}`}
                  onFocus={(event) => event.currentTarget.select()}
                />
                <div className="image-host-actions">
                  <button type="button" onClick={() => void copyUrl(image.slug, image.imageUrl)}>
                    <Copy size={13} />
                    {copiedSlug === image.slug ? "Copied" : "Copy URL"}
                  </button>
                  <a href={url} target="_blank" rel="noreferrer" aria-label={`Open ${image.name}`}>
                    <ExternalLink size={14} />
                  </a>
                  <button
                    className="image-host-delete"
                    type="button"
                    disabled={deleteImage.isPending}
                    aria-label={`Delete ${image.name}`}
                    onClick={() => void removeImage(image.id, image.slug)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
