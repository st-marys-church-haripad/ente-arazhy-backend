const busboy = require('busboy');

const MAX_BYTES = 5 * 1024 * 1024; // 5MB

const statusError = (statusCode, message) => Object.assign(new Error(message), { statusCode });

/* Reads one file from a multipart/form-data request and returns it as a Buffer */
const parseImageUpload = (req, fieldName = 'photo') =>
  new Promise((resolve, reject) => {
    if (!/^multipart\/form-data/i.test(req.headers['content-type'] || '')) {
      return reject(statusError(415, 'Send the photo as multipart/form-data'));
    }

    let parser;
    try {
      parser = busboy({ headers: req.headers, limits: { files: 1, fields: 5, fileSize: MAX_BYTES } });
    } catch (error) {
      return reject(statusError(400, 'Invalid upload'));
    }

    let buffer = null;
    let tooLarge = false;

    parser.on('file', (name, stream) => {
      if (name !== fieldName) {
        stream.resume();
        return;
      }
      const chunks = [];
      stream.on('data', (chunk) => chunks.push(chunk));
      stream.on('limit', () => {
        tooLarge = true;
      });
      stream.on('end', () => {
        buffer = Buffer.concat(chunks);
      });
    });

    parser.on('error', () => reject(statusError(400, 'Invalid upload')));
    parser.on('close', () => {
      if (tooLarge) return reject(statusError(413, 'Photo is too large (maximum 5MB)'));
      if (!buffer || buffer.length === 0) {
        return reject(statusError(400, `Send a photo in the "${fieldName}" field`));
      }
      return resolve(buffer);
    });

    if (req.rawBody) parser.end(req.rawBody); // Cloud Functions already read the body
    else req.pipe(parser);
  });

/* Checks what the file really is (the label the app sends is not trusted) */
const detectImageType = (buffer) => {
  if (buffer.length < 12) return null;

  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { type: 'image/jpeg', ext: 'jpg' };
  }
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { type: 'image/png', ext: 'png' };
  }
  if (buffer.subarray(0, 4).toString('ascii') === 'RIFF' && buffer.subarray(8, 12).toString('ascii') === 'WEBP') {
    return { type: 'image/webp', ext: 'webp' };
  }
  return null;
};

module.exports = { parseImageUpload, detectImageType };