
const crypto = require('crypto');
const { bucket } = require('./firebase');

const SIGNED_URL_TTL_MS = 12 * 60 * 60 * 1000;
const CACHE_REUSE_MS = 6 * 60 * 60 * 1000;

const urlCache = new Map();

/* Temporary signed URL */
const getSignedPhotoUrl = (storagePath) => {
  const cached = urlCache.get(storagePath);

  if (cached && cached.expiresAt > Date.now()) {
    return cached.promise;
  }

  const promise = bucket
    .file(storagePath)
    .getSignedUrl({
      version: 'v4',
      action: 'read',
      expires: Date.now() + SIGNED_URL_TTL_MS
    })
    .then(([url]) => url)
    .catch((error) => {
      urlCache.delete(storagePath);
      console.error('Could not create photo link:', error.code || error.message);
      return null;
    });

  if (urlCache.size > 500) urlCache.clear();

  urlCache.set(storagePath, {
    promise,
    expiresAt: Date.now() + CACHE_REUSE_MS
  });

  return promise;
};

/* Attach signed URLs to family objects */
const attachFamilyPhotoUrls = async (families) => {
  const list = [
    ...new Set(
      (families || []).filter(
        (family) =>
          family &&
          typeof family === 'object' &&
          !family._bsontype
      )
    )
  ];

  const paths = [
    ...new Set(list.map((family) => family.photoPath).filter(Boolean))
  ];

  const links = new Map(
    await Promise.all(
      paths.map(async (path) => [
        path,
        await getSignedPhotoUrl(path)
      ])
    )
  );

  list.forEach((family) => {
    family.photoUrl = family.photoPath
      ? links.get(family.photoPath) ?? null
      : null;

    family.photoUpdatedAt = family.photoUpdatedAt ?? null;

    delete family.photoPath;
  });
};

/* Upload family photo */
const uploadFamilyPhoto = async (familyId, buffer, image) => {
  const storagePath =
    `family-photos/${familyId}/${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${image.ext}`;

  await bucket.file(storagePath).save(buffer, {
    resumable: false,
    metadata: {
      contentType: image.type,
      cacheControl: 'private, max-age=31536000'
    }
  });

  return storagePath;
};

/* Delete family photo */
const deleteStoredFile = async (storagePath) => {
  if (!storagePath) return;

  try {
    await bucket.file(storagePath).delete({
      ignoreNotFound: true
    });

    urlCache.delete(storagePath);
  } catch (error) {
    console.error(
      'Could not delete stored file:',
      error.code || error.message
    );
  }
};

module.exports = {
  getSignedPhotoUrl,
  attachFamilyPhotoUrls,
  uploadFamilyPhoto,
  deleteStoredFile
};
