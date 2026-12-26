import { sha256Hex, timingSafeEqual } from "./crypto";
import { queryFirst } from "./db";
import type { AgentRow, Scope, SqlDatabase } from "./types";
import { parseJsonArray } from "./db";

export function parseBearer(header: string | undefined): string | null {
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

export async function hashToken(token: string): Promise<string> {
  return sha256Hex(token);
}

export async function authenticateAgent(db: SqlDatabase, token: string | null): Promise<AgentRow | null> {
  if (!token || !token.startsWith("sb_live_")) {
    return null;
  }
  const tokenHash = await hashToken(token);
  const agent = await queryFirst<AgentRow>(db, "SELECT * FROM agents WHERE token_hash = ?", [tokenHash]);
  if (!agent) {
    return null;
  }
  if (!timingSafeEqual(agent.token_hash, tokenHash)) {
    return null;
  }
  if (agent.status !== "active") {
    return null;
  }
  return agent;
}

export function agentScopes(agent: AgentRow): Scope[] {
  return parseJsonArray(agent.scopes) as Scope[];
}

export function hasScope(agent: AgentRow, scope: Scope): boolean {
  return agentScopes(agent).includes(scope);
}

export function authenticateAdmin(adminToken: string, provided: string | null): boolean {
  if (!adminToken || !provided) return false;
  return timingSafeEqual(adminToken, provided);
}
