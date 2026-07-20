import { randomToken } from "./ids";
import { hashToken, tokenPrefix } from "./crypto";

export function issueSecretKey(env: "dev" | "prod") {
  const token = randomToken(`sk_${env}`);
  return {
    token,
    hash: hashToken(token),
    prefix: tokenPrefix(token),
  };
}

export function issueWorkerToken(env: "dev" | "prod") {
  const token = randomToken(`wk_${env}`);
  return {
    token,
    hash: hashToken(token),
    prefix: tokenPrefix(token),
  };
}
