import express from "express";
import cors from "cors";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 4000;
const REGION = process.env.AWS_REGION || "ap-southeast-2";
const BUCKET = process.env.UPLOAD_BUCKET || "cloudvault-uploads-rai-8019";

const s3 = new S3Client({
  region: REGION,
  requestChecksumCalculation: "WHEN_REQUIRED",
});

app.get("/health", (_req, res) => {
  res.json({ status: "ok", bucket: BUCKET, region: REGION, version: "v3" });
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

app.listen(PORT, "0.0.0.0", () => {
  console.log(`CloudVault API listening on port ${PORT}`);
});
