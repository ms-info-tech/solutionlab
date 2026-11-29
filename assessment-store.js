import { ObjectId } from "mongodb";

// Keep persistence details here so the HTTP contract does not depend on MongoDB.
// Every lookup and mutation includes the authenticated owner in the database query.
export function createMongoAssessmentStore(collection) {
  const toPlan = document => document && ({
    id: document._id.toString(),
    need: document.need,
    recommendation: document.recommendation,
    createdAt: document.createdAt
  });

  return {
    async create(ownerId, plan) {
      const document = { ownerId, ...plan };
      const result = await collection.insertOne(document);
      return toPlan({ ...document, _id: result.insertedId });
    },
    async list(ownerId) {
      const documents = await collection.find({ ownerId }).sort({ createdAt: -1, _id: -1 }).limit(100).toArray();
      return documents.map(toPlan);
    },
    async get(ownerId, id) {
      return toPlan(await collection.findOne({ _id: new ObjectId(id), ownerId }));
    },
    async update(ownerId, id, changes) {
      return toPlan(await collection.findOneAndUpdate(
        { _id: new ObjectId(id), ownerId },
        { $set: changes },
        { returnDocument: "after", includeResultMetadata: false }
      ));
    },
    async delete(ownerId, id) {
      const result = await collection.deleteOne({ _id: new ObjectId(id), ownerId });
      return result.deletedCount === 1;
    }
  };
}
