/**
 * Shared plain-language error extractor for custom alias operations (Item 47).
 * Reads FastAPI's `detail` field first so server refusal reasons are never hidden
 * behind generic "Failed to save alias." messages.
 */

export function extractAliasError(
  res: Response | null,
  payload: unknown,
  action: "save" | "update" | "delete" | "check" = "save"
): string {
  if (!res) {
    return "Couldn't reach the server. Please check your connection and try again.";
  }

  if (payload && typeof payload === "object") {
    const obj = payload as Record<string, unknown>;
    if (typeof obj.detail === "string" && obj.detail.trim()) {
      return obj.detail.trim();
    }
    if (Array.isArray(obj.detail) && obj.detail.length > 0) {
      const first = obj.detail[0] as Record<string, unknown> | string;
      if (typeof first === "string" && first.trim()) return first.trim();
      if (first && typeof first === "object" && typeof first.msg === "string" && first.msg.trim()) {
        return first.msg.replace(/^Value error,\s*/i, "").trim();
      }
    }
    if (typeof obj.error === "string" && obj.error.trim()) {
      return obj.error.trim();
    }
    if (typeof obj.message === "string" && obj.message.trim()) {
      return obj.message.trim();
    }
  }

  if (res.status === 401) {
    return "Your session has expired. Please sign in again.";
  }
  if (res.status === 403) {
    return "You don't have permission to change this alias.";
  }
  if (res.status >= 500) {
    if (action === "update") return "Couldn't update the alias. Please try again.";
    if (action === "delete") return "Couldn't remove the alias. Please try again.";
    return "Couldn't save the alias. Please try again.";
  }

  if (action === "update") return "The server refused this rename. Check the curve name and try again.";
  if (action === "delete") return "Couldn't remove the alias. Please try again.";
  return "The server refused this alias. Check the curve name and try again.";
}
