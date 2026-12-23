import "server-only";
import { createClient } from "@mango/db/platform-server";
import {
  joinErrorProblem,
  readAnswer,
  type JoinAnswer,
  type JoinProblem,
} from "./join";

/**
 * The invitation page's two database calls. Both are POST, the token in the
 * body alone: never add `{ get: true }` or `{ head: true }`, which would put
 * it in the address.
 */
type Asked = { answer: JoinAnswer } | { problem: JoinProblem };

function read(data: unknown, error: { code?: string; message?: string } | null): Asked {
  if (error) return { problem: joinErrorProblem(error) };
  const answer = readAnswer(data);
  return answer ? { answer } : { problem: "generic" };
}

/** Looks at the invitation. Changes nothing, spends nothing. */
export async function checkInvitation(token: string): Promise<Asked> {
  const db = await createClient();
  const { data, error } = await db.rpc("check_team_invitation", {
    p_token: token,
  });
  return read(data, error);
}

/**
 * Joins the shop: the only thing that spends a link. The ids are those the
 * person was shown; another invitation or another account answers `changed`.
 */
export async function acceptInvitation(
  token: string,
  invitationId: string,
  userId: string,
): Promise<Asked> {
  const db = await createClient();
  const { data, error } = await db.rpc("accept_team_invitation", {
    p_token: token,
    p_invitation_id: invitationId,
    p_user_id: userId,
  });
  return read(data, error);
}
