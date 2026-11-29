import { createHash, createHmac } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

export interface DocumentStorageProvider {
  readonly kind: 'local-private' | 's3-compatible';
  put(input: { key: string; contents: Buffer; contentType: string }): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  delete(key: string): Promise<void>;
}

function assertSafeKey(key: string) {
  if (!/^[a-zA-Z0-9._/-]{1,200}$/.test(key) || key.includes('..') || key.startsWith('/')) {
    throw new Error('Invalid storage key.');
  }
}

export class LocalPrivateStorageProvider implements DocumentStorageProvider {
  readonly kind = 'local-private' as const;

  constructor(private readonly baseDirectory: string) {}

  async put(input: { key: string; contents: Buffer; contentType: string }): Promise<void> {
    assertSafeKey(input.key);
    await mkdir(this.baseDirectory, { recursive: true });
    await writeFile(resolve(this.baseDirectory, input.key), input.contents, { flag: 'wx', mode: 0o600 });
  }

  async get(key: string): Promise<Buffer | null> {
    assertSafeKey(key);
    try {
      return await readFile(resolve(this.baseDirectory, key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key);
    try {
      await unlink(resolve(this.baseDirectory, key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
}

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmac(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest();
}

/**
 * Private S3-compatible object storage adapter using AWS Signature Version 4.
 * Works with AWS S3, Cloudflare R2, MinIO, and DigitalOcean Spaces without public URLs.
 */
export class S3CompatibleStorageProvider implements DocumentStorageProvider {
  readonly kind = 's3-compatible' as const;

  constructor(
    private readonly config: {
      endpoint: string;
      bucket: string;
      region: string;
      accessKeyId: string;
      secretAccessKey: string;
      request?: typeof fetch;
    },
  ) {}

  private signRequest(method: 'PUT' | 'GET' | 'DELETE', key: string, payload: Buffer, contentType?: string) {
    assertSafeKey(key);
    const endpointUrl = new URL(this.config.endpoint.replace(/\/$/, ''));
    const path = `/${encodeURIComponent(this.config.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
    const url = `${endpointUrl.origin}${path}`;
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const payloadHash = sha256Hex(payload);

    const headers: Record<string, string> = {
      host: endpointUrl.host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (contentType) headers['content-type'] = contentType;

    const sortedKeys = Object.keys(headers).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');
    const canonicalRequest = [method, path, '', canonicalHeaders, signedHeaders, payloadHash].join('\n');
    const credentialScope = `${dateStamp}/${this.config.region}/s3/aws4_request`;
    const stringToSign = ['AWS4-HMAC-SHA256', amzDate, credentialScope, sha256Hex(canonicalRequest)].join('\n');

    const kDate = hmac(`AWS4${this.config.secretAccessKey}`, dateStamp);
    const kRegion = hmac(kDate, this.config.region);
    const kService = hmac(kRegion, 's3');
    const kSigning = hmac(kService, 'aws4_request');
    const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex');

    headers.authorization =
      `AWS4-HMAC-SHA256 Credential=${this.config.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

    return { url, headers };
  }

  async put(input: { key: string; contents: Buffer; contentType: string }): Promise<void> {
    const { url, headers } = this.signRequest('PUT', input.key, input.contents, input.contentType);
    const response = await (this.config.request ?? fetch)(url, {
      method: 'PUT',
      headers,
      body: Uint8Array.from(input.contents),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(`Private object storage PUT failed (HTTP ${response.status}).`);
    }
  }

  async get(key: string): Promise<Buffer | null> {
    const { url, headers } = this.signRequest('GET', key, Buffer.alloc(0));
    const response = await (this.config.request ?? fetch)(url, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new Error(`Private object storage GET failed (HTTP ${response.status}).`);
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async delete(key: string): Promise<void> {
    const { url, headers } = this.signRequest('DELETE', key, Buffer.alloc(0));
    const response = await (this.config.request ?? fetch)(url, {
      method: 'DELETE',
      headers,
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok && response.status !== 404) {
      throw new Error(`Private object storage DELETE failed (HTTP ${response.status}).`);
    }
  }
}

export function createStorageProviderFromEnv(defaultLocalDir: string): DocumentStorageProvider {
  if (
    process.env.STORAGE_PROVIDER === 's3' &&
    process.env.S3_ENDPOINT &&
    process.env.S3_BUCKET &&
    process.env.S3_ACCESS_KEY_ID &&
    process.env.S3_SECRET_ACCESS_KEY
  ) {
    return new S3CompatibleStorageProvider({
      endpoint: process.env.S3_ENDPOINT,
      bucket: process.env.S3_BUCKET,
      region: process.env.S3_REGION ?? 'auto',
      accessKeyId: process.env.S3_ACCESS_KEY_ID,
      secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
    });
  }
  return new LocalPrivateStorageProvider(defaultLocalDir);
}
