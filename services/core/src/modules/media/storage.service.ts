import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable } from '@nestjs/common';
import { loadEnv } from '../../config/env';

/** Bao S3/R2. Hai bucket tách biệt: quarantine (riêng tư, chưa tin cậy) và public (chỉ chứa ảnh đã re-encode). */
@Injectable()
export class StorageService {
  private readonly env = loadEnv();
  private readonly creds = { accessKeyId: this.env.S3_ACCESS_KEY_ID, secretAccessKey: this.env.S3_SECRET_ACCESS_KEY };
  // WHEN_REQUIRED: tránh thêm tham số checksum mặc định của SDK vào URL presign (R2/S3Mock không cần).
  private readonly common = { region: this.env.S3_REGION, forcePathStyle: true, credentials: this.creds, requestChecksumCalculation: 'WHEN_REQUIRED' as const };
  private readonly client = new S3Client({ ...this.common, endpoint: this.env.S3_ENDPOINT });
  private readonly signer = new S3Client({ ...this.common, endpoint: this.env.S3_PUBLIC_ENDPOINT ?? this.env.S3_ENDPOINT });

  readonly quarantine = this.env.S3_BUCKET_QUARANTINE;
  readonly publicBucket = this.env.S3_BUCKET_PUBLIC;

  /** URL PUT có chữ ký ràng buộc Content-Type và Content-Length đã khai. */
  presignPut(key: string, contentType: string, size: number, ttlSec: number): Promise<string> {
    return getSignedUrl(
      this.signer,
      new PutObjectCommand({ Bucket: this.quarantine, Key: key, ContentType: contentType, ContentLength: size }),
      { expiresIn: ttlSec, signableHeaders: new Set(['content-type', 'content-length']) },
    );
  }

  async head(bucket: string, key: string): Promise<{ size: number } | null> {
    try {
      const r = await this.client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      return { size: Number(r.ContentLength ?? 0) };
    } catch (e: any) {
      if (e?.$metadata?.httpStatusCode === 404 || e?.name === 'NotFound') return null;
      throw e;
    }
  }

  /** Đọc object, dừng ngay khi vượt maxBytes (không nạp file khổng lồ vào RAM). */
  async get(bucket: string, key: string, maxBytes: number): Promise<Buffer> {
    const r = await this.client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const c of r.Body as AsyncIterable<Buffer>) {
      total += c.length;
      if (total > maxBytes) throw new Error('object_too_large');
      chunks.push(c);
    }
    return Buffer.concat(chunks);
  }

  async put(bucket: string, key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: contentType, CacheControl: 'public, max-age=31536000, immutable' }),
    );
  }

  async delete(bucket: string, key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  }
}
