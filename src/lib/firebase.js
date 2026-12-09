const { initializeApp, cert, getApps } = require('firebase-admin/app');
const { getStorage } = require('firebase-admin/storage');
const path = require('path');

const serviceAccount = require(
  path.resolve(__dirname, '../config/serviceAccountKey.json')
);

const app = getApps().length
  ? getApps()[0]
  : initializeApp({
      credential: cert(serviceAccount),
      storageBucket: process.env.FIREBASE_STORAGE_BUCKET
    });

const bucket = getStorage(app).bucket();

module.exports = { app, bucket };