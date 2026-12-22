export class ReviewError extends Error {
  constructor(readonly category: string, readonly retryable = false, options?: ErrorOptions) { super(category, options); }
}

export function rejectSecrets(text: string, secrets: readonly string[]): void {
  if (secrets.some((secret) => secret && (text.includes(secret) || text.includes(JSON.stringify(secret).slice(1, -1))))) {
    throw new ReviewError("sensitive_content");
  }
}

export function validateReview(text: string, secrets: readonly string[]): string {
  if (!text.trim() || Buffer.byteLength(text, "utf8") > 60 * 1024 || text.includes("\0")) throw new ReviewError("invalid_review");
  rejectSecrets(text, secrets);
  // Markdown is pi-review's output contract; do not impose the old JSON schema or renderer.
  return text;
}
