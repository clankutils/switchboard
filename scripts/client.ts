const base = URL.parse(process.env.SWITCHBOARD_URL ?? "http://127.0.0.1:8787");
if (!base) throw Error("Invalid SWITCHBOARD_URL");
if (
  base.protocol !== "https:" &&
  !["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)
)
  throw Error("Use HTTPS outside localhost");
export const origin = base.origin;
export async function request(path: string, token?: string, data?: unknown) {
  const response = await fetch(origin + path, {
    redirect: "error",
    signal: AbortSignal.timeout(15000),
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    method: data ? "POST" : "GET",
    body: JSON.stringify(data),
  }).catch(() => {
    throw Error(path + " request failed");
  });
  if (!response.ok) throw Error(path + " returned " + response.status);
  // JSON parse errors can include fragments of one-time credentials.
  return response.json().catch(() => {
    throw Error(path + " returned invalid JSON");
  });
}
