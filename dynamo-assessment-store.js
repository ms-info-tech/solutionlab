import { randomBytes } from "node:crypto";
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, UpdateCommand } from "@aws-sdk/lib-dynamodb";

// Proposed table: ownerId (String) partition key; id (String) sort key.
// The caller must supply the authenticated owner, never a value from the request body.
// No table or AWS client is created by this module.
export function createDynamoAssessmentStore(client, tableName) {
  if (typeof client?.send !== "function" || typeof tableName !== "string" || !tableName.trim()) {
    throw new Error("DynamoDB store needs a document client and table name.");
  }
  const toPlan = item => item && ({
    id: item.id,
    need: item.need,
    recommendation: item.recommendation,
    createdAt: item.createdAt
  });
  const isMissing = error => error?.name === "ConditionalCheckFailedException";
  const key = (ownerId, id) => ({ ownerId, id });

  return {
    async create(ownerId, plan) {
      // Fixed-width timestamp prefix sorts newest first under the owner's key.
      const id = Date.now().toString(16).padStart(12, "0") + randomBytes(6).toString("hex");
      const item = { ...plan, ...key(ownerId, id) };
      await client.send(new PutCommand({
        TableName: tableName, Item: item,
        ConditionExpression: "attribute_not_exists(ownerId) AND attribute_not_exists(id)"
      }));
      return toPlan(item);
    },
    async list(ownerId) {
      const response = await client.send(new QueryCommand({
        TableName: tableName,
        KeyConditionExpression: "ownerId = :ownerId",
        ExpressionAttributeValues: { ":ownerId": ownerId },
        ScanIndexForward: false,
        ConsistentRead: true,
        Limit: 100
      }));
      return (response.Items ?? []).map(toPlan);
    },
    async get(ownerId, id) {
      const response = await client.send(new GetCommand({
        TableName: tableName, Key: key(ownerId, id), ConsistentRead: true
      }));
      return toPlan(response.Item);
    },
    async update(ownerId, id, changes) {
      try {
        const response = await client.send(new UpdateCommand({
          TableName: tableName, Key: key(ownerId, id),
          UpdateExpression: "SET #need = :need, #recommendation = :recommendation",
          ConditionExpression: "attribute_exists(ownerId) AND attribute_exists(id)",
          ExpressionAttributeNames: { "#need": "need", "#recommendation": "recommendation" },
          ExpressionAttributeValues: { ":need": changes.need, ":recommendation": changes.recommendation },
          ReturnValues: "ALL_NEW"
        }));
        return toPlan(response.Attributes);
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },
    async delete(ownerId, id) {
      try {
        await client.send(new DeleteCommand({
          TableName: tableName, Key: key(ownerId, id),
          ConditionExpression: "attribute_exists(ownerId) AND attribute_exists(id)"
        }));
        return true;
      } catch (error) {
        if (isMissing(error)) return false;
        throw error;
      }
    }
  };
}
