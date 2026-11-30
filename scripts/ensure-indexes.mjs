import mongoose from "mongoose";

if (!process.env.MONGODB_URI) {
  console.error("MONGODB_URI is required to create or verify the Paste Vault indexes.");
  process.exit(2);
}

const indexes = [
  {
    collection: "code_pastes",
    key: { userId: 1, updatedAt: -1 }
  },
  {
    collection: "code_pastes",
    key: { userId: 1, isPinned: -1, updatedAt: -1 }
  },
  {
    collection: "code_pastes",
    key: { userId: 1, folderId: 1, updatedAt: -1 }
  },
  {
    collection: "code_pastes",
    key: { userId: 1, language: 1, updatedAt: -1 }
  },
  {
    collection: "code_pastes",
    key: { userId: 1, category: 1, problemTitle: 1, language: 1 }
  },
  {
    collection: "code_pastes",
    key: { userId: 1, category: 1, reviewDueAt: 1 }
  },
  {
    collection: "rate_limit_buckets",
    key: { key: 1 },
    options: { unique: true }
  },
  {
    collection: "rate_limit_buckets",
    key: { expiresAt: 1 },
    options: { expireAfterSeconds: 0 }
  },
  {
    collection: "paste_folders",
    key: { userId: 1, nameKey: 1 },
    options: { unique: true }
  }
];

try {
  await mongoose.connect(process.env.MONGODB_URI, {
    serverSelectionTimeoutMS: 10_000,
    maxPoolSize: 2
  });

  for (const index of indexes) {
    const createdName = await mongoose.connection.collection(index.collection)
      .createIndex(index.key, index.options || {});
    console.log("INDEX", index.collection, createdName);
  }

  for (const collectionName of ["code_pastes", "paste_folders", "rate_limit_buckets"]) {
    const existing = await mongoose.connection.collection(collectionName).indexes();
    console.log("VERIFIED", collectionName, existing.map(({ name, key }) => ({ name, key })));
  }
} catch (error) {
  console.error("Index verification failed:", error.message);
  process.exitCode = 1;
} finally {
  await mongoose.disconnect();
}
