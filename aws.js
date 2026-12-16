import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const AWS_REGION = process.env.AWS_REGION || "us-east-1";
const S3_BUCKET = process.env.S3_BUCKET;

// requestChecksumCalculation must be WHEN_REQUIRED for presigned PUTs. The SDK
// otherwise computes a CRC32 at presign time, when there is no body yet, and
// hoists x-amz-checksum-crc32=AAAAAA== (the CRC32 of empty content) into the
// signed query string. S3 then validates the uploaded bytes against it and
// rejects any real payload.
const s3 = S3_BUCKET
  ? new S3Client({ region: AWS_REGION, requestChecksumCalculation: "WHEN_REQUIRED" })
  : null;
const IMAGE_CACHE_CONTROL = "public, max-age=31536000, immutable";

// Single source of truth for how entity images are encoded.
//
// The resize itself necessarily has several implementations — canvas in the
// browser, sharp in the v4 commands, sharp again in whatever client is holding
// the file — because they run in different runtimes. The *parameters* do not
// need to be duplicated, and duplicating them is how image-upload.js and
// photos-import-album.js ended up as two hand-written copies of the same
// twelve lines. Clients should read these rather than hardcode them.
export const IMAGE_SPEC = {
  rotate: true,                                    // honour EXIF orientation
  original: { quality: 90, mozjpeg: true },
  thumb: { width: 600, height: 600, fit: "cover", position: "centre", quality: 85, mozjpeg: true },
};

export function imageUploadsConfigured() {
  return !!(s3 && S3_BUCKET);
}

export function nextImageIndex(entity) {
  const base = String(entity?.key || "");
  const pattern = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\d+)\\.jpg$`, "i");
  let max = 0;

  for (const filename of entity?.images || []) {
    const match = String(filename || "").match(pattern);
    if (!match) continue;
    max = Math.max(max, parseInt(match[1], 10) || 0);
  }

  return max + 1;
}

export function imageFilenameForEntity(entity, index) {
  return `${entity.key}${index}.jpg`;
}

export function imageObjectKeys(list, filename) {
  return {
    originalKey: `${list}/${filename}`,
    thumbKey: `${list}/tn/${filename}`,
  };
}

export function isValidEntityImageFilename(entityKey, filename) {
  const pattern = new RegExp(`^${entityKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\d+\\.jpg$`, "i");
  return pattern.test(filename);
}

export async function presignImageUploadPair(list, filename) {
  if (!imageUploadsConfigured()) {
    throw new Error("S3 upload not configured");
  }

  const { originalKey, thumbKey } = imageObjectKeys(list, filename);

  const [originalUploadUrl, thumbUploadUrl] = await Promise.all([
    getSignedUrl(s3, new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: originalKey,
      ContentType: "image/jpeg",
      CacheControl: IMAGE_CACHE_CONTROL,
    }), { expiresIn: 60 * 5 }),
    getSignedUrl(s3, new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: thumbKey,
      ContentType: "image/jpeg",
      CacheControl: IMAGE_CACHE_CONTROL,
    }), { expiresIn: 60 * 5 }),
  ]);

  return {
    filename,
    originalKey,
    thumbKey,
    originalUploadUrl,
    thumbUploadUrl,
  };
}

export async function hasImageUploadPair(list, filename) {
  if (!imageUploadsConfigured()) throw new Error("S3 upload not configured");
  const keys = Object.values(imageObjectKeys(list, filename));
  try {
    const objects = await Promise.all(keys.map(Key => s3.send(new HeadObjectCommand({ Bucket: S3_BUCKET, Key }))));
    return objects.every(object => object.ContentType === "image/jpeg" && object.ContentLength > 0);
  } catch (error) {
    if (error?.$metadata?.httpStatusCode === 404) return false;
    throw error;
  }
}

// Read one entity image back out of the bucket as bytes.
// `thumb` selects the /tn/ variant. Returns null when the object is absent,
// so a stale filename in an entity's images array degrades to a gap rather
// than an error.
export async function getImageObject(list, filename, { thumb = true } = {}) {
  if (!imageUploadsConfigured()) throw new Error("S3 not configured");

  const { originalKey, thumbKey } = imageObjectKeys(list, filename);
  const Key = thumb ? thumbKey : originalKey;

  try {
    const out = await s3.send(new GetObjectCommand({ Bucket: S3_BUCKET, Key }));
    const bytes = Buffer.from(await out.Body.transformToByteArray());
    return { key: Key, bytes, contentType: out.ContentType || "image/jpeg" };
  } catch (err) {
    if (err?.name === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404) return null;
    throw err;
  }
}
