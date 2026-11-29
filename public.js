// Separate public entry point. This file intentionally cannot start with local accounts.
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { createApp } from "./server.js";
import { createDynamoAssessmentStore } from "./dynamo-assessment-store.js";
import { createPublicAuth } from "./public-auth.js";

export function publicConfig(env = process.env) {
  const origin = env.SOLUTIONLAB_PUBLIC_ORIGIN;
  const domain = env.SOLUTIONLAB_COGNITO_DOMAIN;
  const clientId = env.SOLUTIONLAB_COGNITO_CLIENT_ID;
  const userPoolId = env.SOLUTIONLAB_COGNITO_USER_POOL_ID;
  const stateKey = env.SOLUTIONLAB_STATE_KEY;
  const tableName = env.SOLUTIONLAB_TABLE_NAME;
  const publicInboundHost = env.SOLUTIONLAB_INBOUND_HOST;
  if (!tableName || !/^[A-Za-z0-9_.-]{3,255}$/.test(tableName)) throw new Error("A reviewed DynamoDB table name is required.");
  if (publicInboundHost && !/^[a-z0-9.-]+(?::\d+)?$/.test(publicInboundHost)) throw new Error("Invalid public inbound host.");
  return { origin, domain, clientId, userPoolId, stateKey, tableName, publicInboundHost };
}

export function createPublicApp(env = process.env, { documentClient, exchangeCode, verifyAccess, verifyId } = {}) {
  const config = publicConfig(env);
  const access = CognitoJwtVerifier.create({ userPoolId: config.userPoolId, clientId: config.clientId, tokenUse: "access" });
  const id = CognitoJwtVerifier.create({ userPoolId: config.userPoolId, clientId: config.clientId, tokenUse: "id" });
  const exchange = exchangeCode || (async (code, verifier, callback) => {
    const body = new URLSearchParams({ grant_type: "authorization_code", client_id: config.clientId, code, redirect_uri: callback, code_verifier: verifier });
    const response = await fetch(`${config.domain}/oauth2/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body, signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error("Cognito token exchange failed");
    return response.json();
  });
  const auth = createPublicAuth(config, { exchangeCode: exchange, verifyAccess: verifyAccess || (token => access.verify(token)), verifyId: verifyId || (token => id.verify(token)) });
  const client = documentClient || DynamoDBDocumentClient.from(new DynamoDBClient({}));
  return createApp(createDynamoAssessmentStore(client, config.tableName), auth, { publicOrigin: config.origin, publicInboundHost: config.publicInboundHost });
}

if (process.env.AWS_LAMBDA_HTTP_ENDPOINT && process.env.SOLUTIONLAB_PUBLIC_ORIGIN) {
  const [host, port] = process.env.AWS_LAMBDA_HTTP_ENDPOINT.split(":");
  if (!host || !/^\d+$/.test(port)) throw new Error("Invalid Lambda Web Function endpoint.");
  createPublicApp().listen(Number(port), host);
}
