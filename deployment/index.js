// Read the private key, then start the same tested public app.
import { SecretsManagerClient, GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";

export async function start(env = process.env, client = new SecretsManagerClient({})) {
  if (!env.SOLUTIONLAB_STATE_SECRET_ARN) throw new Error("Private state key is not configured.");
  const secret = await client.send(new GetSecretValueCommand({ SecretId: env.SOLUTIONLAB_STATE_SECRET_ARN }));
  const key = secret.SecretString;
  if (!key || !/^[A-Za-z0-9_-]{43}$/.test(key)) throw new Error("Invalid private state key.");
  env.SOLUTIONLAB_STATE_KEY = key;
  await import("./public.js");
}

if (process.env.AWS_LAMBDA_HTTP_ENDPOINT) {
  start().catch(() => {
    console.error("SolutionLab could not start. Check private runtime configuration.");
    process.exitCode = 1;
  });
}
