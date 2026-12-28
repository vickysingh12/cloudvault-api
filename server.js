import express from "express";
import cors from "cors";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { DynamoDBDocumentClient, ScanCommand, PutCommand } from "@aws-sdk/lib-dynamodb";
import { getCachedJson, setCachedJson, invalidateCache, closeCache } from "./cache.js";

const app = express();
app.use(cors({ exposedHeaders: ["X-Cache"] }));
app.use(express.json());

const PORT = process.env.PORT || 4000;
const REGION = process.env.AWS_REGION || "ap-southeast-2";
const BUCKET = process.env.UPLOAD_BUCKET || "cloudvault-uploads-rai-8019";
const FILES_TABLE = process.env.FILES_TABLE || "cloudvault-files";
const FILES_CACHE_KEY = "files:all";

const s3 = new S3Client({
  region: REGION,
  requestChecksumCalculation: "WHEN_REQUIRED",
});

const ddb = DynamoDBDocumentClient.from(
  new DynamoDBClient({ region: REGION }),
  { marshallOptions: { removeUndefinedValues: true } }
);

async function fetchFilesFromDb() {
  const { Items = [] } = await ddb.send(
    new ScanCommand({
      TableName: FILES_TABLE,
      Limit: 50,
    })
  );

  // Sort newest first in memory (fine for a small page; use a GSI + Query at scale)
  return Items.sort((a, b) =>
    String(b.uploadedAt || "").localeCompare(String(a.uploadedAt || ""))
  );
}

async function saveFileToDb({ fileKey, fileName, size, contentType }) {
  const safeName = (fileName || "file").replace(/[^a-zA-Z0-9._-]/g, "_");
  const item = {
    fileKey: fileKey || `uploads/${Date.now()}-${safeName}`,
    fileName: fileName || safeName,
    size: Number(size || 0),
    contentType: contentType || "application/octet-stream",
    status: "PROCESSED",
    uploadedAt: new Date().toISOString(),
  };

  await ddb.send(
    new PutCommand({
      TableName: FILES_TABLE,
      Item: item,
    })
  );

  return item;
}

// READ PATH — Cache-Aside (Valkey Reader -> DynamoDB fallback -> Valkey Writer)
app.get("/api/files", async (_req, res) => {
  try {
    const cachedFiles = await getCachedJson(FILES_CACHE_KEY);
    if (cachedFiles) {
      res.set("X-Cache", "HIT");
      return res.json(cachedFiles);
    }

    const files = await fetchFilesFromDb();
    await setCachedJson(FILES_CACHE_KEY, files, 300);

    res.set("X-Cache", "MISS");
    return res.json(files);
  } catch (err) {
    console.error("Fetch files error:", err);
    return res.status(500).json({ error: "Failed to fetch files" });
  }
});

// WRITE PATH — Update DynamoDB first, then DEL the Valkey key
app.post("/api/files", async (req, res) => {
  try {
    const { fileKey, fileName, size, contentType } = req.body;
    if (!fileKey && !fileName) {
      return res.status(400).json({ error: "fileKey or fileName is required" });
    }

    const saved = await saveFileToDb({ fileKey, fileName, size, contentType });
    await invalidateCache(FILES_CACHE_KEY);

    return res.status(201).json(saved);
  } catch (err) {
    console.error("Save file error:", err);
    return res.status(500).json({ error: "Failed to save file metadata" });
  }
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok", bucket: BUCKET, table: FILES_TABLE, region: REGION, version: "v4" });
});

app.post("/api/upload-url", async (req, res) => {
  try {
    const { fileName, contentType } = req.body;
    if (!fileName || !contentType) {
      return res.status(400).json({ error: "fileName and contentType are req uired" });
    }

    const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const key = `uploads/${Date.now()}-${safeName}`;

    const command = new PutObjectCommand({
      Bucket: BUCKET,
      Key: key,
      ContentType: contentType,
    });

    const uploadUrl = await getSignedUrl(s3, command, { expiresIn: 60 });
    res.json({ uploadUrl, key });
  } catch (err) {
    console.error("Upload URL error:", err);
    res.status(500).json({ error: "Failed to generate upload URL" });
  }
});

app.get("/api/download-url", async (req, res) => {
  try {
    const { key } = req.query;
    if (!key) return res.status(400).json({ error: "key query param is required" });

    const command = new GetObjectCommand({
      Bucket: BUCKET,
      Key: String(key),
    });

    const downloadUrl = await getSignedUrl(s3, command, { expiresIn: 60 });
    res.json({ downloadUrl });
  } catch (err) {
    console.error("Download URL error:", err);
    res.status(500).json({ error: "Failed to generate download URL" });
  }
});

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log(`CloudVault API listening on port ${PORT}`);
});

async function shutdown(signal) {
  console.log(`${signal} received, closing Valkey and HTTP server...`);
  await closeCache();
  server.close(() => process.exit(0));
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
