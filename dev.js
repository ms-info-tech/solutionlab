import { MongoMemoryServer } from "mongodb-memory-server";
import { MongoClient } from "mongodb";
import { mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createApp } from "./server.js";
import { createLocalAuth } from "./auth.js";
import { createMongoAssessmentStore } from "./assessment-store.js";

// This helper starts real mongod; WiredTiger stores records on disk.
// Local development only. No cloud service or public database is created.
const dbPath = fileURLToPath(new URL(".local-data/mongodb/", import.meta.url));
await mkdir(dbPath, { recursive: true });
const mongo = await MongoMemoryServer.create({ instance: { ip: "127.0.0.1", dbPath, storageEngine: "wiredTiger" } });
const client = new MongoClient(mongo.getUri());
await client.connect();
const db = client.db("solutionlab");
const auth = await createLocalAuth(db);
const server = createApp(createMongoAssessmentStore(db.collection("assessments")), auth).listen(3000, "127.0.0.1", () => {
  console.log("SolutionLab local demo: http://127.0.0.1:3000");
  console.log("Fictional records only. Saved plans persist in .local-data/mongodb.");
});
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  await new Promise(resolve => server.close(resolve));
  await client.close();
  await mongo.stop({ doCleanup: false });
}
process.on("SIGINT", () => stop().then(() => process.exit(0)));
process.on("SIGTERM", () => stop().then(() => process.exit(0)));
server.on("error", () => { console.error("Local port unavailable; stopping the database."); stop().then(() => process.exit(1)); });
