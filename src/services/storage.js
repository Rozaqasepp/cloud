import {
  CreateBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  PutBucketPolicyCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';

/**
 * Create an S3Client configured for path-style RustFS access.
 */
export function createS3Client(config) {
  return new S3Client({
    endpoint: config.s3Endpoint,
    region: config.s3Region || 'us-east-1',
    forcePathStyle: true,
    credentials: {
      accessKeyId: config.s3AccessKey,
      secretAccessKey: config.s3SecretKey,
    },
  });
}

function isMissingBucketError(err) {
  return (
    err?.$metadata?.httpStatusCode === 404 ||
    err?.name === 'NotFound' ||
    err?.name === 'NoSuchBucket'
  );
}

/**
 * Create object storage operations for issue evidence photos.
 */
export function createStorageService(s3Client, bucket) {
  return {
    async initBucket() {
      try {
        await s3Client.send(new HeadBucketCommand({ Bucket: bucket }));
      } catch (err) {
        if (!isMissingBucketError(err)) {
          throw err;
        }
        await s3Client.send(new CreateBucketCommand({ Bucket: bucket }));
      }

      const policy = JSON.stringify({
        Version: '2012-10-17',
        Statement: [
          {
            Sid: 'PublicReadGetObject',
            Effect: 'Allow',
            Principal: '*',
            Action: ['s3:GetObject'],
            Resource: [`arn:aws:s3:::${bucket}/*`],
          },
        ],
      });

      await s3Client.send(
        new PutBucketPolicyCommand({
          Bucket: bucket,
          Policy: policy,
        }),
      );
    },

    async uploadPhoto({ key, body, contentType }) {
      await s3Client.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: key,
          Body: body,
          ContentType: contentType,
        }),
      );
    },

    async deletePhoto(key) {
      await s3Client.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: key,
        }),
      );
    },

    async pingStorage() {
      await s3Client.send(
        new HeadBucketCommand({ Bucket: bucket }),
        { abortSignal: AbortSignal.timeout(3000) },
      );
    },
  };
}
