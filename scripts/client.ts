const base = new URL(process.env.SWITCHBOARD_URL ?? "http://127.0.0.1:8787");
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
  });
  if (!response.ok) throw Error(path + " returned " + response.status);
  return response.json();
}
