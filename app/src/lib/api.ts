export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); }
}

/** Calls our own API. Failures carry a message that can be shown as is. */
export async function api<T = unknown>(method: string, path: string, body?: unknown, keepalive = false): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      keepalive,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Cannot reach Client Connect. Check that it is still running.", 0);
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && path !== "/api/login") window.location.assign("/login");
    throw new ApiError(data.error ?? "Something went wrong.", response.status);
  }
  return data as T;
}
